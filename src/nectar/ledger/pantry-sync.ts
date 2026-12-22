import type { Bindings } from '../../auth.server'
import { actorLabel, can, requireMember, type Actor } from '../actor'
import { BALANCE_SQL } from '../balance-sql'
import { all, commit, guard, insist, NectarError, now, one, stmt } from '../core'
import { plainMoney } from '../decimal'
import type { Input } from '../input'
import { pantryClient, pantryOrigin, pantryRecord } from './pantry'
import { pantryMapping } from './pantry-mapping'

const PAYMENT_BATCH = 20

interface Invoice {
  id: string
  number: string
  customerId: string
  customer: string
  contactId: string | null
  issueDate: string
  dueDate: string
  subtotalCents: number
  taxCents: number
  totalCents: number
  balanceCents: number
  pendingAllocations: number
  /** 1 when a credit, refund, write-off or return exists that this per-invoice link never posts. */
  notSentHere: number
}
type PostingKind = 'invoice' | 'payment'
interface Posting {
  id: string
  body: string
  credentialHash: string
  remoteId: string | null
}
type Client = ReturnType<typeof pantryClient>

const invoiceQuery = `
  SELECT i.id,i.number,i.customer_id AS customerId,c.name AS customer,pc.contact_id AS contactId,
    i.issue_date AS issueDate,i.due_date AS dueDate,i.subtotal_cents AS subtotalCents,i.tax_cents AS taxCents,
    i.total_cents AS totalCents,${BALANCE_SQL} AS balanceCents,
    (SELECT COUNT(*) FROM nc_allocations a
      WHERE a.invoice_id=i.id AND NOT EXISTS(SELECT 1 FROM nc_pantry_postings s WHERE s.id='nectar-payment-'||a.id AND s.remote_id IS NOT NULL)
    ) AS pendingAllocations,
    (EXISTS(SELECT 1 FROM nc_credit_notes n WHERE n.invoice_id=i.id)
      OR EXISTS(SELECT 1 FROM nc_invoice_refunds r WHERE r.invoice_id=i.id AND r.status='completed')
      OR i.id IN (SELECT r.invoice_id FROM nc_cash_refund_evidence r WHERE r.invoice_id IS NOT NULL UNION ALL
        SELECT a.invoice_id FROM nc_cash_refund_evidence r JOIN nc_allocations a ON a.payment_id=r.payment_id)
      OR EXISTS(SELECT 1 FROM nc_write_offs w WHERE w.invoice_id=i.id AND w.status='executed')
      OR EXISTS(SELECT 1 FROM nc_processor_reversals r WHERE r.invoice_id=i.id)
      OR EXISTS(SELECT 1 FROM nc_usage_credit_applications u WHERE u.invoice_id=i.id)
      OR EXISTS(SELECT 1 FROM nc_balance_entries b WHERE b.invoice_id=i.id AND b.grant_id IS NOT NULL)) AS notSentHere
  FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
  LEFT JOIN nc_pantry_contacts pc ON pc.customer_id=i.customer_id
  WHERE i.status='issued' AND i.currency='USD' AND i.billing_entity_id IS NULL
    AND c.erased_at IS NULL AND i.number IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM nc_invoice_lines WHERE invoice_id=i.id AND kind='prepaid_purchase')`

export const canReviewPantry = (actor: Actor) =>
  actor.kind === 'member' && (can(actor, 'approve') || actor.role === 'accountant')

async function invoiceSource(env: Bindings, id: string) {
  const invoice = await one<Invoice>(env, invoiceQuery + ' AND i.id=?', id)
  insist(invoice, 'pantry_invoice_not_found', 404)
  return invoice
}

