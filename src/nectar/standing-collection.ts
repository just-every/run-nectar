// Automatic charges a buyer authorized at signup. The minute job turns each
// issued invoice of such a subscription into one ordinary automatic collection,
// which the existing engine claims once, retries and reports.
import type { Bindings } from '../auth.server'
import { actorLabel, type Actor } from './actor'
import type { AutomaticQuote } from './automatic-collection-records'
import { BALANCE_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { collectionHold } from './cadence-holds'
import { assertMethodUsable } from './card-lifecycle'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, NectarError, newId, one, parseJson, stmt, type Row } from './core'
import { addDays, localDate } from './dates'
import { heldCreditCents } from './held-credit'
import type { Input } from './input'
import { modeOf, requireLinkMode } from './live-payment-links'
import { collectionAuthority, collectionOwner } from './movein/collection-state'
import { linkTerms } from './payment-links'
import { linkApprovalSql } from './payment-links-approval'
import { savedCollectionMethod } from './payments/default-method'
import { nativeCollectionSource, nativeSourceGuard } from './payments/source'
import { NativeStripeError, stripeForAccount } from './payments/stripe'
import { customerSessionGuard, type CustomerSession } from './portal-session'
import { RETRY_TABLE_VERSION } from './retry-policy'
import { standingAuthorityParams, standingAuthoritySql, standingCardColumns, standingCardSql, standingOpen, standingReplacedAt, standingSignups, type StandingEvidence } from './standing-authority'

/** An invoice that could not be charged for this long is left to a person. Nobody expects the charge any more. */
export const STANDING_DAYS = 14
/** These end the automatic charge of one invoice, on record. Anything else is asked again the next minute. */
const REFUSED = ['standing_charge_too_late', 'standing_charge_other_payer', 'standing_charge_other_account', 'standing_charge_card_changed',
  'payment_method_unusable', 'payment_method_removal_claimed', 'native_customer_binding_required']

const approved = (env: Bindings, link: string) =>
  one(env, `SELECT 1 FROM nc_payment_links l ${linkApprovalSql} WHERE l.id=? AND l.approval_status='approved'`, link)

/** An invoice refused only for its card, before any charge of it, is asked again once the customer has replaced that card. */
const refusedForCard = `a.status='invalidated' AND a.claimed_at IS NULL AND COALESCE(a.error_code,'') IN ('standing_charge_card_changed','payment_method_unusable','payment_method_removal_claimed','automatic_collection_method_changed')`

/** Invoice `i` of signup `n` has no automatic charge on record yet, or may be asked again on the replaced card.
 * A bill whose money went back and that a person opened again is never the minute job's: a person asks for it. */
const notRecorded = `i.currency='USD' AND ${BALANCE_SQL} BETWEEN 50 AND 99999999
    AND NOT EXISTS(SELECT 1 FROM nc_processor_reversals WHERE invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM nc_automatic_collections a WHERE a.invoice_id=i.id AND NOT (${refusedForCard} AND a.prepared_at<COALESCE(${standingReplacedAt},0)))`
/** Asked of any list of invoices `i` that a person charges at once: this one is still the minute job's to charge, or its customer stopped such charges. */
export const standingInvoice = `EXISTS(SELECT 1 FROM ${standingSignups} WHERE n.subscription_id=i.subscription_id AND n.customer_id=i.customer_id AND (NOT (${standingOpen}) OR ${notRecorded}))`

// A share each minute, in no fixed order, so invoices on hold cannot keep the others waiting.
const due = `SELECT i.*,${BALANCE_SQL} AS balance_cents,c.revision AS customer_revision,n.id AS signup,n.link_id,n.consent_hash,n.account_ref AS signup_account,n.customer_ref,${standingCardColumns},
    t.consent_json,l.terms_json,l.created_by AS link_owner,l.approved_by AS link_approver,l.approved_at AS link_approved_at,l.approval_mode AS link_approval_mode
  FROM ${standingSignups} JOIN nc_invoices i ON i.subscription_id=n.subscription_id AND i.customer_id=n.customer_id JOIN nc_customers c ON c.id=i.customer_id
  WHERE ${standingOpen} AND i.status='issued' AND i.issue_date<=? AND c.status='active' AND c.erased_at IS NULL AND ${notRecorded}
    AND NOT EXISTS(SELECT 1 FROM nc_native_collection_claims WHERE invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM nc_prepaid_topup_claims WHERE invoice_id=i.id) AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id,n.id))
  ORDER BY random() LIMIT 40`

