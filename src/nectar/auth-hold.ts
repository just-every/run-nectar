// GOV-007 at the shared account doors: the people, sessions and sign-in settings
// under /auth/, and the owner's name on /setup, belong behind the same second
// factor as every page and call of Nectar. Signing in, signing out and confirming
// one's own mail stay open, so a held member can always reach their own enrollment
// and check at /app/security.
import { operatorAuth, type Bindings } from '../auth.server'
import { currentActor } from './actor'
import { NectarError } from './core'
import { mfaHold, requireFreshFactor } from './mfa'

const open = /^\/auth\/(?:bootstrap|owner-claim|owner-magic-link|magic-link|confirm|accept|session|signout|step-up|one-click|owner-key|owner-key\/signin|owner-signin|review-session|setup-complete|rer-mail-proof|oidc\/.*|dependencies\/status)$/

const guarded = (request: Request, path: string) => path.startsWith('/auth/') ? !open.test(path) : path === '/setup' && request.method === 'POST'
// A page opened or a form sent in a browser is answered with a page, not with JSON.
const fromBrowser = (request: Request) => request.method === 'POST'
  ? /^application\/x-www-form-urlencoded\b/i.test(request.headers.get('content-type') ?? '')
  : request.method === 'GET' && !!request.headers.get('accept')?.includes('text/html')

/** Setup confirmed with the name that stands there. It opens nothing: each page behind it still asks for the factor.
 * The check itself opens only after it, for example on a restored installation, so it cannot wait for the check. */
async function keepsName(request: Request, env: Bindings) {
  const form = await request.clone().formData().catch(() => null), given = form?.get('displayName')
  return !!form && (given === null || typeof given === 'string' && given.trim() === (await operatorAuth(env).getSession(request))?.operator.displayName)
}

export async function authHold(request: Request, env: Bindings): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  if (!guarded(request, pathname) || pathname === '/setup' && await keepsName(request, env)) return null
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
  return fromBrowser(request)
    ? new Response(null, { status: 303, headers: { ...headers, location: `/app/security${request.method === 'POST' ? `?error=${refused.code}` : ''}` } })
    : Response.json({ error: refused.code }, { status: refused.status, headers })
}
