import { defineTool, ToolRefusal } from '../../modules/agent-door/index.ts'
import type { Bindings } from '../../auth.server'
import { requireBillingRead } from './billing-access'
import { netRecoveries, paidAccounts, type BillingWindow, type Reason, type Recovery } from '../billing-metrics'
import { billingStart } from '../billing-start'
import { countsRealMoneyOnly, testPayments } from '../payment-mode'
import { appliedPayments } from '../company-numbers'
import { collectionRefunds, observedRefunds } from '../processor-reports'
import { collectionsBySource, sourceColumns, sourceDefinition, sourceJoin, sourceOutputs, sourceRow, type SourceLabel } from './collections-by-source'

const definitions = {
  confirmed_collections: {
    source: 'Locally recorded applied payments and verified cash refunds; join links for the source',
    definition: `For each currency, grossCents counts each payment once at first application in [from,to). Subtract refundedCents for cash returned in the same window to get netCents. The first verified source fixes the refund instant at native completion or processor debit. Gross already includes recovered payments. Excludes fees, payouts, balance credits, money that is on no bill yet and card disputes the company lost. A payment counts from the moment it was put on a bill: a bank transfer can have arrived days earlier. ${sourceDefinition}`,
    needs: 'Issued invoice history from before the window, payment allocations and verified refund evidence. This measures recorded cash activity, without querying a provider.',
  },
  net_recoveries: {
    source: 'Local write-off recoveries',
    deniedSources: ['stripe'],
    definition: 'Cash allocated to failed obligations in [from,to), less linked refunds, lost disputes and reversals through asOf, in cents by currency.',
    needs: 'Authorized failure and payment allocations plus linked adjustments through asOf. Local bad-debt recoveries provide gross evidence only.',
  },
  paid_starts: {
    source: 'Payments applied to issued invoices; join links for the source',
    definition: 'Accounts whose first payment applied to an issued invoice with a positive total was applied in [from,to), known through asOf. bySource splits them by the source their join link carried (utm_source, utm_medium, utm_campaign); via "other" means Nectar did not create the account through a join link.',
    needs: 'Invoices issued and payments recorded in Nectar from before the window. Accounts imported from another biller are left out, because they may have paid before moving in.',
  },
  paid_conversion: {
    source: 'Completed payment-link joins and payments applied to issued invoices',
    definition: 'Accounts that completed a payment link (a join) in [from,to), over how many of them had a payment applied to an issued invoice with a positive total by asOf. bySource splits both by the source the join link carried; source null means the link carried none.',
    needs: 'A payment link behind the site\'s join buttons, with the visit\'s source on the link (an analytics script that writes utm_source onto join links, or a campaign link that names it).',
  },
}

interface CollectionTotal {
  basis: string | null
  currency: string | null
  paymentCount: number
  grossCents: number
  refundCount: number
  refundedCents: number
}