/** What the customer last agreed to for this signup, and when. A replaced card brings its own words. */
function accepted(row: Row): { text: string; at: number } {
  const consent = parseJson<Row>(row.consent_json, {}), words = parseJson<Row | null>(row.replaced_words, null)
  return words ? { text: words.text, at: row.replaced_accepted } : { text: consent.charges.text, at: consent.acceptedAt }
}

/** One collection for each invoice, whatever its outcome, so an invoice is never prepared twice for one card. */
async function record(env: Bindings, row: Row, facts: Pick<AutomaticQuote, 'amountCents' | 'bindingId' | 'bindingRevision' | 'method'>, guards: D1PreparedStatement[], errorCode: string | null) {
  const consent = accepted(row), terms = linkTerms(row), id = newId(), at = clockInstant(env)
  const standing: StandingEvidence = { attribution: row.signup, link: row.link_id, consentHash: row.consent_hash }
  const quote: AutomaticQuote = { invoice: row.id, customer: row.customer_id, customerRevision: row.customer_revision, fingerprint: row.source_fingerprint, calculation: row.calculation_json,
    ...facts, currency: 'usd', accountRef: row.signup_account, owner: row.link_owner, issueDate: row.issue_date, businessRevision: (await requireBusiness(env)).revision,
    wording: consent.text, wordingVersion: 'standing-charge-1', attempts: 1, retryPolicy: { version: RETRY_TABLE_VERSION, ...terms.retry!, scope: 'default' },
    ...(modeOf(terms) === 'live' ? { livemode: true as const } : {}), standing }
  const basis = await fingerprint(quote), status = errorCode ? 'invalidated' : 'active'
  await commit(env, [...guards, guard(env, 'standing_charge_changed', `NOT EXISTS(SELECT 1 FROM nc_automatic_collections a WHERE a.invoice_id=? AND NOT (${refusedForCard}))
      AND NOT EXISTS(SELECT 1 FROM nc_native_collection_claims WHERE invoice_id=?)`, row.id, row.id),
    stmt(env, `INSERT INTO nc_automatic_collections(id,invoice_id,customer_id,status,basis_json,basis_hash,prepared_by,prepared_at,accepted_at,approved_by,approved_at,approval_mode,account_ref,stripe_customer_ref,payment_method_ref,amount_cents,method_kind,error_code,revision)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, row.id, row.customer_id, status, canonical(quote), basis, quote.owner, at, consent.at, row.link_approver, row.link_approved_at, row.link_approval_mode,
    quote.accountRef, quote.method.customerRef, quote.method.paymentMethodRef, quote.amountCents, quote.method.kind, errorCode, newId()),
    ...(errorCode ? [] : [stmt(env, 'INSERT INTO nc_automatic_collection_authorizations(id,customer_id,invoice_id,basis_hash,created_by,created_at) VALUES(?,?,?,?,?,?)', id, row.customer_id, row.id, basis, quote.owner, at)])],
  { actor: 'system:standing-charges', action: errorCode ? 'standing.collection.refuse' : 'standing.collection.prepare', subject: id,
    detail: { invoice: row.id, basis, amountCents: quote.amountCents, link: row.link_id, signup: row.signup, consentHash: row.consent_hash, errorCode } })
}

async function prepare(env: Bindings, row: Row, today: string) {
  const terms = linkTerms(row), signed = parseJson<Row>(row.card_json, {})
  try {
    insist(addDays(row.issue_date, STANDING_DAYS) >= today, 'standing_charge_too_late', 409)
    await requireLinkMode(env, terms, row.signup_account)
    if (!await approved(env, row.link_id)) return
    // A dispute or a promise to pay holds this invoice, as it holds any other collection.
    const hold = await collectionHold(env, row.id)
    if (hold.hold || hold.disputedCents) return
    // Money of the customer that the company already holds comes first. A person uses it on the bill, or says why not.
    if (await heldCreditCents(env, row.customer_id, row.currency) > 0) return
    const source = await nativeCollectionSource(env, row.id)
    insist(source.payerId === row.customer_id, 'standing_charge_other_payer', 409)
    insist(!source.accountRef || source.accountRef === row.signup_account, 'standing_charge_other_account', 409)
    const binding = await one(env, 'SELECT * FROM nc_stripe_customer_bindings WHERE customer_id=? AND account_ref=? AND stripe_customer_ref=?', row.customer_id, row.signup_account, row.customer_ref)
    insist(binding, 'native_customer_binding_required', 409)
    const { stripe } = await stripeForAccount(env, row.signup_account)
    const method = await savedCollectionMethod(stripe, row.customer_ref, undefined, modeOf(terms) === 'live').catch(error => {
      insist(!(error instanceof NectarError), 'standing_charge_card_changed', 409)
      throw error
    })
    // The buyer authorized the card they saved at signup, or the one they replaced it with here, not another one.
    insist(method.paymentMethodRef === signed.methodRef, 'standing_charge_card_changed', 409)
    await assertMethodUsable(env, row.signup_account, row.customer_ref, method.paymentMethodRef)
    const standing = { attribution: row.signup, link: row.link_id, consentHash: row.consent_hash }
    await record(env, row, { amountCents: source.collectibleCents, bindingId: binding.id, bindingRevision: binding.revision, method },
      [nativeSourceGuard(env, source), guard(env, 'standing_charge_changed', `${standingAuthoritySql()} AND ${standingCardSql}`, ...standingAuthorityParams(standing, row.customer_id), row.signup, row.customer_id, method.paymentMethodRef)], null)
  } catch (error) {
    if (error instanceof NativeStripeError || error instanceof NectarError && !REFUSED.includes(error.code)) return
    if (!(error instanceof NectarError)) throw error
    await record(env, row, { amountCents: row.balance_cents, bindingId: '', bindingRevision: '',
      method: { customerRef: row.customer_ref, paymentMethodRef: signed.methodRef, kind: 'card', summary: { brand: signed.brand, last4: signed.last4, expMonth: signed.expMonth, expYear: signed.expYear }, mandateRef: null } }, [], error.code)
  }
}

export async function prepareStandingCollections(env: Bindings) {
  if (!await one(env, `SELECT 1 FROM ${standingSignups} WHERE ${standingOpen} LIMIT 1`)) return
  const today = localDate(clockInstant(env), (await requireBusiness(env)).timezone)
  let failure: unknown
  // One broken record must not hold back every other customer's charge; the job still reports it.
  for (const row of await all(env, due, today)) try { await prepare(env, row, today) } catch (error) { failure ??= error }
  if (failure) throw failure
}

const signupOf = (env: Bindings, subscription: string) => one(env, `SELECT t.*,l.terms_json,n.account_ref,${standingCardColumns} FROM ${standingSignups} JOIN nc_customers c ON c.id=n.customer_id
  WHERE n.subscription_id=? AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (n.id,n.customer_id,n.subscription_id))`, subscription)

/** What automatic charges do for this subscription now. Null when its buyer never authorized any. */
export async function standingState(env: Bindings, subscription: string) {
  const row = await signupOf(env, subscription)
  if (!row) return null
  const consent = accepted(row), card = parseJson<Row>(row.card_json, {}), stop = parseJson<Row | null>(row.proof_json, null)
  const paused: 'approval' | 'mode' | null = stop ? null : !await approved(env, row.link_id) ? 'approval' : await requireLinkMode(env, linkTerms(row), row.account_ref).then(() => null, error => {
    if (error instanceof NectarError) return 'mode' as const
    throw error
  })
  return { subscription, customer: row.customer_id as string, status: stop ? 'stopped' as const : paused ? 'paused' as const : 'active' as const, paused, wording: consent.text,
    authorizedAt: consent.at, card: { methodRef: card.methodRef as string, brand: card.brand as string, last4: card.last4 as string }, replacedAt: (row.replaced_at ?? null) as number | null, stoppedAt: (stop?.at ?? null) as number | null, stoppedBy: (stop?.by ?? null) as 'customer' | 'owner' | null, retry: linkTerms(row).retry! }
}
export async function customerStandingStates(env: Bindings, customer: string) {
  const rows = await all(env, `SELECT n.subscription_id FROM ${standingSignups} WHERE n.customer_id=? ORDER BY n.created_at,n.id`, customer)
  return (await Promise.all(rows.map(row => standingState(env, row.subscription_id)))).filter(state => state !== null)
}

/** Final for this signup. It covers later invoices and any retry still scheduled; a charge already sent to Stripe completes. */
async function stop(env: Bindings, subscription: string, by: 'customer' | 'owner', actor: string, guards: D1PreparedStatement[]) {
  const row = await signupOf(env, subscription)
  insist(row, 'standing_charge_not_found', 404)
  if (row.proof_json) return standingState(env, subscription)
  const own = "SELECT id FROM nc_automatic_collections WHERE json_extract(basis_json,'$.standing.attribution')=?", at = clockInstant(env)
  await commit(env, [...guards, guard(env, 'standing_charge_changed', `EXISTS(SELECT 1 FROM nc_payment_link_attempts t WHERE t.id=? AND t.revision=? AND ${standingOpen})`, row.id, row.revision),
    stmt(env, 'UPDATE nc_payment_link_attempts SET proof_json=?,revision=? WHERE id=?', canonical({ proof: 'automatic-charges-stopped', by, at }), newId(), row.id),
    stmt(env, `UPDATE nc_automatic_collections SET status='revoked',revision=lower(hex(randomblob(16))) WHERE id IN (${own}) AND status IN ('active','refused','returned')`, row.id),
    stmt(env, `UPDATE nc_retry_series SET status='blocked',next_at=NULL,revision=lower(hex(randomblob(16))) WHERE status='scheduled' AND collection_id IN (${own})`, row.id)],
  { actor, action: 'standing.collection.withdraw', subject: subscription, detail: { signup: row.id, link: row.link_id, consentHash: row.consent_hash, by } })
  return standingState(env, subscription)
}
export async function withdrawStandingCollection(env: Bindings, actor: Actor, input: Input) {
  await collectionOwner(env, actor)
  input.only(['subscription', 'confirm', 'returnTo'])
  insist(input.flag('confirm'), 'standing_charge_confirmation_required')
  return stop(env, input.text('subscription', { max: 100 }), 'owner', actorLabel(actor), [collectionAuthority(env, actor)])
}
export async function withdrawPortalStanding(env: Bindings, session: CustomerSession, input: Input) {
  input.only(['subscription', 'confirm'])
  insist(input.flag('confirm'), 'standing_charge_confirmation_required')
  const subscription = input.text('subscription', { max: 100 })
  insist((await signupOf(env, subscription))?.customer_id === session.customer, 'standing_charge_not_found', 404)
  return stop(env, subscription, 'customer', `customer:portal:${session.customer}`, [customerSessionGuard(env, session)])
}
/** From the signup's own return page. Its caller has resolved the buyer's cookie to this signup. */
export async function withdrawSignupStanding(env: Bindings, attempt: Row) {
  insist(attempt.status === 'complete' && attempt.subscription_id, 'standing_charge_not_found', 404)
  return stop(env, attempt.subscription_id, 'customer', 'customer:payment-link', [])
}
