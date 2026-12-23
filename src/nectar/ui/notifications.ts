import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { notifications } from '../notifications'
import { ALERT_LABELS } from '../notification-mail'
import { quantityText } from '../decimal'
import { operatorUsageAlerts } from '../usage-alerts'
import { check, form, h, table } from './html'

export async function notificationSection(env: Bindings, actor: Actor) {
  if (actor.kind !== 'member') return ''
  const { preferences: p, deliveries } = await notifications(env,actor)
  const usageAlerts = await operatorUsageAlerts(env, actor)
  return h`<section class="card" aria-labelledby="notifications"><h2 id="notifications">Your email notifications</h2>
    <p class="hint">Choose emails for your own account. Alerts require your current access. New alert emails contain an event and a signed-in link; mention emails include the note. Provider acceptance does not confirm mailbox delivery.</p>
    ${form('notification.preferences','/app/more',h`${check('@-mentions','mentions',{checked:p.mentions})}${check('Payments that do not match an invoice balance','payment_mismatch',{checked:p.payment_mismatch})}${check('Bill-run exceptions waiting, and approved bills that did not go out','billrun_exceptions',{checked:p.billrun_exceptions})}${check('Proposals awaiting approval','proposals',{checked:p.proposals})}${check('Failed outbound webhook deliveries','webhook_failure',{checked:p.webhook_failure})}${check('Customer invoice disputes','disputes',{checked:p.disputes})}`, 'Save email preferences')}
    <p class="hint">Payment alerts reach members who can read and record payments. Bill-run and proposal alerts reach members who can read and approve them. Outbound failure and customer dispute alerts reach current owners and finance members.</p>
    <h3>Your recent alert emails</h3>${table(['Event','Outcome'],deliveries.map(d=>[h`<a href="${d.href}">${ALERT_LABELS[d.event as keyof typeof ALERT_LABELS]}</a>`,d.status === 'accepted' ? 'Email accepted by provider' : d.status === 'sending' ? 'Outcome unknown; not retried' : d.status === 'suppressed' ? 'Email suppressed' : `Email ${d.status}`]),{empty:'No alert emails recorded.'})}</section>
    ${usageAlerts.length ? h`<section class="card" aria-labelledby="usage-alerts"><h2 id="usage-alerts">Customer usage alerts</h2>
      ${table(['Customer', 'Meter', 'Threshold', 'Usage at crossing', 'Recorded (UTC)'], usageAlerts.map(alert => [
        h`<a href="/app/customers/${alert.customer}">${alert.customerName}</a>`, alert.meter,
        quantityText(alert.threshold), quantityText(alert.used), new Date(alert.crossedAt).toISOString().slice(0, 10),
      ]))}</section>` : ''}`
}
