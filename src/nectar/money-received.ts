// What came in between two days: every recorded payment by the day it arrived, each
// currency by itself. Money given back stands beside it and is never taken off, so the
// total is what a bank statement shows as paid in.
import type { Bindings } from '../auth.server'
import { requireRead, type Actor } from './actor'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, insist } from './core'
import { addDays, daysBetween, isDate, localDate, today, zonedStart } from './dates'
import { statedDay } from './money-back'
import { countsRealMoneyOnly, testPayments } from './payment-mode'
import { cashRefunds } from './processor-reports'

interface Moved { currency: string; date: string; count: number; cents: number }
export interface ReceivedDay { date: string; receivedCents: number; payments: number; givenBackCents: number; returns: number }
export interface ReceivedCurrency { currency: string; receivedCents: number; payments: number; givenBackCents: number; returns: number; days: ReceivedDay[] }

export async function moneyReceived(env: Bindings, actor: Actor, from: string, to: string) {
  requireRead(actor, 'payments')
  const { timezone } = await requireBusiness(env)
  insist(isDate(from) && isDate(to) && from <= to && daysBetween(from, to) < 366 && to <= today(timezone, clockInstant(env)), 'invalid_period')
  const realOnly = await countsRealMoneyOnly(env), real = (payment: string) => realOnly ? `AND (${payment} IS NULL OR ${payment} NOT IN (${testPayments}))` : ''
  const start = zonedStart(from, timezone), end = zonedStart(addDays(to, 1), timezone)
  const [came, refunds, returned] = await Promise.all([
    all<Moved>(env, `SELECT p.currency,p.received_on AS date,COUNT(*) AS count,SUM(p.amount_cents) AS cents FROM nc_payments p
      WHERE p.received_on>=? AND p.received_on<=? ${real('p.id')} GROUP BY p.currency,p.received_on`, from, to),
    all(env, `SELECT r.currency,r.amount AS cents,r.at,r.refunded_on AS day,r.consistent FROM (${cashRefunds}) r
      WHERE (r.refunded_on BETWEEN ? AND ? OR r.refunded_on IS NULL AND r.at>=? AND r.at<?) ${real('r.payment_id')}`, from, to, start, end),
    // Money sent back out of a customer's balance, on the day a person stated for it.
    all(env, `SELECT COALESCE(e.currency,'USD') AS currency,e.amount_cents AS cents,e.created_at AS at,${statedDay('q')} AS day FROM nc_balance_entries e LEFT JOIN nc_balance_requests q ON q.id=e.request_id
      WHERE e.kind='return' AND (${statedDay('q')} BETWEEN ? AND ? OR ${statedDay('q')} IS NULL AND e.created_at>=? AND e.created_at<?)`, from, to, start, end),
  ])
  const currencies = new Map<string, Map<string, ReceivedDay>>()
  const on = (currency: string, date: string) => {
    const days = currencies.get(currency) ?? new Map<string, ReceivedDay>(), day = days.get(date) ?? { date, receivedCents: 0, payments: 0, givenBackCents: 0, returns: 0 }
    currencies.set(currency, days.set(date, day)); return day
  }
  for (const row of came) { const day = on(row.currency, row.date); day.receivedCents += row.cents; day.payments += row.count }
  for (const row of [...refunds.filter(row => row.consistent), ...returned]) { const day = on(row.currency, row.day ?? localDate(row.at, timezone)); day.givenBackCents += row.cents; day.returns++ }
  const total = (days: ReceivedDay[], key: Exclude<keyof ReceivedDay, 'date'>) => days.reduce((sum, day) => sum + day[key], 0)
  return { from, to, timezone, testPayments: realOnly ? 'excluded' as const : 'included' as const, unclearReturns: refunds.filter(row => !row.consistent).length,
    currencies: [...currencies].sort(([a], [b]) => a.localeCompare(b)).map(([currency, found]): ReceivedCurrency => {
      const days = [...found.values()].sort((a, b) => a.date.localeCompare(b.date))
      return { currency, receivedCents: total(days, 'receivedCents'), payments: total(days, 'payments'), givenBackCents: total(days, 'givenBackCents'), returns: total(days, 'returns'), days }
    }),
    note: 'Payments recorded in Nectar, by the day each arrived, whether or not they are on a bill yet. A payment nobody has recorded, and one kept only in an earlier billing service, is not here. givenBackCents is not taken off receivedCents. A card dispute the company lost is in money taken back.' }
}
