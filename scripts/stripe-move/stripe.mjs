// Reads Stripe. Every request is a GET, except Stripe's own invoice preview,
// which is a POST that creates nothing.
import { setTimeout as wait } from 'node:timers/promises'
import { withoutKeys } from './key.mjs'

const ORIGIN = 'https://api.stripe.com'
const VERSION = '2026-12-16.endive'
/** The last version with GET /v1/invoices/upcoming, the preview a read-only key can always ask for. */
const UPCOMING_VERSION = '2025-02-24.acacia'
const ATTEMPTS = 8

export class StripeRefusal extends Error {
  constructor(status, error, path) {
    super(`Stripe answered ${status} for ${path}: ${withoutKeys(error?.message ?? 'no reason given')}`)
    this.status = status
    this.code = error?.code ?? null
  }
}

export function stripeReader(key) {
  let requests = 0
  async function send(method, path, params = {}, version = VERSION) {
    if (method !== 'GET' && path !== '/v1/invoices/create_preview') throw new Error('This command only reads Stripe')
    const query = new URLSearchParams(params), url = new URL(path, ORIGIN)
    if (method === 'GET') url.search = query
    for (let attempt = 1; ; attempt++) {
      requests++
      let response, body
      try {
        response = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(80_000), headers: { authorization: `Bearer ${key}`, 'stripe-version': version }, ...(method === 'GET' ? {} : { body: query }) })
        body = await response.json()
      } catch (error) {
        if (attempt === ATTEMPTS) throw new Error(`Stripe could not be reached for ${path}: ${withoutKeys(error.cause?.message ?? error.message)}`)
      }
      if (response?.ok && body) return body
      if (response && response.status !== 429 && response.status < 500) throw new StripeRefusal(response.status, body?.error, path)
      if (attempt === ATTEMPTS) throw new StripeRefusal(response?.status, body?.error, path)
      await wait(Math.min(250 * 2 ** attempt, 15_000) * (0.5 + Math.random() / 2))
    }
  }

  /** Every row of a list, to its end. A row that turns up on two pages is kept once, as last read. */
  async function list(path, params = {}, first = null) {
    const rows = new Map((first?.data ?? []).map(row => [row.id, row]))
    for (let more = first ? first.has_more : true; more;) {
      const last = [...rows.keys()].at(-1), page = await send('GET', path, { ...params, limit: 100, ...(last ? { starting_after: last } : {}) })
      if (page.has_more && !page.data.some(row => !rows.has(row.id))) throw new Error(`Stripe says ${path} goes on, and sent nothing new. Run this again.`)
      for (const row of page.data) { rows.delete(row.id); rows.set(row.id, row) }
      more = page.has_more
    }
    return [...rows.values()]
  }

  // Which of Stripe's two previews this key may ask for, found at the first question.
  let door = null
  const doors = {
    'POST /v1/invoices/create_preview': subscription => send('POST', '/v1/invoices/create_preview', { subscription }),
    'GET /v1/invoices/upcoming': subscription => send('GET', '/v1/invoices/upcoming', { subscription }, UPCOMING_VERSION),
  }
  /** The next invoice Stripe would raise for a subscription, or null where it would raise none. */
  async function nextInvoice(subscription) {
    const [current, readOnly] = Object.keys(doors)
    door ??= doors[current](subscription).then(() => current, error => error.status === 403 ? readOnly : current)
    try { return await doors[await door](subscription) }
    catch (error) { if (error.code === 'invoice_upcoming_none') return null; throw error }
  }

  return { list, nextInvoice, read: (path, params) => send('GET', path, params), get requests() { return requests }, previewDoor: () => door }
}
