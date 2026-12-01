import type { Bindings } from '../auth.server'
import { requireRead, type Actor } from './actor'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, insist, one, parseJson, type Row } from './core'
import { localDate, today, zonedStart } from './dates'
import { attributedCreditTax } from './financial-reports'

export const TAX_SOURCE_DEFINITION = 'Read-only USD source report. Invoice bases count in the invoice issue quarter. Credits count in the credit issue quarter, using the business billing timezone and the original invoice’s frozen declared jurisdiction. Net bases include full voids and credits with exact saved line evidence. Credits with missing base evidence stay flagged and are excluded from net bases. Known tax uses saved, source-attributed credit tax. Provider reconciliation and filing formats are outside this report.'
export interface TaxSourceAmounts {
  taxableBaseCents: number
  exemptBaseCents: number
  nonTaxableBaseCents: number
  unknownBaseCents: number
  originalTaxCents: number
  attributedTaxAdjustmentCents: number
  knownTaxCents: number
  attributedCreditSubtotalCents: number
  unattributedCreditCents: number
  netTaxableBaseCents: number
  netExemptBaseCents: number
  unallocatedCreditSubtotalCents: number
}
export interface TaxSourceEntry extends TaxSourceAmounts {
  id: string
  kind: 'invoice' | 'credit_note'
  number: string
  invoiceId: string
  invoiceNumber: string
  customerId: string
  customerName: string
  date: string
  jurisdiction: string | null
  baseState: 'frozen_lines' | 'void_frozen_lines' | 'saved_credit_allocation' | 'unknown' | 'credit_not_allocated'
  taxState: 'original' | 'attributed_credit' | 'unknown_credit'
  amountCents: number
  href: string
}
const amounts = (): TaxSourceAmounts => ({ taxableBaseCents: 0, exemptBaseCents: 0, nonTaxableBaseCents: 0, unknownBaseCents: 0, originalTaxCents: 0, attributedTaxAdjustmentCents: 0, knownTaxCents: 0, attributedCreditSubtotalCents: 0, unattributedCreditCents: 0, netTaxableBaseCents: 0, netExemptBaseCents: 0, unallocatedCreditSubtotalCents: 0 })
const amountKeys = Object.keys(amounts()) as (keyof TaxSourceAmounts)[]
const add = (target: TaxSourceAmounts, source: TaxSourceAmounts) => { for (const key of amountKeys) target[key] += source[key] }

async function selection(env: Bindings, url: URL) {
  for (const key of url.searchParams.keys()) insist(['period', 'customer'].includes(key) && url.searchParams.getAll(key).length === 1, 'invalid_selection')
  const business = await requireBusiness(env), day = today(business.timezone, clockInstant(env))
  const period = url.searchParams.get('period') ?? `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`
  insist(/^\d{4}-Q[1-4]$/.test(period), 'invalid_period')
  const year = Number(period.slice(0, 4)), quarter = Number(period.at(-1))
  insist(year >= 1900 && year <= 9998, 'invalid_period')
  const start = `${year}-${String(quarter * 3 - 2).padStart(2, '0')}-01`
  const end = quarter === 4 ? `${year + 1}-01-01` : `${year}-${String(quarter * 3 + 1).padStart(2, '0')}-01`
  const customer = url.searchParams.get('customer')
  insist(customer === null || /^[\w-]{1,100}$/.test(customer), 'invalid_customer')
  return { business, period, start, end, customer }
}

// Only scalar frozen tax facts and line amounts are exposed. Raw calculation
// inputs can contain contact or certificate material and are never returned.
function frozen(invoice: Row, lines: Row[]) {
  const saved = parseJson<Row>(invoice.calculation_json, {}), tax = saved.tax ?? {}, input = saved.inputs?.tax ?? {}
  const jurisdiction = typeof tax.jurisdiction === 'string' && tax.jurisdiction.trim() ? tax.jurisdiction : null
  const taxable = lines.filter(line => line.taxable === 1).reduce((sum, line) => sum + line.amount_cents, 0)
  const known = lines.length > 0 && lines.every(line => Number.isSafeInteger(line.amount_cents) && [0, 1].includes(line.taxable))
    && lines.reduce((sum, line) => sum + line.amount_cents, 0) === invoice.subtotal_cents
    && ['flat_rate', 'no_tax'].includes(tax.mode) && tax.mode === input.mode && tax.jurisdiction === input.jurisdiction
    && typeof input.exempt === 'boolean' && tax.taxableBaseCents === taxable
  const base = amounts()
  if (!known) base.unknownBaseCents = invoice.subtotal_cents
  else {
    // A no-tax declaration alone does not establish an exemption. Taxable
    // marked lines remain taxable base even when their declared rate is zero.
    base[input.exempt ? 'exemptBaseCents' : 'taxableBaseCents'] = taxable
    base.nonTaxableBaseCents = invoice.subtotal_cents - taxable
    base.netTaxableBaseCents = base.taxableBaseCents
    base.netExemptBaseCents = base.exemptBaseCents
  }
  return { jurisdiction, known, base, tax: { mode: tax.mode ?? null, rate: input.rate ?? null, exempt: typeof input.exempt === 'boolean' ? input.exempt : null }, fingerprint: invoice.source_fingerprint }
}

