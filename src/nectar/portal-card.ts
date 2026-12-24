// A customer replaces the saved card on their own, in the portal: they agree to
// the words here, enter the card on Stripe's page, come back and confirm. The
// new card then takes the place of the saved one, also for the automatic
// charges they authorized at signup. Who saved a card at signup without allowing
// later charges can allow them here. No member prepares this, and the choice is
// the customer's alone. Only a refused bill the customer ticks is charged.
import type { Bindings } from '../auth.server'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, canonical, commit, fingerprint, guard, insist, NectarError, newId, one, parseJson, stmt, type Row } from './core'
import { endCardLinks } from './card-link'
import { customerBills, payRefusedBills, refusedBillValues } from './customer-recovery'
import { localDate } from './dates'
import { consumeSetupReturn, createSetupReturn, setupReturnGuard, type SetupReturn } from './hosted-setup-return'
import type { Input } from './input'
import { currentLinkMode, modeOf, providerKey, type LinkMode } from './live-payment-links'
import { customerText } from './locale'
import { linkTerms } from './payment-links'
import { createHostedSetup, expiredHostedSetup, readHostedSetup, setHostedDefault, type HostedSetupMethod } from './payments/hosted-setup'
import { providerReference, providerUnavailable, stripeForAccount, type StripeClient } from './payments/stripe'
import { customerSessionGuard, type CustomerSession } from './portal-session'
import { portalUpcomingSubscriptions } from './portal-upcoming'
import { standingNewCardStatements } from './retry-method-recovery'
import { chosenCardState } from './saved-card'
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

interface Wording { version: string; merchant: string; language: string; binding: string; save: string; default?: string; charges?: { signup: string; subscription: string; text: string; maxAttempts: number; windowDays: number }[]; covers?: Covered[] }
interface Covered { subscription: string; automatic: boolean; text: string }
/** With more than one subscription the customer is told, by name, which ones the card is for and how each is charged. */
async function covered(env: Bindings, session: CustomerSession, automatic: string[]): Promise<Covered[] | null> {
  const L = customerText(session.language, session.currency), today = localDate(clockInstant(env), (await requireBusiness(env)).timezone)
  const rows = (await portalUpcomingSubscriptions(env, session)).filter(row => !row.end_date || row.end_date > today)
  return rows.length < 2 ? null : rows.map(row => ({ subscription: row.id, automatic: automatic.includes(row.id),
    text: L.t(automatic.includes(row.id) ? 'card.covers.automatic' : 'card.covers.confirmed', { name: row.label ?? L.t('portal.subscription'), date: L.day(row.start_date) }) }))
}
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
  const covers = await covered(env, session, charges.map(row => row.subscription))
  const wording: Wording = { version: 'nectar-card-replacement-1', merchant: (await requireBusiness(env)).legal_name, language: L.tag, binding: binding.id, save: L.t('card.consent'),
    ...(charges.length ? { charges } : {}), ...(!charges.length || covers?.some(row => !row.automatic) ? { default: L.t('checkout.default') } : {}), ...(covers ? { covers } : {}) }
  return { wording, hash: await fingerprint(wording) }
}

interface SavedMethod { id: string; methodRef: string; brand: string; last4: string; expMonth: number; expYear: number; chosen: number; live: number }
/** The cards this customer saved through Nectar for one Stripe customer, newest first. */
const savedMethods = (env: Bindings, binding: Row) => all<SavedMethod>(env, `SELECT id,chosen,live,json_extract(method_json,'$.methodRef') AS methodRef,json_extract(method_json,'$.brand') AS brand,json_extract(method_json,'$.last4') AS last4,
    json_extract(method_json,'$.expMonth') AS expMonth,json_extract(method_json,'$.expYear') AS expYear FROM (
  SELECT n.id,n.method_json,n.default_choice AS chosen,COALESCE(json_extract(l.terms_json,'$.livemode'),0) AS live,n.created_at AS at FROM nc_payment_link_attributions n JOIN nc_payment_links l ON l.id=n.link_id
    WHERE n.customer_id=?1 AND n.account_ref=?2 AND n.customer_ref=?3 AND (n.default_choice=1 OR n.subscription_id IS NOT NULL)
  UNION ALL SELECT id,method_json,default_choice,livemode,completed_at FROM nc_hosted_setups WHERE customer_id=?1 AND account_ref=?2 AND customer_ref=?3 AND status='complete' AND method='card') ORDER BY at DESC`,
binding.customer_id, binding.account_ref, binding.stripe_customer_ref)
/** The words for a card that is saved already: the same choice the signup offered, for this card only. Null when a card
 * was chosen already, none is saved, or the saved one can no longer be charged. */
