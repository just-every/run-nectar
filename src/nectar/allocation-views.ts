import type { Bindings } from '../auth.server'
import { canRead, type Actor } from './actor'
import { allocationBalances, allocationDefinition, invoiceAllocations } from './allocation-report'
import { clockInstant } from './clock'
import { insist } from './core'
import { parseInstant } from './dates'

export const canReadAllocations = (actor: Actor, detail = false) => actor.kind === 'member'
  && canRead(actor, 'reports') && canRead(actor, 'payments') && canRead(actor, 'invoices')
  && (!detail || canRead(actor, 'customers'))

export async function allocationView(env: Bindings, actor: Actor, url: URL, invoice?: string) {
  insist(canReadAllocations(actor, !!invoice), 'forbidden', 403)
  const params = url.searchParams, now = clockInstant(env)
  const fields = invoice ? ['asOf'] : ['from', 'to', 'asOf']
  insist([...params.keys()].every(key => fields.includes(key)), 'invalid_window')
  const instant = (key: string) => {
    const values = params.getAll(key)
    insist(values.length === 1 && /^.{10}T([01]\d|2[0-3]):\d\d:\d\d(\.\d{1,3})?Z$/.test(values[0]), 'invalid_window')
    return parseInstant(values[0], 'window')
  }
  const asOf = instant('asOf')
  insist(asOf <= now, 'invalid_window')
  if (invoice) return invoiceAllocations(env, invoice, params.get('asOf')!, now)
  const from = instant('from'), to = instant('to')
  insist(from < to && to <= asOf, 'invalid_window')
  const result = await allocationBalances(env, { from, to, asOf }, now)
  return { metric: 'allocation_balances', from: params.get('from'), to: params.get('to'), asOf: params.get('asOf'),
    ...allocationDefinition, available: result.coverage === 'complete', ...result }
}
