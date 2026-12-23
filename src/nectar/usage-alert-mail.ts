import type { Bindings } from '../auth.server'
import { all, now, one, stmt } from './core'
import { decimalText } from './decimal'
import { customerText } from './locale'
import { customerMail } from './mail-kinds'
import { esc } from './ui/html'

export async function deliverPendingUsageAlertMail(env: Bindings) {
  const pending = await all<{ id: string }>(env, `SELECT id FROM nc_usage_alert_mail
    WHERE status='pending' ORDER BY updated_at,id LIMIT 100`)
  for (const { id } of pending) {
    // A lost provider response may already represent a send. Keep the claim
    // durable and let subsequent ticks process only unclaimed mail.
    const claimed = await stmt(env, `UPDATE nc_usage_alert_mail SET status='sending',updated_at=?
      WHERE id=? AND status='pending' RETURNING id`, now(), id).first()
    if (!claimed) continue
    const row = await one(env, `SELECT o.recipient,x.limit_micros,x.used_micros,c.language,m.name,m.unit_label
      FROM nc_usage_alert_mail o JOIN nc_usage_alert_crossings x ON x.id=o.id
      JOIN nc_usage_alerts a ON a.id=x.alert_id JOIN nc_meters m ON m.id=a.meter_id
      JOIN nc_customers c ON c.id=o.customer_id
      WHERE o.id=? AND c.status='active' AND c.erased_at IS NULL AND o.recipient=c.billing_email`, id)
    let status = 'suppressed', provider: string | null = null
    if (row) {
      status = 'failed'
      const mail = customerMail(env, 'usage_alert')
      if (mail && env.MAIL_FROM) {
        const L = customerText(row.language)
        const message = L.t('portal.usageAlerts.mailBody', {
          meter: row.name, unit: row.unit_label,
          threshold: L.percent(decimalText(BigInt(row.limit_micros))),
          used: L.percent(decimalText(BigInt(row.used_micros))),
        })
        status = 'uncertain'
        try {
          const result = await mail.send({ deliveryId: `usage-alert-${id}`, from: env.MAIL_FROM, to: [row.recipient],
            subject: L.t('portal.usageAlerts.mailSubject'), text: message, html: `<p>${esc(message)}</p>`,
            headers: { 'Auto-Submitted': 'auto-generated' } })
          status = result.status === 'accepted' ? 'accepted' : result.status === 'development' ? 'suppressed'
            : ['failed', 'rejected', 'rate_limited'].includes(result.status) ? 'failed' : 'uncertain'
          provider = result.providerMessageId ?? null
        } catch { /* The claim prevents another send when acceptance is unknown. */ }
      }
    }
    await stmt(env, `UPDATE nc_usage_alert_mail SET status=?,provider_ref=?,updated_at=?
      WHERE id=? AND status='sending'`, status, provider, now(), id).run()
  }
}
