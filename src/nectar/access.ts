// Access: the owner gives members sign-in access (Base operator-auth
// invitations) in a preset or custom role, defines custom roles from explicit
// capabilities (GOV-001), ends access, and the owner or a developer issues or
// revokes scoped application credentials for an agent or metering pipeline.
import { operatorAuth, type Bindings } from '../auth.server'
import { CUSTOM_CAPABILITIES, ROLES, SCOPES, actorLabel, requireCapability, requireOwner, type Actor, type Capability, type Role, type Scope } from './actor'
import { LATEST_VERSION, checkVersion } from './api-versions'
import { clockInstant } from './clock'
import { all, commit, guard, insist, newId, now, one, sha256Hex, stmt } from './core'
import type { Input } from './input'
import { requireFreshFactor } from './mfa'

export async function members(env: Bindings, actor: Actor) {
  requireOwner(actor)
  return await all<{ id: string; email: string; name: string; role: Role; custom_role_id: string | null; custom_role: string | null; status: string; created_at: number }>(env,
    'SELECT m.id, m.email, m.name, m.role, m.custom_role_id, r.name AS custom_role, m.status, m.created_at FROM nc_members m LEFT JOIN nc_roles r ON r.id = m.custom_role_id ORDER BY m.status, m.name')
}

/** The owner's custom roles with the capabilities each one holds now. */
export async function customRoles(env: Bindings, actor: Actor) {
  requireOwner(actor)
  return (await all<{ id: string; name: string; capabilities: string; revision: number; updated_by: string; updated_at: number }>(env,
    'SELECT id, name, capabilities, revision, updated_by, updated_at FROM nc_roles ORDER BY lower(name)')).map(role => ({ ...role, capabilities: role.capabilities.split(' ') }))
}

function chosenCapabilities(input: Input): Capability[] {
  const chosen = [...new Set(input.list('capabilities'))].sort() as Capability[]
  insist(chosen.length > 0 && chosen.every(c => CUSTOM_CAPABILITIES.includes(c)), 'invalid_capabilities')
  return chosen
}

/** GOV-001: a custom role is a named, explicit capability list. */
export async function defineRole(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  input.only(['name', 'capabilities', 'returnTo'])
  const name = input.text('name', { max: 60 }).trim()
  insist(name.length > 0, 'invalid_name')
  const capabilities = chosenCapabilities(input)
  insist(!await one(env, 'SELECT 1 FROM nc_roles WHERE lower(name) = lower(?)', name), 'role_exists', 409)
  const id = newId(), at = now(), by = actorLabel(actor)
  await commit(env, [stmt(env, 'INSERT INTO nc_roles (id, name, capabilities, revision, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?)', id, name, capabilities.join(' '), by, at, by, at)],
    { actor: by, action: 'role.define', subject: id, detail: { name, capabilities } })
  return { id, name, capabilities, revision: 1 }
}

/** Changes apply to every member holding the role from their next request. */
export async function updateRole(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  input.only(['role', 'revision', 'capabilities', 'returnTo'])
  const role = await one(env, 'SELECT * FROM nc_roles WHERE id = ?', input.text('role', { max: 100 }))
  insist(role, 'role_not_found', 404)
  const revision = input.integer('revision', { min: 1, max: Number.MAX_SAFE_INTEGER - 1 })
  insist(revision !== null, 'invalid_revision')
  insist(revision === role.revision, 'stale', 409)
  const capabilities = chosenCapabilities(input)
  await commit(env, [guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_roles WHERE id = ? AND revision = ?)', role.id, revision),
    stmt(env, 'UPDATE nc_roles SET capabilities = ?, revision = revision + 1, updated_by = ?, updated_at = ? WHERE id = ?', capabilities.join(' '), actorLabel(actor), now(), role.id)],
  { actor: actorLabel(actor), action: 'role.update', subject: role.id, detail: { name: role.name, from: String(role.capabilities).split(' '), to: capabilities, revision: revision + 1 } })
  return { id: role.id, name: role.name, capabilities, revision: revision + 1 }
}

