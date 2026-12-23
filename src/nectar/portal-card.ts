// A customer replaces the saved card on their own, in the portal: they agree to
// the words here, enter the card on Stripe's page, come back and confirm. The
// new card then takes the place of the saved one, also for the automatic
// charges they authorized at signup. No member prepares this, nothing is
// charged here, and the choice is the customer's alone.
import type { Bindings } from '../auth.server'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, newId, one, parseJson, stmt, type Row } from './core'
import { consumeSetupReturn, createSetupReturn, setupReturnGuard, type SetupReturn } from './hosted-setup-return'
import type { Input } from './input'
import { currentLinkMode, modeOf, providerKey, type LinkMode } from './live-payment-links'
import { customerText } from './locale'
import { linkTerms } from './payment-links'
import { createHostedSetup, expiredHostedSetup, readHostedSetup, setHostedDefault } from './payments/hosted-setup'
import { providerReference, providerUnavailable, stripeForAccount, type StripeClient } from './payments/stripe'
import { customerSessionGuard, type CustomerSession } from './portal-session'
import { standingNewCardStatements } from './retry-method-recovery'
import { replacedBy, standingOpen, standingSignups } from './standing-authority'
import { standingWording } from './standing-terms'

const UNFINISHED = "status NOT IN ('complete','failed')"
const bindings = `SELECT b.*,c.revision AS customer_revision FROM nc_stripe_customer_bindings b JOIN nc_customers c ON c.id=b.customer_id
  WHERE b.customer_id=? AND c.status='active' AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (b.id,c.id))`

/** Real cards need the owner's switch for this account, as payment links do. Null while a card cannot be saved here. */
async function modeFor(env: Bindings, account: string): Promise<LinkMode | null> {
  if (providerKey(env) === 'missing') return null
  const { mode, on } = await currentLinkMode(env)
  return mode === 'test' || on?.account_ref === account ? mode : null
}

interface Wording { version: string; merchant: string; language: string; binding: string; save: string; default?: string; charges?: { signup: string; subscription: string; text: string; maxAttempts: number; windowDays: number }[] }
/** What the customer agrees to. With automatic charges it repeats, for the new card, what they authorized at signup. */
async function replacementConsent(env: Bindings, session: CustomerSession, binding: Row, mode: LinkMode) {
  const L = customerText(session.language, session.currency)
  const signups = (await all(env, `SELECT n.id,n.subscription_id,l.terms_json FROM ${standingSignups}
    WHERE n.customer_id=? AND n.account_ref=? AND n.customer_ref=? AND ${standingOpen} ORDER BY n.created_at,n.id`, binding.customer_id, binding.account_ref, binding.stripe_customer_ref))
    .filter(row => modeOf(linkTerms(row)) === mode)
  const charges = signups.map(row => {
    const { text, ...limits } = standingWording(linkTerms(row), L)
    return { signup: row.id as string, subscription: row.subscription_id as string, text: `${text} ${L.t('card.unpaid')}`, ...limits }
  })
  const wording: Wording = { version: 'nectar-card-replacement-1', merchant: (await requireBusiness(env)).legal_name, language: L.tag, binding: binding.id, save: L.t('card.consent'),
    ...(charges.length ? { charges } : { default: L.t('checkout.default') }) }
  return { wording, hash: await fingerprint(wording) }
}

/** From Nectar's own records; nothing here calls Stripe. */
export async function customerCards(env: Bindings, session: CustomerSession) {
  const offers = []
  for (const binding of await all(env, `${bindings} ORDER BY b.created_at,b.id`, session.customer)) {
    const mode = await modeFor(env, binding.account_ref)
    if (!mode) continue
    const card = await one(env, `SELECT json_extract(method_json,'$.brand') AS brand,json_extract(method_json,'$.last4') AS last4 FROM (
      SELECT method_json,created_at AS at FROM nc_payment_link_attributions WHERE customer_id=?1 AND account_ref=?2 AND customer_ref=?3 AND default_choice=1
      UNION ALL SELECT method_json,completed_at FROM nc_hosted_setups WHERE customer_id=?1 AND account_ref=?2 AND customer_ref=?3 AND default_choice=1 AND status='complete' AND method='card') ORDER BY at DESC LIMIT 1`,
    session.customer, binding.account_ref, binding.stripe_customer_ref)
    const latest = await one(env, `SELECT id,status,session_ref,json_type(consent_json,'$.charges') IS NOT NULL AS automatic FROM nc_hosted_setups WHERE customer_id=? AND binding_id=? AND created_by=? ORDER BY accepted_at DESC,rowid DESC LIMIT 1`, session.customer, binding.id, replacedBy(session.customer))
    // Without Stripe's session nobody can have entered a card, so there is nothing to use yet.
    offers.push({ binding: binding.id as string, mode, card, latest, pending: latest?.session_ref && ['open', 'updating'].includes(latest.status) ? latest.id as string : null, ...await replacementConsent(env, session, binding, mode) })
  }
  return offers
}

