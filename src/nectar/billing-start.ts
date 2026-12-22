import { zonedStart } from './dates'

export interface BillingStart { date: string; at: number }

/** When billing began here. An invoice date is a day in the company's own calendar, so it starts at midnight in the
 * company's timezone: hours before that day in UTC for a company to the east, hours after for one to the west. */
export async function billingStart(db: D1Database): Promise<BillingStart | null> {
  const row = await db.prepare(`SELECT (SELECT MIN(issue_date) FROM nc_invoices WHERE issued_at IS NOT NULL) AS date,
    (SELECT timezone FROM nc_business WHERE singleton=1) AS timezone`).first<{ date: string | null; timezone: string | null }>()
  return row?.date && row.timezone ? { date: row.date, at: zonedStart(row.date, row.timezone) } : null
}
