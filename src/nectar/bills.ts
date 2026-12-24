// Bills for amounts agreed in another tool: propose several in one call, and
// read back what became of each under the reference it came with.
import type { Bindings } from '../auth.server'
import { requireCapability, requireRead, type Actor } from './actor'
import { BALANCE_SQL, REFUND_REVERSAL_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { billedLater, proposeBillPlan } from './bill-plans'
import { all, canonical, insist, NectarError, one, parseJson, type Row } from './core'
import { localDate, requireDate, zonedStart } from './dates'
import { Input } from './input'
import { repeatedOneOffInvoice, saidCardPayment } from './invoice-proposals'
import { cashRefunds } from './processor-reports'
import { proposeDraft } from './proposals'
import { heldNext } from './planned-bill-reasons'
import { CANCELLED } from './planned-bill-sql'
import { withdrawn } from './proposal-withdraw'
import { refusalNext } from './refusal-next'
import { SET_ASIDE_NEXT } from './set-aside'

type Stated = { bill: Row; reference: string | null; title: string; payload: Row }

/** A bill another tool stated in full, or one in the shape of a single one-off invoice. */
function stated(bill: Row): Stated {
  const reference = typeof bill?.reference === 'string' ? bill.reference : null, plain = bill?.source === undefined && (typeof bill?.customer === 'string' || bill?.new_customer !== undefined)
  const title = (plain ? [bill.lines?.[0]?.description] : [bill?.source?.title, bill?.source?.stage]).filter(part => typeof part === 'string' && part.trim()).join(': ').slice(0, 200) || `Bill ${reference ?? ''}`.trim().slice(0, 200)
  if (!plain) return { bill, reference, title, payload: { one_off_invoice: true, bill } }
  const { replaces, ...invoice } = bill
  return { bill, reference, title, payload: { ...invoice, ...(replaces === undefined ? {} : { revises: replaces }), one_off_invoice: true } }
}
/** The bills of one sale: one customer, and one signed agreement when they name it. */
const sale = ({ bill }: Stated) => canonical([bill?.source?.agreement ?? null, bill?.new_customer?.external_id ?? (typeof bill?.customer === 'string' ? bill.customer : [bill?.customer?.external_id ?? null, bill?.customer?.id ?? null])])

/** What became of the card payment sent with a bill, in the words of an answer. */
async function saidCard(env: Bindings, bill: Row, proposal: string) {
  const card = await saidCardPayment(env, proposal, bill?.card_payment)
  return card && { state: card.state, amount_cents: card.amountCents, ...(card.creditCents ? { credit_cents: card.creditCents } : {}), received_on: card.receivedOn, reference: card.reference,
    ...(card.payment ? { payment: { id: card.payment.id, reference: card.payment.reference, received_on: card.payment.receivedOn } } : {}),
    ...(card.code ? { refused: card.code } : {}), ...(card.sharedReceipt ? { same_reference: card.sharedReceipt } : {}),...(card.detail ? { detail: card.detail } : {}), ...(card.next ? { next: card.next } : {}) }
}

async function prepared(env: Bindings, { bill, reference }: Stated, made: Row) {
  const { invoice } = made.impact as { invoice: Row }, planned = made.planned as Row | undefined, card = await saidCard(env, bill, made.id)
  return { reference, proposal: made.id, status: made.status ?? 'pending', replayed: !!made.replayed, ...(made.invoice ? { invoice: made.invoice } : {}),
    // Once approved, a later bill has its own day and state, which a person can have changed since.
    ...(made.plan ? { plan: made.plan, issue_on: planned?.issue_on ?? invoice.serviceDate } : {}), ...(planned ? { planned: planned.status } : {}),
    ...(planned?.status === 'held' ? { held: planned.reason, next: heldNext(planned.reason, parseJson<Row>(planned.detail_json, {}).detail) } : {}),
    // Said once for a plan, on its first bill.
    ...(invoice.stillPlanned && (!made.plan || made.plan === made.id) ? { still_planned: invoice.stillPlanned, still_planned_note: invoice.stillPlannedNote } : {}),
    currency: invoice.currency, ...(invoice.currencyNote ? { currency_note: invoice.currencyNote } : {}), ...(invoice.paymentNote ? { payment_note: invoice.paymentNote } : {}), ...(invoice.creditNote ? { credit_note: invoice.creditNote } : {}),
    total_cents: invoice.totalCents, tax_cents: invoice.taxCents, due_date: planned?.due_on ?? invoice.dueDate, customer: invoice.customer, signed: invoice.signed, ...(card ? { card_payment: card } : {}),
    ...(made.setAside ? { set_aside: true, next: SET_ASIDE_NEXT } : {}),
    ...(['rejected', 'cancelled'].includes(made.status) ? { ...(made.why ? { why: made.why } : {}), next: `${withdrawn(made.why) ? 'This bill was taken back before a person decided it.' : `A person ${made.status} this bill. Ask why.`} To propose it again, add replaces with this proposal’s ID to the bill.` } : {}) }
}

/** Each bill due today is its own proposal with its own approval, so one that cannot be made never holds back the others.
 * When a sale also names later days, its bills become one plan with one approval: all of them or none. */
export async function proposeBills(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'propose')
  input.only(['bills'])
  const list = input.json('bills')
  insist(Array.isArray(list) && list.length > 0 && list.length <= 20, 'bills_required')
  const bills = (list as Row[]).map(stated), results: Row[] = []
  const refusal = (bill: Stated, error: unknown) => {
    if (!(error instanceof NectarError) || error.status >= 500) throw error
    const next = refusalNext(error.code, actor, 'bills.propose', error.detail)
    return { reference: bill.reference, refused: error.code, ...(error.detail === undefined ? {} : { detail: error.detail }), ...(next ? { next } : {}) }
  }
  for (const [index, bill] of bills.entries()) {
    if (results[index]) continue
    const group = bills.filter(other => sale(other) === sale(bill))
    if (!await billedLater(env, group.map(entry => entry.payload))) {
      try { results[index] = await prepared(env, bill, await proposeDraft(env, actor, Input.of({ kind: 'amendment', title: bill.title, payload: bill.payload }))) } catch (error) { results[index] = refusal(bill, error) }
      continue
    }
    const put = (entry: Stated, result: Row) => { results[bills.indexOf(entry)] = result }
    try { (await Promise.all((await proposeBillPlan(env, actor, group)).map((made, place) => prepared(env, group[place], made)))).forEach((made, place) => put(group[place], made)) } catch (error) {
      const at = error instanceof NectarError ? error.detail as { bill?: string; cause?: unknown } | undefined : undefined
      for (const entry of group) {
        // A bill prepared by an earlier call stands, whatever happens to the others sent with it.
        const stands = await repeatedOneOffInvoice(env, entry.payload).catch(() => null)
        put(entry, stands ? await prepared(env, entry, stands) : at?.bill === undefined ? refusal(entry, error) : entry.reference === at.bill ? refusal(entry, new NectarError((error as NectarError).code, (error as NectarError).status, at.cause ?? undefined))
          : { reference: entry.reference, refused: 'plan_not_prepared', detail: { because_of: at.bill }, next: 'Nothing new of this plan was prepared, so no amount can be missed. Correct the bill named in detail.because_of, then send all the bills again; those already prepared are answered as they stand.' })
      }
    }
  }
  return { results, approval: `${env.AUTH_ORIGIN}/app/proposals` }
}

