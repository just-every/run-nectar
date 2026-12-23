// The day on the credit note of money that went back. Every refund uses it,
// whoever sent the money and however late somebody recorded it.
import type { Bindings } from '../auth.server'
import { guard } from './core'
import { localDate, zonedStart } from './dates'
import { closedPeriods, type ClosedPeriods } from './period-close-keys'

/** The month itself, or the first open one once it is closed. */
export const landing = (period: string, closed: ClosedPeriods) => closed.through && period <= closed.through ? closed.open! : period

/** The day the money went back. Once that month is closed the credit note belongs to the
 * first open one, and revenue keeps the original month as adjustedFrom. The guard holds that month open. */
export async function refundNoteDate(env: Bindings, went: number, now: number, timezone: string, month = localDate(went, timezone).slice(0, 7)) {
  const open = landing(month, await closedPeriods(env))
  return { issuedAt: open === month ? went : open === localDate(now, timezone).slice(0, 7) ? now : zonedStart(`${open}-01`, timezone),
    open: guard(env, 'refund_credit_month_closed', 'NOT EXISTS(SELECT 1 FROM nc_period_closes WHERE period>=?)', open) }
}
