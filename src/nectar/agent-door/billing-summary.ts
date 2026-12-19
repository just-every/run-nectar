import { defineTool, ToolRefusal } from '../../modules/agent-door/index.ts'
import { memberCapabilities } from '../actor'
import { netRecoveries, paidAccounts, type BillingWindow, type Recovery } from '../billing-metrics'

const definitions = {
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
const inputs = { metric, from: instant, to: instant, asOf: instant }

export const billingSummary = defineTool({
  name: 'nectar.billing.summary',
  title: 'Billing summary',
  description: 'Read one billing aggregate for [from,to) UTC and an inclusive asOf cutoff. coverage complete means a 0 is a real zero; partial gives the counted figure with reasons; no_source and read_failure have no figure. paid_starts and paid_conversion give bySource: which join-link source (utm_source, utm_medium, utm_campaign) led to joins and first paid starts.',
  scope: 'read.reports',
  readOnly: true,
  classes: ['standard'],
  clauses: ['AR-004', 'DUN-004', 'RPT-001', 'RPT-002'],
  inputSchema: { type: 'object', properties: inputs, required: Object.keys(inputs), additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      ...inputs, source: { type: 'string' }, definition: { type: 'string' }, needs: { type: 'string' },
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
      amounts: { type: ['array', 'null'], items: {
        type: 'object', properties: {
          currency: { type: 'string' }, recoveredCents: { type: 'integer' }, deductedCents: count, netCents: count,
        },
        required: ['currency', 'recoveredCents', 'deductedCents', 'netCents'], additionalProperties: false,
      } },
    },
    required: [...Object.keys(inputs), 'source', 'definition', 'needs', 'available', 'coverage'],
    additionalProperties: false,
  },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(args, { db, person, now }) {
    if (!person.active || person.role !== 'owner') throw new ToolRefusal('forbidden')
    const held = memberCapabilities(person.role, null)
    if (!held.has('read') && !(held.has('read.reports') && held.has('read.payments') && held.has('read.invoices'))) {
      throw new ToolRefusal('forbidden')
    }
    const { metric, from, to, asOf } = args as { metric: keyof typeof definitions; from: string; to: string; asOf: string }
    const window = { from: Date.parse(from), to: Date.parse(to), asOf: Date.parse(asOf) }
    if (!(window.from < window.to && window.to <= window.asOf && window.asOf <= now())) throw new ToolRefusal('invalid_arguments')
    const aggregate = metric === 'net_recoveries' ? await recoveries(db, window) : await paidAccounts(db, metric, window)
    return { result: { metric, from, to, asOf, ...definitions[metric], available: aggregate.coverage === 'complete', ...aggregate } }
  },
})
