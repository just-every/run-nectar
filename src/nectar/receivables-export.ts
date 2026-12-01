import type { Bindings } from '../auth.server'
import { actorLabel, can, requireMember, requireRead, type Actor } from './actor'
import { business, requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, commit, insist, NectarError, newId, one, stmt, type Row } from './core'
import { addMonths, localDate } from './dates'
import type { Input } from './input'
import { exportDestination, publishReceivables, receivablesBucket } from './receivables-export-s3'

export const canScheduleReceivablesExport = (actor: Actor) =>
  actor.kind === 'member' && can(actor, 'export') && can(actor, 'approve')

function requireExportAccess(actor: Actor) {
  requireMember(actor, 'export')
  requireMember(actor, 'approve')
  requireRead(actor, 'reports')
}

type Schedule = { enabled: number; day: number; revision: string }
type Run = { id: string; attempts: number; destination_id: string | null; object_key: string | null }
const schedule = (env: Bindings) => one<Schedule>(env, 'SELECT enabled,day,revision FROM nc_receivables_export_schedule WHERE singleton=1')

export async function receivablesExport(env: Bindings, actor: Actor) {
  requireExportAccess(actor)
  const current = await schedule(env)
  return {
    configured: !!receivablesBucket(env),
    schedule: { enabled: !!current?.enabled, day: current?.day ?? 1 },
    runs: await all(env, `SELECT period,status,attempts,started_at,finished_at,object_key,as_of,error_code
      FROM nc_receivables_export_runs ORDER BY period DESC LIMIT 100`),
  }
}

export async function setReceivablesExport(env: Bindings, actor: Actor, input: Input) {
  requireExportAccess(actor)
  input.only(['enabled', 'day', 'returnTo'])
  const enabled = input.flag('enabled'), day = input.integer('day', { min: 1, max: 28 })!
  await requireBusiness(env)
  insist(!enabled || receivablesBucket(env), 'receivables_bucket_not_configured', 409)
  const revision = newId()
  await commit(env, [stmt(env, `INSERT INTO nc_receivables_export_schedule(singleton,enabled,day,revision) VALUES (1,?,?,?)
    ON CONFLICT(singleton) DO UPDATE SET enabled=excluded.enabled,day=excluded.day,revision=excluded.revision`, enabled ? 1 : 0, day, revision)],
  { actor: actorLabel(actor), action: 'receivables.export.schedule', subject: 'business', detail: { enabled, day, revision } })
  return { enabled, day }
}

// All ledger arrays come from one D1 transaction. Export only typed financial
// facts, including every adjustment in BALANCE_SQL, with no personal text.
async function snapshot(env: Bindings, id: string, period: string, timezone: string) {
  const captured = clockInstant(env)
  const asOf = localDate(captured, timezone)
  const records = {
    invoices: `SELECT id,number,customer_id,billing_entity_id,issue_date,due_date,currency,total_cents,tax_cents
      FROM nc_invoices WHERE status='issued' ORDER BY id`,
    credits: `SELECT f.id,f.invoice_id,f.amount_cents,COALESCE(f.applied_cents,f.amount_cents) AS applied_cents,f.issued_at
      FROM nc_credit_notes f JOIN nc_invoices i ON i.id=f.invoice_id WHERE i.status='issued' ORDER BY f.id`,
    allocations: `SELECT f.id,f.invoice_id,f.payment_id,f.amount_cents,f.allocated_at
      FROM nc_allocations f JOIN nc_invoices i ON i.id=f.invoice_id WHERE i.status='issued' ORDER BY f.id`,
    write_offs: `SELECT f.id,f.invoice_id,f.amount_cents,f.approved_at
      FROM nc_write_offs f JOIN nc_invoices i ON i.id=f.invoice_id WHERE i.status='issued' AND f.status='executed' ORDER BY f.id`,
    write_off_recoveries: `SELECT f.id,f.invoice_id,f.write_off_id,f.allocation_id,f.amount_cents,f.recorded_at
      FROM nc_write_off_recoveries f JOIN nc_invoices i ON i.id=f.invoice_id WHERE i.status='issued' ORDER BY f.id`,
    carried_credit_applications: `SELECT f.id,f.invoice_id,f.credit_id,f.amount_cents,f.applied_at
      FROM nc_usage_credit_applications f JOIN nc_invoices i ON i.id=f.invoice_id WHERE i.status='issued' ORDER BY f.id`,
    goodwill_credit_applications: `SELECT f.id,f.invoice_id,f.grant_id,f.amount_cents,f.created_at
      FROM nc_balance_entries f JOIN nc_invoices i ON i.id=f.invoice_id
      WHERE i.status='issued' AND f.kind='application' AND f.grant_id IS NOT NULL ORDER BY f.id`,
    allocation_reversals: `SELECT f.id,f.invoice_id,f.allocation_id,f.amount_cents,f.occurred_at
      FROM nc_processor_reversals f JOIN nc_invoices i ON i.id=f.invoice_id WHERE i.status='issued' ORDER BY f.id`,
  }
  const result = await env.DB.batch<Row>(Object.values(records).map(sql => stmt(env, sql)))
  const tables = Object.fromEntries(Object.keys(records).map((name, i) => [name, result[i].results]))
  return { asOf, body: JSON.stringify({ schema_version: 1, run_id: id, period, as_of: asOf, captured_at: captured, timezone, ...tables }) }
}

