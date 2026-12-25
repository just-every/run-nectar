// One decision by the owner over a list they can read: which Stripe customers
// belong to which customers here, and which issued bills to charge to which
// saved cards. Each row still goes through its own single door with its own
// durable claim, so a repeated or interrupted request charges nothing twice.
import type { Bindings } from '../../auth.server'
import { requireOwner, type Actor } from '../actor'
import { BALANCE_SQL, billMoneySql, keptApartId } from '../balance-sql'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { all, insist, NectarError, one, parseJson, readsTogether, type Row } from '../core'
import { localDate } from '../dates'
import { Input } from '../input'
import { COMPARED_SQL, EVIDENCE_SQL, noteComparisons, openComparisons, pausedCharges } from '../charge-review'
import { providerKey } from '../live-payment-links'
import { collectionOwner } from '../movein/collection-state'
import { queryBudget } from '../query-budget'
import { chosenCardState } from '../saved-card'
import { standingInvoice } from '../standing-authority'
import { confirmCharge, prepareCharge } from './collection'
import { bindNativeCollectionCustomer } from './customer'
import { nativeCollectionView, NOT_SENT, storedNativeCollection } from './state'
import { NativeStripeError, savedCards, stripeForAccount, type DefaultCard } from './stripe'

const LISTED = 1000
const AT_ONCE = 10

/** Rows worked side by side ask the same questions, so their reads travel as one query. Writes keep their own batch. */
function sharedReads(env: Bindings): Bindings {
  const together = readsTogether(env), sources = new WeakMap<object, () => D1PreparedStatement>()
  const statement = (sql: string, params: unknown[]): D1PreparedStatement => {
    const read = () => together.DB.prepare(sql).bind(...params), own = () => env.DB.prepare(sql).bind(...params)
    const shared = { bind: (...next: unknown[]) => statement(sql, next), all: () => read().all(), first: () => read().first(), run: () => own().run() }
    sources.set(shared, own)
    return shared as unknown as D1PreparedStatement
  }
  return { ...env, DB: { prepare: (sql: string) => statement(sql, []), batch: (list: D1PreparedStatement[]) => env.DB.batch(list.map(row => sources.get(row)!())) } as D1Database }
}

/** Works through `rows` a few at a time while this request may still ask the database. A row the product refuses is
 * reported with its reason and holds back no other. */
async function eachListed<T, R>(env: Bindings, rows: T[], work: (env: Bindings, row: T) => Promise<R>) {
  const budget = queryBudget(env), own = sharedReads(budget.env), done: { row: T; result?: R; refused?: string }[] = []
  while (done.length < rows.length && budget.next()) {
    const together = rows.slice(done.length, done.length + AT_ONCE)
    const answers = await Promise.allSettled(together.map(row => work(own, row)))
    answers.forEach((answer, index) => {
      if (answer.status === 'fulfilled') { done.push({ row: together[index]!, result: answer.value }); return }
      if (!(answer.reason instanceof NectarError)) throw answer.reason
      done.push({ row: together[index]!, refused: answer.reason.reason ?? answer.reason.code })
    })
  }
  return { done, rest: rows.slice(done.length) }
}
const going = (action: string, field: string, rest: unknown[]) => rest.length
  ? { remaining: rest.length, next: { action, body: { [field]: rest, confirm: true }, until: 'no next' } } : {}

/** Each entry is one row of `howCustomersPay.cardsToLink`: its customerId, account_ref and stripe_customer_ref with a space
 * between. Linking charges nothing. */
export async function bindListedCustomers(env: Bindings, actor: Actor, input: Input) {
  await collectionOwner(env, actor)
  input.only(['customers', 'confirm', 'returnTo'])
  insist(input.flag('confirm'), 'native_customer_binding_confirmation_required')
  const customers = [...new Set(input.list('customers'))]
  insist(customers.length > 0 && customers.length <= LISTED && customers.every(row => /^[\w-]{1,100}( [\w-]{1,255}){2}$/.test(row)), 'invalid_customers')
  const { done, rest } = await eachListed(env, customers, (own, row) => {
    const [customer, account_ref, stripe_customer_ref] = row.split(' ')
    return bindNativeCollectionCustomer(own, actor, Input.of({ customer, account_ref, stripe_customer_ref, confirm: true }))
  })
  return { linked: done.filter(row => !row.refused).length, refused: done.filter(row => row.refused).map(({ row, refused }) => ({ customer: row.split(' ')[0]!, reason: refused })),
    ...going('collection.customers.bind', 'customers', rest) }
}

