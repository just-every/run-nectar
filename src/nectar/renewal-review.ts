// Staff review of one paid service boundary. The instruction and subsequent
// evidence are private to this read. Neither is part of a shared audit event.
import type { Bindings } from '../auth.server'
import { actorLabel, requireMember, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, commit, guard, insist, newId, one, stmt, type Row } from './core'
import { addDays, localDate, zonedStart } from './dates'
import type { Input } from './input'

export function requireReviewer(actor: Actor) {
  requireMember(actor, 'approve')
  insist(actor.sessionId && (actor.role === 'owner' || actor.role === 'finance'), 'forbidden', 403)
}

function reviewerGuard(env: Bindings, actor: Actor) {
  return guard(env, 'reviewer_changed', `EXISTS(SELECT 1 FROM nc_members m
    JOIN oa_operators o ON lower(o.email)=m.email JOIN oa_sessions a ON a.operator_id=o.id
    WHERE m.id=? AND m.status='active' AND m.role=? AND o.status='active'
      AND (m.role='finance' OR o.role='owner') AND a.id=? AND a.operator_version=o.version
      AND a.revoked_at IS NULL AND a.expires_at>unixepoch()*1000)`, actor.id, actor.role, actor.sessionId)
}

// Use the same proof for discovery and inside the D1 write. One direct
// allocation must cover the actual current service through the boundary.
// A zero balance alone could mean a write-off, a credit or several payers.
const paidService = `i.status='issued' AND i.invoice_kind='recurring' AND i.total_cents>0
  AND i.period_start>=t.start_date AND i.period_end=t.end_date AND i.period_start<=d.day
  AND i.issue_date<=d.day AND p.received_on<=d.day AND p.currency=i.currency AND c.currency=i.currency
  AND p.amount_cents=i.total_cents AND a.amount_cents=i.total_cents AND ${BALANCE_SQL}=0
  AND EXISTS(SELECT 1 FROM nc_billing_components b JOIN nc_items item ON item.id=b.item_id
    JOIN nc_price_intervals price ON price.price_id=item.price_id
    JOIN nc_invoice_lines line ON line.invoice_id=b.invoice_id AND line.price_id=item.price_id
      AND line.amount_cents>0 AND line.period_start<=d.day AND line.period_end=b.service_end
    WHERE b.invoice_id=i.id AND b.subscription_id=s.id AND price.billing_timing='advance'
    AND b.service_start<=d.day AND b.service_end=t.end_date AND item.origin='native')
  AND NOT EXISTS(SELECT 1 FROM nc_allocations x WHERE (x.invoice_id=i.id OR x.payment_id=p.id) AND x.id<>a.id)
  AND NOT EXISTS(SELECT 1 FROM nc_credit_notes WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM nc_processor_reversals WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE invoice_id=i.id AND status NOT IN ('failed','stopped'))
  AND NOT EXISTS(SELECT 1 FROM nc_invoice_payers WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM nc_customer_hierarchies WHERE customer_id=c.id)
  AND NOT EXISTS(SELECT 1 FROM nc_hierarchy_sources WHERE subscription_id=s.id)
  AND NOT EXISTS(SELECT 1 FROM nc_invoices x WHERE x.subscription_id=s.id AND x.id<>i.id
    AND x.status='issued' AND x.invoice_kind='recurring' AND x.period_end>d.day)
  AND NOT EXISTS(SELECT 1 FROM nc_invoice_partial_reservations WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM nc_native_collections WHERE invoice_id=i.id AND status IN ('claimed','uncertain'))
  AND NOT EXISTS(SELECT 1 FROM nc_automatic_collections WHERE invoice_id=i.id AND status IN ('active','claimed','uncertain','pending_settlement'))
  AND NOT EXISTS(SELECT 1 FROM nc_retry_series WHERE invoice_id=i.id AND status IN ('scheduled','uncertain','blocked'))
  AND NOT EXISTS(SELECT 1 FROM nc_processor_cash_applications WHERE invoice_id=i.id AND status='uncertain')
  AND NOT EXISTS(SELECT 1 FROM nc_trial_collections WHERE subscription_id=s.id AND status IN ('active','claimed','uncertain'))
  AND NOT EXISTS(SELECT 1 FROM nc_interval_cancellations WHERE subscription_id=s.id AND status='pending')
  AND NOT EXISTS(SELECT 1 FROM nc_renewal_notices WHERE term_id=t.id AND cycle=t.cycle AND status='unconfirmed')`

