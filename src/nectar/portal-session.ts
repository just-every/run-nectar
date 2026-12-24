// PORT-005: installation-signed, short-lived, revocable customer capabilities.
// Never resolve an operator Actor from one of these tokens.
import type { Bindings } from '../auth.server'
import { createD1DevelopmentOutbox } from '../modules/mail/src/development/index.mjs'
import { clockInstant } from './clock'
import { commit, guard, insist, NectarError, newId, one, parseJson, sha256Hex, stmt, type Row } from './core'
import { customerText } from './locale'
import { customerMail, type CustomerSender } from './mail-kinds'
import { b64url, fromB64url } from './mfa-crypto'
import { oneTimeBuyerSql } from './payment-links-known'
import { esc } from './ui/html'

export const PORTAL_LIFETIME = 15 * 60 * 1000
const SIGN_IN_LIFETIME = 10 * 60 * 1000
const SIGN_IN_COOLDOWN = 60 * 1000
/** Working links one address holds at a time. The next is mailed once one is used or runs out. */
const SIGN_IN_LINKS = 3
export type PortalClaims = { v: 1; iss: string; jti: string; customer: string; origin: string; audience: 'embedded' | 'hosted'; parent: string; iat: number; exp: number
  /** Opened by a card link: this session reaches the card page and nothing else. */
  only?: 'card' }
export type CustomerSession = PortalClaims & { language: string;currency:string }

async function signingKey(env: Bindings) {
  insist(env.PORTAL_KEY && env.PORTAL_KEY.length >= 32, 'portal_key_missing', 503)
  return crypto.subtle.importKey('raw', new TextEncoder().encode(env.PORTAL_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

export async function signPortalSession(env: Bindings, claims: PortalClaims) {
  const body = b64url(new TextEncoder().encode(JSON.stringify(claims)))
  const mac = await crypto.subtle.sign('HMAC', await signingKey(env), new TextEncoder().encode(`nectar-portal-v1.${body}`))
  return `${body}.${b64url(new Uint8Array(mac))}`
}

/** The proposal's own link, made again whenever it is shown. Only its hash is stored. */
export async function cardLinkToken(env: Bindings, proposal: string) {
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(env), new TextEncoder().encode(`nectar-card-link-v1.${proposal}`))))
}
const CARD_PATHS = ['', '/replace', '/replaced', '/agree', '/pay'].map(path => `/portal/payment-methods${path}`)
/** Holds for the session in the address and for the one a return from Stripe brings back. */
export const requireSessionPath = (session: { only?: string }, path: string) =>
  insist(session.only === undefined || session.only === 'card' && CARD_PATHS.includes(path), 'invalid_customer_session', 401)

const upgradeQuoteMessage =(session: CustomerSession, basis: string) =>
  new TextEncoder().encode(`nectar-portal-upgrade-v1.${session.jti}.${basis}`)

export async function signPortalUpgradeQuote(env: Bindings, session: CustomerSession, basis: string) {
  const mac = await crypto.subtle.sign('HMAC', await signingKey(env), upgradeQuoteMessage(session, basis))
  return b64url(new Uint8Array(mac))
}

export async function verifyPortalUpgradeQuote(env: Bindings, session: CustomerSession, basis: string, signature: string) {
  return /^[A-Za-z0-9_-]{43}$/.test(signature) &&
    await crypto.subtle.verify('HMAC', await signingKey(env), fromB64url(signature) as BufferSource, upgradeQuoteMessage(session, basis))
}

