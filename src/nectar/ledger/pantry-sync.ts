import type { Bindings } from '../../auth.server'
import { actorLabel, can, requireMember, type Actor } from '../actor'
import { BALANCE_SQL } from '../balance-sql'
import { all, commit, insist, NectarError, now, one, stmt } from '../core'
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
  taxCents: number
  totalCents: number
  balanceCents: number
  pendingAllocations: number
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
    i.issue_date AS issueDate,i.due_date AS dueDate,i.tax_cents AS taxCents,
    i.total_cents AS totalCents,${BALANCE_SQL} AS balanceCents,
    (SELECT COUNT(*) FROM nc_allocations a
      WHERE a.invoice_id=i.id AND NOT EXISTS(SELECT 1 FROM nc_pantry_postings s WHERE s.id='nectar-payment-'||a.id AND s.remote_id IS NOT NULL)
    ) AS pendingAllocations
  FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
  LEFT JOIN nc_pantry_contacts pc ON pc.customer_id=i.customer_id
  WHERE i.status='issued' AND i.currency='USD' AND i.billing_entity_id IS NULL
    AND c.erased_at IS NULL AND i.number IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=i.id)`

export const canReviewPantry = (actor: Actor) =>
  actor.kind === 'member' && (can(actor, 'approve') || actor.role === 'accountant')

async function invoiceSource(env: Bindings, id: string) {
  const invoice = await one<Invoice>(env, invoiceQuery + ' AND i.id=?', id)
  insist(invoice, 'pantry_invoice_not_found', 404)
  return invoice
}

const postingId = (kind: PostingKind, source: string) => `nectar-${kind}-${source}`
const posting = (env: Bindings, id: string) => one<Posting>(env,
  'SELECT id,body_json AS body,credential_hash AS credentialHash,remote_id AS remoteId FROM nc_pantry_postings WHERE id=?', id)
const errorCode = (error: unknown) => {
  if (error instanceof NectarError) return error.code
  throw error
}

async function post(env: Bindings, actor: Actor, client: Client, credentialHash: string,
  invoice: Invoice, kind: PostingKind, source: string, body: () => object) {
  const id = postingId(kind, source)
  let saved = await posting(env, id)
  if (!saved) {
    await stmt(env, `INSERT INTO nc_pantry_postings(id,invoice_id,kind,body_json,credential_hash)
      SELECT ?,i.id,?,?,? FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
      WHERE i.id=? AND c.erased_at IS NULL
      ON CONFLICT(id) DO NOTHING`, id, kind, JSON.stringify(body()), credentialHash, invoice.id).run()
    saved = await posting(env, id)
  }
  insist(saved, 'pantry_posting_missing', 409)
  if (saved.remoteId) return saved

  let remoteId: string | null = null
  let error: string | null = null
  try {
    insist(saved.credentialHash === credentialHash, 'pantry_retry_credential_changed', 409)
    const record = pantryRecord(await client.call(kind === 'invoice' ? 'invoices' : 'payments', { key: id, body: saved.body }))
    insist(typeof record.id === 'string' && record.id.length > 0, 'pantry_invalid_response', 502)
    if (kind === 'invoice') {
      insist(record.number === invoice.number && record.total_cents === invoice.totalCents, 'pantry_invoice_mismatch', 502)
    }
    remoteId = record.id
  } catch (cause) { error = errorCode(cause) }

  await commit(env, [stmt(env, `UPDATE nc_pantry_postings SET remote_id=?,attempts=attempts+1,error_code=?
    WHERE id=? AND remote_id IS NULL AND EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL)`,
    remoteId, error, id, invoice.customerId)], {
    actor: actorLabel(actor), action: 'pantry.post', subject: invoice.id, detail: { kind, source, remoteId, error },
  })
  return (await posting(env, id))!
}

async function refreshBalance(env: Bindings, client: Client, invoice: Invoice, remoteId: string) {
  const checkedAt = now()
  let openCents: number | null = null
  let error: string | null = null
  try {
    const result = pantryRecord(await client.call(`invoices?${new URLSearchParams({ id: remoteId })}`))
    insist(Array.isArray(result.invoices) && result.invoices.length === 1, 'pantry_invoice_missing', 502)
    const remote = pantryRecord(result.invoices[0])
    insist(remote.id === remoteId && remote.number === invoice.number && remote.total_cents === invoice.totalCents &&
      typeof remote.open_cents === 'number' && Number.isSafeInteger(remote.open_cents), 'pantry_invoice_mismatch', 502)
    openCents = remote.open_cents
  } catch (cause) { error = errorCode(cause) }

  await stmt(env, `INSERT INTO nc_pantry_balances(invoice_id,open_cents,checked_at,error_code)
    SELECT i.id,?,?,? FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
    WHERE i.id=? AND c.erased_at IS NULL
    ON CONFLICT(invoice_id) DO UPDATE SET open_cents=excluded.open_cents,checked_at=excluded.checked_at,error_code=excluded.error_code
    WHERE excluded.checked_at>=nc_pantry_balances.checked_at`, openCents, checkedAt, error, invoice.id).run()
}

export async function syncPantry(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const invoice = await invoiceSource(env, input.text('invoice'))
  const client = pantryClient(env)
  const mapping = await pantryMapping(env)
  insist(mapping?.origin === client.origin, 'pantry_mapping_required', 409)
  const credentialHash = await client.credentialHash()
  const posted = await post(env, actor, client, credentialHash, invoice, 'invoice', invoice.id, () => {
    insist(invoice.contactId, 'pantry_customer_mapping_required', 409)
    insist(invoice.totalCents > 0, 'pantry_positive_invoice_required', 409)
    insist(invoice.taxCents === 0, 'pantry_tax_mapping_unsupported', 409)
    return {
      customerId: invoice.contactId, number: invoice.number, issueDate: invoice.issueDate, dueDate: invoice.dueDate, post: true,
      lines: [{ description: `Nectar invoice ${invoice.number}`, quantity: '1', rate: plainMoney(invoice.totalCents),
        accountId: mapping.incomeAccountId, taxCode: 'exempt' }],
    }
  })
  if (posted.remoteId) {
    // Use the invoice's original contact even after finance remaps the customer.
    const contactId = (JSON.parse(posted.body) as { customerId: string }).customerId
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
      }))
      if (!payment.remoteId) break
    }
    await refreshBalance(env, client, invoice, posted.remoteId)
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
  return {
    connected: origin !== null && (!mapping || mapping.origin === origin),
    mapping: mapping ? { incomeAccountId: mapping.incomeAccountId, bankAccountId: mapping.bankAccountId } : null,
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