async function taxLines(env: Bindings, invoice: Invoice, taxCodeId: string | null) {
  // A reverse-charged invoice carries no VAT but is not exempt; Pantry has no reverse-charge code to post it under.
  insist(!await one(env, "SELECT 1 FROM nc_invoices WHERE id=? AND json_extract(calculation_json,'$.tax.reverseCharge') IS NOT NULL", invoice.id), 'pantry_tax_basis_unsupported', 409)
  if (invoice.taxCents === 0) return [{ amount: invoice.totalCents, taxCode: 'exempt' }]
  insist(taxCodeId, 'pantry_tax_mapping_required', 409)
  const source = await one<{ mode: string | null; taxableCents: number | null; exemptCents: number | null }>(env, `
    SELECT json_extract(i.calculation_json,'$.tax.mode') AS mode,
      SUM(CASE WHEN l.taxable=1 THEN l.amount_cents ELSE 0 END) AS taxableCents,
      SUM(CASE WHEN l.taxable=0 THEN l.amount_cents ELSE 0 END) AS exemptCents
    FROM nc_invoices i JOIN nc_invoice_lines l ON l.invoice_id=i.id WHERE i.id=? GROUP BY i.id`, invoice.id)
  insist(source?.mode === 'flat_rate' && source.taxableCents !== null && source.taxableCents > 0 &&
    source.exemptCents !== null && source.exemptCents >= 0 && source.taxableCents + source.exemptCents === invoice.subtotalCents &&
    invoice.taxCents > 0 && invoice.subtotalCents + invoice.taxCents === invoice.totalCents, 'pantry_tax_basis_unsupported', 409)
  return [{ amount: source.taxableCents, taxCode: taxCodeId }, { amount: source.exemptCents, taxCode: 'exempt' }]
    .filter(line => line.amount > 0)
}

const postingId = (kind: PostingKind, source: string) => `nectar-${kind}-${source}`
const posting = (env: Bindings, id: string) => one<Posting>(env,
  'SELECT id,body_json AS body,credential_hash AS credentialHash,remote_id AS remoteId FROM nc_pantry_postings WHERE id=?', id)
const errorCode = (error: unknown) => {
  if (error instanceof NectarError) return error.code
  throw error
}

async function post(env: Bindings, actor: Actor, client: Client, credentialHash: string,
  invoice: Invoice, kind: PostingKind, source: string, body: () => object | Promise<object>,
  validate: (record: Record<string, unknown>, savedBody: string) => void) {
  const id = postingId(kind, source)
  let saved = await posting(env, id)
  if (!saved) {
    await stmt(env, `INSERT INTO nc_pantry_postings(id,invoice_id,kind,body_json,credential_hash)
      SELECT ?,i.id,?,?,? FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
      WHERE i.id=? AND c.erased_at IS NULL AND EXISTS(SELECT 1 FROM nc_pantry_mapping WHERE connection_hash=?)
        AND (?='invoice' OR EXISTS(SELECT 1 FROM nc_allocations a WHERE a.id=? AND a.invoice_id=i.id))
      ON CONFLICT(id) DO NOTHING`, id, kind, JSON.stringify(await body()), credentialHash, invoice.id, credentialHash, kind, source).run()
    saved = await posting(env, id)
  }
  insist(saved, 'pantry_posting_missing', 409)
  if (saved.remoteId) return saved

  let remoteId: string | null = null
  let error: string | null = null
  try {
    insist(saved.credentialHash === credentialHash, 'pantry_retry_credential_changed', 409)
    insist(await one(env, 'SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL', invoice.customerId), 'pantry_invoice_not_found', 404)
    const record = pantryRecord(await client.call(kind === 'invoice' ? 'invoices' : 'payments', { key: id, body: saved.body }))
    insist(typeof record.id === 'string' && record.id.length > 0, 'pantry_invalid_response', 502)
    validate(record, saved.body)
    remoteId = record.id
  } catch (cause) { error = errorCode(cause) }

  await commit(env, [guard(env, 'stale', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL)', invoice.customerId),
    stmt(env, `UPDATE nc_pantry_postings SET remote_id=?,attempts=attempts+1,error_code=?
    WHERE id=? AND remote_id IS NULL AND EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL)`,
    remoteId, error, id, invoice.customerId)], {
    actor: actorLabel(actor), action: 'pantry.post', subject: invoice.id, detail: { kind, source, remoteId, error },
  })
  return (await posting(env, id))!
}

