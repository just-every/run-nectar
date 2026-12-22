// Internal evidence only. No source, linkage or completeness flags come from MCP.
import type { BillingStart } from './billing-start'

export interface BillingWindow { from: number; to: number; asOf: number }
export interface Recovery {
  allocation: string
  failedAt: number | null
  recoveredAt: number
  currency: string
  cents: number
}
interface Deduction {
  id: string
  allocation: string
  kind: 'refund' | 'dispute_lost' | 'reversal'
  at: number
  cents: number
}
interface RecoveryEvidence {
  recoveries: Recovery[]
  // Complete means all failures and allocations in scope, including earlier
  // failures, and all linked adjustments through the requested as-of instant.
  adjustments: Deduction[]
  coverage: 'complete' | 'partial' | 'denied'
}

const inside = (at: number, window: BillingWindow) => at >= window.from && at < window.to
function money(cents: number) {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('Invalid billing amount')
  return cents
}

export function netRecoveries(window: BillingWindow, evidence: RecoveryEvidence) {
  // A notice can be replayed. An allocation, unlike a notice, identifies the
  // exact part of a payment applied to one failed obligation.
  const allocations = new Map<string, Recovery>()
  for (const row of evidence.recoveries) {
    if (row.failedAt !== null && row.failedAt <= row.recoveredAt && inside(row.recoveredAt, window) && money(row.cents) > 0) {
      allocations.set(row.allocation, row)
    }
  }
  const complete = evidence.coverage === 'complete'
  const totals = new Map<string, { currency: string; recoveredCents: number; deductedCents: number }>()
  for (const { currency, cents } of allocations.values()) {
    const total = totals.get(currency) ?? { currency, recoveredCents: 0, deductedCents: 0 }
    total.recoveredCents = money(total.recoveredCents + cents)
    totals.set(currency, total)
  }
  const seen = new Set<string>()
  for (const item of evidence.adjustments) {
    const recovery = allocations.get(item.allocation)
    if (!recovery || item.at < recovery.recoveredAt || item.at > window.asOf) continue
    if (!['refund', 'dispute_lost', 'reversal'].includes(item.kind)) continue
    const key = JSON.stringify([item.allocation, item.id])
    if (seen.has(key)) continue
    seen.add(key)
    const total = totals.get(recovery.currency)!
    total.deductedCents = money(total.deductedCents + money(item.cents))
  }
  const amounts = [...totals.values()].sort((a, b) => a.currency.localeCompare(b.currency)).map(total => ({
    currency: total.currency, recoveredCents: total.recoveredCents,
    deductedCents: complete ? total.deductedCents : null,
    netCents: complete ? total.recoveredCents - total.deductedCents : null,
  }))
  if (!complete && !amounts.length) return { coverage: evidence.coverage, amounts: null }
  return { coverage: complete ? 'complete' : 'partial', amounts }
}

// A paid start is an account's first payment applied to an issued invoice with a positive total, at the instant
// Nectar applied it. A join is a payment link the visitor completed; it carries the source its link carried
// (utm_source, utm_medium, utm_campaign) or none. Accounts Nectar did not create through a join link count under
// via "other". Imported accounts may have paid before they moved in, so their firstness is unknown.
export interface Reason { code: string; detail: string }
export interface SourceRow { source: string | null; medium: string | null; campaign: string | null; via: 'join_link' | 'other'; numerator: number; denominator: number | null }

