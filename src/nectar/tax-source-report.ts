import type { Bindings } from '../auth.server'
import { requireRead, type Actor } from './actor'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, insist, one, parseJson, type Row } from './core'
import { nativeReportingCurrency } from './currency'
import { localDate, today, zonedStart } from './dates'
import { attributedCreditTax } from './financial-reports'
import { writeOffTaxLabel, writeOffTaxMovements } from './write-off-tax'

const definition = (currency: string) => `Read-only ${currency} source report. ` + 'Invoices and credits count in their own issue quarter in the business billing timezone. The jurisdiction is the original invoice’s frozen tax declaration. Net bases include full voids and credits with exact saved line evidence. An ordinary credit lowers the one base every line of its invoice shares. Credits with missing base evidence stay flagged and are excluded from net bases. Known tax uses saved, source-attributed credit tax. A bad-debt write-off lowers known tax by the VAT or GST in it, and a recovery raises it, each in the quarter it was recorded; the net bases stay as invoiced, and the law may allow that relief only later. Use provider records for reconciliation and filing.'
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
  kind: 'invoice' | 'credit_note' | 'write_off' | 'write_off_recovery'
  number: string
  invoiceId: string
  invoiceNumber: string
  customerId: string
  customerName: string
  date: string
  jurisdiction: string | null
  baseState: 'frozen_lines' | 'void_frozen_lines' | 'saved_credit_allocation' | 'uniform_lines' | 'unknown' | 'credit_not_allocated' | 'as_invoiced'
  taxState: 'original' | 'attributed_credit' | 'unknown_credit' | 'write_off'
  amountCents: number
  href: string
}
interface LineBases {
  subtotalCents: number
  taxableMarkedCents: number
}
interface CreditAllocation {
  baseState: 'void_frozen_lines' | 'saved_credit_allocation' | 'uniform_lines'
  before: LineBases
  after: LineBases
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

function lineBases(lines: unknown): LineBases | null {
  if (!Array.isArray(lines) || !lines.every(line => Number.isSafeInteger(line?.amountCents) && typeof line.taxable === 'boolean')) return null
  const subtotalCents = lines.reduce((sum, line) => sum + line.amountCents, 0)
  const taxableMarkedCents = lines.reduce((sum, line) => sum + (line.taxable ? line.amountCents : 0), 0)
  return Number.isSafeInteger(subtotalCents) && Number.isSafeInteger(taxableMarkedCents) ? { subtotalCents, taxableMarkedCents } : null
}

async function savedCreditLines(env: Bindings, credit: Row, invoice: Row, original: LineBases) {
  if (credit.cancellation_id) {
    const saved = await one(env, 'SELECT basis_json FROM nc_revenue_credits WHERE credit_id=? AND invoice_id=? AND customer_id=?',
      credit.id, invoice.id, invoice.customer_id)
    const basis = parseJson<Row>(saved?.basis_json, {})
    if (basis?.method !== 'unused-advance-service-credit' || basis.cancellation !== credit.cancellation_id
        || basis.originalInvoice !== invoice.id || basis.taxDeltaCents !== -credit.tax_cents) return null
    return { before: lineBases(basis.original), after: lineBases(basis.earned) }
  }
  if (credit.correction_id) {
    // Replay IDs preserve the same predecessor order used when the credit issued.
    const replay = await one(env, `SELECT r.lines_json, (
      SELECT p.value FROM json_each(CASE WHEN json_valid(c.plan_json) THEN c.plan_json END, '$.periods') p
      WHERE json_extract(CASE WHEN p.type='object' THEN p.value END, '$.invoice')=r.invoice_id
    ) AS plan_period, (
      SELECT p.lines_json FROM nc_usage_replays p WHERE p.invoice_id=r.invoice_id
      AND p.customer_id=r.customer_id AND p.id<r.id ORDER BY p.id DESC LIMIT 1
    ) AS previous_lines_json FROM nc_usage_replays r JOIN nc_usage_corrections c ON c.id=r.correction_id
      WHERE r.correction_id=? AND r.invoice_id=? AND r.customer_id=? AND c.customer_id=r.customer_id
      AND c.subscription_id=? AND c.status='approved'`,
    credit.correction_id, invoice.id, invoice.customer_id, invoice.subscription_id)
    if (!replay) return null
    const period = parseJson<Row>(replay.plan_period, {})
    if (period?.originalFingerprint !== invoice.source_fingerprint || period.subtotalCents !== -credit.subtotal_cents
        || period.taxCents !== -credit.tax_cents || period.totalCents !== -credit.amount_cents) return null
    const before = replay.previous_lines_json === null ? original : lineBases(parseJson(replay.previous_lines_json, null))
    const after = lineBases(parseJson(replay.lines_json, null))
    if (before && after && before.subtotalCents === period.before?.subtotalCents && after.subtotalCents === period.after?.subtotalCents) return { before, after }
  }
  return null
}

async function creditAllocation(env: Bindings, credit: Row, invoice: Row, basis: ReturnType<typeof frozen>, tax: number | null): Promise<CreditAllocation | null> {
  if (!basis.known || !basis.jurisdiction || tax === null) return null
  const original = { subtotalCents: invoice.subtotal_cents, taxableMarkedCents: basis.base.taxableBaseCents + basis.base.exemptBaseCents }
  if (credit.void_replacement_id) {
    if (credit.amount_cents === invoice.total_cents && credit.subtotal_cents === invoice.subtotal_cents && tax === invoice.tax_cents) {
      return { baseState: 'void_frozen_lines', before: original, after: { subtotalCents: 0, taxableMarkedCents: 0 } }
    }
    return null
  }
  if (!credit.cancellation_id && !credit.correction_id) {
    // An ordinary credit names no lines. Its base is known only when every line had the same tax treatment.
    const taxable = original.taxableMarkedCents === original.subtotalCents
    if (!taxable && original.taxableMarkedCents !== 0) return null
    const subtotalCents = original.subtotalCents - credit.subtotal_cents
    return { baseState: 'uniform_lines', before: original, after: { subtotalCents, taxableMarkedCents: taxable ? subtotalCents : 0 } }
  }
  const allocation = await savedCreditLines(env, credit, invoice, original)
  if (!allocation?.before || !allocation.after
      || allocation.before.subtotalCents - allocation.after.subtotalCents !== credit.subtotal_cents
      || !Number.isSafeInteger(allocation.after.taxableMarkedCents - allocation.before.taxableMarkedCents)) return null
  return { baseState: 'saved_credit_allocation', before: allocation.before, after: allocation.after }
}

async function sources(env: Bindings, url: URL) {
  const { business, period, start, end, customer } = await selection(env, url)
  const currency = await nativeReportingCurrency(env, customer) ?? 'USD'
  const startInstant = zonedStart(start, business.timezone), endInstant = zonedStart(end, business.timezone)
  const writeOffs = await writeOffTaxMovements(env, startInstant, endInstant, customer)
  const invoices = await all(env, `SELECT i.*, c.name AS customer_name, c.erased_at FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
    WHERE i.status='issued' AND ((i.issue_date>=? AND i.issue_date<?) OR EXISTS(SELECT 1 FROM nc_credit_notes n WHERE n.invoice_id=i.id AND n.customer_id=i.customer_id AND n.issued_at>=? AND n.issued_at<?)
      OR i.id IN (SELECT value FROM json_each(?)))
    ${customer ? 'AND i.customer_id=?' : ''} ORDER BY i.issue_date,i.id`, start, end, startInstant, endInstant, JSON.stringify(writeOffs.map(row => row.invoice_id)), ...(customer ? [customer] : []))
  const entries: TaxSourceEntry[] = [], unsupported: { id: string; number: string; currency: string; reason: string }[] = []
  const evidence = new Map<string, { original: Row; credit?: Row; writeOff?: Row; allocation?: CreditAllocation | null }>()
  for (const invoice of invoices) {
    const lines = await all(env, 'SELECT id,seq,kind,amount_cents,taxable FROM nc_invoice_lines WHERE invoice_id=? ORDER BY seq', invoice.id)
    const saved = parseJson<Row>(invoice.calculation_json, {})
    if (invoice.currency !== currency || lines.some(line => line.kind === 'prepaid_purchase') || saved.inputs?.prepaidPurchase) {
      unsupported.push({ id: invoice.id, number: invoice.number, currency: invoice.currency, reason: invoice.currency !== currency ? 'unsupported_currency' : 'prepaid_funding' })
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
    for (const row of writeOffs.filter(row => row.invoice_id === invoice.id)) {
      const entry: TaxSourceEntry = { ...amounts(), ...common, id: row.id, kind: row.kind, number: writeOffTaxLabel(row), date: localDate(row.at, business.timezone),
        baseState: 'as_invoiced', taxState: 'write_off', amountCents: Math.abs(row.amount_cents), attributedTaxAdjustmentCents: -row.tax_cents, knownTaxCents: -row.tax_cents, href: href(row.id) }
      entries.push(entry); evidence.set(entry.id, { original, writeOff: { id: row.write_off_id, amountCents: Math.abs(row.amount_cents), taxCents: Math.abs(row.tax_cents) } })
    }
    const credits = await all(env, 'SELECT * FROM nc_credit_notes WHERE invoice_id=? AND customer_id=? AND issued_at>=? AND issued_at<? ORDER BY issued_at,id',
      invoice.id, invoice.customer_id, startInstant, endInstant)
    for (const credit of credits) {
      const tax = attributedCreditTax(credit)
      const allocation = await creditAllocation(env, credit, invoice, basis, tax)
      const delta = allocation ? allocation.after.taxableMarkedCents - allocation.before.taxableMarkedCents : 0
      const entry: TaxSourceEntry = { ...amounts(), ...common, id: credit.id, kind: 'credit_note', number: credit.number, date: localDate(credit.issued_at, business.timezone),
        baseState: allocation?.baseState ?? 'credit_not_allocated', taxState: tax === null ? 'unknown_credit' : 'attributed_credit', amountCents: credit.amount_cents,
        netTaxableBaseCents: basis.tax.exempt ? 0 : delta, netExemptBaseCents: basis.tax.exempt ? delta : 0,
        attributedTaxAdjustmentCents: tax === null ? 0 : -tax, knownTaxCents: tax === null ? 0 : -tax,
        attributedCreditSubtotalCents: tax === null ? 0 : credit.subtotal_cents, unattributedCreditCents: tax === null ? credit.amount_cents : 0,
        unallocatedCreditSubtotalCents: tax !== null && !allocation ? credit.subtotal_cents : 0, href: href(credit.id) }
      entries.push(entry); evidence.set(entry.id, { original, credit: { id: credit.id, number: credit.number, amountCents: credit.amount_cents, subtotalCents: tax === null ? null : credit.subtotal_cents, taxCents: tax, correctionId: credit.correction_id, cancellationId: credit.cancellation_id, voidReplacementId: credit.void_replacement_id }, allocation })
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
  return { report: { metric: 'tax-sources', title: 'Declared tax sources', currency, definition: definition(currency), period, start, end, timezone: business.timezone,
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
  return { period: report.period, currency: report.currency, definition: report.definition, entry, evidence: evidence.get(id) }
}
