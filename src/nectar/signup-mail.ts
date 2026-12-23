// The emails that follow a signup through a subscription link: what the buyer
// agreed to, and a week before a free trial ends, what happens then. Each has a
// link that cancels, because the buyer's own signup page closes after a day.
import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, parseJson, type Row } from './core'
import { addDays, localDate } from './dates'
import { customerText } from './locale'
import { frozenPaymentLinkTerms } from './payment-links'
import { sendTermMail, SIGNUP_CYCLE, TRIAL_CYCLE } from './renewal-mail'

/** How long before the first bill of a trial the buyer is reminded. */
export const TRIAL_NOTICE_DAYS = 7
const DAY = 86_400_000

const signups = (env: Bindings, cycle: number, only: string, ...params: unknown[]) => all(env, `SELECT t.*,s.trial_end,c.billing_email,c.language,a.consent_json,l.id AS link_id,l.terms_json,l.basis_hash
  FROM nc_payment_link_attempts a JOIN nc_payment_links l ON l.id=a.link_id JOIN nc_subscriptions s ON s.id=a.subscription_id JOIN nc_customers c ON c.id=s.customer_id
    JOIN nc_renewal_terms t ON t.subscription_id=s.id AND t.status='active' AND t.cancelled_at IS NULL AND t.cycle=0
  WHERE a.status='complete' AND s.billing_mode='live' AND c.status='active' AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_renewal_notices WHERE term_id=t.id AND cycle=?) AND ${only} LIMIT 40`, cycle, ...params)

async function send(env: Bindings, row: Row, cycle: number, dueDate: string, day: string) {
  const terms = await frozenPaymentLinkTerms({ id: row.link_id, terms_json: row.terms_json, basis_hash: row.basis_hash }, row), consent = parseJson<Row>(row.consent_json, {})
  const L = customerText(row.language, terms.currency), trial = row.trial_end as string | null, first = trial ?? row.start_date as string
  const total = `${L.t(terms.yearly ? 'paymentLink.yearlyTotal' : 'paymentLink.monthlyTotal')}: ${L.money(terms.totalCents)}`
  await sendTermMail(env, row, { cycle, dueDate, forDate: first, day, customer: row, snapshot: { totalCents: terms.totalCents, firstBill: first },
    subject: cycle === TRIAL_CYCLE ? L.t('billing_notice.trial_ending.subject', { date: L.day(trial!) }) : L.t('signupMail.subject', { merchant: terms.merchant }),
    text: link => [L.t('signupMail.agreed', { merchant: terms.merchant }), ...terms.items.map(item => `${item.description} · ${item.quantity} × ${L.amount(item.unitAmount)}`), total,
      L.t('signupMail.firstBill', { date: L.day(first) }), ...(trial ? [L.t('paymentLink.trialCancel', { date: L.day(trial) })] : []), ...(consent.charges ? [L.t('paymentLink.standing.noDebit')] : []),
      L.t('renewal.notice.cancel', { link })].join('\n') })
}

export async function runSignupMail(env: Bindings) {
  // Without mail nothing is marked as sent, so a signup of the last day is still told once mail works.
  if (!operatorMail(env) || !env.MAIL_FROM || !(await all(env, "SELECT 1 FROM nc_payment_link_attempts WHERE status='complete' AND subscription_id IS NOT NULL LIMIT 1")).length) return
  const at = clockInstant(env), day = localDate(at, (await requireBusiness(env)).timezone)
  for (const row of await signups(env, SIGNUP_CYCLE, 'a.completed_at>?', at - DAY)) await send(env, row, SIGNUP_CYCLE, day, day)
  // A trial that starts inside the notice time has its answer in the first email. The owner's own trial email replaces this one.
  for (const row of await signups(env, TRIAL_CYCLE, `s.trial_outcome IS NULL AND s.trial_end>? AND s.trial_end<=? AND s.start_date<=? AND julianday(s.trial_end)-julianday(s.start_date)>${TRIAL_NOTICE_DAYS}
    AND NOT EXISTS(SELECT 1 FROM nc_billing_notice_settings WHERE kind='trial_ending' AND sender='processor') AND NOT EXISTS(SELECT 1 FROM nc_trial_ending_notices WHERE subscription_id=s.id AND claimed_at IS NOT NULL)`, day, addDays(day, TRIAL_NOTICE_DAYS), day))
    await send(env, row, TRIAL_CYCLE, addDays(row.trial_end, -TRIAL_NOTICE_DAYS), day)
}