function lineBases(lines: unknown) {
  if (!Array.isArray(lines) || !lines.every(line => Number.isSafeInteger(line?.amountCents) && typeof line.taxable === 'boolean')) return null
  const subtotal = lines.reduce((sum, line) => sum + line.amountCents, 0)
  const taxable = lines.reduce((sum, line) => sum + (line.taxable ? line.amountCents : 0), 0)
  return Number.isSafeInteger(subtotal) && Number.isSafeInteger(taxable) ? { subtotal, taxable } : null
}

async function savedCreditLines(env: Bindings, credit: Row, invoice: Row, original: { subtotal: number; taxable: number }) {
  if (credit.cancellation_id) {
    const saved = await one(env, 'SELECT basis_json FROM nc_revenue_credits WHERE credit_id=? AND invoice_id=? AND customer_id=?',
      credit.id, invoice.id, invoice.customer_id)
    const basis = parseJson<Row>(saved?.basis_json, {})
    if (basis.method !== 'unused-advance-service-credit' || basis.cancellation !== credit.cancellation_id
        || basis.originalInvoice !== invoice.id || basis.taxDeltaCents !== -credit.tax_cents) return null
    return { before: lineBases(basis.original), after: lineBases(basis.earned) }
  }
  if (credit.correction_id) {
    // Replay IDs preserve the same predecessor order used when the credit issued.
    const replay = await one(env, `SELECT r.lines_json, (
      SELECT p.value FROM json_each(c.plan_json, '$.periods') p WHERE json_extract(p.value, '$.invoice')=r.invoice_id
    ) AS plan_period, (
      SELECT p.lines_json FROM nc_usage_replays p WHERE p.invoice_id=r.invoice_id
      AND p.customer_id=r.customer_id AND p.id<r.id ORDER BY p.id DESC LIMIT 1
    ) AS previous_lines_json FROM nc_usage_replays r JOIN nc_usage_corrections c ON c.id=r.correction_id
      WHERE r.correction_id=? AND r.invoice_id=? AND r.customer_id=? AND c.customer_id=r.customer_id AND c.status='approved'`,
    credit.correction_id, invoice.id, invoice.customer_id)
    if (!replay) return null
    const period = parseJson<Row>(replay.plan_period, {})
    if (period.originalFingerprint !== invoice.source_fingerprint || period.subtotalCents !== -credit.subtotal_cents
        || period.taxCents !== -credit.tax_cents || period.totalCents !== -credit.amount_cents) return null
    const before = replay.previous_lines_json === null ? original : lineBases(parseJson(replay.previous_lines_json, null))
    const after = lineBases(parseJson(replay.lines_json, null))
    if (before?.subtotal === period.before?.subtotalCents && after?.subtotal === period.after?.subtotalCents) return { before, after }
  }
  return null
}

async function creditBases(env: Bindings, credit: Row, invoice: Row, basis: ReturnType<typeof frozen>, tax: number | null) {
  if (!basis.known || !basis.jurisdiction || tax === null) return null
  if (credit.void_replacement_id) {
    if (credit.amount_cents === invoice.total_cents && credit.subtotal_cents === invoice.subtotal_cents && tax === invoice.tax_cents) {
      return { baseState: 'void_frozen_lines' as const, netTaxableBaseCents: -basis.base.taxableBaseCents, netExemptBaseCents: -basis.base.exemptBaseCents }
    }
    return null
  }
  const allocation = await savedCreditLines(env, credit, invoice, {
    subtotal: invoice.subtotal_cents, taxable: basis.base.taxableBaseCents + basis.base.exemptBaseCents,
  })
  if (!allocation?.before || !allocation.after || allocation.before.subtotal - allocation.after.subtotal !== credit.subtotal_cents) return null
  const delta = allocation.after.taxable - allocation.before.taxable
  if (!Number.isSafeInteger(delta)) return null
  return { baseState: 'saved_credit_allocation' as const, netTaxableBaseCents: basis.tax.exempt ? 0 : delta, netExemptBaseCents: basis.tax.exempt ? delta : 0 }
}