// A shared address is only eligible when it identifies exactly one customer. Anyone can type an address into a
// payment link, so a later purchase or signup there never takes the sign-in away from the customer who had the address first.
// A record that is only a one-time purchase gives way to any other customer there, whichever came first.
const laterPurchase = `EXISTS(SELECT 1 FROM nc_payment_link_attributions n WHERE n.customer_id=c.id
    AND NOT EXISTS(SELECT 1 FROM nc_payment_links paid WHERE paid.id=n.link_id AND json_extract(paid.terms_json,'$.invoice.id') IS NOT NULL)
    AND EXISTS(SELECT 1 FROM nc_customers first WHERE first.id<>c.id AND first.erased_at IS NULL
      AND CASE WHEN ${oneTimeBuyerSql('c')}=${oneTimeBuyerSql('first')} THEN first.created_at<c.created_at OR first.created_at=c.created_at AND first.rowid<c.rowid ELSE ${oneTimeBuyerSql('c')} END
      AND (first.billing_email=c.billing_email COLLATE NOCASE OR EXISTS(SELECT 1 FROM nc_contacts k WHERE k.customer_id=first.id AND k.role='billing' AND k.email=c.billing_email COLLATE NOCASE))))`
const billingCustomer = (email: '?' | 'l.recipient') => `(SELECT CASE WHEN COUNT(*)=1 THEN MIN(id) END FROM (
  SELECT c.id FROM nc_customers c WHERE c.billing_email=${email} COLLATE NOCASE AND c.erased_at IS NULL AND NOT ${laterPurchase}
  UNION
  SELECT c.id FROM nc_contacts x JOIN nc_customers c ON c.id=x.customer_id
    WHERE x.email=${email} COLLATE NOCASE AND x.role='billing' AND c.erased_at IS NULL
))`

const currentSignInLink = `FROM nc_portal_sign_in_links l
  JOIN nc_portal_policy p ON p.singleton=1 AND p.revision=l.policy_revision
  JOIN nc_customers c ON c.id=l.customer_id
  WHERE l.token_hash=? AND l.origin=? AND l.redeemed_at IS NULL
    AND l.issued_at<=? AND l.expires_at>? AND c.id=${billingCustomer('l.recipient')}`
const validSignInLink = `${currentSignInLink} AND l.sent_at IS NOT NULL`

export async function requestPortalSignIn(env: Bindings, origin: string, email: string, execution: ExecutionContext) {
  const policy = await one(env, 'SELECT revision,hosts_json FROM nc_portal_policy WHERE singleton=1')
  insist(policy && parseJson<string[]>(policy.hosts_json, []).includes(origin), 'portal_host_not_approved', 403)
  await signingKey(env)
  const mail = customerMail(env, 'portal_sign_in')
  const local = env.AUTH_LOCAL === 'true' && env.MAIL_PROVIDER === 'development' && env.RER_DEMO !== '1'
  const from = env.MAIL_FROM || (local ? 'billing@localhost.test' : '')
  insist(mail && from && env.MAIL_PROVIDER !== 'none', 'portal_mail_unavailable', 503)

  const delivery = sendPortalSignIn(env, { origin, email, revision: policy.revision, mail, from, local })
  if (local) await delivery
  // Provider and eligibility checks must not change public response timing.
  else execution.waitUntil(delivery.catch(() => console.error('portal_sign_in_delivery_failed')))
}