// Grouped by currency, the answer also splits each total by join source. Grouped by source, it splits by refund evidence.
export async function confirmedCollections(db: D1Database, window: BillingWindow, group: 'currency' | 'source' = 'currency', realOnly = false) {
  const testMode = { testPayments: realOnly ? 'excluded' : 'included' }
  const real = (payment: string) => realOnly ? `AND (${payment} IS NULL OR ${payment} NOT IN (${testPayments}))` : ''
  const joined = group === 'currency'
  // No total means no split. An empty list would read as a real zero.
  const unsplit = joined ? { bySource: null, bySourceComplete: null, bySourceRest: null } : {}
  try {
    // A debit chosen first still needs intake through asOf after a native
    // match. Check every evidence instant for missing or inconsistent dates
    // before relying on the single elected record for totals. A success
    // notice alone cannot establish a zero refund.
    const [start, { results }] = await Promise.all([billingStart(db), db.prepare(`WITH refunds AS (${collectionRefunds}), intake AS (
      SELECT account_ref,object_ref,min(received_at) AS received FROM nc_processor_events
      WHERE status='applied' AND event_type IN ('refund.created','refund.updated') GROUP BY account_ref,object_ref
    ), coverage AS (
      SELECT EXISTS(SELECT 1 FROM nc_cash_refund_evidence e LEFT JOIN refunds r
            ON r.account_ref=e.account_ref AND r.refund_ref=e.refund_ref
          WHERE e.at>=?1 AND e.at<?2 AND (r.effective_at IS NULL OR NOT r.consistent)
            AND (e.native_id IS NULL OR e.native_id NOT IN (${observedRefunds}))
          UNION ALL SELECT 1 FROM refunds r LEFT JOIN intake i ON i.account_ref=r.account_ref AND i.object_ref=r.refund_ref
          WHERE r.effective_at>=?1 AND r.effective_at<?2
            AND (NOT r.consistent OR ((r.date_source='processor' OR r.legacy_other_at IS NOT NULL) AND i.received>?3))
          UNION ALL SELECT 1 FROM nc_processor_objects o WHERE o.kind='refund' AND o.status='succeeded'
            AND o.observed_at>=?1 AND o.observed_at<?2 AND NOT EXISTS(
              SELECT 1 FROM refunds r WHERE r.account_ref=o.account_ref AND r.refund_ref=o.object_ref)) AS incomplete,
        EXISTS(SELECT 1 FROM refunds WHERE legacy_other_at IS NOT NULL
          AND (effective_at>=?1 AND effective_at<?2)<>(legacy_other_at>=?1 AND legacy_other_at<?2)) AS ambiguous
    ), movements AS (
      SELECT a.currency,a.amount AS gross,NULL AS refunded,'application' AS source,p.customer_id AS account
      FROM (${appliedPayments}) a JOIN nc_payments p ON p.id=a.id WHERE a.at>=?1 AND a.at<?2 ${real('p.id')}
      UNION ALL
      SELECT r.currency,NULL,r.amount,iif(r.legacy_other_at IS NULL,r.date_source,'legacy'),coalesce(p.customer_id,r.customer_id)
      FROM refunds r LEFT JOIN nc_payments p ON p.id=r.payment_id WHERE r.effective_at>=?1 AND r.effective_at<?2 ${real('r.payment_id')}
    ), totals AS (
      SELECT m.currency,${joined ? `NULL AS basis,${sourceColumns}` : "m.source AS basis,NULL AS origin,'other' AS via"},
        count(m.gross) AS paymentCount,coalesce(sum(m.gross),0) AS grossCents,
        count(m.refunded) AS refundCount,coalesce(sum(m.refunded),0) AS refundedCents
      FROM movements m ${joined ? sourceJoin : ''} GROUP BY m.currency,basis,origin,via
    )
    SELECT * FROM coverage LEFT JOIN totals ON true ORDER BY currency,basis,origin,via`).bind(window.from, window.to, window.asOf)
      .all<CollectionTotal & SourceLabel & { incomplete: number; ambiguous: number }>()])
    const { incomplete, ambiguous } = results[0]
    const reasons: Reason[] = []
    if (!start || start.at >= window.to) {
      reasons.push({ code: 'billing_not_started', detail: 'No invoice was dated before the window ended.' })
      if (!results[0].currency && !incomplete && !ambiguous) return { ...testMode, coverage: 'no_source', amounts: null, ...unsplit, reasons }
    } else if (start.at > window.from) {
      reasons.push({ code: 'billing_started', detail: `The first issued invoice is dated ${start.date}, within this window; cash received before that day is not here.${results[0].currency ? '' : ' No payment is recorded in the window yet.'}` })
    }
    if (ambiguous) {
      reasons.push({ code: 'refund_date_unknown', detail: 'An older refund has two possible instants. Include both instants in the window to count it once.' })
    }
    if (incomplete) {
      reasons.push({ code: 'refund_evidence_incomplete', detail: 'A refund lacks a verified date or confirmed debit through asOf, or has inconsistent processor evidence.' })
    }
    if (incomplete || ambiguous) return { ...testMode, coverage: 'partial', amounts: null, ...unsplit, reasons }
    // Splitting refunds by evidence must not make an unsafe currency total look usable.
    const refundTotals = new Map<string, number>()
    const totals = new Map<string, Omit<CollectionTotal, 'currency'> & { currency: string; netCents: number }>()
    for (const { currency, basis, paymentCount, grossCents, refundCount, refundedCents } of results) {
      if (!currency) continue
      const key = JSON.stringify([currency, basis])
      const total = totals.get(key) ?? { currency, basis, paymentCount: 0, grossCents: 0, refundCount: 0, refundedCents: 0, netCents: 0 }
      total.paymentCount += paymentCount
      total.grossCents += grossCents
      total.refundCount += refundCount
      total.refundedCents += refundedCents
      total.netCents = total.grossCents - total.refundedCents
      const refunded = (refundTotals.get(currency) ?? 0) + refundedCents
      if (!Number.isSafeInteger(total.grossCents) || !Number.isSafeInteger(refunded)) throw new Error('Invalid billing amount')
      refundTotals.set(currency, refunded)
      totals.set(key, total)
    }
    const amounts = [...totals.values()].map(({ currency, basis, ...total }) => ({ currency, ...(joined ? {} : { basis }), ...total }))
    const split = joined ? collectionsBySource(results) : {}
    if (reasons.length) return amounts.length ? { ...testMode, coverage: 'partial', amounts, ...split, reasons } : { ...testMode, coverage: 'partial', amounts: null, ...unsplit, reasons }
    return { ...testMode, coverage: 'complete', amounts, ...split, reasons }
  } catch {
    return { ...testMode, coverage: 'read_failure', amounts: null, ...unsplit, reasons: [{ code: 'read_failure', detail: 'Could not verify recorded cash activity.' }] }
  }
}

