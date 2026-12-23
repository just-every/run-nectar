// A bill whose charge the bank refused, paid by the customer with the card they
// have since put in its place. It is the one recovery every refused bill has
// (payments/reconfirmation.ts): the same claim, the same PaymentIntent and the
// same limits. The owner confirmed the charge of this bill; the customer's own
// yes, in the words shown, stands where the owner's second yes would.
import type { Bindings } from '../auth.server'
import { requireBusiness } from './business'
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

export type CustomerBillState = 'payable' | 'paid' | 'refused' | 'checking'
/** `value` names the bill and the words shown beside it, so a changed amount is never paid by an old page.
 * `now`: the card in use is another one than the refused card, so it can pay this bill. */
export interface CustomerBill { invoice: string; state: CustomerBillState; now: boolean; text: string; value: string }

const outcome = (status: string): CustomerBillState => status === 'collected' ? 'paid' : ['declined', 'customer_action_required'].includes(status) ? 'refused' : 'checking'
/** The owner who confirmed the refused charge must still be the owner. */
const ownerSql = `EXISTS(SELECT 1 FROM nc_members m JOIN oa_operators o ON lower(o.email)=m.email WHERE m.id=? AND m.role='owner' AND m.status='active' AND o.role='owner' AND o.status='active')`
const byCustomer = 'SELECT 1 FROM nc_native_reconfirmations r JOIN nc_native_reconfirmation_authority a ON a.id=r.id WHERE r.collection_id=? AND r.claimed_at IS NOT NULL AND a.factor_reference=?'

async function billWords(env: Bindings, session: CustomerSession, row: Row) {
  const L = customerText(session.language, session.currency), number = (await one(env, 'SELECT number FROM nc_invoices WHERE id=?', row.invoice_id))!.number as string
  const words = { version: 'nectar-refused-bill-1', merchant: (await requireBusiness(env)).legal_name, language: L.tag, collection: row.id as string, invoice: number, amountCents: row.amount_cents as number,
    currency: row.currency as string, text: L.t('card.pay', { invoice: number, amount: L.money(row.amount_cents, String(row.currency).toUpperCase()) }) }
  return { words, value: `${row.id}.${await fingerprint(words)}` }
}

/** From Nectar's own records: the refused bills another card could still pay, and the ones this customer paid that way. */
export async function customerBills(env: Bindings, session: CustomerSession, binding: Row, livemode: boolean, inUse: string | null): Promise<CustomerBill[]> {
  const bills: CustomerBill[] = [], by = replacedBy(session.customer)
  for (const { id } of await all(env, `SELECT n.id FROM nc_native_collections n WHERE n.customer_id=? AND n.account_ref=? AND n.stripe_customer_ref=? AND json_extract(n.basis_json,'$.livemode')=? AND n.reconciled_at>=?
    AND (n.status='declined' OR EXISTS(SELECT 1 FROM nc_native_reconfirmations r JOIN nc_native_reconfirmation_authority a ON a.id=r.id WHERE r.collection_id=n.id AND a.factor_reference=?)) ORDER BY n.prepared_at,n.id LIMIT 20`,
  session.customer, binding.account_ref, binding.stripe_customer_ref, Number(livemode), clockInstant(env) - 14 * DAY, by)) {
    const row = await storedNativeCollection(env, id), { words, value } = await billWords(env, session, row), bill = { invoice: words.invoice, text: words.text, value, now: !!inUse && inUse !== row.payment_method_ref }
    if (await one(env, byCustomer, id, by)) { bills.push({ ...bill, state: outcome(row.status) }); continue }
    try {
      const card: DefaultCard = { customerRef: binding.stripe_customer_ref, livemode, paymentMethodRef: 'another-card', card: { brand: '', last4: '', expMonth: 0, expYear: 0 } }
      await recoverySource(env, customerPayer(row.prepared_by, session.customer), row, card)
      if (await one(env, `SELECT 1 WHERE ${ownerSql}`, row.prepared_by)) bills.push({ ...bill, state: 'payable' })
    } catch (error) { if (!(error instanceof NectarError)) throw error }
  }
  return bills
}

