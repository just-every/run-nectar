// The words of the two emails that follow a signup through a subscription link.
// Whoever approves the link reads them first, and that yes sends them.
import { customerText } from './locale'
import type { LinkTerms } from './payment-links'

type Text = ReturnType<typeof customerText>
type Mailed = Pick<LinkTerms, 'merchant' | 'yearly' | 'items' | 'totalCents'>
export interface SignupFacts { firstBill: string; /** Null without a trial. */ trialEnd: string | null; charges: boolean; link: string }

/** How long before the first bill of a trial the buyer is reminded. */
export const TRIAL_NOTICE_DAYS = 7

/** What the buyer agreed to, what happens next, and the link that cancels. */
const words = (L: Text, merchant: string, lines: string[], facts: SignupFacts) =>
  [L.t('signupMail.agreed', { merchant }), ...lines, L.t('signupMail.firstBill', { date: facts.firstBill }), ...(facts.trialEnd ? [L.t('paymentLink.trialCancel', { date: facts.trialEnd })] : []),
    ...(facts.charges ? [L.t('paymentLink.standing.noDebit')] : []), L.t('renewal.notice.cancel', { link: facts.link })].join('\n')
const agreed = (L: Text, terms: Mailed) => [...terms.items.map(item => `${item.description} · ${item.quantity} × ${L.amount(item.unitAmount)}`),
  `${L.t(terms.yearly ? 'paymentLink.yearlyTotal' : 'paymentLink.monthlyTotal')}: ${L.money(terms.totalCents)}`]

export const signupMail = (L: Text, terms: Mailed, facts: SignupFacts) => ({ subject: L.t('signupMail.subject', { merchant: terms.merchant }), text: words(L, terms.merchant, agreed(L, terms), facts) })
export const trialMail = (L: Text, terms: Mailed, facts: SignupFacts) => ({ ...signupMail(L, terms, facts), subject: L.t('billing_notice.trial_ending.subject', { date: facts.trialEnd ?? facts.firstBill }) })

/** Both emails as an approver reads them. No buyer is known yet, so words in brackets stand for a date or address. */
export function signupMailSamples(terms: Mailed & Pick<LinkTerms, 'trialDays' | 'debitAuthority' | 'signupMail'>) {
  if (!terms.signupMail) return []
  const L = customerText('en'), trialEnd = terms.trialDays ? '[day the trial ends]' : null
  const facts = { firstBill: trialEnd ?? '[day of the signup]', trialEnd, charges: terms.debitAuthority, link: '[link]' }
  return [{ when: 'After the signup', ...signupMail(L, terms, facts) },
    ...(terms.trialDays > TRIAL_NOTICE_DAYS ? [{ when: `${TRIAL_NOTICE_DAYS} days before the trial ends`, ...trialMail(L, terms, facts) }] : [])]
}
/** For the form that creates a link, before its prices are chosen. */
export function signupMailForm(merchant: string) {
  const L = customerText('en')
  return { subject: L.t('signupMail.subject', { merchant }), trialSubject: L.t('billing_notice.trial_ending.subject', { date: '[day the trial ends]' }),
    text: words(L, merchant, ['[each price with its quantity, and the total]'], { firstBill: '[day of the first bill]', trialEnd: '[day the trial ends]', charges: true, link: '[link]' }) }
}
