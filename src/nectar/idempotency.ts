// DEV-002: an Idempotency-Key on a JSON write. The key belongs to the calling
// member or credential and is reserved with a digest of the action, version and
// body before the handler runs. A repeat within 24 hours returns the stored
// successful result without running the handler again; a different request under
// the same key, or a repeat while the first is still running, is refused. A
// failed handler releases the key, so only successful results are kept. A result
// shown once (a key, a secret, a session) is kept only sealed under the caller's
// own Idempotency-Key, whose hash stands in its place.
import type { Bindings } from '../auth.server'
import type { Actor } from './actor'
import { insist, now, one, sha256Hex, stmt } from './core'
import { seal, unseal } from './mfa-crypto'

export const IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000

/** Actions whose answer holds something Nectar shows once and keeps no readable copy of. */
const SHOWN_ONCE = ['credential.issue', 'mfa.passkey.register', 'mfa.totp.confirm', 'mfa.totp.start', 'portal.session.issue', 'sso.configure', 'term.link', 'webhook.register', 'webhook.rotate']

/** Discards stored results past their window, also when nobody sends another key. */
export const expireIdempotency = async (env: Bindings) => { await stmt(env, 'DELETE FROM nc_idempotency WHERE created_at < ?', now() - IDEMPOTENCY_WINDOW_MS).run() }

export interface Stored { body: unknown; replayed: boolean }

export async function idempotent(env: Bindings, actor: Actor, request: Request, key: string, action: string, version: string, run: () => Promise<unknown>): Promise<Stored> {
  insist(/^[\x21-\x7e]{1,255}$/.test(key), 'invalid_idempotency_key')
  const ref = `${actor.kind}:${actor.id}`, scope = `${action}\n${version}`, hidden = `sha256:${await sha256Hex(`nectar-idempotency:${key}`)}`
  const once = SHOWN_ONCE.includes(action), name = once ? hidden : key
  const body = new Uint8Array(await request.clone().arrayBuffer())
  const hash = await sha256Hex(new Uint8Array([...new TextEncoder().encode(`${scope}\n${request.headers.get('content-type') ?? ''}\n`), ...body]))
  await expireIdempotency(env)
  const reserved = await stmt(env, "INSERT INTO nc_idempotency (actor_ref, idempotency_key, request_hash, state, created_at) SELECT ?, ?, ?, 'pending', ? WHERE NOT EXISTS(SELECT 1 FROM nc_idempotency WHERE actor_ref = ? AND idempotency_key IN (?, ?)) ON CONFLICT DO NOTHING", ref, name, hash, now(), ref, key, hidden).run()
  if (!reserved.meta.changes) {
    const prior = await one<{ request_hash: string; state: string; response_json: string }>(env, 'SELECT request_hash, state, response_json FROM nc_idempotency WHERE actor_ref = ? AND idempotency_key IN (?, ?)', ref, key, hidden)
    insist(prior, 'idempotency_in_progress', 409)
    insist(prior.request_hash === hash, 'idempotency_key_reused', 409)
    insist(prior.state === 'done', 'idempotency_in_progress', 409)
    const kept = JSON.parse(prior.response_json)
    if (!once || typeof kept?.sealed !== 'string') return { body: kept, replayed: true }
    const opened = await unseal(key, kept.sealed, `${ref}:${hidden}`)
    insist(opened, 'idempotency_key_reused', 409)
    return { body: JSON.parse(new TextDecoder().decode(opened)), replayed: true }
  }
  let result: unknown
  try {
    result = await run()
  } catch (error) {
    await stmt(env, "DELETE FROM nc_idempotency WHERE actor_ref = ? AND idempotency_key = ? AND state = 'pending'", ref, name).run()
    throw error
  }
  const stored = result === undefined ? null : result
  const kept = JSON.stringify(once ? { sealed: await seal(key, new TextEncoder().encode(JSON.stringify(stored)), `${ref}:${hidden}`) } : stored)
  await stmt(env, "UPDATE nc_idempotency SET state = 'done', response_status = 200, response_json = ? WHERE actor_ref = ? AND idempotency_key = ?", kept, ref, name).run()
  return { body: stored, replayed: false }
}
