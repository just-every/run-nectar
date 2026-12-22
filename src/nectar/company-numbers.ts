// Freeze the exact minimized wire before contacting Business. Status zero is
// pending, including after a lost acknowledgement. Only the installation's
// reporting state changes here, never the accounting evidence.
import type { Bindings } from '../auth.server'
import { clockInstant } from './clock'
import { b64url } from './mfa-crypto'
import { countsRealMoneyOnly, testPayments } from './payment-mode'
import { collectionRefunds } from './processor-reports'

type Fact = { source: string; body: string }
type Candidate = { source: string; id: string; at: number; legacy: number; amount: number; currency: string }
const BATCH = 30

// Once the company takes real money (payment-mode.ts), test payments are no longer reported.
// Count the first application to a positive issued invoice once per
// non-imported account, even when the payment that wins a tie changes.
const starts = (real: boolean) => `SELECT 'start:'||payment AS source,account AS id,at,prior_status IS NOT NULL AS reserved
  FROM nc_company_paid_starts WHERE at>?1 AND coalesce(prior_status,0)=0 AND NOT frozen ${real ? `AND payment NOT IN (${testPayments})` : ''}`
// First application dates the entire payment. Further allocations, including
// recovery allocations, do not create another receipt.
export const appliedPayments = `SELECT p.id,p.amount_cents AS amount,p.currency,MIN(a.allocated_at) AS at
  FROM nc_payments p JOIN nc_allocations a ON a.payment_id=p.id GROUP BY p.id`
const payments = (real: boolean) => `SELECT 'payment:'||id AS source,id,amount,currency,at,0 AS reserved FROM (${appliedPayments}) WHERE at>?1 ${real ? `AND id NOT IN (${testPayments})` : ''}`
// Use the account/refund identity as the local fence in both arrival
// orders. Wire keys still use the native ID unless 0173 already reserved
// the processor identity. Respect acknowledgements under either name.
const refunds = (real: boolean) => `SELECT 'refund:'||r.id AS source,
  CASE WHEN p.source IS NULL THEN coalesce(r.native_id,r.id) ELSE r.id END AS id,
  r.native_id,r.amount,r.currency,r.effective_at AS at,p.source IS NOT NULL AS reserved
  FROM (${collectionRefunds}) r
  LEFT JOIN nc_company_number_reports p ON p.source='pending-refund:'||r.id
  WHERE r.consistent AND (r.effective_at>?1 OR p.source IS NOT NULL)
  AND NOT EXISTS(SELECT 1 FROM nc_company_number_reports WHERE source='refund:'||r.native_id)
  ${real ? `AND (r.payment_id IS NULL OR r.payment_id NOT IN (${testPayments}))` : ''}`

// Before the first upgraded tick any outstanding 0173 candidate could
// already have reached Business. Mark the whole backlog, even beyond one
// batch. Processor-only retries always have their own explicit reservation.
async function preserveLegacy(db: D1Database, since: number, now: number) {
  await db.batch([
    ...[starts(false), payments(false), `SELECT * FROM (${refunds(false)}) WHERE native_id IS NOT NULL`].map(query =>
      db.prepare(`INSERT OR IGNORE INTO nc_company_number_reports(source,http_status,reported_at)
        SELECT source,0,?2 FROM (${query}) WHERE (SELECT legacy_pending FROM nc_company_number_start WHERE id=1)`).bind(since, now)),
    db.prepare('UPDATE nc_company_number_start SET legacy_pending=0 WHERE id=1'),
  ])
}

const reports = [
  { query: starts, type: 'billing.paid_start', prefix: 'start' },
  { query: payments, type: 'billing.payment', prefix: 'pay' },
  { query: refunds, type: 'billing.refund', prefix: 'refund' },
] as const

async function key(prefix: string, id: string) {
  return `${prefix}-${b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id))))}`
}