export async function paidAccounts(db: D1Database, metric: 'paid_starts' | 'paid_conversion', window: BillingWindow, start: Promise<BillingStart | null>, testPayments = '') {
  const unavailable = (coverage: 'no_source' | 'read_failure', reasons: Reason[] = []) => ({ coverage, numerator: null, denominator: null, bySource: null, reasons })
  let paid: { account: string; paidAt: number; imported: number }[], joins: { account: string; joinedAt: number; source: string | null }[], links: number | null, billing: BillingStart | null
  try {
    const [[first, joined, since], began] = await Promise.all([db.batch([
      db.prepare(`SELECT i.customer_id AS account,MIN(al.allocated_at) AS paidAt,MAX(c.origin='import') AS imported
        FROM nc_allocations al JOIN nc_invoices i ON i.id=al.invoice_id AND i.issued_at IS NOT NULL AND i.total_cents>0
        JOIN nc_customers c ON c.id=i.customer_id WHERE al.allocated_at<=? ${testPayments ? `AND al.payment_id NOT IN (${testPayments})` : ''} GROUP BY i.customer_id`).bind(window.asOf),
      db.prepare(`SELECT customer_id AS account,completed_at AS joinedAt,join_source_json AS source FROM nc_payment_link_attempts
        WHERE status='complete' AND customer_id IS NOT NULL AND completed_at<=?
        ${testPayments ? "AND link_id IN (SELECT id FROM nc_payment_links WHERE json_extract(terms_json,'$.livemode')=1)" : ''}`).bind(window.asOf),
      db.prepare('SELECT MIN(created_at) AS links FROM nc_payment_links'),
    ]), start])
    paid = first.results as typeof paid; joins = joined.results as typeof joins; links = (since.results[0] as { links: number | null }).links; billing = began
  } catch {
    return unavailable('read_failure')
  }
  const conversion = metric === 'paid_conversion'
  const begun = conversion ? links : billing?.at ?? null
  if (begun === null || begun >= window.to) return unavailable('no_source', [conversion
    ? { code: 'no_join_links', detail: 'No payment link existed before the window ended, so no join could be counted. Create one and put it behind the site\'s join buttons.' }
    : { code: 'billing_not_started', detail: 'Nectar has no invoice dated before the window ended, so no paid start could be recorded here.' }])
  const reasons: Reason[] = []
  if (begun > window.from) reasons.push(conversion
    ? { code: 'join_links_started', detail: `The first payment link was created ${new Date(begun).toISOString()}; joins before it are not here.` }
    : { code: 'billing_started', detail: `Nectar's first issued invoice is dated ${billing!.date}; payments before it are not here.` })

  const joinOf = new Map(joins.map(row => [row.account, row]))
  const label = (account: string) => {
    const join = joinOf.get(account)
    const carried = join?.source ? JSON.parse(join.source) as { source?: string; medium?: string | null; campaign?: string | null } : null
    return { source: carried?.source ?? null, medium: carried?.medium ?? null, campaign: carried?.campaign ?? null, via: join ? 'join_link' as const : 'other' as const }
  }
  const rows = new Map<string, SourceRow>()
  const add = (account: string, numerator: number, denominator: number | null) => {
    const key = label(account), id = JSON.stringify(key)
    const row = rows.get(id) ?? { ...key, numerator: 0, denominator: denominator === null ? null : 0 }
    row.numerator += numerator
    if (denominator !== null) row.denominator! += denominator
    rows.set(id, row)
  }
  const paidAt = new Map(paid.map(row => [row.account, row]))
  if (!conversion) {
    const imported = paid.filter(row => row.imported && inside(row.paidAt, window)).length
    if (imported) reasons.push({ code: 'imported_history', detail: `${imported} imported account(s) first paid here in the window but may have paid before moving in; they are not counted.` })
    for (const row of paid) if (!row.imported && inside(row.paidAt, window)) add(row.account, 1, null)
  } else {
    for (const join of joins) if (inside(join.joinedAt, window)) add(join.account, paidAt.has(join.account) ? 1 : 0, 1)
  }
  const bySource = [...rows.values()].sort((a, b) => b.numerator - a.numerator || (b.denominator ?? 0) - (a.denominator ?? 0) || String(a.source).localeCompare(String(b.source)))
  return {
    coverage: reasons.length ? 'partial' as const : 'complete' as const,
    numerator: bySource.reduce((sum, row) => sum + row.numerator, 0),
    denominator: conversion ? bySource.reduce((sum, row) => sum + row.denominator!, 0) : null,
    bySource, reasons,
  }
}