// Expiry blocks use, but an owner can replace an expired local status grant.
// Revocation and restore remove the installation-local row altogether.
const renewableStatus = `k.scopes='orbit_status' AND k.revoked_at IS NULL AND
  (a.until_revoked=1 OR COALESCE(a.expires_at,a.renewed_until)>0)`
const renewalSource = `FROM nc_agent_keys k JOIN nc_orbit_key_authority a ON a.key_id=k.id
  WHERE k.id=? AND k.api_version=? AND ${renewableStatus}`

export async function agentKeys(env: Bindings, actor: Actor) {
  requireCapability(actor, 'credentials')
  return await all(env, `SELECT k.id,k.name,k.scopes,k.api_version,k.created_by,k.created_at,k.last_used_at,k.revoked_at,
    EXISTS(SELECT 1 FROM nc_members m WHERE m.email=k.created_by AND m.status='ended') AS issuer_ended,
    COALESCE(a.expires_at,a.renewed_until) AS expires_at, a.until_revoked,
    CASE WHEN ${renewableStatus}
      THEN COALESCE(k.orbit_preparer_id,k.id) END AS renewable_preparer,
    k.revoked_at IS NULL AND (
      (k.scopes='orbit' AND a.key_id IS NULL) OR
      (k.scopes='orbit_status' AND COALESCE(a.until_revoked,0)=0 AND COALESCE(a.expires_at,a.renewed_until,0)<=?)
    ) AS requires_reissue
    FROM nc_agent_keys k LEFT JOIN nc_orbit_key_authority a ON a.key_id=k.id ORDER BY k.created_at DESC`, clockInstant(env))
}

async function operatorByEmail(env: Bindings, request: Request, email: string) {
  return (await operatorAuth(env).listOperators(request)).find(operator => operator.email.toLowerCase() === email) ?? null
}

const enterpriseMember = "SELECT 1 FROM nc_audit WHERE subject=m.id AND action='scim.create'"
const restoredInvitation = "SELECT 1 FROM nc_audit WHERE subject=m.id AND action='access.give' AND json_extract(detail,'$.nativeOperatorId')=o.id"

export async function memberSignInStates(env: Bindings, actor: Actor) {
  requireOwner(actor)
  const rows = await all<{ id: string; state: 'enterprise' | 'missing' | 'pending' }>(env, `
    SELECT m.id, CASE
      WHEN o.id IS NULL AND EXISTS(${enterpriseMember}) THEN 'enterprise'
      WHEN o.id IS NULL THEN 'missing'
      WHEN o.status='invited' AND EXISTS(${restoredInvitation}) THEN 'pending'
    END AS state
    FROM nc_members m LEFT JOIN oa_operators o ON o.email=m.email
    WHERE m.status='active' AND m.role<>'owner' AND (o.id IS NULL OR o.status='invited')`)
  return new Map(rows.filter(row => row.state).map(row => [row.id, row.state]))
}

