import { defineTool, ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import type { Bindings } from '../../auth.server'
import { requireBillingRead } from './billing-access'
import { netRecoveries, paidAccounts, type BillingWindow, type Reason, type Recovery } from '../billing-metrics'
import { allocationBalances, allocationDefinition } from '../allocation-report'
import { clockInstant } from '../clock'
import { billingSnapshot, billingTarget, checkBillingTarget, confirmBillingRead } from './billing-evidence'
import { allocationAmounts } from './invoice-allocations'
import { appliedPayments } from '../company-numbers'
import { collectionRefunds } from '../processor-reports'

const definitions = {
  allocation_balances: allocationDefinition,
  confirmed_collections: {
    source: 'Locally recorded applied payments and verified cash refunds',
    definition: 'For each currency, grossCents counts each payment once at first application in [from,to). Subtract refundedCents for cash returned in the same window to get netCents. The first verified source fixes the refund instant at native completion or processor debit. Gross already includes recovered payments. Excludes fees, payouts and balance credits. A reversal leaves this history intact. For amounts still allocated use allocation_balances. Net does not establish settlement or retention.',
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
    definition: 'Accounts whose first payment applied to an issued invoice with a positive total was applied in [from,to), known through asOf. Partial applications count and reversals leave this historical start intact. Use allocation_balances for amounts still applied. bySource splits them by the source their join link carried (utm_source, utm_medium, utm_campaign); via "other" means Nectar did not create the account through a join link.',
    needs: 'Invoices issued and payments recorded in Nectar from before the window. Accounts imported from another biller are left out, because they may have paid before moving in.',
  },
  paid_conversion: {
    source: 'Completed payment-link joins and payments applied to issued invoices',
    definition: 'Of accounts that completed a payment link in [from,to), count those with any application to a positive issued invoice by asOf. Historical applications include partial and reversed amounts. This gives no trial or retention credit. bySource splits both by the source the join link carried; source null means the link carried none.',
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

export async function confirmedCollections(db: D1Database, window: BillingWindow, group: 'currency' | 'source' = 'currency') {
  try {
    // A debit chosen first still needs intake through asOf after a native
    // match. Check every evidence instant for missing or inconsistent dates
    // before relying on the single elected record for totals. A success
    // notice alone cannot establish a zero refund.
    const { results } = await db.prepare(`WITH refunds AS (${collectionRefunds}), intake AS (
      SELECT account_ref,object_ref,min(received_at) AS received FROM nc_processor_events
      WHERE status='applied' AND event_type IN ('refund.created','refund.updated') GROUP BY account_ref,object_ref
    ), coverage AS (
      SELECT (SELECT unixepoch(MIN(issue_date))*1000 FROM nc_invoices WHERE issued_at IS NOT NULL) AS begun,
        EXISTS(SELECT 1 FROM nc_cash_refund_evidence e LEFT JOIN refunds r
            ON r.account_ref=e.account_ref AND r.refund_ref=e.refund_ref
          WHERE e.at>=?1 AND e.at<?2 AND (r.effective_at IS NULL OR NOT r.consistent)
          UNION ALL SELECT 1 FROM refunds r LEFT JOIN intake i ON i.account_ref=r.account_ref AND i.object_ref=r.refund_ref
          WHERE r.effective_at>=?1 AND r.effective_at<?2
            AND (NOT r.consistent OR ((r.date_source='processor' OR r.legacy_other_at IS NOT NULL) AND i.received>?3))
          UNION ALL SELECT 1 FROM nc_processor_objects o WHERE o.kind='refund' AND o.status='succeeded'
            AND o.observed_at>=?1 AND o.observed_at<?2 AND NOT EXISTS(
              SELECT 1 FROM refunds r WHERE r.account_ref=o.account_ref AND r.refund_ref=o.object_ref)) AS incomplete,
        EXISTS(SELECT 1 FROM refunds WHERE legacy_other_at IS NOT NULL
          AND (effective_at>=?1 AND effective_at<?2)<>(legacy_other_at>=?1 AND legacy_other_at<?2)) AS ambiguous
    ), movements AS (
      SELECT currency,amount AS gross,NULL AS refunded,'application' AS source FROM (${appliedPayments}) WHERE at>=?1 AND at<?2
      UNION ALL
      SELECT currency,NULL,amount,iif(legacy_other_at IS NULL,date_source,'legacy') FROM refunds WHERE effective_at>=?1 AND effective_at<?2
    ), totals AS (
      SELECT currency,iif(?4,source,NULL) AS basis,count(gross) AS paymentCount,coalesce(sum(gross),0) AS grossCents,
        count(refunded) AS refundCount,coalesce(sum(refunded),0) AS refundedCents
      FROM movements GROUP BY currency,basis
    )
    SELECT * FROM coverage LEFT JOIN totals ON true ORDER BY currency,basis`).bind(window.from, window.to, window.asOf, Number(group === 'source'))
      .all<CollectionTotal & { begun: number | null; incomplete: number; ambiguous: number }>()
    const { begun, incomplete, ambiguous } = results[0]
    const reasons: Reason[] = []
    if (begun === null || begun >= window.to) {
      reasons.push({ code: 'billing_not_started', detail: 'No invoice was dated before the window ended.' })
      if (!results[0].currency && !incomplete && !ambiguous) return { coverage: 'no_source', amounts: null, reasons }
    } else if (begun > window.from) {
      reasons.push({ code: 'billing_started', detail: 'The first issued invoice is dated within this window.' })
    }
    if (ambiguous) {
      reasons.push({ code: 'refund_date_unknown', detail: 'An older refund has two possible instants. Include both instants in the window to count it once.' })
    }
    if (incomplete) {
      reasons.push({ code: 'refund_evidence_incomplete', detail: 'A refund lacks a verified date or confirmed debit through asOf, or has inconsistent processor evidence.' })
    }
    if (incomplete || ambiguous) return { coverage: 'partial', amounts: null, reasons }
    // Splitting refunds by evidence must not make an unsafe currency total look usable.
    const refundTotals = new Map<string | null, number>()
    const amounts = results.filter(row => row.currency).map(({ currency, basis, paymentCount, grossCents, refundCount, refundedCents }) => {
      const total = (refundTotals.get(currency) ?? 0) + refundedCents
      if (!Number.isSafeInteger(grossCents) || !Number.isSafeInteger(total)) throw new Error('Invalid billing amount')
      refundTotals.set(currency, total)
      return { currency, ...(group === 'source' ? { basis } : {}), paymentCount, grossCents, refundCount, refundedCents, netCents: grossCents - refundedCents }
    })
    if (reasons.length) return { coverage: 'partial', amounts: amounts.length ? amounts : null, reasons }
    return { coverage: 'complete', amounts, reasons }
  } catch {
    return { coverage: 'read_failure', amounts: null, reasons: [{ code: 'read_failure', detail: 'Could not verify recorded cash activity.' }] }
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
async function allocationBasis(env: Bindings, args: Record<string, unknown>, ctx: ToolContext) {
  const observed = clockInstant(env), window = billingWindow(args, observed)
  const snapshot = await billingSnapshot(env)
  const id = await billingTarget(env, ctx, snapshot, { kind: 'allocation_balances', window, definition: allocationDefinition })
  return { id, window, observed, snapshot }
}

export const billingSummary = (env: Bindings) => defineTool({
  name: 'nectar.billing.summary',
  title: 'Billing summary',
  description: 'Read one billing aggregate for [from,to) UTC and an inclusive asOf cutoff. allocation_balances separates first applications, linked reversals, remaining allocations, refunds, unapplied cash and reopened debt. confirmed_collections counts historical payment face values less verified refunds. Only complete coverage establishes a real zero. Partial results give reasons. no_source and read_failure have no figure. paid_starts and paid_conversion give bySource for join links.',
  scope,
  readOnly: true,
  classes: ['standard'],
  clauses: ['AR-004', 'DUN-004', 'PAY-004', 'RPT-001', 'RPT-002'],
  inputSchema: { type: 'object', properties: inputs, required: Object.keys(inputs), additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      ...inputs, observedAt: instant, source: { type: 'string' }, definition: { type: 'string' }, needs: { type: 'string' },
      deniedSources: { type: 'array', items: { type: 'string' } },
      available: { type: 'boolean' },
      coverage: { enum: ['complete', 'no_source', 'partial', 'denied', 'read_failure'] },
      numerator: count, denominator: count,
      bySource: { type: ['array', 'null'], items: {
        type: 'object', properties: {
          source: { type: ['string', 'null'] }, medium: { type: ['string', 'null'] }, campaign: { type: ['string', 'null'] },
          via: { enum: ['join_link', 'other'] }, numerator: { type: 'integer' }, denominator: count,
        },
        required: ['source', 'medium', 'campaign', 'via', 'numerator', 'denominator'], additionalProperties: false,
      } },
      reasons: { type: 'array', items: {
        type: 'object', properties: { code: { type: 'string' }, detail: { type: 'string' } }, required: ['code', 'detail'], additionalProperties: false,
      } },
      amounts: { type: ['array', 'null'], items: { oneOf: [allocationAmounts, {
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
  async target(args, ctx) {
    if (args.metric !== 'allocation_balances') return null
    await requireBillingRead(env, ctx, scope)
    return { kind: args.metric, id: (await allocationBasis(env, args, ctx)).id }
  },
  async run(args, ctx) {
    await requireBillingRead(env, ctx, scope)
    const { db, now } = ctx
    const { metric, from, to, asOf } = args as { metric: keyof typeof definitions; from: string; to: string; asOf: string }
    if (metric === 'allocation_balances') {
      const { id, window, observed, snapshot } = await allocationBasis(env, args, ctx)
      await checkBillingTarget(env, ctx, id)
      const aggregate = await allocationBalances(env, window, observed)
      await confirmBillingRead(env, ctx, scope, snapshot)
      return { result: { metric, from, to, asOf, ...allocationDefinition, available: aggregate.coverage === 'complete', ...aggregate } }
    }
    const window = billingWindow(args, now())
    const aggregate = metric === 'confirmed_collections' ? await confirmedCollections(db, window)
      : metric === 'net_recoveries' ? await recoveries(db, window) : await paidAccounts(db, metric, window)
    return { result: { metric, from, to, asOf, ...definitions[metric], available: aggregate.coverage === 'complete', ...aggregate } }
  },
})
