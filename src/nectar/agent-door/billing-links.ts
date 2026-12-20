import type { Bindings } from '../../auth.server'
import { actorLabel, memberCapabilities, requireOwner, type Actor, type Role } from '../actor'
import { clockInstant } from '../clock'
import { all, commit, guard, insist, newId, now, one, stmt } from '../core'
import type { Input } from '../input'
import { mfaCovers, mfaPolicy, STEP_UP_MS } from '../mfa'

// Only the installation's verified, persisted settings supply Business IDs.
// No submitted label, address, role or agent identity participates in lookup.
// The door verifies each policy and grant. Cross-check the two retained
// envelopes against this installation too, including after a binding change.
export const runningBusiness = `s.stopped=0 AND EXISTS(
  SELECT 1 FROM agent_door_state a WHERE a.id=1
    AND json_extract(a.envelope,'$.business')=json_extract(s.document,'$.business')
    AND json_extract(a.envelope,'$.iss')=json_extract(s.document,'$.iss')
    AND json_extract(a.envelope,'$.sub')=json_extract(s.document,'$.sub')
    AND json_extract(a.envelope,'$.aud')=json_extract(s.document,'$.aud'))`

export const signedSettings = `s.singleton=1 AND s.owner_id=json_extract(s.document,'$.owner_id')
    AND json_extract(s.document,'$.iss')=? AND json_extract(s.document,'$.sub')=?
    AND json_extract(s.document,'$.aud')=? AND json_extract(s.document,'$.email')=?`

export const roster = `SELECT s.rev,(${runningBusiness}) AS running,json_extract(s.document,'$.business') AS business,
    json_extract(p.value,'$.id') AS person,json_extract(p.value,'$.name') AS name,
    json_extract(p.value,'$.email') AS email,json_extract(p.value,'$.invite') AS invite
  FROM bs_settings s,json_each(s.document,'$.team') p
  WHERE ${signedSettings}
    AND json_extract(p.value,'$.id')<>s.owner_id
    AND json_extract(p.value,'$.email')<>json_extract(s.document,'$.email')`

export const installation = (env: Bindings) => [env.RER_OWNER_CLAIM_ISSUER ?? null,
  env.RER_OWNER_CLAIM_INSTALLATION_ID ?? null, env.AUTH_ORIGIN, env.OWNER_EMAIL]

// As in currentActor, an operator has exactly one current Nectar membership.
// Pin both IDs, even if an address is later reused.
export const staff = `SELECT o.id AS operator,o.version,m.id AS member,m.name,m.email,m.role,
    m.updated_at,r.capabilities AS custom,r.name AS custom_name
  FROM oa_operators o JOIN nc_members m ON m.email=lower(o.email)
  LEFT JOIN nc_roles r ON r.id=m.custom_role_id
  WHERE o.status='active' AND o.role IN ('member','admin')
    AND m.status='active' AND m.role<>'owner'
    AND NOT EXISTS(SELECT 1 FROM nc_scim_users WHERE operator_id=o.id OR member_id=m.id)
    AND NOT EXISTS(SELECT 1 FROM oa_domain_rules WHERE domain=substr(m.email,instr(m.email,'@')+1))
    AND NOT EXISTS(SELECT 1 FROM oa_external_identities WHERE operator_id=o.id)`

type Staff = { operator: string; version: number; member: string; name: string; email: string;
  role: Role; updated_at: number; custom: string | null; custom_name: string | null }
type Person = { person: string; name: string; email: string; rev: number; business: string; invite: number }
type Link = { id: string; person_id: string; operator_id: string; member_id: string; name: string | null }
const changes = `SELECT coalesce(max(seq),0) FROM nc_audit WHERE action IN ('billing.link','billing.unlink')`
const owner = `SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
  JOIN nc_members m ON m.email=lower(o.email)
  WHERE s.id=? AND s.revoked_at IS NULL AND s.expires_at>? AND s.operator_version=o.version
    AND m.id=? AND m.status='active' AND m.role='owner' AND o.status='active'
    AND o.id=(SELECT a.id FROM oa_operators a LEFT JOIN oa_bootstrap b ON b.claim_id=a.id
      WHERE a.role='owner' AND a.status='active' ORDER BY b.claim_id IS NULL,a.created_at,a.id LIMIT 1)
    AND NOT EXISTS(SELECT 1 FROM nc_scim_users WHERE operator_id=o.id OR member_id=m.id)`
const ownerArgs = (actor: Actor) => [actor.sessionId, now(), actor.id]

