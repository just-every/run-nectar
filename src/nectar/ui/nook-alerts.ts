import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { requireBusiness } from '../business'
import { nookAlertSettings } from '../notification-nook'
import { NOOK_ALERTS, nookAlertForReview, nookReviewPath } from '../notifications'
import { runPage } from './billing'
import { field, form, h, page, table, when } from './html'

const settingsPath = '/app/settings/nook-alerts'
const deliveryLabels: Record<string, string> = {
  pending: 'Waiting to send',
  sending: 'Sending',
  accepted: 'Accepted by Nook',
  rejected: 'Delivery refused',
  uncertain: 'Delivery could not be confirmed',
  stopped: 'Stopped after a destination change',
}

export async function nookAlertSettingsPage(env: Bindings, actor: Actor, url: URL) {
  const { destination, deliveries } = await nookAlertSettings(env, actor)
  return page('Nook billing alerts', actor, h`<h1>Nook billing alerts</h1>
    <section class="card"><h2>Destination</h2>
      <p>In your Nook workspace, open You → Team → Notification apps. Approve a billing alerts app for the channel you want to use and copy that channel’s token.</p>
      <p>Nectar posts a short alert and a signed-in review link for failed automatic payments and prepared bill runs with exceptions.</p>
      ${destination ? h`<p>Connected to channel <strong>${destination.channel}</strong> at ${destination.origin}. Changing the destination stops queued alerts.</p>` : h`<p>Nook alerts are off.</p>`}
      ${form('nook.alerts.configure', settingsPath, h`${field('Nook workspace origin', 'origin', { type: 'url', value: destination?.origin, hint: 'For example, https://chat.example.com.' })}
        ${field('Nook channel ID', 'channel', { value: destination?.channel })}
        ${field('Channel token', 'token', { type: 'password' })}`, destination ? 'Replace destination' : 'Connect Nook', { primary: true })}
      ${destination ? form('nook.alerts.disconnect', settingsPath, '', 'Disconnect Nook', { secondary: true }) : ''}
    </section>
    <section class="card"><h2>Recent deliveries</h2>
      ${table(['Alert', 'Status', 'Attempts'], deliveries.map(delivery => [
        h`<a href="${nookReviewPath(delivery.id)}">${NOOK_ALERTS[delivery.event]}</a>`,
        deliveryLabels[delivery.status], delivery.delivery_attempts,
      ]), { empty: 'No Nook alerts recorded.' })}
    </section>`, { current: '/app/settings', url })
}

export async function nookAlertReviewPage(env: Bindings, actor: Actor, id: string, url: URL) {
  const alert = await nookAlertForReview(env, actor, id)
  if (alert.event === 'billrun_exceptions') return runPage(env, actor, alert.run, url)

  const { attempt } = alert
  const { timezone } = await requireBusiness(env)
  return page('Failed payment attempt', actor, h`<h1>Failed payment attempt</h1>
    <section class="card">
      <dl><dt>Attempt</dt><dd>${attempt.attempt}</dd>
        <dt>Attempted at</dt><dd>${when(attempt.attempted_at, timezone)}</dd>
        <dt>Processor reason</dt><dd>${attempt.decline_code}</dd></dl>
      <p><a href="/app/invoices/${attempt.invoice_id}">Open invoice ${attempt.number}</a></p>
    </section>`, { current: '/app/billing', url })
}
