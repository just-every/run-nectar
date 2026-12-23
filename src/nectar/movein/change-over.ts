// One door for the change-over, whichever biller the subscriptions came from.
import type { Bindings } from '../../auth.server'
import { requireMember, type Actor } from '../actor'
import { insist, NectarError, one, type Row } from '../core'
import { Input } from '../input'
import { adoptChargebeePlan, chargebeeCheck, chargebeeHandover } from './chargebee-cutover'
import { adopt, cutoverCheck, handoverCheck } from './cutover'
import { isMoveSource, MOVE_DESTINATION, MOVE_SOURCES, type MoveSource } from './sources'

/** The biller named, or the only one whose subscriptions still wait here. */
async function changeOverSource(env: Bindings, named: string | null): Promise<MoveSource> {
  if (named) { insist(isMoveSource(named), 'unknown_import_source'); return named }
  const waiting = async (creator: string) => !!await one(env, "SELECT 1 FROM nc_subscriptions WHERE billing_mode = 'shadow' AND created_by = ? LIMIT 1", creator)
  return !await waiting('import:stripe') && await waiting('import:chargebee') ? 'chargebee' : 'stripe'
}

/** Invoices land last, so a half-landed move would call almost every subscription unproven. */
export const LANDING = ['applying', 'undoing', 'rolling_back']

export async function changeOverCheck(env: Bindings, actor: Actor, named: string | null) {
  requireMember(actor, 'read')
  const source = await changeOverSource(env, named)
  const landing = await one<{ id: string }>(env, `SELECT id FROM ik_jobs WHERE destination = ? AND namespace = ? AND mapping_version = ? AND state IN (${LANDING.map(() => '?')}) LIMIT 1`, MOVE_DESTINATION, source, MOVE_SOURCES[source], ...LANDING)
  insist(!landing, 'move_unfinished', 409, { next: { action: 'import.job', body: { job: landing?.id, action: 'resume' }, until: 'state is completed' } })
  return source === 'chargebee' ? chargebeeCheck(env, actor) : cutoverCheck(env, actor)
}

export async function startMoved(env: Bindings, actor: Actor, input: Input) {
  const plan = input.text('plan', { max: 64, optional: true })
  if (plan && await changeOverSource(env, input.text('source', { max: 20, optional: true })) === 'chargebee') return adoptChargebeePlan(env, actor, plan)
  return adopt(env, actor, input)
}

/** The list says itself which biller wrote it. */
export async function handover(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  const file = (await input.file('subscriptions', { maxBytes: 6_000_000 }))!
  let list: Row
  try { list = JSON.parse(new TextDecoder().decode(file.bytes)) } catch { throw new NectarError('invalid_json_file', 400, { file: 'subscriptions' }) }
  return Array.isArray(list?.list) ? chargebeeHandover(env, actor, list, input.text('site', { max: 63, optional: true })) : handoverCheck(env, actor, input)
}