/** What the owner saw and ticked: this bill, this amount, this card, and how many comparisons with Stripe and separations of
 * held money were then on record for it. Anything else is refused. */
const chargeOf = (invoice: string, amountCents: number, method: string, evidence: number) => `${invoice}.${amountCents}.${method}${evidence ? `.${evidence}` : ''}`

export async function chargeListedBills(env: Bindings, actor: Actor, input: Input) {
  await collectionOwner(env, actor)
  input.only(['charges', 'confirm', 'returnTo'])
  insist(input.flag('confirm'), 'native_collection_confirmation_required')
  const charges = [...new Set(input.list('charges'))]
  insist(charges.length > 0 && charges.length <= LISTED && charges.every(charge => /^[\w-]{1,100}\.\d{2,8}\.[\w-]{1,255}(\.\d{1,6})?$/.test(charge)), 'invalid_charges')
  const seen = await noteComparisons(env)
  const { done, rest } = await eachListed(env, charges, async (own, charge) => {
    const [invoice] = charge.split('.') as [string]
    // A charge Stripe never received keeps its claim and is sent under it.
    const waiting = await one(own, 'SELECT r.id FROM nc_native_collections r JOIN nc_native_collection_claims k ON k.request_id=r.id WHERE k.invoice_id=? AND r.error_code=?', invoice, NOT_SENT)
    const reviewed = waiting ? nativeCollectionView(await storedNativeCollection(own, waiting.id)) : await prepareCharge(own, actor, Input.of({ invoice }), seen)
    insist(Number(charge.split('.')[3] ?? 0) === reviewed.evidence, 'charge_review_changed', 409)
    insist(chargeOf(invoice, reviewed.amount_cents, reviewed.payment_method_ref, reviewed.evidence) === charge && reviewed.instructions.confirm, 'native_collection_confirmation_changed', 409)
    return confirmCharge(own, actor, Input.of(reviewed.instructions.confirm), seen)
  })
  const rows = done.map(({ row, result, refused }) => ({ invoice: row.split('.')[0]!, ...(result ? { status: result.status as string, amountCents: result.amount_cents as number, request: result.id as string, error: result.error_code as string | null, ...(result.instructions.reconcile ? { uncertain: true } : {}) } : { status: 'refused', reason: refused }) }))
  return { collected: rows.filter(row => row.status === 'collected').length, results: rows, ...going('collection.charge', 'charges', rest) }
}

/** An automatic charge has bill `i` or will take it, or its customer stopped such charges: no list offers it. Once a person
 * has begun its charge here, no automatic charge takes it any more. */
const AUTOMATIC = `(NOT EXISTS(SELECT 1 FROM nc_native_collection_claims WHERE invoice_id=i.id)
    AND (EXISTS(SELECT 1 FROM nc_automatic_collections WHERE invoice_id=i.id AND status NOT IN ('revoked','invalidated')) OR ${standingInvoice}))`

const OPEN = `(SELECT i.id, i.number, i.issue_date, i.due_date, i.currency, i.billing_entity_id, i.billing_route_json, c.id AS customer_id, c.name AS customer, p.id AS payer_id, p.name AS payer, ${AUTOMATIC} AS automatic, ${EVIDENCE_SQL} AS evidence, ${COMPARED_SQL} AS compared,
    ${BALANCE_SQL} - (SELECT COALESCE(SUM(amount_cents),0) FROM nc_cadence_disputes WHERE invoice_id=i.id AND resolved_at IS NULL) AS amount_cents
  FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id LEFT JOIN nc_invoice_payers d ON d.invoice_id=i.id JOIN nc_customers p ON p.id=COALESCE(d.payer_id,i.customer_id)
  WHERE i.status='issued' AND c.status='active' AND c.erased_at IS NULL AND p.status='active' AND p.erased_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id,p.id))
    AND NOT EXISTS(SELECT 1 FROM nc_native_collection_claims k JOIN nc_native_collections r ON r.id=k.request_id WHERE k.invoice_id=i.id AND NOT(r.status='uncertain' AND r.error_code='${NOT_SENT}' AND r.payment_intent_ref IS NULL))
    AND NOT EXISTS(SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM nc_invoice_partial_reservations WHERE invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM nc_payment_link_attempts WHERE invoice_id=i.id AND payment_intent_ref IS NOT NULL AND status IN ('open','captured'))
  ) WHERE amount_cents BETWEEN 50 AND 99999999`
