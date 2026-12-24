import type { Bindings } from '../auth.server'
import { all, insist, readsTogether, stmt, type Row } from './core'
import { addMonthsClamped } from './dates'
import { erasureChunks } from './erasure-sql'

export const financialAnniversary = (latest: string) => addMonthsClamped(latest, 84)

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`

// A retention receipt names documents by (kind, record_id). In particular an
// imported invoice and a native invoice do not share a numbering space.
const documentKinds = new Map([
  ['nc_invoices', 'invoice'], ['nc_payments', 'payment'], ['nc_credit_notes', 'credit-note'],
  ['nc_incumbent_invoices', 'incumbent-invoice'],
])

// Some receipt kinds cover both native and imported cash custody.
const cashKinds = new Map([
  ['nc_imported_collections', 'incumbent-collection'], ['nc_processor_cash_imported_applications', 'incumbent-collection'],
  ['nc_processor_transactions', 'processor-cash'], ['nc_processor_cash_transactions', 'processor-cash'],
  ['nc_processor_cash_returns', 'processor-cash-return'],
])

// These records can stand alone without an invoice or payment. They belong
// to the customer's financial group, including unsuccessful processor events.
const customerHistory = new Set([
  'nc_transfer_instructions', 'nc_prepaid_topup_authorizations',
  'nc_processor_cash_applications', 'nc_processor_cash_balances', 'nc_processor_cash_escalations',
  'nc_processor_cash_imported_applications', 'nc_processor_cash_imported_takeovers',
  'nc_processor_cash_returns', 'nc_processor_cash_transactions', 'nc_processor_cash_unmatched',
  'nc_processor_events', 'nc_processor_failures', 'nc_processor_objects', 'nc_processor_refund_dates',
  'nc_processor_reversals', 'nc_processor_transactions',
])

// Relationships without a foreign key. Corrected additions record the
// correction in invoice_id. Notes and metadata have a separate kind column.
const invoiceLinks = new Set(['nc_usage_events', 'nc_planned_bills', 'nc_payment_link_attempts', 'nc_native_reconfirmations'])
const recordLinks = new Set(['nc_notes', 'nc_metadata_revisions'])
const recordTables = new Map([['invoice', 'nc_invoices'], ['payment', 'nc_payments'], ['credit-note', 'nc_credit_notes']])

// Only these families may follow the approved documents. A reference from a
// setting (for example the source of a numbering series) is not permission
// to delete it. New relationships outside this list fail closed at the FK.
const history = new Set([
  ...documentKinds.keys(), ...customerHistory, ...invoiceLinks, ...recordLinks,
  'nc_incumbent_history', 'nc_imported_collections', 'nc_incumbent_revenue',
  'nc_invoice_lines', 'nc_charges', 'nc_billing_components', 'nc_invoice_payers',
  'nc_hierarchy_consumed', 'nc_hierarchy_sources', 'nc_ap_rejections', 'nc_portal_invoice_disputes',
  'nc_interval_cancel_requests', 'nc_plan_changes', 'nc_plan_change_adjustments', 'nc_plan_change_credit_requests',
  'nc_credit_requests', 'nc_credit_correction_mail', 'nc_credit_correction_requests', 'nc_note_mentions',
  'nc_usage_adjustments', 'nc_usage_corrections', 'nc_usage_correction_mail', 'nc_usage_credit_applications',
  'nc_usage_replays', 'nc_usage_voids', 'nc_revenue_credits', 'nc_revenue_entries', 'nc_revenue_schedules',
  'nc_prepaid_requests', 'nc_prepaid_consents', 'nc_prepaid_corrections', 'nc_prepaid_funding_intents',
  'nc_prepaid_grants', 'nc_prepaid_ledger', 'nc_prepaid_refund_credits', 'nc_prepaid_refund_intakes',
  'nc_prepaid_refund_mail', 'nc_prepaid_refunds', 'nc_prepaid_topup_claims', 'nc_prepaid_topup_states',
  'nc_ach_payment_evidence', 'nc_allocations', 'nc_invoice_refunds', 'nc_payment_moves', 'nc_payment_receipts',
  'nc_balance_entries', 'nc_balance_requests', 'nc_ledger_postings', 'nc_write_offs', 'nc_write_off_recoveries',
  'nc_automatic_collection_authorizations', 'nc_automatic_collection_events', 'nc_automatic_collections',
  'nc_invoice_partial_authority', 'nc_invoice_partial_payments', 'nc_invoice_partial_reservations',
  'nc_invoice_partial_returns', 'nc_invoice_schedule_authority', 'nc_native_collection_claims',
  'nc_native_collections', 'nc_native_reconfirmation_authority', 'nc_payment_link_attributions', 'nc_trial_collections',
  'nc_remittance_allocations', 'nc_remittance_origins', 'nc_remittances', 'nc_webhook_invoice_settlements',
  'nc_pantry_balances', 'nc_pantry_postings', 'nc_purse_invoice_submissions', 'nc_billing_notice_authority', 'nc_billing_notices',
  'nc_cadence_deliveries', 'nc_cadence_disputes', 'nc_cadence_enrollments', 'nc_cadence_escalations',
  'nc_cadence_mail_events', 'nc_cadence_promises', 'nc_tasks', 'nc_dunning_authority', 'nc_dunning_deliveries',
  'nc_dunning_mail_authority', 'nc_dunning_recoveries', 'nc_dunning_series',
])

interface Link { from: string; table: string; to: string }
interface HistoryTable { name: string; keys: string[]; links: Link[]; rows: Row[]; selected: Set<Row> }

/** Read only the keys needed to follow financial relationships. Each foreign
 * key points from a dependent to one particular parent table. */
async function historyTables(env: Bindings, customer: string) {
  const db = readsTogether(env)
  return Promise.all([...history].map(async (name): Promise<HistoryTable> => {
    const [columns, foreign] = await Promise.all([
      all(db, `PRAGMA table_info(${quote(name)})`),
      all<Link>(db, `PRAGMA foreign_key_list(${quote(name)})`),
    ])
    const keys = columns.filter(c => c.pk).map(c => c.name)
    insist(keys.length, 'erasure_record_key_required', 409)
    const links = foreign.filter(link => link.to === 'id' && history.has(link.table))
    const fields = new Set([...keys, ...links.map(link => link.from)])
    if (invoiceLinks.has(name)) fields.add('invoice_id')
    if (recordLinks.has(name)) { fields.add('kind'); fields.add('record_id') }
    if (name === 'nc_incumbent_history') fields.add('kind')
    // A move and a consolidated invoice link two customers. Only the link
    // follows the expiring document, never the document on the other end.
    const shared = ['nc_payment_moves', 'nc_hierarchy_consumed', 'nc_hierarchy_sources'].includes(name)
    const scoped = !shared && columns.some(c => c.name === 'customer_id')
    if (scoped) fields.add('customer_id')
    const sql = `SELECT ${[...fields].map(quote).join(',')} FROM ${quote(name)}`
    const rows = name === 'nc_invoices' ? await all(db, sql + " WHERE customer_id=? AND status='issued'", customer)
      : scoped ? await all(db, sql + ' WHERE customer_id=? OR customer_id IS NULL', customer) : await all(db, sql)
    return { name, keys, links, rows, selected: new Set() }
  }))
}

export async function financialHistory(env: Bindings, customer: string, retained: Row[]) {
  const tables = await historyTables(env, customer)
  const unmatched = new Map<string, Set<string>>()
  const ids = new Map<string, Set<string>>()
  function remember(index: Map<string, Set<string>>, kind: string, id: string) {
    if (!index.has(kind)) index.set(kind, new Set())
    index.get(kind)!.add(id)
  }
  function select(table: HistoryTable, row: Row) {
    table.selected.add(row)
    // A replay's integer key identifies only that row for DELETE.
    if (typeof row.id === 'string') remember(ids, table.name, row.id)
    // Only these parents are part of their child's issued history. Rejected
    // corrections, unbilled usage and independent promotions stay put.
    if (table.name === 'nc_usage_replays') remember(ids, 'nc_usage_corrections', row.correction_id)
    if (table.name === 'nc_prepaid_funding_intents' && row.request_id) remember(ids, 'nc_prepaid_requests', row.request_id)
  }
  for (const row of retained) remember(unmatched, row.kind, row.record_id)
  for (const table of tables) {
    const { name } = table
    for (const row of table.rows) {
      if (row.customer_id !== customer) continue
      const kind = name === 'nc_incumbent_history' ? `incumbent-${row.kind}` : documentKinds.get(name) ?? cashKinds.get(name)
      const onReceipt = kind && unmatched.get(kind)?.delete(row.id)
      if (onReceipt || customerHistory.has(name)) select(table, row)
    }
  }
  insist([...unmatched.values()].every(group => !group.size), 'financial_retention_mismatch', 409)

  function dependent({ name, links }: HistoryTable, row: Row) {
    const recordTable = recordLinks.has(name) && recordTables.get(row.kind)
    if (recordTable && ids.get(recordTable)?.has(row.record_id)) return true
    if (invoiceLinks.has(name) && ids.get('nc_invoices')?.has(row.invoice_id)) return true
    if (name === 'nc_usage_events' && ids.get('nc_usage_corrections')?.has(row.invoice_id)) return true
    return ids.get(name)?.has(row.id) || links.some(link => ids.get(link.table)?.has(row[link.from]))
  }

  for (let changed = true; changed;) {
    changed = false
    for (const table of tables) {
      if (documentKinds.has(table.name)) continue
      for (const row of table.rows) {
        if (table.selected.has(row) || !dependent(table, row)) continue
        select(table, row)
        changed = true
      }
    }
  }

  const statements: D1PreparedStatement[] = [], records: { kind: string; records: number }[] = []
  const remaining = new Set(tables.filter(table => table.selected.size))
  // A plan change or refund and its issued credit name each other. Release
  // the credit's nullable link only for a matched pair in this removal.
  const credits = tables.find(table => table.name === 'nc_credit_notes')!
  for (const field of ['plan_change_id', 'invoice_refund_id']) {
    const link = credits.links.find(link => link.from === field)!
    const parents = tables.find(table => table.name === link.table)!
    const issued = new Map([...parents.selected].map(row => [row.id, row.credit_id]))
    const linked = [...credits.selected].filter(row => row[field] !== null)
    insist(linked.every(row => issued.get(row[field]) === row.id), 'financial_retention_mismatch', 409)
    for (const chunk of erasureChunks(linked.map(row => row.id))) {
      statements.push(stmt(env, `UPDATE nc_credit_notes SET ${quote(field)}=NULL
        WHERE customer_id=? AND id IN (SELECT value FROM json_each(?))`, customer, JSON.stringify(chunk)))
    }
    credits.links = credits.links.filter(other => other !== link)
  }
  while (remaining.size) {
    const leaves = [...remaining].filter(parent => ![...remaining].some(child =>
      child !== parent && child.links.some(link => link.table === parent.name)))
    insist(leaves.length, 'financial_retention_dependency_cycle', 409)
    for (const table of leaves) {
      const { name, selected, keys } = table
      records.push({ kind: name, records: selected.size })
      const values = keys.map((_, i) => `json_extract(value,'$[${i}]')`).join(',')
      for (const chunk of erasureChunks([...selected].map(row => keys.map(key => row[key])))) {
        statements.push(stmt(env, `DELETE FROM ${quote(name)} WHERE (${keys.map(quote).join(',')}) IN (SELECT ${values} FROM json_each(?))`, JSON.stringify(chunk)))
      }
      remaining.delete(table)
    }
  }
  return { statements, records }
}