async function sources(env: Bindings, url: URL) {
  const { business, period, start, end, customer } = await selection(env, url)
  const invoices = await all(env, `SELECT i.*, c.name AS customer_name, c.erased_at FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
    WHERE i.status='issued' AND ((i.issue_date>=? AND i.issue_date<?) OR EXISTS(SELECT 1 FROM nc_credit_notes n WHERE n.invoice_id=i.id AND n.issued_at>=? AND n.issued_at<?))
    ${customer ? 'AND i.customer_id=?' : ''} ORDER BY i.issue_date,i.id`, start, end, zonedStart(start, business.timezone), zonedStart(end, business.timezone), ...(customer ? [customer] : []))
  const entries: TaxSourceEntry[] = [], evidence = new Map<string, Row>(), unsupported: { id: string; number: string; currency: string; reason: string }[] = []
  for (const invoice of invoices) {
    const lines = await all(env, 'SELECT id,seq,kind,amount_cents,taxable FROM nc_invoice_lines WHERE invoice_id=? ORDER BY seq', invoice.id)
    const saved = parseJson<Row>(invoice.calculation_json, {})
    if (invoice.currency !== 'USD' || lines.some(line => line.kind === 'prepaid_purchase') || saved.inputs?.prepaidPurchase) {
      unsupported.push({ id: invoice.id, number: invoice.number, currency: invoice.currency, reason: invoice.currency !== 'USD' ? 'unsupported_currency' : 'prepaid_funding' })
      continue
    }
    const basis = frozen(invoice, lines)
    const href = (id: string) => { const query = new URLSearchParams({ period }); if (customer) query.set('customer', customer); return `/app/reports/tax-sources/${id}?${query}` }
    const common = { invoiceId: invoice.id, invoiceNumber: invoice.number, customerId: invoice.customer_id, customerName: invoice.erased_at ? 'Erased customer' : invoice.customer_name, jurisdiction: basis.jurisdiction }
    const original = { invoiceId: invoice.id, number: invoice.number, issueDate: invoice.issue_date, subtotalCents: invoice.subtotal_cents, taxCents: invoice.tax_cents, totalCents: invoice.total_cents, fingerprint: basis.fingerprint, declaredTax: basis.tax, lines }
    if (invoice.issue_date >= start && invoice.issue_date < end) {
      const entry: TaxSourceEntry = { ...basis.base, ...common, id: invoice.id, kind: 'invoice', number: invoice.number, date: invoice.issue_date,
        baseState: basis.known ? 'frozen_lines' : 'unknown', taxState: 'original', originalTaxCents: invoice.tax_cents, knownTaxCents: invoice.tax_cents, amountCents: invoice.total_cents, href: href(invoice.id) }
      entries.push(entry); evidence.set(entry.id, { original })
    }
    const credits = await all(env, 'SELECT * FROM nc_credit_notes WHERE invoice_id=? AND issued_at>=? AND issued_at<? ORDER BY issued_at,id', invoice.id, zonedStart(start, business.timezone), zonedStart(end, business.timezone))
    for (const credit of credits) {
      const tax = attributedCreditTax(credit)
      const allocated = await creditBases(env, credit, invoice, basis, tax)
      const entry: TaxSourceEntry = { ...amounts(), ...common, id: credit.id, kind: 'credit_note', number: credit.number, date: localDate(credit.issued_at, business.timezone),
        baseState: 'credit_not_allocated', ...allocated, taxState: tax === null ? 'unknown_credit' : 'attributed_credit', amountCents: credit.amount_cents,
        attributedTaxAdjustmentCents: tax === null ? 0 : -tax, knownTaxCents: tax === null ? 0 : -tax,
        attributedCreditSubtotalCents: tax === null ? 0 : credit.subtotal_cents, unattributedCreditCents: tax === null ? credit.amount_cents : 0,
        unallocatedCreditSubtotalCents: tax !== null && !allocated ? credit.subtotal_cents : 0, href: href(credit.id) }
      entries.push(entry); evidence.set(entry.id, { original, credit: { id: credit.id, number: credit.number, amountCents: credit.amount_cents, subtotalCents: tax === null ? null : credit.subtotal_cents, taxCents: tax, correctionId: credit.correction_id, cancellationId: credit.cancellation_id, voidReplacementId: credit.void_replacement_id } })
    }
  }
  const totals = amounts(), groups = new Map<string | null, TaxSourceAmounts & { jurisdiction: string | null; sourceIds: string[] }>()
  for (const entry of entries) {
    add(totals, entry)
    let group = groups.get(entry.jurisdiction)
    if (!group) { group = { ...amounts(), jurisdiction: entry.jurisdiction, sourceIds: [] }; groups.set(entry.jurisdiction, group) }
    add(group, entry)
    group.sourceIds.push(entry.id)
  }
  return { report: { metric: 'tax-sources', title: 'Declared tax sources', definition: TAX_SOURCE_DEFINITION, period, start, end, timezone: business.timezone,
    totals, groups: [...groups.values()].sort((a, b) => (a.jurisdiction ?? '').localeCompare(b.jurisdiction ?? '')), entries, unsupported,
    coverage: { providerReconciliation: 'not_covered', filingFormat: 'not_covered', importedHistory: 'not_covered', creditBaseAllocation: 'partial' } }, evidence }
}

export async function taxSourceReport(env: Bindings, actor: Actor, url: URL) {
  requireRead(actor, 'reports')
  return (await sources(env, url)).report
}
export async function taxSourceDetail(env: Bindings, actor: Actor, id: string, url: URL) {
  requireRead(actor, 'reports')
  const { report, evidence } = await sources(env, url), entry = report.entries.find(row => row.id === id)
  insist(entry, 'report_source_not_found', 404)
  return { period: report.period, definition: report.definition, entry, evidence: evidence.get(id) }
}