const count = async (env: Bindings, which: string, day: string, ...params: string[]) => (await one<{ n: number }>(env, `SELECT COUNT(*) AS n FROM ${OPEN} AND due_date<=? AND ${which}`, day, ...params))!.n
const companyDay = async (env: Bindings) => localDate(clockInstant(env), (await requireBusiness(env)).timezone)

/** Due bills of customers linked to a Stripe customer, for the front page. Asks Stripe nothing, so a card may still be missing. */
export const dueCardBills = async (env: Bindings, waiting: string[]) =>
  count(env, 'NOT automatic AND payer_id IN (SELECT customer_id FROM nc_stripe_customer_bindings) AND id NOT IN (SELECT value FROM json_each(?))',
    await companyDay(env), JSON.stringify(waiting))

/** What a card charge would come on top of: money the company holds for the bill's customer (`held`), transfers for that customer
 * that wait for a person (`waiting`), money of the customer that pays the bill or of a branch it covers (`payer`), and whether
 * the bill itself prints how to pay, so a transfer may be on its way. Each listed bill still owes, so any money nobody decided
 * about pauses it, as in MONEY_HELD_SQL. It is read once for a bill: a long list asks for a thousand. */
async function moneyBeside(env: Bindings, invoices: string[]) {
  const rows = await all(env, `SELECT i.id, (SELECT json_group_array(json_array(m.kind, m.cents, m.customer_id IS NOT NULL AND m.customer_id<>i.customer_id,
        EXISTS(SELECT 1 FROM nc_tasks d WHERE d.id=${keptApartId('i.id', 'm.id', 'm.cents')}))) FROM (${billMoneySql('i.id', 'i.customer_id', 'i.currency', 'i.number')}) m WHERE m.cents>0) AS money,
      trim(COALESCE(json_extract(i.calculation_json, '$.inputs.invoiceContent.branding.remitTo'), '')) <> '' AS says
    FROM nc_invoices i WHERE i.id IN (SELECT value FROM json_each(?))`, JSON.stringify(invoices))
  return new Map(rows.map(row => {
    const money = parseJson<[string, number, number, number][]>(row.money, []), sum = (which: (kind: string, elsewhere: number) => boolean) => money.reduce((total, [kind, cents, elsewhere]) => total + (which(kind, elsewhere) ? cents : 0), 0)
    const own = ['payment', 'goodwill']
    return [row.id as string, { moneyHeld: money.some(([, , , kept]) => !kept), heldCents: sum((kind, elsewhere) => !elsewhere && own.includes(kind)),
      waitingCents: sum((kind, elsewhere) => !elsewhere && !own.includes(kind)), payerCents: sum((_, elsewhere) => !!elsewhere), printsPaymentDetails: !!row.says }]
  }))
}

/** Every issued bill still owed that nothing else is collecting, with the card a charge would use or why there is none.
 * `automatic` counts the due bills that are left out because automatic charges have them or their customer stopped those;
 * `paused` lists the bills whose automatic charge waits for the owner. */
