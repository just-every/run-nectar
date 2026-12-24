// A read that has no figure says why, and what to do next. An agent left with
// a bare "unavailable" guesses, or tells a person something untrue.
import type { JsonSchema } from '../../modules/agent-door/index.ts'

const SEVERAL_CURRENCIES = 'The company’s records use more than one currency and this report adds amounts in one, so it has no figure. Read nectar.billing.summary for money received by currency; a person reads what each customer owes, by currency, on the Receivables page or GET /api/nectar/ageing. Never add two currencies.'

const NEXT = {
  // One answer for every ID that names nothing readable, so it never tells an erased or inactive record from a wrong ID.
  not_found: 'Nothing active and readable has this ID. It may be mistyped, not issued yet, inactive or erased. Look the ID up again and do not guess another.',
  no_live_billing: 'No active account with live billing matches. Check the ID or external_id, and that a bill was issued to it. Do not guess another.',
  business_not_configured: 'The company has no billing details yet. The owner enters them at /app/settings.',
  subscription_not_in_period: 'The subscription has no service in that month. Choose a month it runs in.',
  previous_biller_period: 'The company’s earlier biller billed that month, before the move to Nectar. Read that bill there.',
  billing_window_not_due: 'No bill of this subscription falls due in that month. Choose the month its billing interval is billed in.',
  usd_report_requires_currency_report: SEVERAL_CURRENCIES,
  mixed_currency_report_requires_currency_report: SEVERAL_CURRENCIES,
  nothing_owed: 'This customer has no unpaid issued bill, so there is nothing to remind them of.',
  not_yet_due: 'This customer owes money, but no bill is past its due date. Send no reminder before then.',
  nothing_overdue: 'Every overdue bill of this customer is paused by a payment promise, an open dispute or money the company already holds. Send no reminder. nectar.reminder.due names the hold.',
  collection_account_disputed: 'The customer disputes the account, so no reminder may be planned. A person settles the dispute in Nectar first.',
  invalid_recipient: 'The customer record has no usable billing email. A person corrects it on the customer’s page.',
} satisfies Record<string, string>
export type NoFigure = keyof typeof NEXT

export const isNoFigure = (code: string): code is NoFigure => Object.hasOwn(NEXT, code)
export const noFigure = (reason: NoFigure, detail = '') => ({ available: false, reason, next: `${detail ? `${detail} ` : ''}${NEXT[reason]}` })
export const noFigureSchema = { type: 'object', additionalProperties: false, required: ['available', 'reason', 'next'],
  properties: { available: { const: false }, reason: { type: 'string' }, next: { type: 'string' } } } satisfies JsonSchema