const LEASE_MS = 5 * 60_000

export async function runReceivablesExport(env: Bindings, instant = Date.now()) {
  const b = await business(env), current = await schedule(env)
  if (!b || !current) return
  const started = clockInstant(env)
  await stmt(env, `UPDATE nc_receivables_export_runs SET status='failed',finished_at=?,error_code='export_interrupted'
    WHERE status='running' AND started_at<=?`, started, started - LEASE_MS).run()
  if (!current.enabled) return
  const day = localDate(instant, b.timezone)
  if (Number(day.slice(8)) < current.day) return
  const period = addMonths(`${day.slice(0, 7)}-01`, -1).slice(0, 7)
  const bucket = receivablesBucket(env)
  const destination = bucket && await exportDestination(bucket, period)
  const claim = await stmt(env, `INSERT INTO nc_receivables_export_runs(period,id,status,attempts,started_at,destination_id,object_key)
    SELECT ?,?,'running',1,?,?,? FROM nc_receivables_export_schedule WHERE singleton=1 AND enabled=1 AND revision=?
    ON CONFLICT(period) DO UPDATE SET status='running',attempts=attempts+1,started_at=excluded.started_at,
      finished_at=NULL,error_code=NULL,destination_id=COALESCE(destination_id,excluded.destination_id),object_key=COALESCE(object_key,excluded.object_key)
    WHERE status IN ('failed','paused')
    RETURNING id,attempts,destination_id,object_key`,
  period, newId(), started, destination?.id ?? null, destination?.key ?? null, current.revision).first<Run>()
  if (!claim) return

  let status = 'failed', error: string | null = null, asOf: string | null = null
  try {
    insist(bucket && destination && claim.object_key, 'bucket_not_configured')
    insist(claim.destination_id === destination.id, 'bucket_destination_changed')
    const data = await snapshot(env, claim.id, period, b.timezone)
    // An outbound attempt needs a durable audit of the still-current policy.
    const at = clockInstant(env)
    const authority = await one(env, `INSERT INTO nc_audit(at,actor,action,subject,detail)
      SELECT ?,'system:receivables-export','receivables.export.publish',r.id,?
      FROM nc_receivables_export_schedule s, nc_receivables_export_runs r
      WHERE s.singleton=1 AND s.enabled=1 AND s.revision=? AND r.period=?
        AND r.status='running' AND r.attempts=? AND r.started_at>?
      RETURNING seq`, at, JSON.stringify({ period, day: current.day, attempt: claim.attempts, scheduleRevision: current.revision }),
    current.revision, period, claim.attempts, at - LEASE_MS)
    if (!authority) {
      status = 'paused'
    } else {
      asOf = await publishReceivables(bucket, claim.object_key, claim.id, data.asOf, data.body)
      status = 'published'
    }
  } catch (failure) {
    error = failure instanceof NectarError ? failure.code : 'snapshot_or_transport_failure'
  }
  await stmt(env, `UPDATE nc_receivables_export_runs SET status=?,finished_at=?,as_of=?,error_code=?
    WHERE period=? AND status='running' AND attempts=?`, status, clockInstant(env), asOf, error, period, claim.attempts).run()
  return { status }
}