export const operatorChoice = (row: Staff) => [row.operator, row.version, row.member, row.updated_at].join('/')

export async function billingChoices(env: Bindings, actor: Actor) {
  requireOwner(actor)
  if (!await one(env, owner, ...ownerArgs(actor))) return null
  const [people, links, operators, policy, revision] = await Promise.all([
    all<Person>(env, `SELECT * FROM (${roster}) WHERE running ORDER BY name`, ...installation(env)),
    all<Link>(env, `SELECT l.*,m.name FROM nc_billing_links l LEFT JOIN nc_members m ON m.id=l.member_id`),
    all<Staff>(env, staff + ' ORDER BY m.name'),
    mfaPolicy(env), one<{ seq: number }>(env, `SELECT (${changes}) AS seq`),
  ])
  const available = operators.filter(row => !mfaCovers(policy, {
    role: row.role, capabilities: memberCapabilities(row.role, row.custom),
  }))
  return { people, links, available, policy, sequence: revision!.seq }
}

// A fresh, native owner factor and live session must still hold at commit.
async function ownerGuard(env: Bindings, actor: Actor) {
  requireOwner(actor)
  const clock = clockInstant(env)
  const sql = `${owner} AND EXISTS(SELECT 1 FROM nc_mfa_sessions f
    WHERE f.member_id=m.id AND f.session_id=s.id AND f.method IN ('totp','passkey')
      AND f.verified_at BETWEEN ? AND ?)`
  const args = [...ownerArgs(actor), clock - STEP_UP_MS, clock]
  insist(await one(env, sql, ...args), 'mfa_step_up_required', 403)
  return guard(env, 'stale', `EXISTS(${sql})`, ...args)
}

export async function linkBilling(env: Bindings, actor: Actor, input: Input) {
  const authority = await ownerGuard(env, actor)
  input.only(['person', 'operator', 'revision', 'sequence'])
  const revision = input.integer('revision', { max: Number.MAX_SAFE_INTEGER })
  const sequence = input.integer('sequence', { max: Number.MAX_SAFE_INTEGER })
  const subject = input.text('person', { max: 2000 }), selection = input.text('operator')
  const choices = await billingChoices(env, actor)
  const person = choices?.people.find(row => row.person === subject && row.rev === revision)
  const target = choices?.available.find(row => operatorChoice(row) === selection)
  // Address agreement is a consistency check on the two independently selected IDs.
  insist(person && target && target.email === person.email && choices?.sequence === sequence, 'link_unavailable', 409)
  const id = newId()
  await commit(env, [authority,
    guard(env, 'stale', `(${changes})=? AND EXISTS(SELECT 1 FROM (${roster})
      WHERE running AND rev=? AND person=? AND email=? AND business=?)
      AND EXISTS(SELECT 1 FROM (${staff}) WHERE operator=? AND version=? AND member=? AND updated_at=?
        AND email=? AND role=? AND custom IS ?)
      AND coalesce((SELECT scope||':'||roles FROM nc_mfa_policy WHERE singleton=1),'off:')=?
      AND NOT EXISTS(SELECT 1 FROM nc_billing_links WHERE operator_id=? OR member_id=? OR person_id=?)`,
      sequence, ...installation(env), revision, subject, target.email, person.business,
      target.operator, target.version, target.member, target.updated_at, target.email, target.role, target.custom,
      choices.policy.scope + ':' + choices.policy.roles.join(' '), target.operator, target.member, subject),
    stmt(env, `INSERT INTO nc_billing_links(id,business,person_id,invite,operator_id,operator_version,member_id)
      VALUES(?,?,?,?,?,?,?)`, id, person.business, subject, person.invite, target.operator, target.version, target.member),
  ], { actor: actorLabel(actor), action: 'billing.link', subject: target.member,
    detail: { id, operator: target.operator, person: subject, revision } })
}

export async function unlinkBilling(env: Bindings, actor: Actor, input: Input) {
  const authority = await ownerGuard(env, actor)
  input.only(['link'])
  const id = input.text('link')
  const link = await one<Link>(env, 'SELECT * FROM nc_billing_links WHERE id=?', id)
  insist(link, 'link_unavailable', 409)
  await commit(env, [authority, guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_billing_links WHERE id=?)', id),
    stmt(env, 'DELETE FROM nc_billing_links WHERE id=?', id)],
  { actor: actorLabel(actor), action: 'billing.unlink', subject: link.member_id, detail: { id } })
}