async function refreshBalance(env: Bindings, client: Client, invoice: Invoice, remoteId: string, contactId: string) {
  const checkedAt = now()
  let openCents: number | null = null
  let error: string | null = null
  try {
    const result = pantryRecord(await client.call(`invoices?${new URLSearchParams({ id: remoteId })}`))
    insist(Array.isArray(result.invoices) && result.invoices.length === 1, 'pantry_invoice_missing', 502)
    const remote = pantryRecord(result.invoices[0])
    insist(remote.id === remoteId && remote.number === invoice.number && remote.customer_id === contactId &&
      remote.total_cents === invoice.totalCents && (invoice.taxCents === 0 ||
        (remote.subtotal_cents === invoice.subtotalCents && remote.tax_cents === invoice.taxCents)), 'pantry_invoice_mismatch', 502)
    insist(remote.status === 'issued', 'pantry_draft_review_required', 409)
    insist(typeof remote.open_cents === 'number' && Number.isSafeInteger(remote.open_cents), 'pantry_invalid_response', 502)
    openCents = remote.open_cents
  } catch (cause) { error = errorCode(cause) }

  await stmt(env, `INSERT INTO nc_pantry_balances(invoice_id,open_cents,checked_at,error_code)
    SELECT i.id,?,?,? FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
    WHERE i.id=? AND c.erased_at IS NULL
    ON CONFLICT(invoice_id) DO UPDATE SET open_cents=COALESCE(excluded.open_cents,nc_pantry_balances.open_cents),
      checked_at=excluded.checked_at,error_code=excluded.error_code
    WHERE excluded.checked_at>=nc_pantry_balances.checked_at`, openCents, checkedAt, error, invoice.id).run()
  return error === null
}

export async function syncPantry(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const invoice = await invoiceSource(env, input.text('invoice'))
  // A whole receipt sent as one payment would be posted again here, once for each allocation.
  insist(!await one(env, "SELECT 1 FROM nc_audit WHERE action='pantry.send' LIMIT 1"), 'pantry_use_send', 409)
  const client = pantryClient(env)
  const mapping = await pantryMapping(env)
  insist(mapping?.origin === client.origin, 'pantry_mapping_required', 409)
  const credentialHash = await client.credentialHash()
  insist(mapping.connectionHash === credentialHash, 'pantry_mapping_required', 409)
  const posted = await post(env, actor, client, credentialHash, invoice, 'invoice', invoice.id, async () => {
    insist(invoice.contactId, 'pantry_customer_mapping_required', 409)
    insist(invoice.totalCents > 0, 'pantry_positive_invoice_required', 409)
    const lines = await taxLines(env, invoice, mapping.taxCodeId)
    return {
      customerId: invoice.contactId, number: invoice.number, issueDate: invoice.issueDate, dueDate: invoice.dueDate, post: invoice.taxCents === 0,
      lines: lines.map(line => ({ description: `Nectar invoice ${invoice.number}`, quantity: '1', rate: plainMoney(line.amount),
        accountId: mapping.incomeAccountId, taxCode: line.taxCode })),
    }
  }, (record, savedBody) => {
    const { customerId } = JSON.parse(savedBody)
    insist(record.number === invoice.number && record.customer_id === customerId &&
      (invoice.taxCents !== 0 || (record.status === 'issued' && record.total_cents === invoice.totalCents)),
      'pantry_invoice_mismatch', 502)
  })
  if (posted.remoteId) {
    // Use the invoice's original contact even after finance remaps the customer.
    const contactId = (JSON.parse(posted.body) as { customerId: string }).customerId
    // Pantry has no conditional issue call for the expected tax cents. Compare
    // its draft first and let finance issue it there before recording receipts.
    if (invoice.taxCents !== 0 && !await refreshBalance(env, client, invoice, posted.remoteId, contactId)) {
      return (await pantrySyncView(env, actor, invoice.id)).invoices[0]
    }
    const allocations = await all<{ id: string; amount: number; date: string }>(env, `
      SELECT a.id,a.amount_cents AS amount,p.received_on AS date FROM nc_allocations a
      JOIN nc_payments p ON p.id=a.payment_id
      LEFT JOIN nc_pantry_postings s ON s.id='nectar-payment-'||a.id
      WHERE a.invoice_id=? AND s.remote_id IS NULL ORDER BY a.allocated_at,a.id LIMIT ?`, invoice.id, PAYMENT_BATCH)
    for (const allocation of allocations) {
      const amount = plainMoney(allocation.amount)
      const payment = await post(env, actor, client, credentialHash, invoice, 'payment', allocation.id, () => ({
        direction: 'received', contactId, date: allocation.date, amount, bankAccountId: mapping.bankAccountId,
        reference: postingId('payment', allocation.id), allocations: [{ targetId: posted.remoteId, amount }], post: true,
      }), record => {
        const allocations = record.allocations
        insist(record.amount_cents === allocation.amount && record.contact_id === contactId && record.direction === 'received' &&
          !record.reversal_id && Array.isArray(allocations) && allocations.length === 1, 'pantry_payment_mismatch', 502)
        const applied = pantryRecord(allocations[0])
        insist(applied.target_kind === 'invoice' && applied.target_id === posted.remoteId && applied.amount_cents === allocation.amount,
          'pantry_payment_mismatch', 502)
      })
      if (!payment.remoteId) break
    }
    if (invoice.taxCents === 0 || allocations.length) await refreshBalance(env, client, invoice, posted.remoteId, contactId)
  }
  return (await pantrySyncView(env, actor, invoice.id)).invoices[0]
}

