// Access: the owner gives members sign-in access (Base operator-auth
// invitations) in a preset or custom role, defines custom roles from explicit
// capabilities (GOV-001), ends access, and the owner or a developer issues or
// revokes scoped application credentials for an agent or metering pipeline.
import { operatorAuth, type Bindings } from '../auth.server'
import { CUSTOM_CAPABILITIES, ROLES, SCOPES, actorLabel, requireCapability, requireOwner, type Actor, type Capability, type Role, type Scope } from './actor'
import { LATEST_VERSION, checkVersion } from './api-versions'
import { all, commit, guard, insist, newId, now, one, sha256Hex, stmt } from './core'
import { Input } from './input'
import { idempotent } from './idempotency'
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

export async function agentKeys(env: Bindings, actor: Actor) {
  requireCapability(actor, 'credentials')
  return await all(env, 'SELECT id, name, scopes, support_customer_id, api_version, created_by, created_at, last_used_at, revoked_at FROM nc_agent_keys ORDER BY created_at DESC')
}

async function operatorByEmail(env: Bindings, request: Request, email: string) {
  return (await operatorAuth(env).listOperators(request)).find(operator => operator.email.toLowerCase() === email) ?? null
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
  insist(!existing || existing.status === 'ended', 'already_has_access', 409)
  const auth = operatorAuth(env), operator = await operatorByEmail(env, request, email)
  insist(operator?.role !== 'owner', 'already_has_access', 409)
  if (!operator) await auth.invite(request, { email, displayName: name, role: 'member', returnTo: '/app' })
  else if (operator.status === 'inactive') await auth.setOperatorStatus(request, operator.id, 'active')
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
  }
  await commit(env, [stmt(env, "UPDATE nc_members SET status = 'ended', updated_at = ? WHERE id = ?", now(), member.id)], { actor: actorLabel(actor), action: 'access.end', subject: member.id })
  return { id: member.id, status: 'ended' }
}

/** The owner, or a developer (GOV-001); credentials never approve or move money. */
function requireMemberCredentials(actor: Actor) {
  requireCapability(actor, 'credentials')
  insist(actor.kind === 'member', 'person_required', 403)
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function requireCredentialIssuer(env: Bindings, actor: Actor) {
  requireMemberCredentials(actor)
  await requireFreshFactor(env, actor)
}

async function saveCredential(env: Bindings, actor: Actor, input: Input, id: string, key: string) {
  const name = input.text('name', { max: 80 })
  const scopes = [...new Set(input.list('scopes'))]
  insist(scopes.length > 0 && scopes.every(scope => Object.hasOwn(SCOPES, scope)), 'invalid_scopes')
  const support = scopes.includes('happytohelp.read')
  insist(support ? scopes.length === 1 : !input.has('customer'), 'invalid_scopes')
  const customer = support ? input.text('customer', { max: 100 }) : null
  if (support) insist(await one(env, 'SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL', customer), 'customer_not_found', 404)
  const binding = support ? { customer } : {}
  const version = checkVersion(input.text('api_version', { optional: true, max: 20 }) || LATEST_VERSION)
  await commit(env, [stmt(env, 'INSERT INTO nc_agent_keys (id, name, key_hash, scopes, support_customer_id, api_version, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, name, await sha256Hex(key), [...scopes].sort().join(' '), customer, version, actorLabel(actor), now())],
    { actor: actorLabel(actor), action: 'credential.issue', subject: id, detail: { name, scopes, ...binding, api_version: version } })
  return { id, name, scopes: scopes as Scope[], ...binding, api_version: version }
}

export async function issueKey(env: Bindings, actor: Actor, input: Input) {
  await requireCredentialIssuer(env, actor)
  const key = `nectar_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`
  return { ...await saveCredential(env, actor, input, newId(), key), key }
}

// The installation secret and the caller's retry key reproduce the original
// bearer for this issuance only. The replay table stores the public receipt.
async function replayBearer(env: Bindings, issuer: string, retryKey: string, id: string) {
  const encoder = new TextEncoder()
  const signingKey = await crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const message = encoder.encode(JSON.stringify(['nectar-credential-issue-v1', issuer, retryKey, id]))
  return `nectar_${base64url(new Uint8Array(await crypto.subtle.sign('HMAC', signingKey, message)))}`
}

export async function issueKeyIdempotently(env: Bindings, actor: Actor, request: Request, retryKey: string, scope: string) {
  await requireCredentialIssuer(env, actor)
  const stored = await idempotent(env, actor, request, retryKey, scope, async () => {
    const id = newId()
    return await saveCredential(env, actor, await Input.from(request), id, await replayBearer(env, actor.id, retryKey, id))
  })
  const receipt = stored.body as Awaited<ReturnType<typeof saveCredential>> & { key?: string }
  // An in-window receipt created by an earlier release already has its key.
  if (Object.hasOwn(receipt, 'key')) return stored
  const key = await replayBearer(env, actor.id, retryKey, receipt.id)
  if (stored.replayed) {
    insist(await one(env, 'SELECT 1 FROM nc_agent_keys WHERE id=? AND key_hash=?', receipt.id, await sha256Hex(key)), 'credential_replay_unavailable', 409)
  }
  return { ...stored, body: { ...receipt, key } }
}

export async function revokeKey(env: Bindings, actor: Actor, input: Input) {
  requireMemberCredentials(actor)
  await requireFreshFactor(env, actor)
  const id = input.text('key', { max: 100 })
  const row = await one(env, 'SELECT id, revoked_at FROM nc_agent_keys WHERE id = ?', id)
  insist(row, 'credential_not_found', 404)
  insist(!row.revoked_at, 'already_revoked', 409)
  await commit(env, [stmt(env, 'UPDATE nc_agent_keys SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL', now(), actorLabel(actor), id)], { actor: actorLabel(actor), action: 'credential.revoke', subject: id })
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
  await commit(env, [stmt(env, 'UPDATE nc_agent_keys SET api_version = ? WHERE id = ? AND revoked_at IS NULL', version, id)], { actor: actorLabel(actor), action: 'credential.version', subject: id, detail: { from: row.api_version, to: version } })
  return { id, api_version: version }
}