// AR-004 records one allocation per recovery, capped by the executed write-off.
// No general receipt, invoice balance or processor notice establishes recovery.
async function recoveries(db: D1Database, window: BillingWindow) {
  try {
    const rows = await db.prepare(`SELECT r.allocation_id AS allocation, w.approved_at AS failedAt,
      r.recorded_at AS recoveredAt, p.currency, r.amount_cents AS cents
      FROM nc_write_off_recoveries r
      JOIN nc_write_offs w ON w.id=r.write_off_id AND w.status='executed' AND w.invoice_id=r.invoice_id AND w.customer_id=r.customer_id
      JOIN nc_allocations a ON a.id=r.allocation_id AND a.payment_id=r.payment_id AND a.invoice_id=r.invoice_id
      JOIN nc_invoices i ON i.id=r.invoice_id AND i.customer_id=r.customer_id
      JOIN nc_payments p ON p.id=r.payment_id AND p.customer_id=r.customer_id AND p.currency=i.currency
      JOIN nc_customers c ON c.id=r.customer_id AND c.erased_at IS NULL
      WHERE r.recorded_at>=? AND r.recorded_at<? AND p.recorded_at BETWEEN w.approved_at AND r.recorded_at
        AND a.amount_cents=r.amount_cents AND a.allocated_at=r.recorded_at AND p.reference NOT LIKE 'stripe:%'
        AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (r.id,w.id,a.id,p.id,i.id,c.id))`)
      .bind(window.from, window.to).all<Recovery>()
    // The processor restriction is explicit and independent of the row count.
    return netRecoveries(window, { recoveries: rows.results, adjustments: [], coverage: 'partial' })
  } catch {
    return { coverage: 'read_failure', amounts: null }
  }
}

const instant = { type: 'string', format: 'date-time', pattern: '^.{10}T.{8}(\\.[0-9]{1,3})?Z$' }
const metric = { type: 'string', enum: Object.keys(definitions) }
const count = { type: ['integer', 'null'] }
export const windowInputs = { from: instant, to: instant, asOf: instant }
const inputs = { metric, ...windowInputs }