const source = `FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id
  JOIN nc_renewal_terms t ON t.subscription_id=s.id AND t.status='active'
  JOIN nc_invoices i ON i.subscription_id=s.id AND i.customer_id=c.id
  JOIN nc_allocations a ON a.invoice_id=i.id
  JOIN nc_payments p ON p.id=a.payment_id AND p.customer_id=c.id
  JOIN nc_payment_receipts r ON r.payment_id=p.id
  LEFT JOIN nc_renewal_holds h ON h.subscription_id=s.id AND h.status='held'
  CROSS JOIN (SELECT ? AS day) d
  WHERE s.id=? AND s.origin='native' AND s.billing_mode='live' AND s.cutover_start IS NULL
    AND s.provider_ref IS NULL AND s.provider_schedule_ref IS NULL AND s.provider_collection IS NULL
    AND c.origin='native' AND c.status='active' AND c.erased_at IS NULL AND c.provider_ref IS NULL
    AND t.end_date=s.end_date AND t.start_date<=d.day
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (s.id,c.id,t.id,i.id,p.id,a.id))
    AND NOT EXISTS(SELECT 1 FROM nc_renewal_events WHERE term_id=t.id AND cycle=t.cycle)
    AND NOT EXISTS(SELECT 1 FROM nc_invoices x WHERE x.subscription_id=s.id AND x.status='issued' AND x.period_end>t.end_date)
    AND NOT EXISTS(SELECT 1 FROM nc_billing_components b WHERE b.subscription_id=s.id AND b.service_end>t.end_date)`

const upcoming = `h.id IS NULL AND t.auto_renew=1 AND t.cancelled_at IS NULL AND d.day<t.end_date AND (${paidService})`
const held = `h.term_id=t.id AND h.cycle=t.cycle AND h.renewal_date=t.end_date AND t.auto_renew=0
  AND h.customer_id=c.id AND h.invoice_id=i.id AND h.receipt_id=r.id`
// Restoring the same term can reproduce a pre-hold invoice fingerprint.
// Never revive a queued approval or its invoice-specific collection. Check
// both at readback and inside the resolution batch, leaving the hold and
// all existing financial records intact until staff reconcile the work.
const restorable = `t.cancelled_at IS NULL AND h.held_subscription_revision=s.revision
  AND h.held_term_revision=t.revision AND h.customer_revision=c.revision
  AND NOT EXISTS(SELECT 1 FROM nc_invoices queued WHERE queued.subscription_id=s.id
    AND queued.invoice_kind='recurring' AND queued.status IN ('draft','approved')
    AND queued.period_end>h.renewal_date)
  AND d.day<date(t.end_date,'-'||t.notice_days||' days') AND (${paidService})`

const targetFields = ['customer','customer_revision','subscription','revision','term','term_revision','cycle','renewal_date','invoice','receipt','receipt_number']
function target(input: Input) {
  return {
    customer: input.text('customer'), customer_revision: input.text('customer_revision'),
    subscription: input.text('subscription'), revision: input.text('revision'),
    term: input.text('term'), term_revision: input.text('term_revision'), cycle: input.integer('cycle')!,
    renewal_date: input.text('renewal_date'), invoice: input.text('invoice'),
    receipt: input.text('receipt'), receipt_number: input.text('receipt_number'),
  }
}

