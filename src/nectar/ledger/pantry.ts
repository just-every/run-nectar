// Pantry's scoped sibling-integration API. Only the installation can choose
// the origin and credential. Redirects must never forward the bearer.
import type { Bindings } from '../../auth.server'
import { insist, NectarError, sha256Hex } from '../core'

export function pantryOrigin(env: Bindings) {
  if (!env.PANTRY_ORIGIN || !env.PANTRY_INTEGRATION_TOKEN) return null
  let url: URL
  try { url = new URL(env.PANTRY_ORIGIN) } catch { return null }
  const local = env.AUTH_LOCAL === 'true' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null
  return url.origin
}

export function pantryClient(env: Bindings) {
  const origin = pantryOrigin(env)
  insist(origin, 'pantry_connection_missing', 409)
  const credential = env.PANTRY_INTEGRATION_TOKEN!

  /** `explain` keeps Pantry's own sentence about a refused call as the error's detail. */
  async function call(path: string, write?: { key?: string; body: string }, { timeout = 5000, explain = false } = {}): Promise<unknown> {
    let response: Response
    try {
      response = await fetch(`${origin}/api/pantry/integration/v1/${path}`, {
        method: write ? 'POST' : 'GET',
        headers: {
          authorization: `Bearer ${credential}`,
          ...(write ? { 'content-type': 'application/json', ...(write.key ? { 'idempotency-key': write.key } : {}) } : {}),
        },
        ...(write ? { body: write.body } : {}),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeout),
      })
    } catch {
      throw new NectarError('pantry_unreachable', 502)
    }
    if (explain && !response.ok) {
      const answer = await response.json<{ error?: unknown }>().catch(() => null)
      const said = typeof answer?.error === 'string' ? answer.error.slice(0, 500) : undefined
      throw new NectarError(`pantry_http_${response.status}`, 502, said)
    }
    insist(response.ok, `pantry_http_${response.status}`, 502)
    try { return await response.json() } catch { throw new NectarError('pantry_invalid_response', 502) }
  }

  return { origin, credentialHash: () => sha256Hex(`pantry\0${origin}\0${credential}`), call }
}

export function pantryRecord(value: unknown): Record<string, unknown> {
  insist(value && typeof value === 'object' && !Array.isArray(value), 'pantry_invalid_response', 502)
  return value as Record<string, unknown>
}