export async function chargeableBills(env: Bindings, actor: Actor) {
  requireOwner(actor)
  const asOf = await companyDay(env)
  const [open, automatic, paused, compare] = await Promise.all([all(env, `SELECT * FROM ${OPEN} AND NOT automatic ORDER BY due_date, number LIMIT ${LISTED}`), count(env, 'automatic', asOf), pausedCharges(env), openComparisons(env)])
  const since = clockInstant(env) - 86_400_000
  const recent = await all(env, `SELECT r.id, r.invoice_id, i.number, c.id AS customer_id, c.name AS customer, r.amount_cents, r.currency, r.status, r.error_code, json_extract(r.proof_json, '$.declineCode') AS decline_code, ${BALANCE_SQL}>0 AS owed FROM nc_native_collections r
    JOIN nc_native_collection_claims k ON k.request_id=r.id JOIN nc_invoices i ON i.id=r.invoice_id JOIN nc_customers c ON c.id=r.customer_id
    WHERE c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (r.id,r.invoice_id,r.customer_id)) AND (r.status IN ('claimed','uncertain')
      OR k.claimed_at>=? OR r.status<>'collected' AND ${BALANCE_SQL}>0) ORDER BY c.name, i.number LIMIT ${LISTED}`, since)
  const ready: Row[] = [], without: Row[] = [], key = providerKey(env)
  const shown = (row: Row) => ({ invoice: row.id, number: row.number, customer: row.customer, customerId: row.customer_id, payer: row.payer_id === row.customer_id ? null : row.payer, due: row.due_date, amountCents: row.amount_cents, currency: row.currency })
  const leave = (rows: Row[], why: string) => { for (const row of rows) without.push({ ...shown(row), why }) }
  if (key === 'missing') leave(open, 'no_stripe_key')
  else if (open.length) try {
    const own = await stripeForAccount(env, null), together = readsTogether(env)
    const bindings = new Map((await all(env, `SELECT customer_id, account_ref, stripe_customer_ref FROM nc_stripe_customer_bindings WHERE customer_id IN (SELECT value FROM json_each(?))`, JSON.stringify(open.map(row => row.payer_id))))
      .map(row => [`${row.customer_id} ${row.account_ref}`, row.stripe_customer_ref as string]))
    const accounts = new Map<string, Row[]>()
    for (const row of open) {
      const account = row.billing_entity_id ? parseJson<Row>(row.billing_route_json, {}).processorAccountRef as string | undefined : own.account
      const customer = account && bindings.get(`${row.payer_id} ${account}`)
      if (!customer) leave([row], 'not_linked')
      else accounts.set(account, [...accounts.get(account) ?? [], { ...row, stripeCustomer: customer }])
    }
    for (const [account, rows] of accounts) try {
      const { stripe } = account === own.account ? own : await stripeForAccount(env, account)
      const { cards, complete } = await savedCards(stripe, rows.map(row => row.stripeCustomer))
      const states = new Map(await Promise.all([...cards].filter((entry): entry is [string, DefaultCard] => !!entry[1]).map(async ([ref, card]) => [ref, (await chosenCardState(together, account, card)).state] as const)))
      for (const row of rows) {
        const card = cards.get(row.stripeCustomer), state = states.get(row.stripeCustomer), evidence = row.evidence + Number(compare.unrecorded.has(row.id))
        if (!card) leave([row], !cards.has(row.stripeCustomer) && !complete ? 'unknown' : 'no_card')
        else if (state !== 'chosen') leave([row], state!)
        else ready.push({ ...shown(row), card: { brand: card.card.brand, last4: card.card.last4 }, livemode: card.livemode, evidence, comparedWithStripe: !!row.compared || compare.open.has(row.id), charge: chargeOf(row.id, row.amount_cents, card.paymentMethodRef, evidence) })
      }
    } catch (error) {
      if (!(error instanceof NativeStripeError || error instanceof NectarError)) throw error
      leave(rows, 'unknown')
    }
  } catch (error) {
    if (!(error instanceof NativeStripeError || error instanceof NectarError)) throw error
    leave(open.filter(row => !without.some(left => left.invoice === row.id)), 'unknown')
  }
  const beside = ready.length ? await moneyBeside(env, ready.map(row => row.invoice)) : new Map()
  return { asOf, ready: ready.map(row => ({ ...row, ...beside.get(row.invoice), compareWithStripe: compare.open.has(row.invoice) })), without, recent, automatic,
    paused: paused.map(row => ({ ...shown({ ...row, payer_id: row.customer_id }), comparedWithStripe: !!row.compared })) }
}