async function agreementConsent(env: Bindings, session: CustomerSession, binding: Row, saved: SavedMethod[]) {
  const card = saved.some(row => row.chosen) ? undefined : saved[0]
  if (!card || (await chosenCardState(env, binding.account_ref, { customerRef: binding.stripe_customer_ref, livemode: !!card.live, paymentMethodRef: card.methodRef, card })).state === 'unusable') return null
  const L = customerText(session.language, session.currency), covers = await covered(env, session, [])
  const wording = { version: 'nectar-card-agreement-1', merchant: (await requireBusiness(env)).legal_name, language: L.tag, binding: binding.id as string, card: { saved: card.id, brand: card.brand, last4: card.last4 },
    default: L.t('checkout.default'), ...(covers ? { covers } : {}) }
  return { card, wording, hash: await fingerprint(wording) }
}

/** Where this customer can save a card now, and the card in use there. */
export async function cardPlaces(env: Bindings, customer: string) {
  const places = []
  for (const binding of await all(env, `${bindings} ORDER BY b.created_at,b.id`, customer)) {
    const mode = await modeFor(env, binding.account_ref)
    if (!mode) continue
    const saved = await savedMethods(env, binding)
    // A Stripe customer belongs to one mode. A card saved with test keys stays what it was: never shown or used as a real one.
    if (saved.every(row => !!row.live === (mode === 'live'))) places.push({ binding, mode, saved, card: saved.find(row => row.chosen) ?? null })
  }
  return places
}

