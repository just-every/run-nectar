import type { Bindings } from '../auth.server'
import { cadenceBasis, CADENCE_STAGES } from './cadence-basis'
import { accountContactHold } from './cadence-holds'
import { collectionDiagnosis } from './collection-diagnosis'
import { all, fingerprint, one, type Row } from './core'
import { INVOICE_MAILBOX } from './invoice-delivery'

export const overdueStages = CADENCE_STAGES.filter(stage => stage > 0)
export const reminderHolds = [
  'unavailable', 'not_enrolled', 'policy_disabled', 'no_matching_rule', 'invalid_recipient', 'stage_not_current',
  'paid', 'written_off', 'promise', 'disputed', 'account_disputed', 'payment_evidence_stale', 'bounce_open',
  'already_claimed', 'uncertain', 'superseded', 'native_approval_required', 'owner_unavailable', 'mail_off', 'suppressed',
] as const

export function reminderInvoice(env: Bindings, id: string, stage: number) {
  return one(env, `SELECT c.revision FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
    LEFT JOIN nc_cadence_deliveries d ON d.invoice_id=i.id AND d.stage=?
    WHERE i.id=? AND i.status='issued' AND i.currency='USD' AND c.currency='USD'
      AND c.status='active' AND c.erased_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id,d.id))`, stage, id)
}

type Basis = Awaited<ReturnType<typeof cadenceBasis>>

// A person must already have approved the exact native reservation. The
// separate Business decision never supplies a cadence approval.
function nativeApproval(basis: Basis, row: Row | null) {
  return row?.status === 'pending' && row.approval_mode === 'human' && row.approved_by && row.approved_at != null
    && row.basis_key === basis.basisKey && row.recipient === basis.recipient && row.subject === basis.subject
    && row.body === basis.body && row.collectible_cents === basis.invoice.collectibleCents
}

async function contactHold(env: Bindings, basis: Basis, row: Row | null) {
  const { invoice, policy, recipient } = basis
  if (basis.reason) return basis.reason
  if (!INVOICE_MAILBOX.test(recipient)) return 'invalid_recipient'
  if (row?.status === 'superseded') return 'superseded'
  if (row?.claimed_at != null) return ['sending', 'uncertain'].includes(row.status) ? 'uncertain' : 'already_claimed'
  // Agent contact stops for the whole account, including a sibling's
  // dispute and customer requests still awaiting a staff decision.
  if ((await accountContactHold(env, invoice.customer_id)).held || await one(env, `
    SELECT 1 FROM nc_portal_invoice_disputes p WHERE p.customer_id=? AND NOT EXISTS
      (SELECT 1 FROM nc_cadence_disputes d WHERE d.id=p.id AND d.resolved_at IS NOT NULL)`, invoice.customer_id)) return 'account_disputed'
  if (await one(env, `SELECT 1 FROM nc_cadence_deliveries d JOIN nc_invoices i ON i.id=d.invoice_id
    JOIN nc_cadence_mail_events e ON e.delivery_id=d.id AND e.event='email.bounced'
    JOIN nc_tasks t ON t.id=e.task_id WHERE i.customer_id=? AND d.recipient=? AND t.status='open'
    UNION ALL SELECT 1 FROM nc_billing_notices n JOIN nc_tasks t ON t.id='invoice-bounce-'||n.invoice_id
    WHERE n.customer_id=? AND n.recipient=? AND n.bounced_at IS NOT NULL AND t.status='open'`,
    invoice.customer_id, recipient, invoice.customer_id, recipient)) return 'bounce_open'
  if (await one(env, "SELECT 1 FROM nc_cadence_deliveries WHERE invoice_id=? AND status IN ('sending','uncertain')", invoice.id)) return 'uncertain'
  const [diagnosis] = await collectionDiagnosis(env, invoice.customer_id, [{
    id: invoice.id, number: invoice.number, sourceFingerprint: invoice.source_fingerprint, invoiceBalanceCents: invoice.balance_cents,
  }])
  if (diagnosis.reason === 'payment_evidence_stale') return diagnosis.reason
  if (env.RER_DEMO === '1' || env.MAIL_PROVIDER === 'development') return 'suppressed'
  if (!env.MAIL_PROVIDER || env.MAIL_PROVIDER === 'none' || !env.MAIL_FROM || !env.MAIL_API_KEY
    || env.MAIL_PROVIDER === 'cloudflare' && !env.MAIL_ACCOUNT_ID || env.MAIL_PROVIDER === 'rer' && !env.MAIL_RELAY_URL) return 'mail_off'
  if (policy.require_human && !nativeApproval(basis, row)) return 'native_approval_required'
  return null
}

/** The owner can compare this exact reference on the native screen. No
 * address, mail body or operator notes enter the door's durable summaries. */
export async function cadencePreview(env: Bindings, id: string, stage: number) {
  const customer = await reminderInvoice(env, id, stage)
  if (!customer) return null
  const basis = await cadenceBasis(env, id, stage)
  const { invoice, policy } = basis
  const stages = await all(env, 'SELECT stage,status,claimed_at FROM nc_cadence_deliveries WHERE invoice_id=?', id)
  const row = await one(env, 'SELECT * FROM nc_cadence_deliveries WHERE invoice_id=? AND stage=?', id, stage)
  const escalate = stage === 15 && !await one(env, 'SELECT 1 FROM nc_cadence_escalations WHERE invoice_id=?', id)
  const owner = escalate ? await one(env, "SELECT id,name,email FROM nc_members WHERE status='active' AND role='owner' ORDER BY created_at,id LIMIT 1") : null
  const hold = await contactHold(env, basis, row) ?? (escalate && !owner ? 'owner_unavailable' : null)
  // A fresh reservation closes missed, unclaimed stages. It leaves every
  // prior attempt intact, including those still awaiting delivery events.
  const supersede = hold || row?.basis_key === basis.basisKey ? [] : CADENCE_STAGES.filter(offset => {
    const prior = stages.find(entry => entry.stage === offset)
    return offset < stage && (!prior || prior.claimed_at == null && ['pending', 'awaiting_approval'].includes(prior.status))
  })
  const reference = await fingerprint({
    basis: basis.basisKey, policy, customer, dueDate: invoice.due_date, businessRevision: invoice.business.revision,
    day: invoice.day, owner, hold, supersede, reservation: row && [row.id, row.status, row.approval_mode, row.approved_by, row.approved_at],
    from: env.MAIL_FROM, provider: env.MAIL_PROVIDER, account: env.MAIL_ACCOUNT_ID, relay: env.MAIL_RELAY_URL,
  })
  return { basis, reference, hold, escalate, supersede }
}
