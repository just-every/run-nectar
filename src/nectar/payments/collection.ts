import { unusableMethodGuard } from '../card-lifecycle'
import { refusedPaymentWithLifecycle } from './refusal'
// Explicit manual collection only. A durable invoice claim precedes the one
// off-session confirmation. Uncertain outcomes are reconciled by reads only.
import type { Bindings } from '../../auth.server'
import { actorLabel, requireOwner, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { clockInstant } from '../clock'
import { canonical, commit, fingerprint, guard, insist, newId, one, parseJson, savesOutcome, stmt, type Row } from '../core'
import { evidenceGuard, evidenceUnchanged, noteComparisons } from '../charge-review'
import { moneyHeld, moneyHeldGuard } from '../held-credit'
import type { Input } from '../input'
import { collectionAuthority, collectionOwner } from '../movein/collection-state'
import { prepaidFundingForInvoice } from '../prepaid-records'
import { prepaidFundingStatements } from '../prepaid-funding'
import { billingCurrency } from '../currency'
import { replacedBy } from '../standing-authority'
import { settledPaymentStatements } from './recorded'
import { nativeCollectionSource, nativeSourceGuard } from './source'
import { NOT_SENT, notSent, bindingGuard, currentNativeCollection, nativeCollectionRows, nativeCollectionView, paymentIdentity, storedNativeCollection, type NativeCollectionBasis } from './state'
import { CONFIRMING_MS, NativeStripeError, capturedPayment, providerUnavailable, readIntent, savedCard, stripeForAccount, verifyIntent } from './stripe'

export { bindNativeCollectionCustomer } from './customer'

export const prepareNativeCollection = (env: Bindings, actor: Actor, input: Input) => prepareCharge(env, actor, input)
export const confirmNativeCollection = (env: Bindings, actor: Actor, input: Input) => confirmCharge(env, actor, input)

/** `known` is how far a list of charges had read the record of comparisons with Stripe when it began. */
export async function prepareCharge(env: Bindings, actor: Actor, input: Input, known?: number) {
  await collectionOwner(env, actor)
  input.only(['invoice', 'returnTo'])
  if (known === undefined) await noteComparisons(env)
  const source = await nativeCollectionSource(env, input.text('invoice', { max: 100 }))
  insist(!await moneyHeld(env, source.row.id), 'invoice_money_held', 409)
  insist(!await one(env,"SELECT 1 FROM nc_automatic_collections WHERE invoice_id=? AND status NOT IN ('revoked','invalidated')",source.row.id),'automatic_collection_managed',409)
  insist(!await one(env,'SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=?',source.row.id),'prepaid_topup_invoice_managed',409)
  await prepaidFundingForInvoice(env, source.row.id)
  insist(!await one(env, 'SELECT 1 FROM nc_native_collection_claims WHERE invoice_id=?', source.row.id), 'native_collection_already_claimed', 409)
  const selected = await stripeForAccount(env, source.accountRef).catch(providerUnavailable)
  const binding = await one(env, 'SELECT * FROM nc_stripe_customer_bindings WHERE customer_id=? AND account_ref=?', source.payerId, selected.account)
  insist(binding, 'native_customer_binding_required', 409)
  const card = await savedCard(selected.stripe, binding.stripe_customer_ref).catch(providerUnavailable)
  const basis: NativeCollectionBasis = { principal: actor.id, sourceHash: source.sourceHash, sourceFingerprint: source.row.source_fingerprint,
    customerRevision: source.row.customer_revision, bindingId: binding.id, bindingRevision: binding.revision,
    payerCustomerId:source.payerId,payerRevision:source.payerRevision,invoiceId: source.row.id, invoiceNumber: source.row.number, customerId: source.row.customer_id, entityId: source.row.billing_entity_id,
    route: source.route, accountRef: selected.account, customerRef: card.customerRef, paymentMethodRef: card.paymentMethodRef,
    amountCents: source.collectibleCents, currency: billingCurrency(source.row.currency).toLowerCase(), livemode: card.livemode, card: card.card,
    key: await fingerprint(['nectar-native-collection-1', selected.account, source.row.id]) }
  const id = newId(), hash = await fingerprint(basis), at = clockInstant(env)
  await commit(env, [collectionAuthority(env, actor), nativeSourceGuard(env, source), moneyHeldGuard(env, source.row.id), bindingGuard(env, basis),unusableMethodGuard(env,basis.accountRef,basis.customerRef,basis.paymentMethodRef),
    guard(env,'prepaid_topup_invoice_managed','NOT EXISTS(SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=?)',source.row.id),
    guard(env, 'native_collection_already_claimed', 'NOT EXISTS(SELECT 1 FROM nc_native_collection_claims WHERE invoice_id=?)', source.row.id),
    stmt(env, `INSERT INTO nc_native_collections(id,invoice_id,customer_id,account_ref,stripe_customer_ref,payment_method_ref,status,basis_json,basis_hash,amount_cents,currency,prepared_by,prepared_at,revision)
      VALUES(?,?,?,?,?,?,'pending',?,?,?,?,?,?,?)`, id, source.row.id, source.row.customer_id, selected.account, card.customerRef, card.paymentMethodRef, canonical(basis), hash, basis.amountCents, basis.currency, actor.id, at, newId()),
  ], { actor: actorLabel(actor), action: 'collection.prepare', subject: id, detail: { invoice: source.row.id, amountCents: basis.amountCents, accountRef: basis.accountRef, basisHash: hash } })
  return nativeCollectionView(await storedNativeCollection(env, id))
}

/** A customer who asked in the portal to pay a refused bill with a new card. The owner who confirmed that bill's charge stays its
 * principal, so the owner can settle a lost answer; the records name the customer. No request becomes this actor by itself. */
export const customerPayer = (owner: string, customer: string): Actor => ({ id: owner, kind: 'member', name: replacedBy(customer), email: replacedBy(customer), role: null, sessionId: null, capabilities: new Set(['receivables']) })
/** What is recorded about a charge stands on the owner's session, or on the claim the customer's own yes made. */
const outcomeAuthority = (env: Bindings, actor: Actor, row: Row) => actor.role !== null || actor.sessionId !== null ? collectionAuthority(env, actor)
  : guard(env, 'authority', `EXISTS(SELECT 1 FROM nc_native_reconfirmations r JOIN nc_native_reconfirmation_authority a ON a.id=r.id
    WHERE r.collection_id=? AND r.claimed_at IS NOT NULL AND r.prepared_by=? AND a.factor_reference=?)`, row.id, actor.id, actor.name)

export async function changeOutcome(env: Bindings, actor: Actor, row: Row, values: Row, action: string) {
  const entries = Object.entries({ ...values, revision: newId(), reconciled_at: clockInstant(env) })
  await commit(env, [outcomeAuthority(env, actor, row),
    guard(env, 'native_collection_state_changed', "EXISTS(SELECT 1 FROM nc_native_collections WHERE id=? AND revision=? AND status IN ('claimed','uncertain'))", row.id, row.revision),
    stmt(env, `UPDATE nc_native_collections SET ${entries.map(([name]) => `${name}=?`).join(',')} WHERE id=?`, ...entries.map(([, value]) => value), row.id),
  ], { actor: actorLabel(actor), action: `collection.${action}`, subject: row.id, detail: { invoice: row.invoice_id, status: values.status ?? row.status, errorCode: values.error_code ?? null } })
  return storedNativeCollection(env, row.id)
}

type CapturedProof = Awaited<ReturnType<typeof capturedPayment>>
async function recordCaptured(env: Bindings, actor: Actor, row: Row, proof: CapturedProof) {
  // Save exact captured evidence before the financial batch. A concurrent
  // balance change remains visible and never becomes permission to charge again.
  const held = await changeOutcome(env, actor, row, { status: 'uncertain', payment_intent_ref: proof.paymentIntentRef,
    charge_ref: proof.chargeRef, proof_json: canonical(proof), error_code: 'native_payment_record_pending' }, 'capture.record')
  const { source, basis } = await currentNativeCollection(env, actor, held, true)
  const financial = await settledPaymentStatements(env, actor, { customerId: held.customer_id, invoiceId: held.invoice_id,
    amountCents: held.amount_cents, balanceCents: source.row.balance_cents, currency: proof.currency, receivedOn: proof.receivedOn, reference: `stripe:${proof.accountRef}:${proof.paymentIntentRef}`,
    evidence: canonical({ accountRef: proof.accountRef, paymentIntentRef: proof.paymentIntentRef, chargeRef: proof.chargeRef,
      amountCents: proof.amountCents, currency: proof.currency, capturedAt: proof.capturedAt, proof: proof.proof }) })
  const funding = await prepaidFundingForInvoice(env, held.invoice_id)
  const fundingStatements = funding ? await prepaidFundingStatements(env, funding.id, { paymentId: financial.paymentId,
    invoiceId: held.invoice_id, amountCents: held.amount_cents, providerRef: proof.paymentIntentRef }) : []
  await commit(env, [outcomeAuthority(env, actor, held), nativeSourceGuard(env, source), bindingGuard(env, basis),
    guard(env,'prepaid_topup_invoice_managed','NOT EXISTS(SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=?)',source.row.id),
    guard(env, 'native_collection_state_changed', "EXISTS(SELECT 1 FROM nc_native_collections WHERE id=? AND revision=? AND status='uncertain') AND EXISTS(SELECT 1 FROM nc_native_collection_claims WHERE invoice_id=? AND request_id=?)", held.id, held.revision, held.invoice_id, held.id),
    ...financial.statements,
    ...fundingStatements,
    stmt(env, "UPDATE nc_native_collections SET status='collected',payment_id=?,allocation_id=?,error_code=NULL,reconciled_at=?,revision=? WHERE id=?", financial.paymentId, financial.allocationId, clockInstant(env), newId(), held.id),
  ], [...financial.audits, { actor: actorLabel(actor), action: 'collection.collected', subject: held.id,
    detail: { invoice: held.invoice_id, payment: financial.paymentId, allocation: financial.allocationId, amountCents: held.amount_cents, accountRef: proof.accountRef, paymentIntentRef: proof.paymentIntentRef, chargeRef: proof.chargeRef } }])
  return nativeCollectionView(await storedNativeCollection(env, held.id))
}

export async function recordIntentOutcome(env: Bindings, actor: Actor, row: Row, stripe: Awaited<ReturnType<typeof stripeForAccount>>['stripe'], intent: Row, identity: ReturnType<typeof paymentIdentity>) {
  const intentRef = verifyIntent(intent, identity)
  const current = await changeOutcome(env, actor, row, { payment_intent_ref: intentRef }, 'intent.record')
  const refusal = await refusedPaymentWithLifecycle(env,stripe, intent, identity)
  if (refusal) return nativeCollectionView(await changeOutcome(env, actor, current, { status: refusal.status, error_code: refusal.errorCode, proof_json: canonical(refusal) }, 'refused'))
  return recordCaptured(env, actor, current, await capturedPayment(stripe, intent, identity, (await requireBusiness(env)).timezone))
}

export async function confirmCharge(env: Bindings, actor: Actor, input: Input, known?: number) {
  await collectionOwner(env, actor)
  input.only(['request', 'basis_hash', 'confirm', 'amount_cents', 'account_ref', 'stripe_customer_ref', 'payment_method_ref', 'evidence', 'returnTo'])
  insist(input.flag('confirm'), 'native_collection_confirmation_required')
  const seen = known ?? await noteComparisons(env), evidence = input.integer('evidence', { max: 999999, optional: true }) ?? 0
  const row = await storedNativeCollection(env, input.text('request', { max: 100 }))
  const again = notSent(row)
  insist(row.status === 'pending' || again, 'native_collection_already_claimed', 409)
  const { source, basis } = await currentNativeCollection(env, actor, row)
  insist(!await moneyHeld(env, source.row.id), 'invoice_money_held', 409)
  // The person confirms the bill as they saw it, with every comparison and separation then on record.
  insist(row.evidence === evidence, 'charge_review_changed', 409)
  insist(!await one(env,"SELECT 1 FROM nc_automatic_collections WHERE invoice_id=? AND status NOT IN ('revoked','invalidated')",row.invoice_id),'automatic_collection_managed',409)
  insist(!await one(env,'SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=?',row.invoice_id),'prepaid_topup_invoice_managed',409)
  await prepaidFundingForInvoice(env, row.invoice_id)
  insist(input.text('basis_hash', { max: 100 }) === row.basis_hash && input.integer('amount_cents', { min: 50, max: 99999999 }) === basis.amountCents
    && input.text('account_ref', { max: 255 }) === basis.accountRef && input.text('stripe_customer_ref', { max: 255 }) === basis.customerRef
    && input.text('payment_method_ref', { max: 255 }) === basis.paymentMethodRef, 'native_collection_confirmation_changed', 409)
  const selected = await stripeForAccount(env, basis.accountRef).catch(providerUnavailable)
  insist(canonical(await savedCard(selected.stripe, basis.customerRef).catch(providerUnavailable)) === canonical({ customerRef: basis.customerRef, paymentMethodRef: basis.paymentMethodRef, livemode: basis.livemode, card: basis.card }), 'native_collection_card_changed', 409)
  const revision = newId(), at = clockInstant(env)
  await commit(env, [collectionAuthority(env, actor), nativeSourceGuard(env, source), moneyHeldGuard(env, source.row.id), evidenceGuard(env, source.row.id, evidence, seen), bindingGuard(env, basis),unusableMethodGuard(env,basis.accountRef,basis.customerRef,basis.paymentMethodRef),
    guard(env,'prepaid_topup_invoice_managed','NOT EXISTS(SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=?)',source.row.id),
    ...(again ? [
    guard(env, 'native_collection_already_claimed', "EXISTS(SELECT 1 FROM nc_native_collections r JOIN nc_native_collection_claims k ON k.request_id=r.id WHERE r.id=? AND r.status='uncertain' AND r.error_code=? AND r.payment_intent_ref IS NULL AND r.revision=? AND r.basis_hash=? AND k.invoice_id=?)", row.id, NOT_SENT, row.revision, row.basis_hash, row.invoice_id),
    // From here an answer may be lost, so the claim no longer says that nothing was sent.
    stmt(env, "UPDATE nc_native_collections SET error_code='native_payment_unconfirmed',revision=? WHERE id=?", revision, row.id),
    ] : [
    guard(env, 'native_collection_already_claimed', "EXISTS(SELECT 1 FROM nc_native_collections WHERE id=? AND status='pending' AND revision=? AND basis_hash=?) AND NOT EXISTS(SELECT 1 FROM nc_native_collection_claims WHERE invoice_id=?)", row.id, row.revision, row.basis_hash, row.invoice_id),
    stmt(env, 'INSERT INTO nc_native_collection_claims(invoice_id,request_id,customer_id,account_ref,intent_key,claimed_by,claimed_at) VALUES(?,?,?,?,?,?,?)', row.invoice_id, row.id, row.customer_id, basis.accountRef, basis.key, actor.id, at),
    stmt(env, "UPDATE nc_native_collections SET status='claimed',claimed_by=?,claimed_at=?,revision=? WHERE id=?", actor.id, at, revision, row.id),
    ]),
  ], { actor: actorLabel(actor), action: 'collection.claim', subject: row.id, detail: { invoice: row.invoice_id, basisHash: row.basis_hash, amountCents: row.amount_cents, accountRef: basis.accountRef, evidence, onePaymentAttempt: true } })
  let current: Row = again ? await storedNativeCollection(env, row.id) : { ...row, status: 'claimed', revision }
  const unsent = async () => nativeCollectionView(await changeOutcome(env, actor, current, { status: 'uncertain', error_code: NOT_SENT }, 'not_sent'))
  try {
    await collectionOwner(env, actor)
    await currentNativeCollection(env, actor, current)
    await prepaidFundingForInvoice(env, row.invoice_id)
    insist(canonical(await savedCard(selected.stripe, basis.customerRef)) === canonical({ customerRef: basis.customerRef,
      paymentMethodRef: basis.paymentMethodRef, livemode: basis.livemode, card: basis.card }), 'native_collection_card_changed', 409)
    // A receipt or a payment in Stripe can turn up during that last read. Nothing was sent, so the person looks again.
    insist(!await moneyHeld(env, row.invoice_id) && await evidenceUnchanged(env, row.invoice_id, evidence, seen), 'charge_review_changed', 409)
  } catch { return unsent() }
  let received = false
  try {
    const identity = paymentIdentity(current, basis)
    const intent = await selected.stripe('/payment_intents', new URLSearchParams({ amount: String(basis.amountCents), currency: basis.currency, customer: basis.customerRef,
      payment_method: basis.paymentMethodRef, 'payment_method_types[0]': 'card', confirm: 'true', off_session: 'true', error_on_requires_action: 'true',
      'metadata[nectar_native_collection_key]': basis.key, 'metadata[nectar_native_collection_request]': row.id,
      'metadata[nectar_native_invoice]': row.invoice_id }), `nectar-native-${basis.key}`)
    received = true
    const observed = intent.status === 'succeeded' ? intent : await readIntent(selected.stripe, identity, verifyIntent(intent, identity), at, clockInstant(env))
    return await recordIntentOutcome(env, actor, current, selected.stripe, observed, identity)
  } catch (error) {
    // Only the payment request itself, turned away, proves that nothing was sent.
    if (!received && error instanceof NativeStripeError && error.turnedAway) return unsent()
    // A provider error can identify the same intent for a definitive read.
    // Unknown results retain the original durable claim and never create again.
    current = await storedNativeCollection(env, row.id)
    if (['collected','declined','customer_action_required'].includes(current.status)) return nativeCollectionView(current)
    if (error instanceof NativeStripeError && error.intentRef) {
      try {
        const identity = paymentIdentity(current, basis)
        const observed = await readIntent(selected.stripe, identity, error.intentRef, at, clockInstant(env))
        return await recordIntentOutcome(env, actor, current, selected.stripe, observed, identity)
      } catch { current = await storedNativeCollection(env, row.id) }
    }
    // When this cannot be saved either, the claim stands: the card may have been charged, and only a look at Stripe settles it.
    await savesOutcome(changeOutcome(env, actor, current, { status: 'uncertain', error_code: current.charge_ref ? 'native_payment_record_pending' : 'native_payment_unconfirmed' }, 'uncertain'))
    return nativeCollectionView(await storedNativeCollection(env, row.id))
  }
}

export async function reconcileNativeCollection(env: Bindings, actor: Actor, input: Input) {
  await collectionOwner(env, actor)
  input.only(['request', 'returnTo'])
  let row = await storedNativeCollection(env, input.text('request', { max: 100 }))
  // Nothing was sent, so there is nothing to look for, and the bill must stay chargeable.
  if (['collected', 'declined', 'customer_action_required'].includes(row.status) || notSent(row)) return nativeCollectionView(row)
  insist(['claimed', 'uncertain'].includes(row.status), 'native_collection_not_reconcilable', 409)
  const { basis } = await currentNativeCollection(env, actor, row, true)
  const recoveryInFlight = !!row.reconfirmation?.claimed_at && clockInstant(env) < row.reconfirmation.claimed_at + CONFIRMING_MS
  try {
    const selected = await stripeForAccount(env, basis.accountRef)
    // After a recovery on another card Stripe names either the new card or, when the request never arrived, the refused one.
    const first = parseJson<NativeCollectionBasis>(row.basis_json, basis), read = async (of: NativeCollectionBasis) => { const identity = paymentIdentity(row, of); return { identity, intent: await readIntent(selected.stripe, identity, row.payment_intent_ref, row.claimed_at, clockInstant(env)) } }
    const { identity, intent } = first.paymentMethodRef === basis.paymentMethodRef ? await read(basis) : await read(basis).catch(() => read(first))
    // A recovery POST may still be in flight while Stripe exposes its prior
    // refusal. Keep that claim open so the eventual capture can be allocated.
    if (recoveryInFlight && intent.status !== 'succeeded')
      return nativeCollectionView(await storedNativeCollection(env, row.id))
    return await recordIntentOutcome(env, actor, row, selected.stripe, intent, identity)
  } catch {
    row = await storedNativeCollection(env, row.id)
    if (recoveryInFlight) return nativeCollectionView(row)
    if (['collected', 'declined', 'customer_action_required'].includes(row.status)) return nativeCollectionView(row)
    return nativeCollectionView(await changeOutcome(env, actor, row, { status: 'uncertain', error_code: row.charge_ref ? 'native_payment_record_pending' : 'native_payment_unconfirmed' }, 'uncertain'))
  }
}

export async function readNativeCollections(env: Bindings, actor: Actor, customer?: string) {
  requireOwner(actor)
  insist(customer === undefined || /^[\w-]{1,100}$/.test(customer), 'invalid_customer')
  return (await nativeCollectionRows(env, customer)).map(nativeCollectionView)
}