async function sendPortalSignIn(env: Bindings, { origin, email, revision, mail, from, local }: {
  origin: string; email: string; revision: string; mail: CustomerSender; from: string; local: boolean
}) {
  const at = clockInstant(env)
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const hash = await sha256Hex(token)
  const [, reservation] = await env.DB.batch([
    stmt(env, 'DELETE FROM nc_portal_sign_in_links WHERE expires_at<=?', at),
    stmt(env, `INSERT INTO nc_portal_sign_in_links (token_hash,customer_id,recipient,origin,policy_revision,issued_at,expires_at)
      SELECT ?,c.id,?,?,p.revision,?,? FROM nc_customers c JOIN nc_portal_policy p ON p.singleton=1 AND p.revision=?
      WHERE c.id=${billingCustomer('?')} AND NOT EXISTS (
        SELECT 1 FROM nc_portal_sign_in_links WHERE recipient=? AND issued_at>?
      ) AND (SELECT COUNT(*) FROM nc_portal_sign_in_links WHERE recipient=? AND sent_at IS NOT NULL AND redeemed_at IS NULL)<?`, hash, email, origin, at, at + SIGN_IN_LIFETIME, revision, email, email, email, at - SIGN_IN_COOLDOWN, email, SIGN_IN_LINKS),
  ])
  if (!reservation.meta.changes) return
  const sendAt = clockInstant(env)
  const customer = await one<{ language: string }>(env, `SELECT c.language ${currentSignInLink}`, hash, origin, sendAt, sendAt)
  if (!customer) return

  const link = new URL('/portal/sign-in/confirm', origin)
  link.searchParams.set('token', token)
  const L = customerText(customer.language)
  const body = L.t('portal.signIn.mail.body', { minutes: SIGN_IN_LIFETIME / 60_000 })
  const html = `<!doctype html><html lang="${esc(L.tag)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
    <body style="margin:0;padding:16px;font:16px/1.5 system-ui,sans-serif">
      <main style="max-width:560px;margin:auto;overflow-wrap:anywhere">
        <p>${esc(body)}</p>
        <p><a href="${esc(link.href)}" style="display:inline-block;box-sizing:border-box;min-height:44px;padding:12px 18px;background:#245c46;color:#fff;border-radius:6px">${esc(L.t('portal.signIn.confirm'))}</a></p>
      </main>
    </body></html>`
  const message = {
    deliveryId: `portal-sign-in-${hash}`, from, to: [email], subject: L.t('portal.signIn.heading'),
    text: `${body}\n\n${link.href}`,
    html,
    headers: { 'Auto-Submitted': 'auto-generated' },
  }
  try {
    const delivery = await mail.send(message)
    if (local && delivery.status === 'development') {
      await createD1DevelopmentOutbox({ db: env.DB }).put(message)
    } else if (delivery.status !== 'accepted') return
  } catch {
    // Give all addresses the same response. Unconfirmed mail leaves no usable proof.
    return
  }
  await stmt(env, 'UPDATE nc_portal_sign_in_links SET sent_at=? WHERE token_hash=?', clockInstant(env), hash).run()
}

export async function portalSignInLink(env: Bindings, origin: string, token: string) {
  insist(/^[A-Za-z0-9_-]{43}$/.test(token), 'invalid_portal_sign_in', 401)
  const hash = await sha256Hex(token), at = clockInstant(env)
  const link = await one<{ customer_id: string; policy_revision: string; language: string }>(env,
    `SELECT l.customer_id,l.policy_revision,c.language ${validSignInLink}`, hash, origin, at, at)
  insist(link, 'invalid_portal_sign_in', 401)
  return { ...link, hash }
}

export async function redeemPortalSignIn(env: Bindings, origin: string, proof: string) {
  const link = await portalSignInLink(env, origin, proof)
  const iat = clockInstant(env), exp = iat + PORTAL_LIFETIME, id = newId()
  const token = await signPortalSession(env, { v: 1, iss: env.AUTH_ORIGIN, jti: id, customer: link.customer_id, origin, audience: 'hosted', parent: '', iat, exp })
  const sessionHash = await sha256Hex(token)
  try {
    const at = clockInstant(env)
    await commit(env, [
      guard(env, 'invalid_portal_sign_in', `EXISTS(SELECT 1 ${validSignInLink})`, link.hash, origin, at, at),
      stmt(env, 'UPDATE nc_portal_sign_in_links SET redeemed_at=? WHERE token_hash=?', at, link.hash),
      stmt(env, `INSERT INTO nc_portal_sessions(id,customer_id,token_hash,origin,audience,parent_origin,policy_revision,issued_at,expires_at)
        VALUES(?,?,?,?,'hosted','',?,?,?)`, id, link.customer_id, sessionHash, origin, link.policy_revision, iat, exp),
    ], { actor: 'customer:portal-sign-in', action: 'portal.session.issue', subject: id, detail: { customer: link.customer_id, origin, audience: 'hosted', expiresAt: exp } })
  } catch (error) {
    if (error instanceof NectarError && error.code === 'invalid_portal_sign_in') throw new NectarError(error.code, 401)
    throw error
  }
  return `/portal?session=${encodeURIComponent(token)}`
}