export async function renewalReview(env: Bindings, actor: Actor, subscription: string) {
  requireReviewer(actor)
  const day = localDate(clockInstant(env), (await requireBusiness(env)).timezone)
  const rows = await all(env, `SELECT c.id AS customer,c.revision AS customer_revision,s.id AS subscription,s.revision,
    t.id AS term,t.revision AS term_revision,t.cycle,t.end_date AS renewal_date,i.id AS invoice,r.id AS receipt,
    r.number AS receipt_number,i.number AS invoiceNumber,i.period_start AS serviceStart,i.total_cents AS amountCents,
    i.currency,h.id AS hold,t.cancelled_at AS cancelledAt,CASE WHEN ${restorable} THEN 1 ELSE 0 END AS restorable
    ${source} AND ((${upcoming}) OR (${held})) LIMIT 2`, day, subscription)
  const reviews = await all(env, `SELECT h.*,m.email AS reviewer,closer.email AS resolver,r.number AS receipt_number
    FROM nc_renewal_holds h JOIN nc_customers c ON c.id=h.customer_id JOIN nc_members m ON m.id=h.held_by
    JOIN nc_payment_receipts r ON r.id=h.receipt_id LEFT JOIN nc_members closer ON closer.id=h.resolved_by
    WHERE h.subscription_id=? AND c.erased_at IS NULL ORDER BY h.held_at DESC,h.rowid DESC`, subscription)
  if (rows.length !== 1) return { day, reviews, target: null }
  const { invoiceNumber, serviceStart, amountCents, currency, hold, cancelledAt, restorable: allowed, ...basis } = rows[0]
  return { day, reviews, target: basis, invoiceNumber, serviceStart, amountCents, currency, hold, cancelledAt, canRestore: !!allowed }
}

async function basisGuard(env: Bindings, basis: ReturnType<typeof target>, resolution?: { hold: string; restore: boolean }) {
  const zone = (await requireBusiness(env)).timezone, day = localDate(clockInstant(env), zone)
  const condition = resolution ? `${held} AND h.id=?${resolution.restore ? ` AND ${restorable}` : ''}` : upcoming
  // Use SQLite's commit time at a real midnight. Disposable journeys use
  // their Worker clock, never a caller-supplied date.
  const localClock = env.AUTH_LOCAL === 'true' && (env as Bindings & { NECTAR_LOCAL_TIME?: string }).NECTAR_LOCAL_TIME !== undefined
  const clock = localClock ? '?' : 'unixepoch() * 1000'
  return guard(env, 'renewal_review_changed', `EXISTS(SELECT 1 ${source}
    AND (c.id=? AND c.revision=? AND s.revision=? AND t.id=? AND t.revision=? AND t.cycle=?
    AND t.end_date=? AND i.id=? AND r.id=? AND r.number=?) AND (${condition}))
    AND EXISTS(SELECT 1 FROM nc_business WHERE singleton=1 AND timezone=?)
    AND ${clock} BETWEEN ? AND ?`,
    day, basis.subscription, basis.customer, basis.customer_revision, basis.revision, basis.term, basis.term_revision,
    basis.cycle, basis.renewal_date, basis.invoice, basis.receipt, basis.receipt_number, ...(resolution ? [resolution.hold] : []),
    zone, ...(localClock ? [clockInstant(env)] : []), zonedStart(day, zone), zonedStart(addDays(day, 1), zone) - 1)
}

