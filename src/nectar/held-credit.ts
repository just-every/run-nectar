// Money a customer already has with the company while a bill of theirs is open.
// Nothing here spends it: the note says what is held and who can use it.
import type { Bindings } from '../auth.server'
import { HELD_CREDIT_SQL } from './balance-sql'
import { one } from './core'
import { creditPolicy } from './credit-policy'
import { namedMoney } from './decimal'
import { standingOpen, standingSignups } from './standing-authority'

export const heldCreditCents = async (env: Bindings, customer: string, currency: string): Promise<number> =>
  (await one(env, `SELECT ${HELD_CREDIT_SQL} AS cents FROM (SELECT ? AS customer_id,? AS currency) i`, customer, currency))!.cents

/** `issued` is false for a bill still to go out, which an automatic policy pays from the credit at issue. */
export async function heldCreditNote(env: Bindings, customer: string, currency: string, issued: boolean): Promise<string | null> {
  const cents = await heldCreditCents(env, customer, currency)
  if (!(cents > 0)) return null
  const held = `The company holds ${namedMoney(cents, currency)} of credit for this customer, from money received and not used on a bill or from goodwill.`
  if (!issued && (await creditPolicy(env)).balance_application === 'automatic') return `${held} The owner’s policy uses it on this bill when it is issued.`
  const waits = await one(env, `SELECT 1 FROM ${standingSignups} WHERE n.customer_id=? AND ${standingOpen}`, customer) ? ' The automatic card charges this customer authorized wait while the credit is unused.' : ''
  return `${held}${waits} Nectar does not use it on this bill by itself. The bill’s page, and any email of it sent now, tell the customer that it is held. A person with approval uses it with “Use this credit” on the ${issued ? '' : 'issued '}bill, or balance.apply with the invoice’s ID. Ask the company whether to use it; an agent does not decide that.`
}