/** From Nectar's own records; nothing here calls Stripe. */
export async function customerCards(env: Bindings, session: CustomerSession) {
  const offers = []
  for (const { binding, mode, saved, card } of await cardPlaces(env, session.customer)) {
    const agree = await agreementConsent(env, session, binding, saved)
    const latest = await one(env, `SELECT id,status,session_ref,method_json,json_type(consent_json,'$.charges') IS NOT NULL AS automatic,json_type(consent_json,'$.card') IS NOT NULL AS agreed FROM nc_hosted_setups WHERE customer_id=? AND binding_id=? AND created_by=? ORDER BY accepted_at DESC,rowid DESC LIMIT 1`, session.customer, binding.id, replacedBy(session.customer))
    const selection = latest?.status === 'complete' ? parseJson<Row>(latest.method_json, {}) : {}
    // Without Stripe's session nobody can have entered a card, so there is nothing to use yet.
    offers.push({ binding: binding.id as string, mode, card, agree, bills: await customerBills(env, session, binding, mode === 'live', card?.methodRef ?? null, selection.payChecks, selection.missed), latest, pending: latest?.session_ref && ['open', 'updating'].includes(latest.status) ? latest.id as string : null, ...await replacementConsent(env, session, binding, mode) })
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
/** An unfinished setup makes room for the customer's new choice. One a member prepared and is under way is theirs to finish. */
async function unfinished(env: Bindings, stripe: StripeClient, binding: Row) {
  const row = await one(env, `SELECT * FROM nc_hosted_setups WHERE binding_id=? AND ${UNFINISHED}`, binding.id)
  if (!row) return null
  const own = row.created_by === replacedBy(binding.customer_id)
  insist(own || row.status === 'prepared', 'hosted_setup_in_progress', 409)
  // A card already entered is used, not asked for again.
  const entered = own && !!row.session_ref && (row.status === 'updating' || (await stripe(`/checkout/sessions/${encodeURIComponent(row.session_ref)}`).catch(providerUnavailable)).status === 'complete')
  return { row, own, entered, end: () => [guard(env, 'hosted_setup_source_changed', 'EXISTS(SELECT 1 FROM nc_hosted_setups WHERE id=? AND status=?)', row.id, row.status), ...failed(env, row.id)] }
}
/** The consent and the setup, saved before Stripe is asked for anything. */
function setupStatements(env: Bindings, binding: Row, setup: { id: string; status: string; livemode: number; words: string; hash: string; at: number; previous: string | null; method: string | null }) {
  const { id, status, livemode, words, hash, at, previous, method } = setup, by = replacedBy(binding.customer_id)
  return [stmt(env, `INSERT INTO nc_hosted_setups(id,customer_id,binding_id,binding_revision,method,status,livemode,created_by,created_at,customer_revision,account_ref,customer_ref,consent_json,consent_hash,accepted_at,default_choice,previous_default_ref,method_json)
      VALUES(?,?,?,?,'card',?,?,?,?,?,?,?,?,?,?,1,?,?)`, id, binding.customer_id, binding.id, binding.revision, status, livemode, by, at, binding.customer_revision, binding.account_ref, binding.stripe_customer_ref, words, hash, at, previous, method),
  stmt(env, `INSERT INTO nc_hosted_setup_history(id,customer_id,method,status,consent_json,consent_hash,accepted_at,default_choice,previous_default_ref,account_ref,customer_ref,method_json) VALUES(?,?,'card',?,?,?,?,1,?,?,?,?)`,
    id, binding.customer_id, status, words, hash, at, previous, binding.account_ref, binding.stripe_customer_ref, method)]
}
/** The page an agent's card link opens has done its work once a card is in use. */
const completed = (env: Bindings, customer: string, id: string, at: number, reason = 'hosted_setup_source_changed') => [
  guard(env, reason, "EXISTS(SELECT 1 FROM nc_hosted_setups WHERE id=? AND status='updating')", id),
  stmt(env, "UPDATE nc_hosted_setups SET status='complete',completed_at=? WHERE id=?", at, id), stmt(env, "UPDATE nc_hosted_setup_history SET status='complete',completed_at=? WHERE id=?", at, id), ...endCardLinks(env, customer, at)]
const failed = (env: Bindings, id: string) => [stmt(env, "UPDATE nc_hosted_setups SET status='failed' WHERE id=?", id), stmt(env, "UPDATE nc_hosted_setup_history SET status='failed' WHERE id=?", id)]

export async function startCardReplacement(env: Bindings, session: CustomerSession, input: Input, onCookie: (cookie: string) => void): Promise<{ id: string; status: string; url?: string }> {
  input.only(['binding', 'consent_hash', 'confirm', 'automatic_charges'])
  insist(input.flag('confirm'), 'hosted_setup_confirmation_required')
  const customer = session.customer, binding = await one(env, `${bindings} AND b.id=?`, customer, input.text('binding', { max: 100 }))
  insist(binding, 'native_customer_binding_required', 404)
  const mode = (await cardPlaces(env, customer)).find(place => place.binding.id === binding.id)?.mode
  insist(mode, 'payment_link_test_mode_required', 409)
  const consent = await replacementConsent(env, session, binding, mode), livemode = Number(mode === 'live')
  insist(input.text('consent_hash', { max: 100 }) === consent.hash, 'hosted_setup_consent_changed', 409)
  insist(!consent.wording.charges || input.flag('automatic_charges'), 'payment_link_charges_authorization_required')
  const { stripe } = await stripeForAccount(env, binding.account_ref).catch(providerUnavailable)
  const facts = { customer_ref: binding.stripe_customer_ref as string, livemode }, previous = await stripeCustomer(stripe, facts)
  const older = await unfinished(env, stripe, binding)
  if (older?.entered) return { id: older.row.id, status: older.row.status }
  const id = newId(), at = clockInstant(env), by = replacedBy(customer)
  await commit(env, [customerSessionGuard(env, session), sourceGuard(env, binding), ...(older?.end() ?? []),
    ...setupStatements(env, binding, { id, status: 'creating', livemode, words: canonical(consent.wording), hash: consent.hash, at, previous, method: null })],
  { actor: by, action: 'card.replace.start', subject: id, detail: { customer, account: binding.account_ref, mode, wording: consent.wording, wordingHash: consent.hash, previous } })
  onCookie((await createSetupReturn(env, session, id, binding.account_ref, livemode === 1)).cookie)
  const created = await createHostedSetup(stripe, { id, customerRef: binding.stripe_customer_ref, method: 'card', livemode: livemode === 1, language: session.language, currency: 'USD', returnUrl: `${session.origin}/portal/payment-methods` }).catch(providerUnavailable)
  await commit(env, [guard(env, 'hosted_setup_source_changed', "EXISTS(SELECT 1 FROM nc_hosted_setups WHERE id=? AND status='creating')", id),
    stmt(env, "UPDATE nc_hosted_setups SET status='open',session_ref=? WHERE id=?", created.sessionRef, id), stmt(env, "UPDATE nc_hosted_setup_history SET status='open',session_ref=? WHERE id=?", created.sessionRef, id)],
  { actor: by, action: 'card.replace.open', subject: id, detail: { sessionRef: created.sessionRef, account: binding.account_ref } })
  return { id, status: 'open', url: created.url }
}

/** Only the request that starts and completes the replacement may submit the selected bills.
 * A resumed setup can finish saving the card. It never resumes payment. */
export async function finishCardReplacement(env: Bindings, session: CustomerSession, input: Input, returned: SetupReturn | null) {
  input.only(['setup', 'pay'])
  const values = refusedBillValues(input.list('pay'))
  const result = await finishSetup(env, session, input.text('setup', { max: 100 }), returned, values)
  const { id, status } = result
  if (!values.length || status !== 'complete') return { id, status }
  const bills = await payRefusedBills(env, session, values, result.method, result.replay)
  // A failed check before claim has no processor record. Keep that outcome on the
  // operational setup so a later read can distinguish it from work still underway.
  if (!result.replay && bills.some(b => b.status === 'not_charged')) {
    await commit(env, [customerSessionGuard(env, session), markMissed(env, id)],
      { actor: replacedBy(session.customer), action: 'card.replace.unpaid', subject: id })
  }
  return { id, status, bills }
}
const markMissed = (env: Bindings, id: string) =>
  stmt(env, "UPDATE nc_hosted_setups SET method_json=json_set(method_json,'$.missed',1) WHERE id=? AND status='complete'", id)

/** The same bills later on, once the new card is in use. */
export async function payWithSavedCard(env: Bindings, session: CustomerSession, input: Input) {
  input.only(['binding', 'card', 'pay'])
  const values = refusedBillValues(input.list('pay')), binding = await one(env, `${bindings} AND b.id=?`, session.customer, input.text('binding', { max: 100 }))
  insist(binding, 'native_customer_binding_required', 404)
  insist(values.length, 'pay_required')
  const card = (await savedMethods(env, binding)).find(row => row.chosen)
  insist(card && card.id === input.text('card', { max: 100 }), 'native_collection_card_changed', 409)
  return { bills: await payRefusedBills(env, session, values, card.methodRef) }
}

/** A card saved at signup without the choice of later charges: the customer makes that choice now, in the same words. */
export async function agreeToSavedCard(env: Bindings, session: CustomerSession, input: Input) {
  input.only(['binding', 'consent_hash', 'confirm'])
  insist(input.flag('confirm'), 'hosted_setup_confirmation_required')
  const customer = session.customer, by = replacedBy(customer), binding = await one(env, `${bindings} AND b.id=?`, customer, input.text('binding', { max: 100 }))
  insist(binding, 'native_customer_binding_required', 404)
  const place = (await cardPlaces(env, customer)).find(row => row.binding.id === binding.id)
  insist(place, 'payment_link_test_mode_required', 409)
  const { mode, saved } = place, livemode = Number(mode === 'live')
  const hash = input.text('consent_hash', { max: 100 }), consent = await agreementConsent(env, session, binding, saved)
  if (!consent) {
    // Sent twice: the choice stands already.
    const done = await one(env, "SELECT id FROM nc_hosted_setups WHERE binding_id=? AND created_by=? AND consent_hash=? AND status='complete'", binding.id, by, hash)
    insist(done, 'hosted_setup_consent_changed', 409)
    return { id: done.id as string, status: 'complete' }
  }
  insist(hash === consent.hash, 'hosted_setup_consent_changed', 409)
  const { stripe } = await stripeForAccount(env, binding.account_ref).catch(providerUnavailable), facts = { customer_ref: binding.stripe_customer_ref as string, livemode }
  const method = await stripe(`/payment_methods/${encodeURIComponent(consent.card.methodRef)}`).catch(providerUnavailable)
  insist(method.object === 'payment_method' && method.id === consent.card.methodRef && method.type === 'card' && providerReference(method.customer) === facts.customer_ref && method.livemode === (livemode === 1)
    && method.card?.last4 === consent.card.last4 && method.card.brand === consent.card.brand, 'hosted_setup_evidence_mismatch', 409)
  const kept: HostedSetupMethod = { methodRef: method.id, setupIntentRef: null, kind: 'card', brand: consent.card.brand, last4: consent.card.last4, expMonth: consent.card.expMonth, expYear: consent.card.expYear, bankName: null, accountType: null,
    mandateRef: null, mandateText: null, mandateTextVersion: null, mandateStatus: null, mandateAcceptedAt: null, mandateAcceptanceType: null }
  const current = await stripeCustomer(stripe, facts), older = await unfinished(env, stripe, binding)
  insist(!older?.entered, 'hosted_setup_in_progress', 409)
  // Pressed again after Stripe's answer was lost: the same choice goes on.
  const again = older?.own && older.row.status === 'updating' && older.row.consent_hash === hash && [older.row.previous_default_ref, method.id].includes(current) ? older.row : null
  const id = again?.id as string ?? newId(), previous = again ? again.previous_default_ref : current
  if (!again) await commit(env, [customerSessionGuard(env, session), sourceGuard(env, binding), ...(older?.end() ?? []),
    ...setupStatements(env, binding, { id, status: 'updating', livemode, words: canonical(consent.wording), hash, at: clockInstant(env), previous, method: JSON.stringify(kept) })],
  { actor: by, action: 'card.agree.start', subject: id, detail: { customer, account: binding.account_ref, mode, wording: consent.wording, wordingHash: hash, previous, selected: method.id } })
  if (current !== method.id) await setHostedDefault(stripe, facts.customer_ref, method.id, id, livemode === 1).catch(providerUnavailable)
  await commit(env, [customerSessionGuard(env, session), sourceGuard(env, binding), ...completed(env, customer, id, clockInstant(env))],
    { actor: by, action: 'card.agree.complete', subject: id, detail: { customer, account: binding.account_ref, previous, selected: method.id } })
  return { id, status: 'complete' }
}

async function finishSetup(env: Bindings, session: CustomerSession, id: string, returned: SetupReturn | null, values: string[]): Promise<{ id: string; status: string; method: string; replay?: 'checking' | 'not_charged' }> {
  const payHash = values.length ? await fingerprint(values) : null
  const unclaimed = (setup: Row) => parseJson<Row>(setup.method_json, {}).missed ? 'not_charged' as const : 'checking' as const
  const customer = session.customer, by = replacedBy(customer)
  insist(!returned || returned.setup === id, 'hosted_setup_return_required', 401)
  const read = () => one(env, `SELECT s.*,b.revision AS current_revision FROM nc_hosted_setups s JOIN nc_stripe_customer_bindings b ON b.id=s.binding_id AND b.account_ref=s.account_ref AND b.stripe_customer_ref=s.customer_ref
    WHERE s.id=? AND s.customer_id=? AND s.created_by=? AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (s.id,s.customer_id,b.id))`, id, customer, by)
  const row = await read()
  insist(row, 'hosted_setup_not_found', 404)
  // The open -> updating write fixes the bill choices (including no bills) with the card.
  // An older setup without this evidence cannot authorize a new payment on replay.
  const selectedMethod = (setup: Row) => {
    const saved = parseJson<Row>(setup.method_json, {})
    insist((saved.payHash ?? null) === payHash, 'native_recovery_basis_changed', 409)
    insist(saved.methodRef, 'hosted_setup_evidence_mismatch', 409)
    return saved.methodRef as string
  }
  if (row.status === 'failed') return { id, status: 'failed', method: '' }
  if (row.status === 'complete') return { id, status: 'complete', method: selectedMethod(row), replay: unclaimed(row) }
  const updatingMethod = row.status === 'updating' ? selectedMethod(row) : null
  insist(row.session_ref, 'hosted_setup_unavailable', 409)
  insist(await modeFor(env, row.account_ref) === (row.livemode === 1 ? 'live' : 'test'), 'payment_link_mode_changed', 409)
  const { stripe } = await stripeForAccount(env, row.account_ref).catch(providerUnavailable), identity = { id, customerRef: row.customer_ref, method: 'card' as const, livemode: row.livemode === 1, sessionRef: row.session_ref }
  const fences = () => [returned ? setupReturnGuard(env, returned.hash, id, session) : customerSessionGuard(env, session), sourceGuard(env, { id: row.binding_id, revision: row.current_revision, customer_id: customer, account_ref: row.account_ref, stripe_customer_ref: row.customer_ref })]
  if (row.status === 'open' && await expiredHostedSetup(stripe, identity).catch(providerUnavailable)) {
    await commit(env, [...fences(), guard(env, 'hosted_setup_source_changed', "EXISTS(SELECT 1 FROM nc_hosted_setups WHERE id=? AND status='open')", id), ...failed(env, id)],
      { actor: by, action: 'card.replace.expired', subject: id, detail: { customer, account: row.account_ref, sessionRef: row.session_ref } })
    return { id, status: 'failed', method: '' }
  }
  const method = await readHostedSetup(stripe, identity).catch(providerUnavailable), saved = JSON.stringify({ ...method, payHash }), current = await stripeCustomer(stripe, row as { customer_ref: string; livemode: number })
  // The card in use changed elsewhere since the customer agreed, so they are asked again.
  insist([row.previous_default_ref, method.methodRef].includes(current), 'hosted_setup_default_changed', 409)
  if (row.status === 'updating') insist(updatingMethod === method.methodRef, 'hosted_setup_evidence_mismatch', 409)
  // Only a lost phase transition can be joined. Session, binding and other fences still fail closed.
  const replay = async (error: unknown) => {
    if (!(error instanceof NectarError && error.code === 'precondition_failed' && error.reason === 'card_replacement_advanced')) throw error
    const winner = await read()
    if (!winner || !['updating', 'complete'].includes(winner.status) || winner.current_revision !== row.current_revision
      || winner.binding_id !== row.binding_id || winner.session_ref !== row.session_ref || winner.account_ref !== row.account_ref
      || winner.customer_ref !== row.customer_ref || winner.livemode !== row.livemode || selectedMethod(winner) !== method.methodRef) throw error
    return { id, status: winner.status as string, method: method.methodRef, replay: unclaimed(winner) }
  }
  try {
    if (row.status === 'open') await commit(env, [...fences(), guard(env, 'card_replacement_advanced', "EXISTS(SELECT 1 FROM nc_hosted_setups WHERE id=? AND status='open')", id),
      stmt(env, "UPDATE nc_hosted_setups SET status='updating',method_json=? WHERE id=?", JSON.stringify({ ...method, payHash, payChecks: values.map(v => v.split('.')[1]) }), id), stmt(env, "UPDATE nc_hosted_setup_history SET status='updating',method_json=? WHERE id=?", saved, id)],
    { actor: by, action: 'card.replace.default', subject: id, detail: { customer, account: row.account_ref, previous: row.previous_default_ref, selected: method.methodRef } })
    if (current !== method.methodRef) await setHostedDefault(stripe, row.customer_ref, method.methodRef, id, row.livemode === 1).catch(providerUnavailable)
    const at = clockInstant(env), charges: { signup: string; text: string }[] = parseJson<Row>(row.consent_json, {}).charges ?? []
    const card = { customerRef: row.customer_ref as string, paymentMethodRef: method.methodRef, kind: 'card' as const, summary: { brand: method.brand!, last4: method.last4, expMonth: method.expMonth!, expYear: method.expYear! }, mandateRef: null }
    const retried = (await Promise.all(charges.map(words => standingNewCardStatements(env, customer, words.signup, card, words.text, row.accepted_at, session)))).flat()
    const resumed = row.status === 'updating' && values.length > 0
    await commit(env, [...fences(), ...completed(env, customer, id, at, 'card_replacement_advanced'),
      ...(resumed ? [markMissed(env, id)] : []), ...(returned ? [consumeSetupReturn(env, returned.hash)] : []), ...retried],
    { actor: by, action: 'card.replace.complete', subject: id, detail: { customer, account: row.account_ref, previous: row.previous_default_ref, selected: method.methodRef, signups: charges.map(words => words.signup) } })
    return { id, status: 'complete', method: method.methodRef, replay: resumed ? 'not_charged' : undefined }
  } catch (error) { return replay(error) }
}