/** One charge, whatever is sent twice: a bill this customer already claimed only tells how it stands. */
async function payRefusedBill(env: Bindings, session: CustomerSession, value: string, method: string): Promise<{ invoice: string; status: CustomerBillState }> {
  const customer = session.customer, by = replacedBy(customer), id = value.split('.')[0]!
  insist(await one(env, 'SELECT 1 FROM nc_native_collections WHERE id=? AND customer_id=?', id, customer), 'native_collection_not_found', 404)
  const row = await storedNativeCollection(env, id), shown = await billWords(env, session, row)
  const settled = async () => await one(env, byCustomer, id, by) ? { invoice: shown.words.invoice, status: outcome((await storedNativeCollection(env, id)).status) } : null
  const before = await settled()
  if (before) return before
  insist(shown.value === value, 'native_recovery_basis_changed', 409)
  const payer = customerPayer(row.prepared_by, customer), { stripe } = await stripeForAccount(env, row.account_ref).catch(providerUnavailable)
  const card = await savedCard(stripe, row.stripe_customer_ref).catch(providerUnavailable)
  insist(card.paymentMethodRef === method, 'native_collection_card_changed', 409)
  insist((await chosenCardState(env, row.account_ref, card)).state === 'chosen', 'payment_method_unusable', 409)
  const current = await recoverySource(env, payer, row, card), selected = await providerBasis(env, row, current)
  const recovery = newId(), at = clockInstant(env), owner = async () => insist(await one(env, `SELECT 1 WHERE ${ownerSql}`, row.prepared_by), 'native_recovery_not_eligible', 409)
  const basis = { ...current.basis, factorReference: by, consent: { ...shown.words, acceptedAt: at, session: session.jti } }, hash = await fingerprint(basis)
  await owner()
  try {
    await commit(env, [...recoveryGuards(env, [customerSessionGuard(env, session), guard(env, 'native_recovery_not_eligible', ownerSql, row.prepared_by),
      guard(env, 'payment_link_mode_changed', `EXISTS(SELECT 1 FROM (SELECT ? AS terms_json,? AS account_ref) k WHERE ${linkModeSql('k')})`, JSON.stringify({ livemode: basis.livemode }), row.account_ref),
      guard(env, 'native_recovery_invoice_managed', "NOT EXISTS(SELECT 1 FROM nc_automatic_collections WHERE invoice_id=? AND status NOT IN ('revoked','invalidated')) AND NOT EXISTS(SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=?)", row.invoice_id, row.invoice_id)], row, current),
      stmt(env, `INSERT INTO nc_native_reconfirmations(id,collection_id,invoice_id,customer_id,original_revision,payment_intent_ref,amount_cents,first_failed_at,failure_json,basis_json,basis_hash,hold_basis,policy_json,prepared_by,prepared_at,claimed_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, recovery, row.id, row.invoice_id, customer, row.revision, row.payment_intent_ref, row.amount_cents, row.reconciled_at, canonical(current.failure), canonical(basis), hash, current.hold.basis, canonical(current.selection.policy), row.prepared_by, at, at),
      stmt(env, 'INSERT INTO nc_native_reconfirmation_authority(id,customer_id,session_id,factor_reference) VALUES(?,?,?,?)', recovery, customer, session.jti, by),
      stmt(env, "UPDATE nc_native_collections SET status='claimed',revision=? WHERE id=?", newId(), row.id)],
    { actor: by, action: 'collection.recovery.claim', subject: row.id, detail: { recovery, paymentIntentRef: row.payment_intent_ref, basisHash: hash, attempt: 2, newCard: true, wording: shown.words, owner: row.prepared_by } })
  } catch (error) {
    // The same page sent twice at one moment: one of the two made the claim.
    const other = error instanceof NectarError ? await settled() : null
    if (other) return other
    throw error
  }
  const sent = await sendClaimedRecovery(env, payer, row, { id: recovery, holdBasis: current.hold.basis, basis }, selected, owner)
  return { invoice: shown.words.invoice, status: outcome(sent.status) }
}

export function refusedBillValues(values: string[]) {
  insist(values.length <= 20 && values.every(value => /^[\w-]{1,100}\.[a-f0-9]{64}$/.test(value)), 'invalid_pay')
  return [...new Set(values)]
}
/** Each bill by itself, with the one card the customer saw. What could not be asked for is still unpaid, says why, and may be asked again. */
export async function payRefusedBills(env: Bindings, session: CustomerSession, values: string[], method: string) {
  const bills = []
  for (const value of values) {
    try { bills.push(await payRefusedBill(env, session, value, method)) } catch (error) {
      if (!(error instanceof NectarError)) throw error
      bills.push({ collection: value.split('.')[0]!, status: 'not_charged' as const, error: error.code })
    }
  }
  return bills
}
