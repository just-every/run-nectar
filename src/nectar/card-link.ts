// One customer's own way to the card page, without signing in: a link that an
// agent or a person prepares and an approver allows. It opens the card page of
// that customer and nothing else, and it ends by itself.
import type { Bindings } from '../auth.server'
import { can, requireMember, actorLabel, type Actor } from './actor'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { commit, guard, insist, newId, one, parseJson, sha256Hex, stmt, type Row } from './core'
import type { Input } from './input'
import { cardLinkToken, PORTAL_LIFETIME, signPortalSession } from './portal-session'
import { DAY } from './retry-policy'

export const CARD_LINK_DAYS = 7
/** The sign-in table holds the link under its proposal, never under an address, so no sign-in can use it. */
const recipient = (proposal: string) => `card-link:${proposal}`
/** Every open link of this customer: a card is in use now, or a newer link takes their place. */
export const endCardLinks = (env: Bindings, customer: string, at: number) =>
  [stmt(env, "UPDATE nc_portal_sign_in_links SET redeemed_at=? WHERE customer_id=? AND recipient LIKE 'card-link:%' AND redeemed_at IS NULL", at, customer)]

/** The approved portal address the link uses. */
export async function cardLinkOrigin(env: Bindings) {
  const policy = await one(env, 'SELECT hosts_json,revision FROM nc_portal_policy WHERE singleton=1'), hosts = parseJson<string[]>(policy?.hosts_json, [])
  insist(policy && hosts.length, 'portal_host_not_approved', 409)
  return { origin: hosts.includes(env.AUTH_ORIGIN) ? env.AUTH_ORIGIN : hosts[0]!, revision: policy.revision as string }
}

export async function openCardLink(env: Bindings, proposal: string, customer: string) {
  const { origin, revision } = await cardLinkOrigin(env), at = clockInstant(env), expiresAt = at + CARD_LINK_DAYS * DAY
  return { result: { customer, expiresAt }, statements: [
    guard(env, 'proposal_stale', 'EXISTS(SELECT 1 FROM nc_portal_policy WHERE singleton=1 AND revision=?)', revision), ...endCardLinks(env, customer, at),
    stmt(env, 'INSERT INTO nc_portal_sign_in_links(token_hash,customer_id,recipient,origin,policy_revision,issued_at,expires_at) VALUES(?,?,?,?,?,?,?)',
      await sha256Hex(await cardLinkToken(env, proposal)), customer, recipient(proposal), origin, revision, at, expiresAt)] }
}

const live = `FROM nc_portal_sign_in_links l JOIN nc_portal_policy p ON p.singleton=1 AND p.revision=l.policy_revision JOIN nc_customers c ON c.id=l.customer_id
  WHERE l.recipient LIKE 'card-link:%' AND l.redeemed_at IS NULL AND l.issued_at<=? AND l.expires_at>? AND c.status='active' AND c.erased_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=c.id)`

/** What the approved proposal says about its link. The address opens the page, so only who may prepare or approve reads it. */
export async function cardLinkState(env: Bindings, actor: Actor, proposal: string, expiresAt: number) {
  const at = clockInstant(env), row = await one(env, `SELECT l.origin ${live} AND l.recipient=?`, at, at, recipient(proposal))
  const status = row ? 'open' : expiresAt <= at ? 'expired' : 'ended'
  return { status, expiresAt, address: row && (can(actor, 'propose') || can(actor, 'approve')) ? `${row.origin}/portal/card?token=${await cardLinkToken(env, proposal)}` : null }
}

/** An approver ends a link before its time, together with every page it opened. */
export async function endCardLink(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  input.only(['proposal', 'returnTo'])
  const proposal = input.text('proposal', { max: 100 }), at = clockInstant(env)
  const row = await one(env, 'SELECT customer_id FROM nc_portal_sign_in_links WHERE recipient=? AND redeemed_at IS NULL AND expires_at>?', recipient(proposal), at)
  insist(row, 'card_link_not_open', 409)
  await commit(env, [stmt(env, 'UPDATE nc_portal_sign_in_links SET redeemed_at=? WHERE recipient=? AND redeemed_at IS NULL', at, recipient(proposal)),
    stmt(env, "UPDATE nc_portal_sessions SET revoked_at=COALESCE(revoked_at,?) WHERE customer_id=? AND id LIKE 'card-'||?||'-%'", at, row.customer_id, proposal)],
  { actor: actorLabel(actor), action: 'card_link.end', subject: proposal, detail: { customer: row.customer_id } })
  return { proposal, status: 'ended' }
}

/** Read only, so a mail scanner that opens the address changes nothing. It names the business and nothing of the customer. */
export async function readCardLink(env: Bindings, origin: string, token: string) {
  insist(/^[A-Za-z0-9_-]{43}$/.test(token), 'invalid_card_link', 401)
  const hash = await sha256Hex(token), at = clockInstant(env)
  const row = await one<Row>(env, `SELECT l.customer_id,l.recipient,l.policy_revision,l.expires_at,c.language ${live} AND l.token_hash=? AND l.origin=?`, at, at, hash, origin)
  insist(row, 'invalid_card_link', 401)
  return { ...row, hash, merchant: (await requireBusiness(env)).legal_name as string } as { customer_id: string; recipient: string; policy_revision: string; expires_at: number; language: string; hash: string; merchant: string }
}

/** Opens a short session for the card page alone. The link stays open until a card is in use, so a closed page is no dead end. */
export async function redeemCardLink(env: Bindings, origin: string, token: string) {
  const link = await readCardLink(env, origin, token), iat = clockInstant(env), exp = iat + PORTAL_LIFETIME, id = `card-${link.recipient.slice('card-link:'.length)}-${newId()}`
  const session = await signPortalSession(env, { v: 1, iss: env.AUTH_ORIGIN, jti: id, customer: link.customer_id, origin, audience: 'hosted', parent: '', iat, exp, only: 'card' })
  await commit(env, [guard(env, 'invalid_card_link', `EXISTS(SELECT 1 ${live} AND l.token_hash=? AND l.origin=?)`, iat, iat, link.hash, origin),
    stmt(env, "INSERT INTO nc_portal_sessions(id,customer_id,token_hash,origin,audience,parent_origin,policy_revision,issued_at,expires_at) VALUES(?,?,?,?,'hosted','',?,?,?)", id, link.customer_id, await sha256Hex(session), origin, link.policy_revision, iat, exp)],
  { actor: 'customer:card-link', action: 'portal.session.issue', subject: id, detail: { customer: link.customer_id, origin, audience: 'hosted', only: 'card', expiresAt: exp } })
  return `/portal/payment-methods?session=${encodeURIComponent(session)}`
}
