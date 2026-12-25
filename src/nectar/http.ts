// Nectar's public doors: /app pages, /app/do/ACTION form posts, /api/nectar
// JSON (a member's session, or a scoped credential sent as a bearer key), and
// access-checked downloads. Every request resolves its actor first; nothing
// private is served to a signed-out request.
import { runtimeBindings, type Bindings } from '../auth.server'
import { AuthError, safeReturnTo } from '../modules/operator-auth/index.mjs'
import { actions } from './actions'
import { canRead,currentActor,requireCapability,requireRead, type Actor } from './actor'
import { NectarError,insist,one } from './core'
import { business } from './business'
import { givenText } from './credit-given'
import { Input } from './input'
import { LIST_DOORS, PAGE_DOORS, match } from './doors'
import { present, requestVersion } from './api-versions'
import { idempotent } from './idempotency'
import { paged } from './list-cursor'
import { route } from './views'
import { explains, h, page } from './ui/html'
import { LEFT_KEY } from './ui/card-charges'
import { pages, postPages } from './ui/pages'
import { loadShell } from './ui/shell'
import { SELF_SERVICE, mfaHold } from './mfa'
import { NOT_SENT } from './payments/state'
import { refusalNext } from './refusal-next'

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers } })

const BROKE_OFF = 'This broke off, and it may have been done. If it sends or charges something, that may have gone. Do not repeat it. Look at the record it is about and at the mail or payment service, and tell the owner.'

export function failure(error: unknown): { code: string; status: number; detail?: unknown; reason?: string } {
  if (error instanceof NectarError) return { code: error.code, status: error.status, detail: error.detail, reason: error.reason }
  if (error instanceof AuthError) return { code: error.code, status: error.status }
  const code = error instanceof Error ? error.message : ''
  if (/^(IMPORT_|PROVENANCE_|TARGET_|NATIVE_EDIT_CONFLICT|REVERSAL_|UNDO_|SOURCE_|DUPLICATE_)/.test(code)) return { code: code.split(/[:\s]/)[0].toLowerCase(), status: 409 }
  console.error('nectar_internal_error', error)
  return { code: 'internal_error', status: 500 }
}

// A refusal answered before the body is read still reads (and drops) the body,
// so the connection is never reset under a waiting client.
async function drained(request: Request, response: Response) {
  if (request.body && !request.bodyUsed) await request.arrayBuffer().catch(() => null)
  return response
}

