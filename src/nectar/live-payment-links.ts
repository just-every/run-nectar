// The owner's switch for payment links that charge real cards. It names one
// Stripe account and one key; a different key, account or owner leaves it off.
// A link carries its mode in its approved terms, so no switch or key turns a
// test link into a live one.
import type { Bindings } from '../auth.server'
import { actorLabel, requireOwner, type Actor } from './actor'
import { clockInstant } from './clock'
import { commit, fingerprint, guard, insist, newId, one, stmt, type Row } from './core'
import { setupOwner, setupOwnerFence } from './hosted-setup-basis'
import type { Input } from './input'
import { stripeForAccount } from './payments/stripe'

export type LinkMode = 'test' | 'live'
export type ProviderKey = 'missing' | 'test_mode' | 'live_mode' | 'unrecognized'
export const LIVE_LINKS_PATH = '/app/payment-links/live'

export function providerKey(env: Bindings): ProviderKey {
  const key = env.STRIPE_BILLING_SECRET?.trim()
  return !key ? 'missing' : /^(sk|rk)_test_/.test(key) ? 'test_mode' : /^(sk|rk)_live_/.test(key) ? 'live_mode' : 'unrecognized'
}
export const modeOf = (terms: { livemode?: unknown } | null | undefined): LinkMode => terms?.livemode === true ? 'live' : 'test'
const keyRef = (env: Bindings) => fingerprint({ livePaymentLinksKey: env.STRIPE_BILLING_SECRET?.trim() ?? '' })

const byOwner = `FROM nc_live_payment_links v JOIN nc_members lm ON lm.id=v.created_by AND lm.role='owner' AND lm.status='active'
  JOIN oa_operators lo ON lower(lo.email)=lm.email AND lo.role='owner' AND lo.status='active'`
/** For rows of nc_payment_links: a test link, or a live link for the account that is on. */
export const linkModeSql = (link: string) => `(json_extract(${link}.terms_json,'$.livemode') IS NOT 1
  OR EXISTS(SELECT 1 ${byOwner} WHERE v.account_ref=${link}.account_ref))`

/** The switch, only while it is on for the installed key. */
export async function liveLinks(env: Bindings): Promise<Row | null> {
  const row = await one(env, `SELECT v.* ${byOwner}`)
  return row && row.key_ref === await keyRef(env) ? row : null
}

/** The mode every new link gets. A live key prepares live links before the owner turns them on. */
export async function currentLinkMode(env: Bindings): Promise<{ mode: LinkMode; on: Row | null }> {
  const on = await liveLinks(env)
  return { mode: on || providerKey(env) === 'live_mode' ? 'live' : 'test', on }
}

/** Refuses a link whose mode is not the one this installation takes payments in now. */
export async function requireLinkMode(env: Bindings, terms: { livemode?: unknown }, account: string | null) {
  const { mode, on } = await currentLinkMode(env)
  insist(modeOf(terms) === mode, 'payment_link_mode_changed', 409)
  insist(mode === 'test' || on, 'payment_link_test_mode_required', 409)
  insist(!on || account === null || on.account_ref === account, 'payment_link_mode_changed', 409)
  return on
}

export async function liveLinksAccount(env: Bindings) {
  const { stripe, account } = await stripeForAccount(env, null)
  const [balance, profile] = [await stripe('/balance'), await stripe('/account')]
  insist(balance.object === 'balance' && balance.livemode === true, 'payment_link_live_key_required', 409)
  insist(profile.object === 'account' && profile.id === account, 'stripe_account_evidence_invalid', 409)
  const name = [profile.business_profile?.name, profile.settings?.dashboard?.display_name, profile.email].find(value => typeof value === 'string' && value.trim())
  return { account, name: name ? String(name).slice(0, 200) : null, chargesEnabled: profile.charges_enabled === true, payoutsEnabled: profile.payouts_enabled === true }
}

