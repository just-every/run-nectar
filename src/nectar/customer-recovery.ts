// A bill whose charge the bank refused, paid by the customer with the card they
// have since put in its place. It is the one recovery every refused bill has
// (payments/reconfirmation.ts): the same claim, the same PaymentIntent and the
// same limits. The owner confirmed the charge of this bill; the customer's own
// yes, in the words shown, stands where the owner's second yes would.
import type { Bindings } from '../auth.server'
import { requireBusiness } from './business'
import { evidenceGuard, noteComparisons } from './charge-review'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, NectarError, newId, one, stmt, type Row } from './core'
import { linkModeSql } from './live-payment-links'
import { customerText } from './locale'
import { customerPayer } from './payments/collection'
import { providerBasis, recoveryGuards, recoverySource, sendClaimedRecovery } from './payments/reconfirmation'
import { storedNativeCollection } from './payments/state'
import { providerUnavailable, savedCard, stripeForAccount, type DefaultCard } from './payments/stripe'
import { customerSessionGuard, type CustomerSession } from './portal-session'
import { DAY } from './retry-policy'
import { chosenCardState } from './saved-card'
import { replacedBy } from './standing-authority'

export type CustomerBillState = 'payable' | 'not_charged' | 'paid' | 'refused' | 'checking'
/** `value` names the bill and the words shown beside it, so a changed amount is never paid by an old page.
 * `now`: the card in use is another one than the refused card, so it can pay this bill. */
export interface CustomerBill { invoice: string; state: CustomerBillState; now: boolean; text: string; value: string }

const outcome = ({ status, error_code }: Row): CustomerBillState =>
  status === 'declined' && ['invoice_money_held', 'charge_review_changed'].includes(error_code) ? 'not_charged' : status === 'collected' ? 'paid' : ['declined', 'customer_action_required'].includes(status) ? 'refused' : 'checking'
/** The owner who confirmed the refused charge must still be the owner. */
const ownerSql = `EXISTS(SELECT 1 FROM nc_members m JOIN oa_operators o ON lower(o.email)=m.email WHERE m.id=? AND m.role='owner' AND m.status='active' AND o.role='owner' AND o.status='active')`
/** The owner confirmed this bill's charge with all that is on record about it now before them. What came later, a payment in
 * Stripe for the same days or money kept apart, is theirs to look at first: they can charge the new card themselves. */
const ownerSawAll = async (env: Bindings, row: Row) => !row.evidence || row.evidence === (await one(env,
  "SELECT json_extract(detail,'$.evidence') AS n FROM nc_audit WHERE action='collection.claim' AND subject=? ORDER BY seq DESC LIMIT 1", row.id))?.n
/** The other card was asked to pay refused bill `n`: by the customer here, or by the owner. The customer reads how it stands either way. */
const onOtherCard = "EXISTS(SELECT 1 FROM nc_native_reconfirmations r WHERE r.collection_id=n.id AND r.claimed_at IS NOT NULL AND json_extract(r.basis_json,'$.paymentMethodRef')<>n.payment_method_ref)"
const askedOtherCard = `SELECT status,error_code FROM nc_native_collections n WHERE n.id=? AND ${onOtherCard}`

async function billWords(env: Bindings, session: CustomerSession, row: Row) {
  const L = customerText(session.language, session.currency), number = (await one(env, 'SELECT number FROM nc_invoices WHERE id=?', row.invoice_id))!.number as string
  const words = { version: 'nectar-refused-bill-1', merchant: (await requireBusiness(env)).legal_name, language: L.tag, collection: row.id as string, invoice: number, amountCents: row.amount_cents as number,
    currency: row.currency as string, text: L.t('card.pay', { invoice: number, amount: L.money(row.amount_cents, String(row.currency).toUpperCase()) }) }
  return { words, value: `${row.id}.${await fingerprint(words)}` }
}

