import type { Bindings } from '../auth.server'
import { actorLabel, requireOwner, type Actor } from './actor'
import { clockInstant } from './clock'
import { all, commit, insist, newId, one, stmt } from './core'
import type { Input } from './input'
import { requireFreshFactor } from './mfa'
import { seal, unseal } from './mfa-crypto'
import { NOOK_ALERTS, nookReviewPath, type NookEvent } from './notifications'
import { webhookUrl } from './webhooks'

function nookOrigin(env: Bindings, value: string) {
  let url: URL
  try { url = new URL(value) } catch { insist(false, 'invalid_nook_origin') }
  insist(!url.username && !url.password && !url.search && !url.hash && url.pathname === '/', 'invalid_nook_origin')
  if (env.AUTH_LOCAL === 'true' && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url.origin
  try { webhookUrl(url.href) } catch { insist(false, 'invalid_nook_origin') }
  return url.origin
}

export async function nookAlertSettings(env: Bindings, actor: Actor) {
  requireOwner(actor)
  return {
    destination: await one<{ origin: string; channel: string }>(env, 'SELECT origin,channel FROM nc_nook_alert_destination WHERE singleton=1'),
    deliveries: await all<{ id: string; event: NookEvent; status: string; delivery_attempts: number }>(env,
      `SELECT a.id,a.event,a.delivery_attempts,
        CASE WHEN d.revision IS NULL AND a.status IN ('pending','sending') THEN 'stopped' ELSE a.status END AS status
        FROM nc_nook_alerts a LEFT JOIN nc_nook_alert_destination d ON d.revision=a.destination_revision
        ORDER BY a.updated_at DESC,a.id LIMIT 20`),
  }
}

export async function configureNookAlerts(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  input.only(['origin', 'channel', 'token', 'returnTo'])
  insist(env.MFA_KEY, 'mfa_key_missing', 409)
  const origin = nookOrigin(env, input.text('origin', { max: 500 }))
  const channel = input.text('channel', { max: 128 })
  const token = input.text('token', { max: 512 })
  insist(/^[\w-]+$/.test(channel), 'invalid_nook_channel')
  insist(/^[A-Za-z0-9._~+\/=-]+$/.test(token), 'invalid_nook_token')
  const revision = newId()
  const sealed = await seal(env.MFA_KEY, new TextEncoder().encode(token), `nook-alerts:${revision}`)
  await commit(env, [stopNookDeliveries(env), stmt(env, `INSERT INTO nc_nook_alert_destination(singleton,revision,origin,channel,token_sealed)
    VALUES(1,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,origin=excluded.origin,channel=excluded.channel,token_sealed=excluded.token_sealed`,
  revision, origin, channel, sealed)], { actor: actorLabel(actor), action: 'nook.alerts.configure', subject: revision, detail: { origin, channel } })
  return { origin, channel }
}

export async function disconnectNookAlerts(env: Bindings, actor: Actor, input: Input) {
  requireOwner(actor)
  await requireFreshFactor(env, actor)
  input.only(['returnTo'])
  await commit(env, [stopNookDeliveries(env), stmt(env, 'DELETE FROM nc_nook_alert_destination WHERE singleton=1')],
    { actor: actorLabel(actor), action: 'nook.alerts.disconnect', subject: 'destination' })
  return { connected: false }
}

function stopNookDeliveries(env: Bindings) {
  return stmt(env, "UPDATE nc_nook_alerts SET status='stopped',updated_at=? WHERE status IN ('pending','sending')", clockInstant(env))
}

const pendingDelivery = "status IN ('pending','sending') AND next_at<=?"
type Delivery = {
  id: string; event: NookEvent; review_origin: string; delivery_attempts: number;
  revision: string; origin: string; channel: string; token_sealed: string;
}

export async function deliverPendingNookAlerts(env: Bindings) {
  const due = await all<Delivery>(env, `SELECT a.id,a.event,a.review_origin,a.delivery_attempts,d.revision,d.origin,d.channel,d.token_sealed
    FROM nc_nook_alerts a JOIN nc_nook_alert_destination d ON d.revision=a.destination_revision
    WHERE ${pendingDelivery} ORDER BY a.next_at,a.id LIMIT 20`, clockInstant(env))
  for (const delivery of due) {
    const at = clockInstant(env), attempt = delivery.delivery_attempts + 1
    // A lease makes overlapping cron dispatches safe. A lost response or an
    // interrupted Worker retries the same body and Nook client key.
    const taken = await one<{ id: string }>(env, `UPDATE nc_nook_alerts SET status='sending',delivery_attempts=?,next_at=?,updated_at=?
      WHERE id=? AND delivery_attempts=? AND ${pendingDelivery}
        AND EXISTS(SELECT 1 FROM nc_nook_alert_destination WHERE revision=?)
        AND (invoice_id IS NULL OR EXISTS(SELECT 1 FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
          WHERE i.id=nc_nook_alerts.invoice_id AND c.erased_at IS NULL))
      RETURNING id`, attempt, at + 120_000, at, delivery.id, delivery.delivery_attempts, at, delivery.revision)
    if (!taken) continue

    const outcome = await postNookAlert(env, delivery)
    const delay = Math.min(3_600_000, Math.max(60_000 * 2 ** Math.min(attempt - 1, 6), outcome.retryAfter ?? 0))
    const status = outcome.status === 'uncertain' && attempt < 8 ? 'pending' : outcome.status
    await stmt(env, "UPDATE nc_nook_alerts SET status=?,next_at=?,updated_at=? WHERE id=? AND status='sending' AND delivery_attempts=?",
      status, at + delay, clockInstant(env), delivery.id, attempt).run()
  }
}

async function postNookAlert(env: Bindings, delivery: Delivery): Promise<{ status: 'accepted' | 'rejected' | 'uncertain'; retryAfter?: number }> {
  try {
    const token = await unseal(env.MFA_KEY, delivery.token_sealed, `nook-alerts:${delivery.revision}`)
    if (!token) return { status: 'rejected' }
    const origin = nookOrigin(env, delivery.origin)
    const path = `/api/notification-destinations/${encodeURIComponent(delivery.channel)}/messages`
    const body = `${NOOK_ALERTS[delivery.event]}. Review in Nectar: ${delivery.review_origin}${nookReviewPath(delivery.id)}`
    const response = await fetch(origin + path, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5_000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${new TextDecoder().decode(token)}`, 'idempotency-key': delivery.id },
      body: JSON.stringify({ body }),
    })
    if (!response.ok) {
      const retryAfter = Number(response.headers.get('retry-after')) * 1_000
      await response.body?.cancel()
      return response.status === 429 || response.status >= 500
        ? { status: 'uncertain', retryAfter: Number.isFinite(retryAfter) ? retryAfter : 0 }
        : { status: 'rejected' }
    }
    const answer = await response.json<{ receipt?: { id?: string } }>()
    return { status: typeof answer?.receipt?.id === 'string' && answer.receipt.id ? 'accepted' : 'uncertain' }
  } catch {
    return { status: 'uncertain' }
  }
}