/** What is on and what is missing, from Nectar's own records. Nothing here calls Stripe. */
export async function liveLinksState(env: Bindings) {
  const on = await liveLinks(env), missing = []
  if (!on && providerKey(env) !== 'live_mode') missing.push({ step: 'connect_live_key', who: 'owner' as const, where: 'installation secrets',
    how: 'Replace STRIPE_BILLING_SECRET with the live secret key (sk_live_) of the company’s own Stripe account, through the private setup answers or rer deploy --set-secret STRIPE_BILLING_SECRET. Never send the key to an agent. Test links stop working on a live key.' })
  if (!on) missing.push({ step: 'turn_on_live_links', who: 'owner' as const, where: LIVE_LINKS_PATH,
    how: 'The owner confirms a second factor at /app/security, opens this page, reads which Stripe account receives the money and turns live links on. No agent or credential can do this. A changed Stripe key or account turns them off again.' })
  return { on: !!on, account: on?.account_ref ?? null, missing }
}

export async function enableLivePaymentLinks(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  const factor = await setupOwner(env, actor)
  input.only(['account_ref', 'confirm', 'returnTo'])
  insist(input.flag('confirm'), 'payment_link_confirmation_required')
  insist(!await liveLinks(env), 'payment_link_live_already_on', 409)
  const { account, chargesEnabled } = await liveLinksAccount(env)
  insist(account === input.text('account_ref', { max: 255 }), 'payment_link_live_account_changed', 409)
  insist(chargesEnabled, 'payment_link_live_charges_disabled', 409)
  await turnOff(env, 'system:payment-links', 'stripe_key_or_owner_changed')
  const id = newId(), at = clockInstant(env)
  await commit(env, [...setupOwnerFence(env, actor), guard(env, 'stale', 'NOT EXISTS(SELECT 1 FROM nc_live_payment_links)'),
    // Also when the switch was lost rather than turned off: no older live link opens with it.
    ...closeLiveLinks(env),
    stmt(env, 'INSERT INTO nc_live_payment_links(singleton,id,account_ref,key_ref,created_by,factor_ref,created_at) VALUES(1,?,?,?,?,?,?)', id, account, await keyRef(env), actor.id, factor.reference, at)],
  { actor: actorLabel(actor), action: 'payment_link.live.enable', subject: id, detail: { account, testMode: false } })
  return { on: true, account }
}

const closeLiveLinks = (env: Bindings) => [
  stmt(env, "DELETE FROM nc_payment_link_activations WHERE link_id IN (SELECT id FROM nc_payment_links WHERE json_extract(terms_json,'$.livemode')=1)"),
  stmt(env, "UPDATE nc_payment_links SET status='inactive',deactivated_at=?,revision=lower(hex(randomblob(16))) WHERE status='active' AND json_extract(terms_json,'$.livemode')=1", clockInstant(env))]

/** Removes the switch and closes every live link with it, so turning on again reopens none of them. */
async function turnOff(env: Bindings, by: string, reason: string, fences: D1PreparedStatement[] = []) {
  const row = await one(env, 'SELECT * FROM nc_live_payment_links')
  if (!row) return false
  await commit(env, [...fences, guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_live_payment_links WHERE id=?)', row.id),
    stmt(env, 'DELETE FROM nc_live_payment_links WHERE id=?', row.id),
    ...closeLiveLinks(env)],
  { actor: by, action: 'payment_link.live.disable', subject: row.id, detail: { account: row.account_ref, reason } })
  return true
}

/** Makes a changed key, account or owner final: putting the old key back does not turn links on again. */
export async function retireLiveLinks(env: Bindings) {
  return !await liveLinks(env) && await turnOff(env, 'system:payment-links', 'stripe_key_or_owner_changed')
}

export async function disableLivePaymentLinks(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  input.only(['confirm', 'returnTo'])
  insist(input.flag('confirm'), 'payment_link_confirmation_required')
  insist(await turnOff(env, actorLabel(actor), 'owner', [
    guard(env, 'owner_required', "EXISTS(SELECT 1 FROM nc_members WHERE id=? AND status='active' AND role='owner')", actor.id)]), 'payment_link_live_already_off', 409)
  // No new payment starts from here on. Checkout pages already open at Stripe are closed next.
  const { expirePaymentLinkAttempts } = await import('./payment-links-expiry')
  await expirePaymentLinkAttempts(env)
  const open = (await one<{ n: number }>(env, `SELECT COUNT(*) AS n FROM nc_payment_link_attempts a JOIN nc_payment_links l ON l.id=a.link_id
    WHERE json_extract(l.terms_json,'$.livemode')=1 AND a.status IN ('creating_checkout','open','captured','recording_invoice')`))!.n
  return { on: false, unfinishedCheckouts: open }
}