export async function giveAccess(env: Bindings, actor: Actor, input: Input, request: Request) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  const email = input.text('email', { max: 200 }).toLowerCase()
  insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'invalid_email')
  const name = input.text('name', { max: 120 })
  const role = input.text('role', { max: 20 }) as Role
  insist(ROLES.includes(role) && role !== 'owner', 'invalid_role')
  const custom = role === 'custom' ? await one(env, 'SELECT id, name FROM nc_roles WHERE id = ?', input.text('custom_role', { max: 100 })) : null
  insist(role !== 'custom' || custom, 'role_not_found', 404)
  const customId = custom?.id ?? null
  const existing = await one(env, 'SELECT * FROM nc_members WHERE email = ?', email)
  const auth = operatorAuth(env), operator = await operatorByEmail(env, request, email)
  insist(operator?.role !== 'owner', 'already_has_access', 409)
  if (existing && !operator) {
    insist(!await one(env, `SELECT 1 FROM nc_members m WHERE m.id=? AND EXISTS(${enterpriseMember})`, existing.id), 'provider_required', 409)
  }
  if (existing && existing.status === 'active') {
    // Portable billing access keeps the member id and role. Native sign-in
    // identities are reissued by an owner after restore.
    const state = (await memberSignInStates(env, actor)).get(existing.id)
    insist(state !== 'enterprise', 'provider_required', 409)
    insist(state === 'missing' || state === 'pending', 'already_has_access', 409)
    insist(existing.role === role && existing.custom_role_id === customId && existing.name === name, 'restored_member_details_mismatch', 409)
    const restoredAuth = operatorAuth(env, event => [
      // Base executes these statements with its operator and invitation writes.
      // Failure rolls back both, and delivery starts only after the commit.
      [`SELECT CASE WHEN EXISTS(SELECT 1 FROM nc_members m
        JOIN oa_operators o ON o.email=m.email AND o.id=? AND o.status='invited' AND o.role='member'
        WHERE m.id=? AND m.email=? AND m.status='active' AND m.name=? AND m.role=? AND m.custom_role_id IS ?
          AND NOT EXISTS(${enterpriseMember}) AND EXISTS(${restoredInvitation})=?)
        THEN 1 ELSE json_extract('[]', '$[oa_audit_refused') END`,
        [event.subjectId, existing.id, email, name, role, customId, Number(state === 'pending')]],
      ['INSERT INTO nc_audit (at,actor,action,subject,detail) VALUES (?,?,?,?,?)',
        [event.now, actorLabel(actor), 'access.give', existing.id, JSON.stringify({ email, role, invited: true, restored: true, nativeOperatorId: event.subjectId })]],
    ])
    await restoredAuth.invite(request, { email, displayName: name, role: 'member', returnTo: '/app' })
    return { id: existing.id, email, role, ...(customId ? { custom_role: customId } : {}) }
  }
  if (!operator || operator.status === 'inactive' && await one(env, 'SELECT 1 FROM oa_invitation_cancellations WHERE operator_id=?', operator.id)) {
    await auth.invite(request, { email, displayName: name, role: 'member', returnTo: '/app' })
  } else if (operator.status === 'inactive') await auth.setOperatorStatus(request, operator.id, 'active')
  const id = existing?.id ?? newId()
  await commit(env, [existing
    ? stmt(env, "UPDATE nc_members SET name = ?, role = ?, custom_role_id = ?, status = 'active', updated_at = ? WHERE id = ?", name, role, customId, now(), id)
    : stmt(env, "INSERT INTO nc_members (id, email, name, role, custom_role_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)", id, email, name, role, customId, now(), now())],
  { actor: actorLabel(actor), action: 'access.give', subject: id, detail: { email, role, ...(custom ? { customRole: custom.name } : {}), invited: !operator } })
  return { id, email, role, ...(customId ? { custom_role: customId } : {}) }
}