/** This is the only entrance to customer data, shared by HTML and JSON. */
export async function customerSession(env: Bindings, request: Request): Promise<CustomerSession> {
  const url = new URL(request.url), tokens = url.searchParams.getAll('session')
  insist(tokens.length === 1 && tokens[0].length <= 2048, 'invalid_customer_session', 401)
  const token = tokens[0], parts = token.split('.')
  insist(parts.length === 2 && parts.every(part => /^[A-Za-z0-9_-]+$/.test(part)), 'invalid_customer_session', 401)
  let claims: PortalClaims
  try {
    insist(await crypto.subtle.verify('HMAC', await signingKey(env), fromB64url(parts[1]) as BufferSource, new TextEncoder().encode(`nectar-portal-v1.${parts[0]}`)), 'invalid_customer_session', 401)
    claims = JSON.parse(new TextDecoder().decode(fromB64url(parts[0])))
    insist(claims && typeof claims === 'object' && !Array.isArray(claims) && ['iss','jti','customer','origin','audience','parent'].every(key => typeof (claims as unknown as Row)[key] === 'string'), 'invalid_customer_session', 401)
  } catch { insist(false, 'invalid_customer_session', 401) }
  requireSessionPath(claims!, url.pathname)
  const at = clockInstant(env)
  insist(claims!.v === 1 && claims!.iss === env.AUTH_ORIGIN && claims!.origin === url.origin && ['embedded','hosted'].includes(claims!.audience) && Number.isSafeInteger(claims!.iat) && Number.isSafeInteger(claims!.exp) && claims!.iat <= at && claims!.exp > at && claims!.exp - claims!.iat === PORTAL_LIFETIME, 'invalid_customer_session', 401)
  const row = await one<Row>(env, `SELECT s.*, c.language,c.currency FROM nc_portal_sessions s JOIN nc_customers c ON c.id=s.customer_id JOIN nc_portal_policy p ON p.singleton=1 AND p.revision=s.policy_revision
    WHERE s.id=? AND s.customer_id=? AND s.token_hash=? AND s.origin=? AND s.audience=? AND s.parent_origin=? AND s.issued_at=? AND s.expires_at=? AND s.revoked_at IS NULL AND c.erased_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM nc_dunning_mail_authority a JOIN nc_dunning_deliveries d ON d.id=a.id WHERE a.portal_session_id=s.id AND d.expires_at<=?)
      AND NOT EXISTS(SELECT 1 FROM nc_card_expiry_notice_authority a JOIN nc_card_expiry_notices n ON n.id=a.id WHERE a.portal_session_id=s.id AND n.expires_at<=?)`,
    claims!.jti, claims!.customer, await sha256Hex(token), claims!.origin, claims!.audience, claims!.parent, claims!.iat, claims!.exp, at, at)
  insist(row, 'invalid_customer_session', 401)
  return { ...claims!, language: row.language,currency:row.currency }
}

/** Recheck the short-lived capability inside the same transaction as its effect. */
export function customerSessionGuard(env: Bindings, session: CustomerSession) {
  const at=clockInstant(env)
  return guard(env,'invalid_customer_session',`EXISTS(SELECT 1 FROM nc_portal_sessions s
    JOIN nc_customers c ON c.id=s.customer_id
    JOIN nc_portal_policy p ON p.singleton=1 AND p.revision=s.policy_revision
    WHERE s.id=? AND s.customer_id=? AND s.origin=? AND s.audience=? AND s.parent_origin=?
    AND s.issued_at=? AND s.expires_at=? AND s.issued_at<=? AND s.expires_at>? AND s.revoked_at IS NULL AND c.erased_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM nc_dunning_mail_authority a JOIN nc_dunning_deliveries d ON d.id=a.id WHERE a.portal_session_id=s.id AND d.expires_at<=?)
    AND NOT EXISTS(SELECT 1 FROM nc_card_expiry_notice_authority a JOIN nc_card_expiry_notices n ON n.id=a.id WHERE a.portal_session_id=s.id AND n.expires_at<=?))`,
    session.jti,session.customer,session.origin,session.audience,session.parent,session.iat,session.exp,at,at,at,at)
}
