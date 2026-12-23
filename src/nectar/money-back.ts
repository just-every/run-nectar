// What every record of money sent back shares: the day it counts on, and that
// one transfer counts once, whichever form a person records it in.
import type { Bindings } from '../auth.server'
import { guard } from './core'
import { localDate, zonedStart } from './dates'
import { closedPeriods, type ClosedPeriods } from './period-close-keys'

/** The month itself, or the first open one once it is closed. */
export const landing = (period: string, closed: ClosedPeriods) => closed.through && period <= closed.through ? closed.open! : period

/** The day it went, however late somebody records it. Once that month is closed it belongs to the
 * first open one, and revenue keeps the original month as adjustedFrom. The guard holds that month open. */
export async function countsAt(env: Bindings, went: number, now: number, timezone: string, month = localDate(went, timezone).slice(0, 7)) {
  const open = landing(month, await closedPeriods(env))
  return { at: open === month ? went : open === localDate(now, timezone).slice(0, 7) ? now : zonedStart(`${open}-01`, timezone),
    open: guard(env, 'refund_credit_month_closed', 'NOT EXISTS(SELECT 1 FROM nc_period_closes WHERE period>=?)', open) }
}

/** The start of a day a person states, or this moment when that day is today. */
export const startOf = (day: string, now: number, timezone: string) => day >= localDate(now, timezone) ? now : zonedStart(day, timezone)

/** The same transfer recorded in the other form: on a paid bill, or out of the balance.
 * Each takes the customer, the amount and the bank reference. */
export const RETURNED_ON_BILL = `EXISTS(SELECT 1 FROM nc_invoice_refunds WHERE customer_id=? AND amount_cents=? AND status='completed' AND json_extract(quote_json,'$.paymentReturn.reference')=?)`
export const RETURNED_FROM_BALANCE = `EXISTS(SELECT 1 FROM nc_balance_requests WHERE kind='return' AND status='executed' AND customer_id=? AND amount_cents=? AND reference=?)`

/** The day a person stated for money out of the balance. It is kept behind the request's basis, where
 * nothing can change it. Null on a request that states none. */
export const statedDay = (request: string) => `NULLIF(substr(${request}.basis,66),'')`