interface Evidence {
  invoiceId: string
  kind: PostingKind
  source: string
  remoteId: string | null
  attempts: number
  error: string | null
}
interface Balance { openCents: number | null; checkedAt: number; error: string | null }

export async function pantrySyncView(env: Bindings, actor: Actor, invoiceId?: string) {
  insist(canReviewPantry(actor), 'forbidden', 403)
  const [mapping, invoices] = await Promise.all([
    pantryMapping(env),
    invoiceId ? invoiceSource(env, invoiceId).then(row => [row]) : all<Invoice>(env, invoiceQuery + `
      ORDER BY EXISTS(SELECT 1 FROM nc_pantry_postings s WHERE s.invoice_id=i.id AND s.error_code IS NOT NULL) DESC,
      EXISTS(SELECT 1 FROM nc_pantry_balances b WHERE b.invoice_id=i.id AND b.error_code IS NOT NULL) DESC,
      i.issued_at DESC,i.id DESC LIMIT 100`),
  ])
  const ids = invoices.map(invoice => invoice.id)
  const evidence = await all<Evidence>(env, `
    SELECT invoice_id AS invoiceId,kind,id AS source,remote_id AS remoteId,attempts,error_code AS error
    FROM nc_pantry_postings WHERE invoice_id IN (SELECT value FROM json_each(?)) ORDER BY kind,id`, JSON.stringify(ids))
  const balances = await all<Balance & { invoiceId: string }>(env, `
    SELECT invoice_id AS invoiceId,open_cents AS openCents,checked_at AS checkedAt,error_code AS error
    FROM nc_pantry_balances WHERE invoice_id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))
  const origin = pantryOrigin(env)
  const connectionChanged = !!origin && !!mapping && (mapping.origin !== origin || mapping.connectionHash !== await pantryClient(env).credentialHash())
  return {
    connected: origin !== null && !connectionChanged,
    canRefreshMapping: !!origin && (!mapping || mapping.origin === origin),
    connectionChanged,
    mapping: mapping ? { incomeAccountId: mapping.incomeAccountId, bankAccountId: mapping.bankAccountId, taxCodeId: mapping.taxCodeId } : null,
    invoices: invoices.map(invoice => {
      const { customerId, contactId, ...source } = invoice
      const balance = balances.find(row => row.invoiceId === invoice.id) ?? null
      const postings = evidence.filter(row => row.invoiceId === invoice.id)
      return {
        ...source, customerId, contactId, postings, balance,
        differenceCents: balance?.openCents == null ? null : invoice.balanceCents - balance.openCents,
      }
    }),
  }
}
