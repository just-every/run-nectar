// The emails that follow a signup through a subscription link: what the buyer
// agreed to, and a week before a free trial ends, what happens then. Each has a
// link that cancels, because the buyer's own signup page closes after a day.
// Only a link whose approver read these words sends them.
import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, parseJson, stmt, type Row } from './core'
import { addDays, localDate } from './dates'
import { mailOnHold } from './invoice-delivery'
import { customerText } from './locale'
import { frozenPaymentLinkTerms } from './payment-links'
import { sendTermMail, SIGNUP_CYCLE, TRIAL_CYCLE } from './renewal-mail'
import { signupMail, trialMail, TRIAL_NOTICE_DAYS } from './signup-words'

const DAY = 86_400_000

/** Signups this mail is still due to. `n` is its earlier try, which counts only when the relay put it off. */
const signups = (env: Bindings, cycle: number, only: string, ...params: unknown[]) => all(env, `SELECT t.*,s.trial_end,c.billing_email,c.language,a.consent_json,l.id AS link_id,l.terms_json,l.basis_hash
  FROM nc_payment_link_attempts a JOIN nc_payment_links l ON l.id=a.link_id JOIN nc_subscriptions s ON s.id=a.subscription_id JOIN nc_customers c ON c.id=s.customer_id
    JOIN nc_renewal_terms t ON t.subscription_id=s.id AND t.status='active' AND t.cancelled_at IS NULL AND t.cycle=0 LEFT JOIN nc_renewal_notices n ON n.term_id=t.id AND n.cycle=?
  WHERE a.status='complete' AND s.billing_mode='live' AND c.status='active' AND c.erased_at IS NULL AND json_extract(l.terms_json,'$.signupMail')=1 AND ${only} LIMIT 40`, cycle, ...params)

async function send(env: Bindings, row: Row, cycle: number, dueDate: string, day: string) {
  const terms = await frozenPaymentLinkTerms({ id: row.link_id, terms_json: row.terms_json, basis_hash: row.basis_hash }, row), consent = parseJson<Row>(row.consent_json, {})
  const L = customerText(row.language, terms.currency), trial = row.trial_end as string | null, first = trial ?? row.start_date as string
  const [kind, words] = cycle === TRIAL_CYCLE ? ['trial_terms', trialMail] as const : ['signup_terms', signupMail] as const
  const mail = (link: string) => words(L, terms, { firstBill: L.day(first), trialEnd: trial && L.day(trial), charges: !!consent.charges, link })
  await sendTermMail(env, row, { kind, cycle, dueDate, forDate: first, day, customer: row, snapshot: { totalCents: terms.totalCents, firstBill: first }, subject: mail('').subject, text: link => mail(link).text })
}

export async function runSignupMail(env: Bindings) {
  // Without mail nothing is marked as sent, so a signup of the last day is still told once mail works.
  if (!operatorMail(env) || !env.MAIL_FROM || !(await all(env, "SELECT 1 FROM nc_payment_link_attempts WHERE status='complete' AND subscription_id IS NOT NULL LIMIT 1")).length) return
  const at = clockInstant(env), day = localDate(at, (await requireBusiness(env)).timezone), putOff = await mailOnHold(env) ? 0 : at
  for (const row of await signups(env, SIGNUP_CYCLE, "(n.id IS NULL AND a.completed_at>? OR n.status='waiting' AND n.retry_at<=?)", at - DAY, putOff)) await send(env, row, SIGNUP_CYCLE, day, day)
  // A trial that starts inside the notice time has its answer in the first email. The owner's own trial email replaces this one.
  for (const row of await signups(env, TRIAL_CYCLE, `(n.id IS NULL OR n.status='waiting' AND n.retry_at<=?) AND s.trial_outcome IS NULL AND s.trial_end>? AND s.trial_end<=? AND s.start_date<=? AND julianday(s.trial_end)-julianday(s.start_date)>${TRIAL_NOTICE_DAYS}
    AND NOT EXISTS(SELECT 1 FROM nc_billing_notice_settings WHERE kind='trial_ending' AND sender='processor') AND NOT EXISTS(SELECT 1 FROM nc_trial_ending_notices WHERE subscription_id=s.id AND claimed_at IS NOT NULL)`, putOff, day, addDays(day, TRIAL_NOTICE_DAYS), day))
    await send(env, row, TRIAL_CYCLE, addDays(row.trial_end, -TRIAL_NOTICE_DAYS), day)
  // Put off until it no longer fits: the subscription was cancelled, or the trial is over.
  await stmt(env, `UPDATE nc_renewal_notices SET status='suppressed',retry_at=NULL WHERE cycle<0 AND status='waiting' AND (cycle=${TRIAL_CYCLE} AND renewal_date<=? OR NOT EXISTS(SELECT 1 FROM nc_renewal_terms t WHERE t.id=term_id AND t.status='active' AND t.cancelled_at IS NULL AND t.cycle=0))`, day).run()
}