/** From Nectar's own records: the refused bills another card could still pay, and the ones it was asked to pay. */
export async function customerBills(env: Bindings, session: CustomerSession, binding: Row, livemode: boolean, inUse: string | null, checks: string[] = [], missed = false): Promise<CustomerBill[]> {
  const bills: CustomerBill[] = []
  for (const { id } of await all(env, `SELECT n.id FROM nc_native_collections n WHERE n.customer_id=? AND n.account_ref=? AND n.stripe_customer_ref=? AND json_extract(n.basis_json,'$.livemode')=? AND n.reconciled_at>=?
    AND (n.status='declined' OR ${onOtherCard}) ORDER BY n.prepared_at,n.id LIMIT 20`,
  session.customer, binding.account_ref, binding.stripe_customer_ref, Number(livemode), clockInstant(env) - 14 * DAY)) {
    const row = await storedNativeCollection(env, id), { words, value } = await billWords(env, session, row), bill = { invoice: words.invoice, text: words.text, value, now: !!inUse && inUse !== row.payment_method_ref }
    const submitted = await one(env, askedOtherCard, id)
    if (submitted) { bills.push({ ...bill, state: outcome(submitted) }); continue }
    const selected = checks.includes(value.split('.')[1])
    if (selected && !missed) { bills.push({ ...bill, state: 'checking' }); continue }
    try {
      const card: DefaultCard = { customerRef: binding.stripe_customer_ref, livemode, paymentMethodRef: 'another-card', card: { brand: '', last4: '', expMonth: 0, expYear: 0 } }
      await recoverySource(env, customerPayer(row.prepared_by, session.customer), row, card)
      if (await one(env, `SELECT 1 WHERE ${ownerSql}`, row.prepared_by) && await ownerSawAll(env, row)) bills.push({ ...bill, state: 'payable' })
    } catch (error) {
      if (!(error instanceof NectarError)) throw error
      if (selected) bills.push({ ...bill, state: 'not_charged' })
    }
  }
  return bills
}

/** How a bill of this customer stands once the other card was asked to pay it, whoever asked. */
async function alreadyAsked(env: Bindings, session: CustomerSession, id: string, method: string) {
  const claim = await one(env, `SELECT n.status,n.error_code,json_extract(r.basis_json,'$.paymentMethodRef') AS method
    FROM nc_native_collections n JOIN nc_native_reconfirmations r ON r.collection_id=n.id
    WHERE n.id=? AND n.customer_id=? AND r.claimed_at IS NOT NULL AND json_extract(r.basis_json,'$.paymentMethodRef')<>n.payment_method_ref`, id, session.customer)
  if (!claim) return null
  insist(claim.method === method, 'native_collection_card_changed', 409)
  return outcome(claim)
}

