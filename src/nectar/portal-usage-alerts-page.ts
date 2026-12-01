import type { Bindings } from '../auth.server'
import { localDate } from './dates'
import { customerText } from './locale'
import type { CustomerSession } from './portal-session'
import { portalUsageAlert, portalUsageAlerts } from './usage-alerts'
import { h, hidden } from './ui/html'

export async function portalUsageAlertsPage(env: Bindings, session: CustomerSession, link: (path: string) => string, timezone: string, id?: string) {
  const L = customerText(session.language, session.currency), route = '/portal/usage-alerts'
  const heading = L.t('portal.usageAlerts.heading')
  const field = (value = '') => h`<label>${L.t('portal.usageAlerts.threshold')}
    <input name="threshold" type="number" inputmode="decimal" min="0.000001" max="999999999999.999999" step="0.000001" required value="${value}">
  </label>`
  const status = (alert: Omit<Awaited<ReturnType<typeof portalUsageAlert>>, 'crossings'>) => L.t(
    alert.crossed ? 'portal.usageAlerts.crossed' : 'portal.usageAlerts.progress',
    { used: L.percent(alert.used), threshold: L.percent(alert.threshold), unit: alert.meter.unit_label })
  if (id) {
    const alert = await portalUsageAlert(env, session, id)
    return h`<p><a href="${link(route)}">${heading}</a></p><h1>${alert.meter.name}</h1>
      <section class="card"><p>${status(alert)}</p><p>${L.t('portal.usageAlerts.editHelp')}</p>
        <form method="post" action="${link(`${route}/${alert.id}`)}">
          ${hidden('revision', alert.revision)}${field(alert.threshold)}
          <button>${L.t('portal.usageAlerts.save')}</button>
        </form>
      </section>
      ${alert.crossings.length ? h`<section class="card"><h2>${L.t('portal.usageAlerts.history')}</h2><ul>
        ${alert.crossings.map(crossing => h`<li>${L.day(localDate(crossing.crossedAt, timezone))} · ${L.t('portal.usageAlerts.crossed', {
          used: L.percent(crossing.used), threshold: L.percent(crossing.threshold), unit: alert.meter.unit_label })}</li>`)}
      </ul></section>` : ''}`
  }
  const { alerts, meters } = await portalUsageAlerts(env, session)
  return h`<p><a href="${link('/portal')}">${L.t('portal.back')}</a></p><h1>${heading}</h1>
    <p>${L.t('portal.usageAlerts.help')}</p>
    ${alerts.map(alert => h`<section class="card"><h2><a href="${link(`${route}/${alert.id}`)}">${alert.meter.name}</a></h2>
      <p>${status(alert)}</p></section>`)}
    ${meters.length ? h`<section class="card"><h2>${L.t('portal.usageAlerts.new')}</h2>
      <form method="post" action="${link(route)}">
        <label>${L.t('portal.usageAlerts.meter')} <select name="meter" required>
          ${meters.map(meter => h`<option value="${meter.id}">${meter.name} (${meter.unit_label})</option>`)}
        </select></label>
        ${field()}
        <button>${L.t('portal.usageAlerts.save')}</button>
      </form>
    </section>` : !alerts.length ? h`<p>${L.t('portal.usageAlerts.empty')}</p>` : ''}`
}
