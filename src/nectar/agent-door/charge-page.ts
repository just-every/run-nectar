import type { Bindings } from '../../auth.server'
import { ToolRefusal, type JsonSchema } from '../../modules/agent-door/index.ts'
import { all, insist, one } from '../core'
import { BILLING_CURRENCIES } from '../currency-codes'
import { localDate } from '../dates'
import { chargeHistorySql, maxAdjustments } from './charge-evidence'

export const maxCharges = 10
export const defaultLimit = 5
export const cursorPattern = '^v1[.][1-9][0-9]{0,14}[.][0-9a-f]{64}$'
const closed = (properties: Record<string, JsonSchema>) => ({
  type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false,
})
const count = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const date = { type: 'string', format: 'date' }
const money = {
  currency: { enum: [...BILLING_CURRENCIES] }, grossCents: count, refundedCents: count, reversedCents: count,
  netCents: { anyOf: [count, { type: 'null' }] },
}
const reasons = ['more_pages', 'adjustment_limit', 'unlinked_adjustments', 'charge_evidence_incomplete',
  'return_evidence_incomplete', 'excess_returns'] as const
export const historyOutput = { type: 'object', oneOf: [
  closed({ available: { const: false } }),
  closed({
    available: { const: true }, coverage: { enum: ['complete', 'partial'] },
    reasons: { type: 'array', items: { enum: [...reasons] }, uniqueItems: true },
    nextCursor: { type: ['string', 'null'], pattern: cursorPattern },
    accountTotals: { type: 'array', maxItems: BILLING_CURRENCIES.length, items: closed({
      ...money, chargeCount: count, unlinkedRefundedCents: count, unlinkedReversedCents: count,
    }) },
    charges: { type: 'array', maxItems: maxCharges, items: closed({
      ...money, date, adjustmentCount: count, adjustments: { type: 'array', maxItems: maxAdjustments, items: closed({
        kind: { enum: ['refund', 'reversal'] }, date, amountCents: { ...count, minimum: 1 },
      }) },
    }) },
  }),
] }

type Money = { currency: string; grossCents: number; refundedCents: number; reversedCents: number }
type Total = Money & { chargeCount: number; unlinkedRefundedCents: number; unlinkedReversedCents: number;
  truncated: number; excess: number }
type Adjustment = { kind: 'refund' | 'reversal'; amountCents: number; date: string }
type Detail = Total & { unknownCharge: number; unknownReturn: number; sequence: number | null;
  received_on: string; amount_cents: number; adjustments: number;
  refunded: number; reversed: number; kind: Adjustment['kind'] | null; amount: number; at: number; day: string | null }

function net(gross: number, refunded: number, reversed: number) {
  insist([gross, refunded, reversed, refunded + reversed].every(Number.isSafeInteger), 'invalid_charge_total')
  return gross < refunded + reversed ? null : gross - refunded - reversed
}

function group(rows: Detail[], zone: string) {
  const charges = new Map<number, Money & { date: string; netCents: number | null; adjustmentCount: number; adjustments: Adjustment[] }>()
  for (const row of rows) {
    if (row.sequence === null) continue
    insist(Number.isSafeInteger(row.sequence), 'invalid_receipt')
    if (!charges.has(row.sequence)) charges.set(row.sequence, {
      date: row.received_on, currency: row.currency, grossCents: row.amount_cents, refundedCents: row.refunded,
      reversedCents: row.reversed, netCents: net(row.amount_cents, row.refunded, row.reversed),
      adjustmentCount: row.adjustments, adjustments: [],
    })
    if (row.kind) charges.get(row.sequence)!.adjustments.push({
      kind: row.kind, date: row.day ?? localDate(row.at, zone), amountCents: row.amount,
    })
  }
  return [...charges.values()]
}

export function stalePage() {
  return new ToolRefusal('cursor_stale', 'The charge history or request changed.',
    { next: 'Discard prior pages and start again without cursor or requestState.' })
}

export async function readChargePage(env: Bindings, customer: string, zone: string | null, limit: number,
  offset: number, cursorFor: (offset: number) => Promise<string>) {
  const visible = () => one(env, `SELECT 1 FROM nc_customers WHERE id=? AND status='active' AND erased_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=nc_customers.id)`, customer)
  if (!zone || !await visible()) return { available: false }
  const rows = await all<Detail>(env, chargeHistorySql, customer, limit, offset)
  const [gaps] = rows
  const byCurrency = new Map<string, Total>()
  for (const row of rows) if (row.currency) byCurrency.set(row.currency, row)
  const totals = [...byCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency))
  if (!await visible()) return { available: false }
  insist(gaps, 'missing_coverage')
  const charges = group(rows, zone)
  const size = totals.reduce((n, t) => n + t.chargeCount, 0)
  if (!Number.isSafeInteger(size) || charges.length !== Math.min(limit, size - offset) || offset && !charges.length) throw stalePage()
  const end = offset + charges.length
  const nextCursor = end < size ? await cursorFor(end) : null
  const issues: typeof reasons[number][] = []
  if (nextCursor) issues.push('more_pages')
  if (totals.some(t => t.truncated)) issues.push('adjustment_limit')
  if (totals.some(t => t.unlinkedRefundedCents || t.unlinkedReversedCents)) issues.push('unlinked_adjustments')
  if (gaps.unknownCharge) issues.push('charge_evidence_incomplete')
  if (gaps.unknownReturn) issues.push('return_evidence_incomplete')
  if (totals.some(t => t.excess)) issues.push('excess_returns')
  const accountTotals = totals.map(({ currency, chargeCount, grossCents, refundedCents, reversedCents,
    unlinkedRefundedCents, unlinkedReversedCents, excess }) => {
    const known = net(grossCents, refundedCents, reversedCents)
    return { currency, chargeCount, grossCents, refundedCents, reversedCents, unlinkedRefundedCents,
      unlinkedReversedCents, netCents: excess || gaps.unknownReturn || gaps.unknownCharge ? null : known }
  })
  return { available: true, coverage: issues.length ? 'partial' : 'complete', reasons: issues, nextCursor, accountTotals, charges }
}
