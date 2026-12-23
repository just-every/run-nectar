// GOV-007 at the shared account doors: the people, sessions and sign-in settings
// under /auth/ belong behind the same second factor as every page and call of
// Nectar. Signing in, signing out and confirming one's own mail stay open, so a
// held member can always reach their own enrollment and check at /app/security.
import type { Bindings } from '../auth.server'
import { currentActor } from './actor'
import { NectarError } from './core'
import { mfaHold, requireFreshFactor } from './mfa'

const open = /^\/auth\/(?:bootstrap|owner-claim|owner-magic-link|magic-link|confirm|accept|session|signout|step-up|one-click|owner-key|owner-key\/signin|owner-signin|review-session|setup-complete|rer-mail-proof|oidc\/.*|dependencies\/status)$/

export async function authHold(request: Request, env: Bindings): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  if (!pathname.startsWith('/auth/') || open.test(pathname)) return null
  let refused: { code: string; status: number } | null = null
  try {
    const actor = await currentActor(env, request)
    if (!actor) return null
    const held = await mfaHold(env, actor)
    if (held) refused = { code: held.code, status: 403 }
    // Changes here are access changes, so they ask for a recent check as Access does.
    else if (request.method === 'POST' && actor.kind === 'member') await requireFreshFactor(env, actor)
  } catch (error) {
    // Somebody who is no member here gets the account service's own answer.
    if (!(error instanceof NectarError)) throw error
    if (error.code === 'not_a_member') return null
    refused = { code: error.code, status: error.status }
  }
  if (!refused) return null
  if (request.body) await request.arrayBuffer().catch(() => null)
  const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }
  return request.method === 'GET' && request.headers.get('accept')?.includes('text/html')
    ? new Response(null, { status: 303, headers: { ...headers, location: '/app/security' } })
    : Response.json({ error: refused.code }, { status: refused.status, headers })
}