async function facts(db: D1Database, since: number, now: number, real: boolean): Promise<Fact[]> {
  const day = new Date(now).toISOString().slice(0, 10)
  const pending = db.prepare(`SELECT source,pending_body AS body FROM nc_company_number_reports
    WHERE http_status=0 AND pending_body IS NOT NULL AND coalesce(json_extract(pending_body,'$.source_day'),'')<=?
    ORDER BY reported_at,rowid LIMIT ${BATCH * 3}`).bind(day)
  // Drain retries before taking another batch, including after a restart.
  const queued = await pending.all<Fact>()
  if (queued.results.length) return queued.results

  const results = await db.batch<Candidate>(reports.map(({ query }) => db.prepare(`
    SELECT f.*,(p.source IS NOT NULL OR f.reserved) AS legacy
    FROM (${query(real)}) f LEFT JOIN nc_company_number_reports p ON p.source=f.source
    WHERE f.at<=?2 AND (p.source IS NULL OR (p.http_status=0 AND p.pending_body IS NULL))
    ORDER BY f.at,f.id LIMIT ${BATCH}`).bind(since, now)))
  const list: Fact[] = []
  for (const [index, { type, prefix }] of reports.entries()) {
    for (const row of results[index].results) {
      const money = prefix === 'start' ? {} : { amount_minor: row.amount, currency: row.currency }
      const body = JSON.stringify({ type, ...money, idempotency_key: await key(prefix, row.id),
        source_day: row.legacy ? undefined : new Date(row.at).toISOString().slice(0, 10) })
      list.push({ source: row.source, body })
    }
  }
  if (!list.length) return []
  // Concurrent ticks may select opposite sides of native reconciliation.
  // Only the first writer chooses the bytes. Always send the stored winner.
  const [, , selected] = await db.batch<Fact>([
    db.prepare(`INSERT INTO nc_company_number_reports(source,http_status,reported_at,pending_body)
      SELECT json_extract(value,'$.source'),0,?1,json_extract(value,'$.body') FROM json_each(?2) WHERE true
      ON CONFLICT(source) DO UPDATE SET pending_body=excluded.pending_body
        WHERE http_status=0 AND pending_body IS NULL`).bind(now, JSON.stringify(list)),
    db.prepare(`DELETE FROM nc_company_number_reports WHERE source IN (
      SELECT 'pending-'||source FROM nc_company_number_reports
      WHERE http_status=0 AND pending_body IS NOT NULL AND source LIKE 'refund:%')`),
    pending,
  ])
  return selected.results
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
  const db = env.DB, now = clockInstant(env)
  const stopped = () => db.prepare('SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=1').first()
  if (await stopped()) return { reported: 0 }
  await db.prepare('INSERT OR IGNORE INTO nc_company_number_start(id,started_at,legacy_pending) VALUES(1,?,0)').bind(now).run()
  const state = (await db.prepare('SELECT started_at,legacy_pending FROM nc_company_number_start WHERE id=1')
    .first<{ started_at: number; legacy_pending: number }>())!
  if (state.legacy_pending) await preserveLegacy(db, state.started_at, now)
  let reported = 0
  for (const fact of await facts(db, state.started_at, now, await countsRealMoneyOnly(env))) {
    if (await stopped()) break
    let response: Response
    try {
      response = await fetch(new URL('events', env.MAIL_RELAY_URL), {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
        headers: { authorization: `Bearer ${env.MAIL_API_KEY}`, 'content-type': 'application/json' }, body: fact.body,
      })
    } catch {
      break
    }
    const done = await settled(response)
    await response.body?.cancel().catch(() => undefined)
    if (!done) break
    await db.prepare(`UPDATE nc_company_number_reports SET http_status=?,reported_at=?,pending_body=NULL
      WHERE source=? AND http_status=0 AND pending_body=?`).bind(response.status, clockInstant(env), fact.source, fact.body).run()
    reported++
  }
  return { reported }
}
