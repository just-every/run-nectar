import type { Bindings } from '../auth.server'
import type { BillingWindow, Reason } from './billing-metrics'
import { activity, balances, integrity, ledger } from './allocation-ledger'
import { invoiceRefundEvidence, refundTotals } from './allocation-refunds'
import { localDate } from './dates'
import { one, type Row } from './core'

const limits = 'No evidence of settlement, retention, reminder impact or trial conversion. Require separate dated exposure and exact links before attributing an outcome.'
const timing = 'Effective through inclusive asOf using evidence visible at observedAt. Late events can restate earlier balances. Receipt days and notice times do not date applications.'
export const allocationDefinition = {
  source: 'Active, unerased local accounts, issued invoices and recorded payments by original currency',
  definition: 'activity counts movements in [from,to) UTC. firstAppliedPaymentCents counts whole payments once. appliedCents counts only applications. windowApplications follows those applications through asOf. atCutoff covers the whole book, including older funds. ' + timing,
  needs: 'Allocated equals applied less linked reversals. Reopened is the part of debt still open because of reversals. Reversed funds cannot be reused. Verified cash refunds are separate. ' + limits,
}

const missingLinks = { code: 'allocation_evidence_incomplete', detail: 'Cannot reconcile a payment, application or reversal with its invoice.' }
const missingRefund = { code: 'refund_evidence_incomplete', detail: 'Cannot verify all refund dates, debits or payment and invoice links. Refund totals are unavailable for affected currencies.' }
const failed = { code: 'read_failure', detail: 'Could not verify the allocation ledger.' }
const iso = (ms: number) => new Date(ms).toISOString()
const notice = (ms: number | null) => ms === null ? null : iso(ms)
function amount(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid ledger amount')
  return value
}

async function cutoff(env: Bindings, asOf: number, invoice: string | null) {
  const business = await one<{ timezone: string }>(env, 'SELECT timezone FROM nc_business WHERE singleton=1')
  return business && [asOf, invoice, localDate(asOf, business.timezone)]
}

function currencyTotals(row: Row, refund?: Row) {
  // LEFT JOINs with no activity are zeros only after the integrity checks.
  const n = (key: string) => amount(row[key] === null ? 0 : row[key])
  const verified = (key: string) => refund?.incomplete ? null : refund ? amount(refund[key]) : 0
  return {
    currency: row.currency,
    activity: {
      recordedCents: n('newCash'), firstAppliedPayments: n('firstPayments'), firstAppliedPaymentCents: n('firstCash'),
      applications: n('applications'), appliedCents: n('applied'), appliedFromOlderPaymentsCents: n('older'),
      reversals: n('reversals'), reversedCents: n('lost'), reversedFromEarlierApplicationsCents: n('earlier'),
      returnedUnappliedCents: n('cashBack'), refunds: verified('refunds'), refundedCents: verified('refunded'),
    },
    windowApplications: { reversedCents: n('laterReversed'), allocatedCents: amount(n('applied') - n('laterReversed')) },
    atCutoff: {
      recordedCents: n('recorded'), appliedCents: n('gross'), reversedCents: n('reversed'), allocatedCents: n('allocated'),
      accountsWithAllocations: n('accountsAllocated'), invoicesWithAllocations: n('invoicesAllocated'),
      unappliedCents: n('unapplied'), returnedUnappliedCents: n('returned'), refundedCents: verified('cumulative'),
      reopenedCents: n('reopened'), reopenedInvoices: n('invoicesReopened'),
    },
  }
}

export async function allocationBalances(env: Bindings, window: BillingWindow, now: number) {
  const observedAt = iso(now)
  const absent = { observedAt, coverage: 'no_source', amounts: null,
    reasons: [{ code: 'no_ledger', detail: 'No visible issued invoices or recorded receipts through asOf.' }] }
  try {
    const args = await cutoff(env, window.asOf, null)
    if (!args) return absent
    const [check, book, refunds] = await env.DB.batch<Row>([env.DB.prepare(integrity).bind(...args),
      ...[activity, refundTotals].map(sql => env.DB.prepare(sql).bind(...args, window.from, window.to))])
    if (check.results[0].broken) return { observedAt, coverage: 'partial', amounts: null, reasons: [missingLinks] }
    const reasons: Reason[] = []
    if (refunds.results.some(r => r.incomplete)) reasons.push(missingRefund)
    if (!book.results.length && !reasons.length) return absent
    const amounts = book.results.map(row => currencyTotals(row, refunds.results.find(r => r.currency === row.currency)))
    return { observedAt, coverage: reasons.length ? 'partial' : 'complete', amounts, reasons }
  } catch {
    return { observedAt, coverage: 'read_failure', amounts: null, reasons: [failed] }
  }
}

