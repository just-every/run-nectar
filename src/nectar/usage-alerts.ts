import type { Bindings } from '../auth.server'
import { can, type Actor } from './actor'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, commit, guard, insist, newId, one, stmt, type Row } from './core'
import { today } from './dates'
import { decimalText, micros } from './decimal'
import type { Input } from './input'
import { customerSessionGuard, type CustomerSession } from './portal-session'

const eligibleMeters = `SELECT m.id,m.code,m.name,m.unit_label FROM nc_meters m
  WHERE m.source_meter_id IS NULL AND (
    EXISTS(SELECT 1 FROM nc_usage_events e WHERE e.customer_id=? AND e.meter_id=m.id)
    OR EXISTS(SELECT 1 FROM nc_subscriptions s JOIN nc_items i ON i.subscription_id=s.id
      JOIN nc_prices p ON p.id=i.price_id WHERE s.customer_id=? AND s.billing_mode='live'
      AND p.meter_id=m.id AND s.start_date<=? AND (s.end_date IS NULL OR s.end_date>?)
      AND i.effective_from<=? AND (i.effective_to IS NULL OR i.effective_to>?)))`
const ownedAlerts = `SELECT a.id,a.revision,a.limit_micros,a.used_micros,
  m.id AS meter_id,m.code,m.name,m.unit_label
  FROM nc_usage_alerts a JOIN nc_meters m ON m.id=a.meter_id
  JOIN nc_customers c ON c.id=a.customer_id
  WHERE a.customer_id=? AND c.erased_at IS NULL`
const decimal = (value: string) => decimalText(BigInt(value))
const alertFacts = (row: Row) => ({
  id: row.id as string, revision: row.revision as string,
  meter: { id: row.meter_id as string, code: row.code as string, name: row.name as string, unit_label: row.unit_label as string },
  threshold: decimal(row.limit_micros), used: decimal(row.used_micros),
  crossed: BigInt(row.used_micros) >= BigInt(row.limit_micros),
})
const crossingFacts = (row: Row) => ({
  id: row.id as string, threshold: decimal(row.limit_micros), used: decimal(row.used_micros), crossedAt: row.crossed_at as number,
})

async function meterScope(env: Bindings, session: CustomerSession) {
  const day = today((await requireBusiness(env)).timezone, clockInstant(env))
  return [session.customer, session.customer, day, day, day, day] as const
}

export async function portalUsageAlert(env: Bindings, session: CustomerSession, id: string) {
  const row = await one(env, `${ownedAlerts} AND a.id=?`, session.customer, id)
  insist(row, 'not_found', 404)
  const crossings = await all(env, `SELECT id,limit_micros,used_micros,crossed_at FROM nc_usage_alert_crossings
    WHERE alert_id=? AND customer_id=? ORDER BY crossed_at DESC,id DESC LIMIT 100`, id, session.customer)
  return { ...alertFacts(row), crossings: crossings.map(crossingFacts) }
}

export async function portalUsageAlerts(env: Bindings, session: CustomerSession) {
  const alerts = (await all(env, `${ownedAlerts} ORDER BY m.name,m.code`, session.customer)).map(alertFacts)
  const existingMeters = new Set(alerts.map(alert => alert.meter.id))
  const meters = await all<{ id: string; name: string; code: string; unit_label: string }>(
    env, `${eligibleMeters} ORDER BY m.name,m.code`, ...await meterScope(env, session))
  return { alerts, meters: meters.filter(meter => !existingMeters.has(meter.id)) }
}

export async function savePortalUsageAlert(env: Bindings, session: CustomerSession, input: Input, id?: string) {
  input.only(id ? ['threshold', 'revision'] : ['threshold', 'meter'])
  const threshold = micros(input.text('threshold', { max: 19 }), 'threshold')
  insist(threshold > 0n, 'invalid_threshold')
  const limit = threshold.toString(), revision = newId()
  const actor = `customer:portal:${session.customer}`
  const checks = [
    customerSessionGuard(env, session),
    guard(env, 'billing_contact_unavailable', `EXISTS(SELECT 1 FROM nc_customers
      WHERE id=? AND status='active' AND billing_email<>'')`, session.customer),
  ]
  if (id) {
    const alert = await one(env, `${ownedAlerts} AND a.id=?`, session.customer, id)
    insist(alert, 'not_found', 404)
    checks.push(guard(env, 'usage_alert_stale', `EXISTS(SELECT 1 FROM nc_usage_alerts
      WHERE id=? AND customer_id=? AND (revision=? OR limit_micros=?))`, id, session.customer, input.text('revision', { max: 100 }), limit))
    await commit(env, [...checks, stmt(env, `UPDATE nc_usage_alerts SET limit_micros=?,used_micros='0',revision=?
      WHERE id=? AND customer_id=? AND limit_micros<>?`, limit, revision, id, session.customer, limit)],
    { actor, action: 'usage.alert.save', subject: id, detail: { threshold: decimal(limit) } })
    return await portalUsageAlert(env, session, id)
  }
  const meter = input.text('meter', { max: 100 }), scope = await meterScope(env, session)
  const eligible = `SELECT 1 FROM (${eligibleMeters}) WHERE id=?`
  insist(await one(env, eligible, ...scope, meter), 'not_found', 404)
  await commit(env, [...checks,
    guard(env, 'usage_alert_meter_changed', `EXISTS(${eligible})`, ...scope, meter),
    guard(env, 'usage_alert_exists', `NOT EXISTS(SELECT 1 FROM nc_usage_alerts
      WHERE customer_id=? AND meter_id=? AND limit_micros<>?)`, session.customer, meter, limit),
    stmt(env, `INSERT INTO nc_usage_alerts(id,customer_id,meter_id,limit_micros,revision) VALUES(?,?,?,?,?)
      ON CONFLICT(customer_id,meter_id) DO NOTHING`, newId(), session.customer, meter, limit, revision),
  ], { actor, action: 'usage.alert.save', subject: session.customer, detail: { meter, threshold: decimal(limit) } })
  const saved = await one(env, 'SELECT id FROM nc_usage_alerts WHERE customer_id=? AND meter_id=?', session.customer, meter)
  insist(saved, 'not_found', 404)
  return await portalUsageAlert(env, session, saved.id)
}

export async function operatorUsageAlerts(env: Bindings, actor: Actor) {
  if (actor.kind !== 'member' || !can(actor, 'read')) return []
  return (await all(env, `SELECT x.*,c.name AS customer_name,m.name AS meter_name
    FROM nc_usage_alert_crossings x JOIN nc_usage_alerts a ON a.id=x.alert_id
    JOIN nc_customers c ON c.id=x.customer_id JOIN nc_meters m ON m.id=a.meter_id
    WHERE c.erased_at IS NULL ORDER BY x.crossed_at DESC,x.id DESC LIMIT 100`))
    .map(row => ({ ...crossingFacts(row), customer: row.customer_id as string, customerName: row.customer_name as string, meter: row.meter_name as string }))
}
