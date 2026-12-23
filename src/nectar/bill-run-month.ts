import type { Bindings } from '../auth.server'
import { one } from './core'

/**
 * The month a person most likely wants to bill, 'YYYY-MM', given today's date.
 * A plan billed ahead is due in the month its period starts, so a company that
 * sells nothing else bills the current month. Any plan billed after its period
 * keeps the month that has just ended.
 */
export async function monthToBill(env: Bindings, today: string): Promise<string> {
  const ahead = await one(env, `SELECT 1 FROM nc_subscriptions s WHERE s.billing_mode <> 'shadow' AND (s.end_date IS NULL OR s.end_date > ?1)
    AND NOT EXISTS(SELECT 1 FROM nc_subscriptions o JOIN nc_items i ON i.subscription_id = o.id LEFT JOIN nc_price_intervals b ON b.price_id = i.price_id
      WHERE o.billing_mode <> 'shadow' AND (o.end_date IS NULL OR o.end_date > ?1) AND COALESCE(b.billing_timing, 'arrears') <> 'advance') LIMIT 1`, today)
  if (ahead) return today.slice(0, 7)
  const [y, m] = today.split('-').map(Number)
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}