export async function holdRenewal(env: Bindings, actor: Actor, input: Input) {
  requireReviewer(actor)
  input.only([...targetFields, 'instruction', 'confirm', 'returnTo'], { unique: true })
  const basis = target(input), instruction = input.text('instruction', { max: 4000, verbatim: true })
  insist(input.flag('confirm'), 'confirmation_required')
  const id = newId(), revision = newId(), termRevision = newId(), at = clockInstant(env)
  await commit(env, [
    reviewerGuard(env, actor), await basisGuard(env, basis),
    stmt(env, `INSERT INTO nc_renewal_holds(id,customer_id,customer_revision,subscription_id,subscription_revision,
      term_id,term_revision,cycle,renewal_date,invoice_id,receipt_id,instruction,held_by,held_at,
      held_subscription_revision,held_term_revision,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'held')`,
      id, basis.customer, basis.customer_revision, basis.subscription, basis.revision, basis.term, basis.term_revision,
      basis.cycle, basis.renewal_date, basis.invoice, basis.receipt, instruction, actor.id, at, revision, termRevision),
    // The existing switch bounds both billing calendars and invalidates any
    // outstanding renewal snapshot. Keep the cancellation link and paid dates.
    stmt(env, 'UPDATE nc_renewal_terms SET auto_renew=0,revision=? WHERE id=?', termRevision, basis.term),
    stmt(env, 'UPDATE nc_subscriptions SET revision=?,updated_at=? WHERE id=?', revision, at, basis.subscription),
  ], { actor: actorLabel(actor), action: 'term.hold', subject: basis.subscription,
    detail: { hold: id, term: basis.term, cycle: basis.cycle, renewalDate: basis.renewal_date } })
  return { id: basis.subscription, hold: id, status: 'held', revision, termRevision, customerRevision: basis.customer_revision, renewalDate: basis.renewal_date, paymentAuthority: false }
}

export async function resolveRenewal(env: Bindings, actor: Actor, input: Input) {
  requireReviewer(actor)
  input.only([...targetFields, 'hold', 'decision', 'evidence', 'confirm', 'customer_reaffirmed', 'returnTo'], { unique: true })
  const basis = target(input), hold = input.text('hold'), decision = input.text('decision')
  const evidence = input.text('evidence', { max: 4000, verbatim: true }), restore = decision === 'restore'
  insist(restore || decision === 'nonrenewal', 'invalid_decision')
  insist(input.flag('confirm') && (restore ? input.flag('customer_reaffirmed') : !input.has('customer_reaffirmed')), 'confirmation_required')
  const at = clockInstant(env), status = restore ? 'restored' : 'nonrenewal'
  const revision = newId(), termRevision = newId()
  await commit(env, [
    reviewerGuard(env, actor), await basisGuard(env, basis, { hold, restore }),
    stmt(env, 'UPDATE nc_renewal_holds SET status=?,resolved_by=?,resolved_at=?,evidence=? WHERE id=?', status, actor.id, at, evidence, hold),
    stmt(env, 'UPDATE nc_renewal_terms SET auto_renew=?,revision=? WHERE id=?', restore ? 1 : 0, termRevision, basis.term),
    stmt(env, 'UPDATE nc_subscriptions SET revision=?,updated_at=? WHERE id=?', revision, at, basis.subscription),
  ], { actor: actorLabel(actor), action: 'term.resolve', subject: basis.subscription,
    detail: { hold, term: basis.term, cycle: basis.cycle, renewalDate: basis.renewal_date, status } })
  return { id: basis.subscription, hold, status, revision, termRevision, customerRevision: basis.customer_revision, renewalDate: basis.renewal_date, paymentAuthority: false }
}

// A cached POST must never advertise an old hold as current after resolution,
// cancellation, erasure or a later cycle. No evidence is cached with it.
export async function checkReviewReplay(env: Bindings, result: unknown) {
  const row = result as Row
  insist(await one(env, `SELECT 1 FROM nc_renewal_holds h
    JOIN nc_subscriptions s ON s.id=h.subscription_id JOIN nc_renewal_terms t ON t.id=h.term_id
    JOIN nc_customers c ON c.id=h.customer_id
    WHERE h.id=? AND h.status=? AND s.revision=? AND t.revision=? AND t.cycle=h.cycle AND c.revision=?`,
    row.hold, row.status, row.revision, row.termRevision, row.customerRevision), 'renewal_review_changed', 409)
}