export async function endAccess(env: Bindings, actor: Actor, input: Input, request: Request) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  const member = await one(env, 'SELECT * FROM nc_members WHERE id = ?', input.text('member', { max: 100 }))
  insist(member, 'member_not_found', 404)
  insist(member.role !== 'owner', 'owner_access_fixed', 409)
  insist(member.status === 'active', 'no_access_to_end', 409)
  const auth = operatorAuth(env), operator = await operatorByEmail(env, request, member.email)
  if (operator && operator.status === 'active') {
    await auth.setOperatorStatus(request, operator.id, 'inactive')
    for (const session of await auth.listSessions(request, operator.id)) if (session.active) await auth.revokeSession(request, session.id)
  } else if (operator?.status === 'invited') {
    await auth.cancelInvitation(request, operator.id)
  }
  await commit(env, [
    guard(env, 'stale', "NOT EXISTS(SELECT 1 FROM oa_operators WHERE email=? AND status IN ('active','invited'))", member.email),
    stmt(env, "UPDATE nc_members SET status = 'ended', updated_at = ? WHERE id = ?", now(), member.id),
  ], { actor: actorLabel(actor), action: 'access.end', subject: member.id })
  // A credential or webhook belongs to the installation, so a running pipeline
  // is never cut here. The owner learns which ones this person set up.
  const credentials = await all(env, 'SELECT id, name FROM nc_agent_keys WHERE created_by = ? AND revoked_at IS NULL ORDER BY created_at, id', member.email)
  const webhooks = await all(env, 'SELECT id, url FROM nc_webhook_endpoints WHERE created_by = ? AND enabled = 1 ORDER BY created_at, id', member.email)
  const kept = [credentials.length && `credentials (${credentials.map(k => k.name).join(', ')}): revoke below any they may still hold`,
    webhooks.length && `webhooks (${webhooks.map(w => new URL(w.url).hostname).join(', ')}): disable under Outbound webhooks any that are not yours`].filter(Boolean)
  return { id: member.id, status: 'ended', credentials, webhooks, ...(kept.length ? { said: `Access ended. They set up these, which still work — ${kept.join('; ')}.` } : {}) }
}

