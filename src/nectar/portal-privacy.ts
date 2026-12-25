import type { Bindings } from '../auth.server'
import type { CustomerSession } from './portal-session'
import { clockInstant } from './clock'
import { insist, all, guard, one } from './core'
import { Input } from './input'
import { recordErasureRequest } from './erasure-requests'
import { customerText } from './locale'
import { h } from './ui/html'

export async function portalPrivacyRequest(request: Request, env: Bindings, session: CustomerSession) {
  insist(request.headers.get('origin') === session.origin, 'forbidden', 403)
  const input = await Input.from(request)
  input.only(['confirm'])
  insist(input.text('confirm') === 'yes', 'erasure_confirmation_required')
  // One request a day waits for its confirmation mail. Asking again meanwhile,
  // or twice at once, shows that one, unless its mail could not be sent.
  const waiting = `SELECT 1 FROM nc_erasure_requests r JOIN nc_customers c ON c.id=r.customer_id AND c.revision=r.customer_revision
    WHERE r.customer_id=? AND r.status='pending' AND r.requested_at>? AND r.requested_by LIKE 'customer:portal:%' AND r.mail_status IN ('sending','accepted','suppressed','uncertain')`, same = [session.customer, clockInstant(env) - 86400000]
  try {
    await recordErasureRequest(env, session.customer, `customer:portal:${session.jti}`, '', [guard(env, 'privacy_request_waiting', `NOT EXISTS(${waiting})`, ...same)])
  } catch (error) { if (!await one(env, waiting, ...same)) throw error }
  const url = new URL(request.url)
  url.pathname = '/portal/privacy'
  return new Response(null, { status: 303, headers: { location: url.href } })
}

export async function portalPrivacy(env: Bindings, session: CustomerSession, link: (path: string) => string) {
  const L = customerText(session.language,session.currency)
  // Never reuse the operator request projection: it contains other customers,
  // verification evidence, private recipients, tokens and approval identities.
  const requests = await all(env, 'SELECT status,mail_status FROM nc_erasure_requests WHERE customer_id=? ORDER BY requested_at DESC', session.customer)
  return h`<h1>${L.t('portal.privacy.heading')}</h1><p>${L.t('erasure.confirm.body')}</p>
    <p><a href="${link('/portal')}">${L.t('portal.back')}</a></p>
    ${requests.map(row => h`<section class="card"><h2>${L.t(row.status === 'verified' ? 'erasure.verified' : 'portal.privacy.pending')}</h2><p>${L.t(`portal.privacy.mail.${row.mail_status === 'sending' ? 'uncertain' : row.mail_status}`)}</p></section>`)}
    <form method="post" action="${link('/portal/privacy')}"><button name="confirm" value="yes">${L.t('portal.privacy.request')}</button></form>`
}