async function stripeCustomer(stripe: StripeClient, row: { customer_ref: string; livemode: number }) {
  const customer = await stripe(`/customers/${encodeURIComponent(row.customer_ref)}`).catch(providerUnavailable)
  insist(customer.object === 'customer' && customer.id === row.customer_ref && !customer.deleted && customer.livemode === (row.livemode === 1), 'hosted_setup_evidence_mismatch', 409)
  const saved = customer.invoice_settings?.default_payment_method
  return saved ? providerReference(saved) : null
}
const sourceGuard = (env: Bindings, binding: Row) => guard(env, 'hosted_setup_source_changed', `EXISTS(${bindings} AND b.id=? AND b.revision=?)
  AND NOT EXISTS(SELECT 1 FROM nc_portal_method_action_history WHERE account_ref=? AND customer_ref=? AND status='uncertain')`, binding.customer_id, binding.id, binding.revision, binding.account_ref, binding.stripe_customer_ref)
const failed = (env: Bindings, id: string) => [stmt(env, "UPDATE nc_hosted_setups SET status='failed' WHERE id=?", id), stmt(env, "UPDATE nc_hosted_setup_history SET status='failed' WHERE id=?", id)]

export async function startCardReplacement(env: Bindings, session: CustomerSession, input: Input, onCookie: (cookie: string) => void): Promise<{ id: string; status: string; url?: string }> {
  input.only(['binding', 'consent_hash', 'confirm', 'automatic_charges'])
  insist(input.flag('confirm'), 'hosted_setup_confirmation_required')
  const customer = session.customer, binding = await one(env, `${bindings} AND b.id=?`, customer, input.text('binding', { max: 100 }))
  insist(binding, 'native_customer_binding_required', 404)
  const mode = await modeFor(env, binding.account_ref)
  insist(mode, 'payment_link_test_mode_required', 409)
  const consent = await replacementConsent(env, session, binding, mode), livemode = Number(mode === 'live')
  insist(input.text('consent_hash', { max: 100 }) === consent.hash, 'hosted_setup_consent_changed', 409)
  insist(!consent.wording.charges || input.flag('automatic_charges'), 'payment_link_charges_authorization_required')
  const { stripe } = await stripeForAccount(env, binding.account_ref).catch(providerUnavailable)
  const facts = { customer_ref: binding.stripe_customer_ref as string, livemode }, previous = await stripeCustomer(stripe, facts)
  const older = await one(env, `SELECT * FROM nc_hosted_setups WHERE binding_id=? AND ${UNFINISHED}`, binding.id)
  if (older) {
    // A card already entered is used, not asked for again. One a member prepared and is under way is theirs to finish.
    const own = older.created_by === replacedBy(customer)
    insist(own || older.status === 'prepared', 'hosted_setup_in_progress', 409)
    if (own && older.session_ref && (older.status === 'updating' || (await stripe(`/checkout/sessions/${encodeURIComponent(older.session_ref)}`).catch(providerUnavailable)).status === 'complete')) return { id: older.id, status: older.status }
  }
  const id = newId(), at = clockInstant(env), by = replacedBy(customer), words = canonical(consent.wording)
  await commit(env, [customerSessionGuard(env, session), sourceGuard(env, binding),
    ...(older ? [guard(env, 'hosted_setup_source_changed', 'EXISTS(SELECT 1 FROM nc_hosted_setups WHERE id=? AND status=?)', older.id, older.status), ...failed(env, older.id)] : []),
    stmt(env, `INSERT INTO nc_hosted_setups(id,customer_id,binding_id,binding_revision,method,status,livemode,created_by,created_at,customer_revision,account_ref,customer_ref,consent_json,consent_hash,accepted_at,default_choice,previous_default_ref)
      VALUES(?,?,?,?,'card','creating',?,?,?,?,?,?,?,?,?,1,?)`, id, customer, binding.id, binding.revision, livemode, by, at, binding.customer_revision, binding.account_ref, binding.stripe_customer_ref, words, consent.hash, at, previous),
    stmt(env, `INSERT INTO nc_hosted_setup_history(id,customer_id,method,status,consent_json,consent_hash,accepted_at,default_choice,previous_default_ref,account_ref,customer_ref) VALUES(?,?,'card','creating',?,?,?,1,?,?,?)`,
      id, customer, words, consent.hash, at, previous, binding.account_ref, binding.stripe_customer_ref)],
  { actor: by, action: 'card.replace.start', subject: id, detail: { customer, account: binding.account_ref, mode, wording: consent.wording, wordingHash: consent.hash, previous } })
  onCookie((await createSetupReturn(env, session, id, binding.account_ref, livemode === 1)).cookie)
  const created = await createHostedSetup(stripe, { id, customerRef: binding.stripe_customer_ref, method: 'card', livemode: livemode === 1, language: session.language, currency: 'USD', returnUrl: `${session.origin}/portal/payment-methods` }).catch(providerUnavailable)
  await commit(env, [guard(env, 'hosted_setup_source_changed', "EXISTS(SELECT 1 FROM nc_hosted_setups WHERE id=? AND status='creating')", id),
    stmt(env, "UPDATE nc_hosted_setups SET status='open',session_ref=? WHERE id=?", created.sessionRef, id), stmt(env, "UPDATE nc_hosted_setup_history SET status='open',session_ref=? WHERE id=?", created.sessionRef, id)],
  { actor: by, action: 'card.replace.open', subject: id, detail: { sessionRef: created.sessionRef, account: binding.account_ref } })
  return { id, status: 'open', url: created.url }
}