/** The owner, or a developer (GOV-001); credentials never approve or move money. */
function requireMemberCredentials(actor: Actor) {
  requireCapability(actor, 'credentials')
  insist(actor.kind === 'member', 'person_required', 403)
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** Issues a credential. The key is returned once and only its hash is stored. */
export async function issueKey(env: Bindings, actor: Actor, input: Input) {
  requireMemberCredentials(actor)
  await requireFreshFactor(env, actor)
  const name = input.text('name', { max: 80 })
  const scopes = input.list('scopes')
  insist(scopes.length > 0 && scopes.every(scope => Object.hasOwn(SCOPES, scope)), 'invalid_scopes')
  if (scopes.includes('checkout')) {
    requireOwner(actor)
    insist(scopes.length === 1, 'checkout_requires_dedicated_credential')
  }
  const withStatus = scopes.includes('orbit_status')
  const orbit = withStatus || scopes.includes('orbit')
  if (orbit) {
    requireOwner(actor)
    insist(scopes.length === 1, 'orbit_requires_dedicated_credential')
    input.only(['name', 'scopes', 'api_version', 'orbit_duration', 'returnTo'])
  }
  const duration = input.text('orbit_duration', { optional: true, fallback: 'timed' })
  insist(duration === 'timed' || (withStatus && duration === 'until_revoked'), 'invalid_orbit_duration')
  const version = checkVersion(input.text('api_version', { optional: true, max: 20 }) || LATEST_VERSION)
  return createKey(env, actor, name, scopes as Scope[], version, duration === 'until_revoked')
}

// The owner confirms the preparer shown on Access. Derive the new credential's
// identity, name and scope from the selected source, never from form values.
export async function renewOrbitKey(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  input.only(['key', 'api_version', 'orbit_duration', 'confirm'])
  const id = input.text('key', { max: 100 })
  const version = input.text('api_version', { max: 20 })
  const duration = input.text('orbit_duration')
  insist(duration === 'timed' || duration === 'until_revoked', 'invalid_orbit_duration')
  const previous = await one<{ name: string; preparer: string }>(env,
    `SELECT k.name, COALESCE(k.orbit_preparer_id,k.id) AS preparer ${renewalSource}`, id, version)
  insist(previous, 'orbit_grant_changed', 409)
  insist(input.text('confirm', { max: 100 }) === previous.preparer, 'confirm_same_preparer')
  return createKey(env, actor, previous.name, ['orbit_status'], version, duration === 'until_revoked', { id, preparer: previous.preparer })
}

async function createKey(env: Bindings, actor: Actor, name: string, scopes: Scope[], version: string, lasting: boolean,
  previous?: { id: string; preparer: string }) {
  const withStatus = scopes.includes('orbit_status')
  const expiresAt = withStatus && !lasting ? clockInstant(env) + 30 * 86_400_000 : null
  const grant = { name, scopes, api_version: version, ...(withStatus ? { expires_at: expiresAt } : {}),
    ...(lasting ? { until_revoked: true } : {}), ...(previous ? { replaces: previous.id, preparer: previous.preparer } : {}) }
  const key = `nectar_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`
  const id = newId(), by = actorLabel(actor)
  await commit(env, [
    ...(previous ? [
      guard(env, 'orbit_grant_changed', `EXISTS(SELECT 1 ${renewalSource}
        AND COALESCE(k.orbit_preparer_id,k.id)=?)`, previous.id, version, previous.preparer),
      ...retireKey(env, previous.id, by),
    ] : []),
    stmt(env, 'INSERT INTO nc_agent_keys (id, name, key_hash, scopes, api_version, created_by, created_at, orbit_preparer_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, name, await sha256Hex(key), [...new Set(scopes)].sort().join(' '), version, by, now(), previous?.preparer ?? null),
    ...(withStatus || scopes.includes('orbit') ? [stmt(env,
      'INSERT INTO nc_orbit_key_authority(key_id,expires_at,renewed_until,until_revoked) VALUES (?,?,?,?)',
      id, previous ? null : expiresAt, previous ? expiresAt : null, Number(lasting))] : []),
  ], [
    ...(previous ? [{ actor: by, action: 'credential.revoke', subject: previous.id, detail: { replaced_by: id } }] : []),
    { actor: by, action: 'credential.issue', subject: id, detail: grant },
  ])
  return { id, ...grant, key }
}

function retireKey(env: Bindings, id: string, by: string) {
  return [
    stmt(env, 'UPDATE nc_agent_keys SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL', now(), by, id),
    stmt(env, 'DELETE FROM nc_orbit_key_authority WHERE key_id=?', id),
  ]
}

export async function revokeKey(env: Bindings, actor: Actor, input: Input) {
  requireMemberCredentials(actor)
  await requireFreshFactor(env, actor)
  const id = input.text('key', { max: 100 })
  const row = await one(env, 'SELECT id, revoked_at FROM nc_agent_keys WHERE id = ?', id)
  insist(row, 'credential_not_found', 404)
  insist(!row.revoked_at, 'already_revoked', 409)
  await commit(env, [
    guard(env, 'already_revoked', 'EXISTS(SELECT 1 FROM nc_agent_keys WHERE id=? AND revoked_at IS NULL)', id),
    ...retireKey(env, id, actorLabel(actor)),
  ], { actor: actorLabel(actor), action: 'credential.revoke', subject: id })
  return { id, revoked: true }
}

/** Repins a live credential to another dated API version (DEV-002); its next request uses it. */
export async function pinKeyVersion(env: Bindings, actor: Actor, input: Input) {
  requireMemberCredentials(actor)
  await requireFreshFactor(env, actor)
  const id = input.text('key', { max: 100 })
  const version = checkVersion(input.text('api_version', { max: 20 }))
  const row = await one(env, 'SELECT id, api_version, revoked_at FROM nc_agent_keys WHERE id = ?', id)
  insist(row, 'credential_not_found', 404)
  insist(!row.revoked_at, 'already_revoked', 409)
  await commit(env, [
    guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_agent_keys WHERE id=? AND revoked_at IS NULL AND api_version=?)', id, row.api_version),
    stmt(env, 'UPDATE nc_agent_keys SET api_version = ? WHERE id = ? AND revoked_at IS NULL', version, id)], { actor: actorLabel(actor), action: 'credential.version', subject: id, detail: { from: row.api_version, to: version } })
  return { id, api_version: version }
}
