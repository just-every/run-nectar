import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { all, commit, one, stmt } from './core'
import { money } from './decimal'
import type { NexusAlert, NexusRule } from './tax-nexus'
import { esc } from './ui/html'

type PendingAlert = NexusAlert & Pick<NexusRule, 'state' | 'starts_on' | 'ends_on'> & { entity_name: string | null }

export async function deliverNexusAlerts(env: Bindings) {
  const alerts = await all<PendingAlert>(env, `SELECT a.*,r.state,r.starts_on,r.ends_on,e.legal_name AS entity_name
    FROM nc_tax_nexus_alerts a JOIN nc_tax_nexus_rules r ON r.id=a.rule_id
    LEFT JOIN nc_billing_entities e ON e.id=r.billing_entity_id
    WHERE a.delivery_status='pending' ORDER BY a.recorded_at,a.milestone LIMIT 100`)
  for (const alert of alerts) {
    // A claimed send may have reached the provider even if the Worker stops.
    const claimed = await one(env, `UPDATE nc_tax_nexus_alerts SET delivery_status='sending'
      WHERE rule_id=? AND milestone=? AND delivery_status='pending' RETURNING rule_id`, alert.rule_id, alert.milestone)
    if (!claimed) continue
    const recipient = await one<{ email: string }>(env, `SELECT m.email FROM nc_members m JOIN oa_operators o ON o.email=m.email
      WHERE m.status='active' AND m.role='owner' AND o.status='active' AND o.role='owner' AND m.email=?
      AND EXISTS(SELECT 1 FROM nc_tax_nexus_rules WHERE id=? AND registered=0)`, env.OWNER_EMAIL?.trim().toLowerCase() ?? '', alert.rule_id)
    const mail = operatorMail(env)
    let status = 'suppressed'
    if (recipient && mail && env.MAIL_FROM) {
      const subject = `${alert.state} economic nexus reached ${alert.milestone}%`
      const salesTarget = alert.sales_threshold_cents === null ? '' : ` of ${money(alert.sales_threshold_cents, 'USD')}`
      const transactionTarget = alert.transaction_threshold === null ? '' : ` of ${alert.transaction_threshold}`
      const entity = alert.entity_name ? `${alert.entity_name}. ` : ''
      const figures = `${entity}${alert.state}, ${alert.starts_on} through ${alert.ends_on}. USD sales before tax: ${money(alert.sales_cents, 'USD')}${salesTarget}. Transactions: ${alert.transactions}${transactionTarget}.`
      const link = new URL(`/app/reports/tax-nexus#${alert.rule_id}`, env.AUTH_ORIGIN).href
      try {
        const result = await mail.send({ deliveryId: `tax-nexus-${alert.rule_id}-${alert.milestone}`,
          from: env.MAIL_FROM, to: [recipient.email], subject,
          text: `${figures}\n\nSign in to see economic nexus: ${link}`,
          html: `<p>${esc(figures)}</p><p><a href="${esc(link)}">Sign in to see economic nexus</a></p>`,
          headers: { 'Auto-Submitted': 'auto-generated' } })
        status = result.status === 'development' ? 'suppressed' : result.status === 'rate_limited' ? 'rejected' : result.status
      } catch { status = 'uncertain' }
    }
    await commit(env, [stmt(env, 'UPDATE nc_tax_nexus_alerts SET delivery_status=? WHERE rule_id=? AND milestone=?',
      status, alert.rule_id, alert.milestone)],
    { actor: 'system:tax-nexus', action: 'tax.nexus.delivery', subject: alert.rule_id, detail: { milestone: alert.milestone, status } })
  }
}