const applications = `${ledger}
  SELECT a.*,p.amount_cents AS face,p.first_at,p.amount_cents-p.applied-p.returned AS unapplied
  FROM applied a JOIN cash p ON p.id=a.payment_id ORDER BY a.allocated_at,a.id LIMIT 101`
const reversals = `${ledger}
  SELECT r.allocation_id,r.amount_cents,r.occurred_at,
    (SELECT min(e.received_at) FROM nc_processor_events e
      WHERE e.account_ref=r.account_ref AND e.object_ref=r.source_ref AND e.event_type='charge.failed'
        AND e.status='applied' AND e.invoice_id=r.invoice_id AND e.customer_id=r.customer_id
        AND e.occurred_at=r.occurred_at) AS notice
  FROM reversals r ORDER BY r.occurred_at,r.id LIMIT 101`

export const invoiceDefinition = timing + ' Issue and due dates are local. firstNoticeAt is the earliest matching direct notice, if known. It need not prove a debit. Payment amounts and unapplied balances repeat on split applications. Sum only application amounts. ' + limits

export async function invoiceAllocations(env: Bindings, invoice: string, asOf: string, now: number) {
  const basis = { asOf, observedAt: iso(now), definition: invoiceDefinition }
  const unavailable = (coverage: string, reason: Reason) => ({ ...basis, available: false, coverage, reasons: [reason], evidence: null })
  const absent = unavailable('no_source', { code: 'no_invoice', detail: 'No visible issued invoice for this cutoff.' })
  try {
    const args = await cutoff(env, Date.parse(asOf), invoice)
    if (!args) return absent
    const [debt, check, rows, returns, refunds] = await env.DB.batch<Row>([
      balances + ' SELECT * FROM balances', integrity, applications, reversals, invoiceRefundEvidence,
    ].map(sql => env.DB.prepare(sql).bind(...args)))
    const i = debt.results[0]
    if (!i) return absent
    if (check.results[0].broken) return unavailable('partial', missingLinks)
    if ([rows, returns, refunds].some(page => page.results.length > 100)) {
      return unavailable('partial', { code: 'too_many_events', detail: 'More than 100 entries in an evidence list. Review the native invoice.' })
    }
    const incomplete = refunds.results.some(row => row.payment_id === null)
    return { ...basis, available: !incomplete, coverage: incomplete ? 'partial' : 'complete',
      reasons: incomplete ? [missingRefund] : [], evidence: {
        invoice, currency: i.currency, issueDate: i.issue_date, dueDate: i.due_date, issuedAt: iso(i.issued_at),
        totalCents: amount(i.total_cents), creditsAndNetWriteOffsCents: amount(i.offsets), balanceCents: amount(i.due),
        appliedCents: amount(i.gross), reversedCents: amount(i.reversed), allocatedCents: amount(i.allocated),
        reopenedCents: Math.min(i.reversed, i.due),
        applications: rows.results.map(a => ({
          allocation: a.id, payment: a.payment_id, receivedOn: a.received_on, recordedAt: iso(a.recorded_at),
          firstAppliedAt: iso(a.first_at), appliedAt: iso(a.allocated_at), paymentCents: amount(a.face),
          unappliedCents: amount(a.unapplied), amountCents: amount(a.amount_cents), allocatedCents: amount(a.amount_cents - a.reversed),
        })),
        reversals: returns.results.map(r => ({ allocation: r.allocation_id, amountCents: amount(r.amount_cents),
          effectiveAt: iso(r.occurred_at), firstNoticeAt: notice(r.notice) })),
        refunds: incomplete ? null : refunds.results.map(r => ({ payment: r.payment_id, amountCents: amount(r.amount),
          source: r.date_source, effectiveAt: iso(r.effective_at), firstNoticeAt: notice(r.notice) })),
      } }
  } catch {
    return unavailable('read_failure', failed)
  }
}