export function billingWindow(args: Record<string, unknown>, now: number) {
  const { from, to, asOf } = args as Record<string, string>
  const window = { from: Date.parse(from), to: Date.parse(to), asOf: Date.parse(asOf) }
  if (!(window.from < window.to && window.to <= window.asOf && window.asOf <= now)) throw new ToolRefusal('invalid_arguments', 'The billing window requires from < to ≤ asOf, with asOf no later than now.')
  return window
}

const scope = 'read.reports'
export const billingSummary = (env: Bindings) => defineTool({
  name: 'nectar.billing.summary',
  title: 'Billing summary',
  description: 'Read one billing aggregate for [from,to) UTC and an inclusive asOf cutoff. confirmed_collections returns gross, refunds and net by currency, including recoveries once in gross. Only complete coverage establishes a real zero. Partial results give reasons. no_source and read_failure have no figure. paid_starts, paid_conversion and confirmed_collections give bySource: accounts, or cash by currency, by the source recorded on the join link. It is not why they bought. testPayments says whether test-card payments are in the figures: they are left out on a live Stripe key and after the first live payment.',
  scope,
  readOnly: true,
  classes: ['standard'],
  clauses: ['AR-004', 'DUN-004', 'PAY-004', 'RPT-001', 'RPT-002'],
  inputSchema: { type: 'object', properties: inputs, required: Object.keys(inputs), additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      ...inputs, source: { type: 'string' }, definition: { type: 'string' }, needs: { type: 'string' },
      deniedSources: { type: 'array', items: { type: 'string' } },
      available: { type: 'boolean' },
      testPayments: { enum: ['included', 'excluded'] },
      coverage: { enum: ['complete', 'no_source', 'partial', 'denied', 'read_failure'] },
      numerator: count, denominator: count,
      bySource: { type: ['array', 'null'], items: { oneOf: [{
        type: 'object', properties: {
          source: { type: ['string', 'null'] }, medium: { type: ['string', 'null'] }, campaign: { type: ['string', 'null'] },
          via: { enum: ['join_link', 'other'] }, numerator: { type: 'integer' }, denominator: count,
        },
        required: ['source', 'medium', 'campaign', 'via', 'numerator', 'denominator'], additionalProperties: false,
      }, sourceRow] } },
      ...sourceOutputs,
      reasons: { type: 'array', items: {
        type: 'object', properties: { code: { type: 'string' }, detail: { type: 'string' } }, required: ['code', 'detail'], additionalProperties: false,
      } },
      amounts: { type: ['array', 'null'], items: { oneOf: [{
        type: 'object', properties: {
          currency: { type: 'string' }, recoveredCents: { type: 'integer' }, deductedCents: count, netCents: count,
        },
        required: ['currency', 'recoveredCents', 'deductedCents', 'netCents'], additionalProperties: false,
      }, {
        type: 'object', properties: {
          currency: { type: 'string' }, paymentCount: { type: 'integer' }, grossCents: { type: 'integer' },
          refundCount: { type: 'integer' }, refundedCents: { type: 'integer' }, netCents: { type: 'integer' },
        },
        required: ['currency', 'paymentCount', 'grossCents', 'refundCount', 'refundedCents', 'netCents'], additionalProperties: false,
      }] } },
    },
    required: [...Object.keys(inputs), 'source', 'definition', 'needs', 'available', 'coverage'],
    additionalProperties: false,
  },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(args, ctx) {
    await requireBillingRead(env, ctx, scope)
    const { db, now } = ctx
    const { metric, from, to, asOf } = args as { metric: keyof typeof definitions; from: string; to: string; asOf: string }
    const window = billingWindow(args, now())
    const realOnly = await countsRealMoneyOnly(env)
    const aggregate = metric === 'confirmed_collections' ? await confirmedCollections(db, window, 'currency', realOnly)
      : metric === 'net_recoveries' ? await recoveries(db, window) : { testPayments: realOnly ? 'excluded' : 'included', ...await paidAccounts(db, metric, window, billingStart(db), realOnly ? testPayments : '') }
    return { result: { metric, from, to, asOf, ...definitions[metric], available: aggregate.coverage === 'complete', ...aggregate } }
  },
})