export async function nectarResponse(request: Request, original: Bindings): Promise<Response | null> {
  const env = runtimeBindings(original)
  const url = new URL(request.url)
  const api = url.pathname.startsWith('/api/nectar/')
  if (!api && url.pathname !== '/app' && !url.pathname.startsWith('/app/')) return null
  if (!['GET', 'HEAD', 'POST'].includes(request.method)) return new Response(null, { status: 405, headers: { allow: 'GET, HEAD, POST' } })
  const bearer = api && /^Bearer\b/i.test(request.headers.get('authorization') ?? '')
  // Cookie-authenticated posts must come from this origin; a bearer key carries no ambient cookie.
  if (request.method === 'POST' && !bearer && request.headers.get('origin') !== env.AUTH_ORIGIN) return await drained(request, api ? json({ error: 'invalid_origin' }, 403) : new Response('Forbidden', { status: 403 }))
  if (!api && request.headers.has('authorization')) return await drained(request, new Response('Forbidden', { status: 403 }))
  let actor: Actor | null = null
  const refused = (code: string, status: number, detail?: unknown, reason?: string) => {
    const path = url.pathname.slice('/api/nectar/'.length), next = (reason && refusalNext(reason, actor, path, detail)) ?? refusalNext(code, actor, path, detail)
    return json({ error: reason ?? code, ...(detail === undefined ? {} : { detail }), ...(next ? { next } : {}) }, status)
  }
  try {
    actor = await currentActor(env, request)
    if (!actor) return await drained(request, api ? refused('authentication_required', 401) : Response.redirect(`${env.AUTH_ORIGIN}/signin?returnTo=${encodeURIComponent(url.pathname)}`, 303))
    // GOV-007: a member whose role requires a second factor reaches nothing but
    // their own enrollment and check until a factor is enrolled and presented.
    const held = await mfaHold(env, actor)
    if (held && !heldMayUse(request, url, api)) {
      if (api) return await drained(request, refused(held.code, 403, held.reason ? { reason: held.reason } : undefined))
      const back = request.method === 'POST' ? `error=${held.code}` : `returnTo=${encodeURIComponent(url.pathname)}`
      return await drained(request, new Response(null, { status: 303, headers: { location: `/app/security?${back}`, 'cache-control': 'no-store' } }))
    }
    if (api) return await apiResponse(env, actor, request, url)
    return await pageResponse(env, actor, request, url)
  } catch (error) {
    const { code, status, detail, reason } = failure(error)
    if (request.body && !request.bodyUsed) await request.arrayBuffer().catch(() => null)
    // A write that broke off may have been done, or have sent something, before it broke.
    if (request.method === 'POST' && code === 'internal_error') return api ? json({ error: code, uncertain: true, next: BROKE_OFF }, status)
      : page('Outcome not known', actor, h`<h1>Outcome not known</h1><p>${BROKE_OFF}</p><p><a class="button" href="/app">Back to your work</a></p>`, { status })
    if (api) return refused(code, status, detail, reason)
    if (status === 404) return page('Not found', actor, h`<h1>Not found</h1><p>There is nothing here you can open.</p><p><a class="button" href="/app">Back to your work</a></p>`, { status: 404 })
    return page('Something went wrong', actor, h`<h1>That did not work</h1><p>${code.replace(/_/g, ' ')}</p><p><a class="button" href="/app">Back to your work</a></p>`, { status })
  }
}