const PAGE = 40
const IN = 'IN (SELECT value FROM json_each(?))'

// One row per reference: the proposal that stands, or the latest rejected one, and
// the invoice it became. A voided invoice hands its reference to its replacement.
const BILLS = `sales AS (
    SELECT id AS proposal,status,json_extract(payload_json,'$.reference') AS reference,json_extract(result_json,'$.invoice') AS made,payload_json,impact_json,
      row_number() OVER (PARTITION BY json_extract(payload_json,'$.reference') ORDER BY (status='rejected' OR ${CANCELLED}),created_at DESC,rowid DESC) AS place
    FROM nc_proposals WHERE json_extract(payload_json,'$.one_off_invoice')=1 AND json_extract(payload_json,'$.reference') IS NOT NULL),
  chain(proposal,invoice,step) AS (SELECT proposal,made,0 FROM sales WHERE place=1 AND made IS NOT NULL
    UNION ALL SELECT c.proposal,n.void_replacement_id,c.step+1 FROM chain c JOIN nc_credit_notes n ON n.invoice_id=c.invoice WHERE n.void_replacement_id IS NOT NULL),
  paid(proposal,id) AS (SELECT c.proposal,a.id FROM chain c JOIN nc_allocations a ON a.invoice_id=c.invoice
    UNION ALL SELECT c.proposal,a.payment_id FROM chain c JOIN nc_allocations a ON a.invoice_id=c.invoice
    UNION ALL SELECT c.proposal,m.payment_id FROM chain c JOIN nc_payment_moves m ON m.invoice_id=c.invoice
    UNION ALL SELECT c.proposal,m.allocation_id FROM chain c JOIN nc_payment_moves m ON m.invoice_id=c.invoice),
  undone(proposal,id) AS (SELECT c.proposal,n.id FROM chain c JOIN nc_credit_notes n ON n.invoice_id=c.invoice
    UNION ALL SELECT c.proposal,r.id FROM chain c JOIN nc_invoice_refunds r ON r.invoice_id=c.invoice
    UNION ALL SELECT c.proposal,w.id FROM chain c JOIN nc_write_offs w ON w.invoice_id=c.invoice
    UNION ALL SELECT c.proposal,r.id FROM chain c JOIN nc_processor_reversals r ON r.invoice_id=c.invoice),
  related(proposal,id) AS (SELECT proposal,proposal FROM sales WHERE place=1 UNION SELECT proposal,invoice FROM chain
    UNION SELECT proposal,id FROM paid UNION SELECT proposal,id FROM undone)`

