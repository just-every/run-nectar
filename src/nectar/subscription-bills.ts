// Whether the bills of subscriptions go out by themselves, for an agent that sent
// a customer the join page and has to know what must happen next.
import type { Bindings } from '../auth.server'
import { billsNotIssued, type BillsNotIssued } from './bills-due'
import { business } from './business'
import { automaticInvoiceHour } from './invoice-automation'

export interface SubscriptionBills { automatic: boolean; hour: number | null; how: string; notIssued: BillsNotIssued | null }

const NO_CHARGE = 'No card is charged by this, unless the customer authorized automatic charges when joining: Nectar then charges each bill once it is issued. Otherwise a person confirms each charge.'

export async function subscriptionBills(env: Bindings): Promise<SubscriptionBills> {
  const hour = await automaticInvoiceHour(env), notIssued = await business(env) ? await billsNotIssued(env) : null
  return hour === null
    ? { automatic: false, hour, notIssued, how: `A customer who joined through a payment link gets no bill, now or in later months, until a person prepares, approves and finalizes the bill run at /app/billing. To need that no longer, the owner turns on “Automatic clean invoices” once at /app/billing#invoice-automation, with a second factor confirmed at /app/security. ${NO_CHARGE}` }
    : { automatic: true, hour, notIssued, how: `From ${hour}:00 in the company’s timezone Nectar issues every subscription bill that has no exception, once a day, the first bill of a customer who joined through a payment link included. A bill with an exception waits for a person at /app/billing. ${NO_CHARGE}` }
}