/** One charge, whoever asks and however often: a bill the other card was already asked to pay only tells how it stands. */
async function payRefusedBill(env: Bindings, session: CustomerSession, value: string, method: string, replay?: 'checking' | 'not_charged'): Promise<{ invoice: string; status: CustomerBillState }> {
  const customer = session.customer, by = replacedBy(customer), id = value.split('.')[0]!
  insist(await one(env, 'SELECT 1 FROM nc_native_collections WHERE id=? AND customer_id=?', id, customer), 'native_collection_not_found', 404)
  const seen = await noteComparisons(env), row = await storedNativeCollection(env, id), shown = await billWords(env, session, row)
  insist(shown.value === value, 'native_recovery_basis_changed', 409)
  const invoice = shown.words.invoice, before = await alreadyAsked(env, session, id, method)
  // The setup may be complete while its selected bill is still being checked before claim.
  // Only the request that completed it may initiate recovery.
  if (before) return { invoice, status: before }
  if (replay) return { invoice, status: replay }
  insist(await ownerSawAll(env, row), 'charge_review_changed', 409)
  try {
    const payer = customerPayer(row.prepared_by, customer), { stripe } = await stripeForAccount(env, row.account_ref).catch(providerUnavailable)
    const card = await savedCard(stripe, row.stripe_customer_ref).catch(providerUnavailable)
    insist(card.paymentMethodRef === method, 'native_collection_card_changed', 409)
    insist((await chosenCardState(env, row.account_ref, card)).state === 'chosen', 'payment_method_unusable', 409)
    const current = await recoverySource(env, payer, row, card), selected = await providerBasis(env, row, current)
    const recovery = newId(), at = clockInstant(env), owner = async () => insist(await one(env, `SELECT 1 WHERE ${ownerSql}`, row.prepared_by), 'native_recovery_not_eligible', 409)
    const basis = { ...current.basis, factorReference: by, consent: { ...shown.words, acceptedAt: at, session: session.jti } }, hash = await fingerprint(basis)
    await owner()
    await commit(env, [...recoveryGuards(env, [customerSessionGuard(env, session), guard(env, 'native_recovery_not_eligible', ownerSql, row.prepared_by),
        guard(env, 'payment_link_mode_changed', `EXISTS(SELECT 1 FROM (SELECT ? AS terms_json,? AS account_ref) k WHERE ${linkModeSql('k')})`, JSON.stringify({ livemode: basis.livemode }), row.account_ref),
        guard(env, 'native_recovery_invoice_managed', "NOT EXISTS(SELECT 1 FROM nc_automatic_collections WHERE invoice_id=? AND status NOT IN ('revoked','invalidated')) AND NOT EXISTS(SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=?)", row.invoice_id, row.invoice_id)], row, current), evidenceGuard(env, row.invoice_id, row.evidence, seen),
        stmt(env, `INSERT INTO nc_native_reconfirmations(id,collection_id,invoice_id,customer_id,original_revision,payment_intent_ref,amount_cents,first_failed_at,failure_json,basis_json,basis_hash,hold_basis,policy_json,prepared_by,prepared_at,claimed_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, recovery, row.id, row.invoice_id, customer, row.revision, row.payment_intent_ref, row.amount_cents, row.reconciled_at, canonical(current.failure), canonical(basis), hash, current.hold.basis, canonical(current.selection.policy), row.prepared_by, at, at),
        stmt(env, 'INSERT INTO nc_native_reconfirmation_authority(id,customer_id,session_id,factor_reference) VALUES(?,?,?,?)', recovery, customer, session.jti, by),
        stmt(env, "UPDATE nc_native_collections SET status='claimed',revision=? WHERE id=?", newId(), row.id)],
      { actor: by, action: 'collection.recovery.claim', subject: row.id, detail: { recovery, paymentIntentRef: row.payment_intent_ref, basisHash: hash, attempt: 2, newCard: true, wording: shown.words, owner: row.prepared_by } })
    const sent = await sendClaimedRecovery(env, payer, row, { id: recovery, holdBasis: current.hold.basis, basis, evidence: row.evidence, seen }, selected, owner)
    return { invoice, status: outcome(sent) }
  } catch (error) {
    if (error instanceof NectarError) {
      const status = await alreadyAsked(env, session, id, method)
      if (status) return { invoice, status }
    }
    throw error
  }
}

export function refusedBillValues(values: string[]) {
  insist(values.length <= 20 && values.every(value => /^[\w-]{1,100}\.[a-f0-9]{64}$/.test(value)), 'invalid_pay')
  return [...new Set(values)]
}
/** Each bill by itself, with the one card the customer saw. What could not be asked for is still unpaid, says why, and may be asked again. */
export async function payRefusedBills(env: Bindings, session: CustomerSession, values: string[], method: string, replay?: 'checking' | 'not_charged') {
  const bills = []
  for (const value of values) {
    try { bills.push(await payRefusedBill(env, session, value, method, replay)) } catch (error) {
      if (!(error instanceof NectarError)) throw error
      const id = value.split('.')[0]!
      bills.push({ collection: id, status: 'not_charged' as const, error: error.code })
    }
  }
  return bills
}