/**
 * What became of each bill, as its whole current state: a reader that repeats,
 * loses or reorders an answer still ends with the right one. `as_of` is the
 * bill's latest recorded change, so a larger one is always the newer state.
 */
export async function billed(env: Bindings, actor: Actor, url: URL) {
  requireRead(actor, 'invoices')
  requireRead(actor, 'payments')
  const { timezone } = await requireBusiness(env), raw = url.searchParams.get('since') || '0', references = url.searchParams.getAll('reference')
  insist(references.length <= PAGE && references.every(value => value.length <= 120), 'invalid_reference')
  insist(!references.length || !url.searchParams.has('since'), 'since_or_reference')
  const end = Number((await one(env, 'SELECT COALESCE(MAX(seq),0) seq FROM nc_audit'))!.seq)
  // One reference is read from its first proposal on. A date starts from the first event of that day, as in `changes`.
  const since = references.length ? Number((await one(env, `SELECT COALESCE(MIN(a.seq)-1,0) seq FROM nc_proposals p JOIN nc_audit a ON a.subject=p.id WHERE json_extract(p.payload_json,'$.reference') ${IN}`, JSON.stringify(references)))!.seq)
    : /^\d{1,15}$/.test(raw) ? Number(raw) : Number((await one(env, 'SELECT COALESCE(MAX(seq),0) seq FROM nc_audit WHERE at<?', zonedStart(requireDate(raw, 'since'), timezone)))!.seq)
  const found = await all(env, `WITH RECURSIVE ${BILLS},
      touched(id,seq) AS (SELECT subject,seq FROM nc_audit WHERE seq>? AND seq<=? UNION ALL SELECT j.atom,a.seq FROM nc_audit a,json_tree(a.detail) j WHERE a.seq>? AND a.seq<=? AND j.type='text')
    SELECT s.proposal,s.reference,s.status,s.payload_json,s.impact_json,b.status AS later,b.issue_on,b.reason,(SELECT invoice FROM chain c WHERE c.proposal=s.proposal ORDER BY step DESC LIMIT 1) AS invoice,MAX(t.seq) AS as_of
    FROM sales s JOIN related r ON r.proposal=s.proposal JOIN touched t ON t.id=r.id LEFT JOIN nc_planned_bills b ON b.proposal_id=s.proposal
    WHERE s.place=1 ${references.length ? `AND s.reference ${IN}` : ''} AND NOT EXISTS(SELECT 1 FROM nc_erased_records e WHERE e.record_id IN (s.proposal,s.made))
    GROUP BY s.proposal ORDER BY as_of,s.reference LIMIT ${PAGE + 1}`, since, end, since, end, ...(references.length ? [JSON.stringify(references)] : []))
  // One change can touch several bills. Those stay on one page, so the next read misses none.
  const more = found.length > PAGE, last = more ? found[PAGE].as_of : 0
  const kept = more ? found.filter(row => row.as_of < last) : found, rows = kept.length ? kept : found
  const ids = JSON.stringify(rows.flatMap(row => row.invoice ? [row.invoice] : []))
  const [invoices, allocations, credits, refunds, reversals] = await Promise.all([
    all(env, `SELECT i.*,CASE WHEN i.status='issued' THEN ${BALANCE_SQL} END AS balance_cents,c.erased_at FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.id ${IN}`, ids),
    all(env, `SELECT a.id,a.invoice_id,a.payment_id,a.amount_cents,p.method,p.reference,p.received_on FROM nc_allocations a JOIN nc_payments p ON p.id=a.payment_id WHERE a.invoice_id ${IN} ORDER BY a.allocated_at,a.rowid`, ids),
    all(env, `SELECT id,invoice_id,number,reason,issued_at,amount_cents,COALESCE(tax_cents,0) AS tax_cents,COALESCE(applied_cents,amount_cents) AS applied_cents FROM nc_credit_notes WHERE invoice_id ${IN} ORDER BY issued_at,rowid`, ids),
    all(env, `SELECT r.id,r.invoice_id,r.payment_id,r.refund_ref,r.amount,r.at,r.refunded_on FROM (${cashRefunds}) r WHERE r.consistent AND r.invoice_id ${IN}
      AND NOT EXISTS(SELECT 1 FROM nc_processor_objects o WHERE o.kind='refund' AND o.account_ref=r.account_ref AND o.object_ref=r.refund_ref AND o.status IN ('failed','canceled')) ORDER BY r.at,r.id`, ids),
    all(env, `SELECT r.id,r.invoice_id,a.payment_id,r.amount_cents,r.occurred_at FROM nc_processor_reversals r JOIN nc_allocations a ON a.id=r.allocation_id WHERE r.invoice_id ${IN} AND NOT ${REFUND_REVERSAL_SQL} ORDER BY r.occurred_at,r.id`, ids),
  ])
  const bills = rows.flatMap(row => {
    const invoice = invoices.find(i => i.id === row.invoice), planned = parseJson<Row>(row.impact_json, {}).invoice, of = (entries: Row[]) => entries.filter(entry => entry.invoice_id === row.invoice)
    if (invoice ? invoice.erased_at : row.invoice && !row.later) return []
    const issued = invoice?.status === 'issued', total = invoice?.total_cents ?? planned.totalCents
    return [{
      reference: row.reference, status: row.status === 'pending' ? 'proposed' : row.status === 'rejected' || row.later === 'cancelled' ? 'rejected' : issued ? 'issued' : 'approved', as_of: row.as_of,
      // An approved bill with a later day is not owed yet. Nectar issues it then.
      ...(['planned', 'held'].includes(row.later) ? { planned_for: row.issue_on, held: row.later === 'held' ? row.reason : null } : {}),
      proposal: row.proposal, currency: invoice?.currency ?? planned.currency, total_cents: total, tax_cents: invoice?.tax_cents ?? planned.taxCents, balance_cents: issued ? invoice!.balance_cents : total,
      invoice: invoice ? { id: invoice.id, number: invoice.number, issue_date: invoice.issue_date, due_date: invoice.due_date, url: `${env.AUTH_ORIGIN}/app/invoices/${invoice.id}` } : null,
      payments: of(allocations).map(a => ({ id: a.id, payment: a.payment_id, method: a.method, reference: a.reference, received_on: a.received_on, amount_cents: a.amount_cents })),
      refunds: [...of(refunds).map(r => ({ id: r.id, payment: r.payment_id, reference: r.refund_ref, returned_on: r.refunded_on ?? localDate(r.at, timezone), amount_cents: r.amount })),
        ...of(reversals).map(r => ({ id: r.id, payment: r.payment_id, reference: null, returned_on: localDate(r.occurred_at, timezone), amount_cents: r.amount_cents }))],
      credits: of(credits).map(c => ({ id: c.id, number: c.number, on: localDate(c.issued_at, timezone), reason: c.reason, amount_cents: c.amount_cents, tax_cents: c.tax_cents })),
    }]
  })
  const missing = references.filter(reference => !bills.some(bill => bill.reference === reference))
  return { billed: bills, ...(references.length ? { missing } : { next_since: more ? rows[rows.length - 1].as_of : Math.max(since, end), more }) }
}