function heldMayUse(request: Request, url: URL, api: boolean) {
  const path = url.pathname
  if (api) return request.method === 'POST' ? SELF_SERVICE.includes(path.slice('/api/nectar/'.length)) : path === '/api/nectar/mfa'
  if (request.method !== 'POST') return path === '/app/security' || path === '/app/security/passkey.js'
  return ['/app/security/totp', '/app/security/confirm', '/app/security/verify'].includes(path) || SELF_SERVICE.includes(path.replace(/^\/app\/do\//, ''))
}

// DEV-002: every JSON answer is shaped by the request's dated version, and a
// write carrying an Idempotency-Key runs at most once per key.
async function apiResponse(env: Bindings, actor: Actor, request: Request, url: URL) {
  const path = url.pathname.slice('/api/nectar/'.length)
  const version = requestVersion(actor, request)
  const send = (body: unknown, extra: Record<string, string> = {}) => json(present(version, body), 200, { 'nectar-version': version, ...extra })
  if (request.method === 'POST') {
    const action = Object.hasOwn(actions, path) ? actions[path] : undefined
    if (!action) throw new NectarError('not_found', 404)
    const key = request.headers.get('idempotency-key')
    if (key === null) return send(await action(env, actor, await Input.from(request), request))
    const stored = await idempotent(env, actor, request, key, path, version, async () => await action(env, actor, await Input.from(request), request))
    return send(stored.body, stored.replayed ? { 'idempotent-replayed': 'true' } : {})
  }
  const { name, view, id } = route(path)
  insist(name === 'invoices' || LIST_DOORS.includes(name) || (!url.searchParams.has('limit') && !url.searchParams.has('cursor')), 'not_a_list')
  // Check the reader's family before saying anything about an erased record (GOV-001).
  if (/^proposals\//.test(path)) requireCapability(actor,'read')
  if (/^subscriptions\//.test(path)) requireRead(actor,'subscriptions')
  if (/^invoices\/[^/]+\/lines\//.test(path)) insist(canRead(actor,'reports')||canRead(actor,'invoices'),'forbidden',403)
  if (/^(subscriptions\/|proposals\/|invoices\/[^/]+\/lines\/)/.test(path) && await one(env,'SELECT 1 FROM nc_erased_records WHERE record_id=?',id.split('/')[0])) throw new NectarError('customer_erased',410)
  const result=await view(env, actor, request, id, url)
  return result instanceof Response ? result : send(LIST_DOORS.includes(name) ? paged(result, url, path) : result)
}

async function pageResponse(env: Bindings, actor: Actor, request: Request, url: URL): Promise<Response> {
  const path = url.pathname
  if (request.method === 'POST') {
    const special = Object.hasOwn(postPages, path) ? postPages[path] : undefined
    if (special) {
      await loadShell(env, actor)
      return await special(env, actor, await Input.from(request), url, request)
    }
    const name = path.match(/^\/app\/do\/([\w.]+)$/)?.[1]
    const action = name && Object.hasOwn(actions, name) ? actions[name] : undefined
    if (!action) throw new NectarError('not_found', 404)
    const input = await Input.from(request)
    const returnTo = safeReturnTo(input.text('returnTo', { optional: true, max: 300 }) || '/app', '/app')
    try {
      // An action that answered several lines says in one sentence what became of them.
      const result = await action(env, actor, input, request) as { id?: string; said?: string; status?: string; error_code?: string | null; request?: string; cancellation?: string; next?: { action?: string; body?: { charges?: string[] } } } | null
      return redirect(env, returnTo.replace('{id}', encodeURIComponent(result?.id ?? '')).replace('{left}', leftOf(result?.next?.body?.charges)), 'notice', result?.said
        ?? (result?.status === 'pending' && (result.request || result.cancellation) ? 'Prepared. Nothing changes until this is approved.' : result?.next?.action === 'import.job' ? 'Not finished yet. Check the next step in the move journal.'
          : ['claimed', 'uncertain'].includes(result?.status ?? '') && result?.error_code !== NOT_SENT ? 'No clear answer came back, so it may have gone. Do not repeat it. Look at the record and at the mail or payment service.' : 'Saved.'))
    } catch (error) {
      const { code, status, reason, detail } = failure(error)
      if (status >= 500) throw error
      return redirect(env, returnTo.replace('/{id}', '').replace('?left={left}', ''), 'error', reason && explains(reason) ? reason : code, givenText(detail))
    }
  }
  // The owner sets up the business before anything else.
  if (!await business(env) && path !== '/app/settings' && !path.startsWith('/app/security')) {
    if (actor.role === 'owner') return Response.redirect(`${env.AUTH_ORIGIN}/app/settings`, 303)
    return page('Not ready', actor, h`<div class="first-run"><h1>Nectar is not set up yet</h1><p>The owner needs to enter the business's billing details first.</p></div>`, { showNav: false })
  }
  const found = match(PAGE_DOORS, path)
  await loadShell(env, actor)
  if (!found) throw new NectarError('not_found', 404)
  if (['subscription','upcoming','proposal','setupSource','certificateFile','reportLine'].includes(found.name) && await one(env,'SELECT 1 FROM nc_erased_records WHERE record_id=?',found.id.split('/')[0])) return page('Personal data erased',actor,h`<h1>Personal data erased</h1><p>This source was withdrawn by an approved erasure. Required financial figures remain on their invoice until the retention date.</p><p><a href="/app/erasures">Erasure requests and receipts</a></p>`,{status:410})
  return await pages[found.name](env, actor, request, url, found.id)
}

/** Which of the ticked bills one press did not reach. Short, because a list can be long. */
const leftOf = (charges: string[] = []) => charges.map(charge => charge.slice(0, LEFT_KEY)).join('.')

function redirect(env: Bindings, target: string, key: 'notice' | 'error', value: string, given: string | null = null) {
  const location = new URL(target, env.AUTH_ORIGIN)
  location.searchParams.set(key, value)
  if (given) location.searchParams.set('given', given)
  return new Response(null, { status: 303, headers: { location: location.pathname + location.search + location.hash, 'cache-control': 'no-store' } })
}