/** Safe to press again: the new card is made the default once, however often Stripe's answer is lost. */
export async function finishCardReplacement(env: Bindings, session: CustomerSession, input: Input, returned: SetupReturn | null) {
  input.only(['setup'])
  const customer = session.customer, by = replacedBy(customer), id = input.text('setup', { max: 100 })
  insist(!returned || returned.setup === id, 'hosted_setup_return_required', 401)
  const row = await one(env, `SELECT s.*,b.revision AS current_revision FROM nc_hosted_setups s JOIN nc_stripe_customer_bindings b ON b.id=s.binding_id AND b.account_ref=s.account_ref AND b.stripe_customer_ref=s.customer_ref
    WHERE s.id=? AND s.customer_id=? AND s.created_by=? AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (s.id,s.customer_id,b.id))`, id, customer, by)
  insist(row, 'hosted_setup_not_found', 404)
  if (['complete', 'failed'].includes(row.status)) return { id, status: row.status as string }
  insist(row.session_ref, 'hosted_setup_unavailable', 409)
  insist(await modeFor(env, row.account_ref) === (row.livemode === 1 ? 'live' : 'test'), 'payment_link_mode_changed', 409)
  const { stripe } = await stripeForAccount(env, row.account_ref).catch(providerUnavailable), identity = { id, customerRef: row.customer_ref, method: 'card' as const, livemode: row.livemode === 1, sessionRef: row.session_ref }
  const fences = () => [returned ? setupReturnGuard(env, returned.hash, id, session) : customerSessionGuard(env, session), sourceGuard(env, { id: row.binding_id, revision: row.current_revision, customer_id: customer, account_ref: row.account_ref, stripe_customer_ref: row.customer_ref })]
  if (row.status === 'open' && await expiredHostedSetup(stripe, identity).catch(providerUnavailable)) {
    await commit(env, [...fences(), guard(env, 'hosted_setup_source_changed', "EXISTS(SELECT 1 FROM nc_hosted_setups WHERE id=? AND status='open')", id), ...failed(env, id)],
      { actor: by, action: 'card.replace.expired', subject: id, detail: { customer, account: row.account_ref, sessionRef: row.session_ref } })
    return { id, status: 'failed' }
  }
  const method = await readHostedSetup(stripe, identity).catch(providerUnavailable), saved = JSON.stringify(method), current = await stripeCustomer(stripe, row as { customer_ref: string; livemode: number })
  // The card in use changed elsewhere since the customer agreed, so they are asked again.
  insist([row.previous_default_ref, method.methodRef].includes(current), 'hosted_setup_default_changed', 409)
  if (row.status === 'open') await commit(env, [...fences(), guard(env, 'hosted_setup_source_changed', "EXISTS(SELECT 1 FROM nc_hosted_setups WHERE id=? AND status='open')", id),
    stmt(env, "UPDATE nc_hosted_setups SET status='updating',method_json=? WHERE id=?", saved, id), stmt(env, "UPDATE nc_hosted_setup_history SET status='updating',method_json=? WHERE id=?", saved, id)],
  { actor: by, action: 'card.replace.default', subject: id, detail: { customer, account: row.account_ref, previous: row.previous_default_ref, selected: method.methodRef } })
  if (current !== method.methodRef) await setHostedDefault(stripe, row.customer_ref, method.methodRef, id, row.livemode === 1).catch(providerUnavailable)
  const at = clockInstant(env), charges: { signup: string; text: string }[] = parseJson<Row>(row.consent_json, {}).charges ?? []
  const card = { customerRef: row.customer_ref as string, paymentMethodRef: method.methodRef, kind: 'card' as const, summary: { brand: method.brand!, last4: method.last4, expMonth: method.expMonth!, expYear: method.expYear! }, mandateRef: null }
  const retried = (await Promise.all(charges.map(words => standingNewCardStatements(env, customer, words.signup, card, words.text, row.accepted_at, session)))).flat()
  await commit(env, [...fences(), guard(env, 'hosted_setup_source_changed', "EXISTS(SELECT 1 FROM nc_hosted_setups WHERE id=? AND status='updating')", id), ...(returned ? [consumeSetupReturn(env, returned.hash)] : []),
    stmt(env, "UPDATE nc_hosted_setups SET status='complete',completed_at=? WHERE id=?", at, id), stmt(env, "UPDATE nc_hosted_setup_history SET status='complete',completed_at=? WHERE id=?", at, id), ...retried],
  { actor: by, action: 'card.replace.complete', subject: id, detail: { customer, account: row.account_ref, previous: row.previous_default_ref, selected: method.methodRef, signups: charges.map(words => words.signup) } })
  return { id, status: 'complete' }
}
