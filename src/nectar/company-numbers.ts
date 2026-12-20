// Company numbers: with MAIL_PROVIDER=rer, each first paid start, applied payment and refund is reported once to the
// Business relay's events door (new URL('events', MAIL_RELAY_URL), Bearer MAIL_API_KEY). A fact is marked only when
// the relay answered for good (201 recorded, 200 duplicate, or a refusal no resend can change); anything else ends
// the tick and the next tick sends the same idempotency key again. Events carry no names, addresses or raw ids.
import type { Bindings } from '../auth.server'
import { clockInstant } from './clock'
import { b64url } from './mfa-crypto'
import { cashRefunds } from './processor-reports'

type Fact = { source: string; reservation?: string; event: Record<string, unknown> }
const BATCH = 30

// A customer's first payment applied to an issued invoice with a positive total, as nectar.billing.summary counts
// paid starts (imported accounts may have paid before they moved in, so they are left out there and here).
const starts = `SELECT account,payment,at FROM (SELECT i.customer_id AS account,al.payment_id AS payment,al.allocated_at AS at,
  row_number() OVER (PARTITION BY i.customer_id ORDER BY al.allocated_at,al.payment_id) AS position
  FROM nc_allocations al JOIN nc_invoices i ON i.id=al.invoice_id AND i.issued_at IS NOT NULL
  AND i.total_cents>0 JOIN nc_customers c ON c.id=i.customer_id WHERE c.origin<>'import')
  WHERE position=1 AND at>?1 AND NOT EXISTS(SELECT 1 FROM nc_company_number_reports WHERE source='start:'||payment)
  ORDER BY at,payment LIMIT ${BATCH}`
// First application dates the entire payment. Further allocations, including
// recovery allocations, do not create another receipt.
export const appliedPayments = `SELECT p.id,p.amount_cents AS amount,p.currency,MIN(a.allocated_at) AS at
  FROM nc_payments p JOIN nc_allocations a ON a.payment_id=p.id GROUP BY p.id`
const payments = `SELECT id,amount,currency,at FROM (${appliedPayments})
  WHERE at>?1 AND NOT EXISTS(SELECT 1 FROM nc_company_number_reports WHERE source='payment:'||id)
  ORDER BY at,id LIMIT ${BATCH}`
// A native refund may already be pending at the relay under its 0173 row ID.
// For a processor-only refund reserve the account/refund identity in the same
// snapshot as selection. A subsequent native match must retry those same bytes.
// The pending namespace (status 0) is never an acknowledgement.
const refunds = `SELECT id,native_id,amount,currency,at FROM (${cashRefunds})
  WHERE consistent AND (at>?1 OR EXISTS(SELECT 1 FROM nc_company_number_reports WHERE source='pending-refund:'||id))
  AND NOT EXISTS(SELECT 1 FROM nc_company_number_reports WHERE source IN ('refund:'||id,'refund:'||native_id))
  ORDER BY at,id LIMIT ${BATCH}`
const reserveRefunds = `INSERT OR IGNORE INTO nc_company_number_reports(source,http_status,reported_at)
  SELECT 'pending-refund:'||id,0,?2 FROM (${refunds}) WHERE native_id IS NULL`
const refundKeys = `SELECT CASE WHEN p.source IS NULL THEN r.native_id ELSE r.id END AS id,
  p.source AS reservation,r.amount,r.currency FROM (${refunds}) r
  LEFT JOIN nc_company_number_reports p ON p.source='pending-refund:'||r.id ORDER BY r.at,r.id`

async function key(prefix: string, id: string) {
  return `${prefix}-${b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id))))}`
}

async function facts(env: Bindings, since: number): Promise<Fact[]> {
  const [started, paid, , refunded] = await env.DB.batch([
    env.DB.prepare(starts).bind(since), env.DB.prepare(payments).bind(since),
    env.DB.prepare(reserveRefunds).bind(since, clockInstant(env)), env.DB.prepare(refundKeys).bind(since),
  ])
  const list: Fact[] = []
  for (const row of started.results as { account: string; payment: string }[])
    list.push({ source: `start:${row.payment}`, event: { type: 'billing.paid_start', idempotency_key: await key('start', row.account) } })
  for (const [type, prefix, result] of [['billing.payment', 'pay', paid], ['billing.refund', 'refund', refunded]] as const)
    for (const row of result.results as { id: string; reservation?: string; amount: number; currency: string }[])
      list.push({ reservation: row.reservation, source: `${prefix === 'pay' ? 'payment' : 'refund'}:${row.id}`,
        event: { type, amount_minor: row.amount, currency: row.currency, idempotency_key: await key(prefix, row.id) } })
  return list
}

// Done: recorded, duplicate, or a refusal the same event can never pass (invalid, too large, a key conflict).
async function settled(response: Response) {
  if ([200, 201, 400, 413].includes(response.status)) return true
  if (response.status !== 409) return false
  const body = await response.json().catch(() => null) as { code?: string } | null
  return body?.code !== undefined && body.code !== 'business_paused'
}

export async function reportCompanyNumbers(env: Bindings) {
  if (env.MAIL_PROVIDER !== 'rer') return { reported: 0 }
  await env.DB.prepare('INSERT OR IGNORE INTO nc_company_number_start(id,started_at) VALUES(1,?)').bind(clockInstant(env)).run()
  const { started_at: since } = (await env.DB.prepare('SELECT started_at FROM nc_company_number_start WHERE id=1').first<{ started_at: number }>())!
  let reported = 0
  for (const fact of await facts(env, since)) {
    let response: Response
    try {
      response = await fetch(new URL('events', env.MAIL_RELAY_URL), {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
        headers: { authorization: `Bearer ${env.MAIL_API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(fact.event),
      })
    } catch {
      break
    }
    const done = await settled(response)
    await response.body?.cancel().catch(() => undefined)
    if (!done) break
    const record = env.DB.prepare('INSERT OR IGNORE INTO nc_company_number_reports(source,http_status,reported_at) VALUES(?,?,?)')
      .bind(fact.source, response.status, clockInstant(env))
    if (fact.reservation) {
      await env.DB.batch([record, env.DB.prepare('DELETE FROM nc_company_number_reports WHERE source=?').bind(fact.reservation)])
    } else await record.run()
    reported++
  }
  return { reported }
}
