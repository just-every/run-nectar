// A subscription link may let the customer choose a later first service day, so
// that someone who already paid elsewhere is never charged twice for the same
// days. The owner approves how far ahead that day may lie; the customer sees
// the day in the terms before accepting them.
import { insist } from './core'
import { addDays, addMonthsClamped, requireDate } from './dates'
import type { Input } from './input'
import type { customerText } from './locale'
import { h, hidden, type Html } from './ui/html'

export const START_WITHIN = 'start_within_days'
/** Links without the choice keep their terms, and so their approval, unchanged. */
export function startWithinDays(input: Input): { startWithinDays?: number } {
  const days = input.integer(START_WITHIN, { min: 1, max: 366, optional: true })
  return days === null ? {} : { startWithinDays: days }
}
/** The visitor's own day (`start`), or the old plan's payment day that their link carries (`renews`). */
export interface StartChoice { start?: string | null; renews?: string | null }

/** The next monthly payment day of a plan that renews elsewhere. That plan has already taken its
 * payment on a day that is here or past, so the first unpaid day is one or more months later. */
function nextUnpaidDay(renews: string, today: string) {
  let day = renews
  for (let months = 1; day <= today; months++) {
    insist(months <= 24, 'payment_link_start_out_of_range', 409)
    day = addMonthsClamped(renews, months)
  }
  return day
}
export function firstServiceDay(within: number | undefined, choice: StartChoice, today: string) {
  if (!choice.start && !choice.renews) return today
  insist(within, 'payment_link_start_not_offered', 409)
  const day = choice.start ? requireDate(choice.start, 'start') : nextUnpaidDay(requireDate(choice.renews!, 'renews'), today)
  insist(day >= today && day <= addDays(today, within), 'payment_link_start_out_of_range', 409)
  return day
}

/** Shows the day again with other terms: a change is a new offer, never a silent edit. */
export function startChooser(L: ReturnType<typeof customerText>, offer: { within?: number; today: string; start: string }, carried: Html) {
  if (!offer.within) return ''
  return h`<form method="get">${hidden('language', L.tag)}${carried}<label>${L.t('paymentLink.start.choose')}<input type="date" name="start" value="${offer.start}" min="${offer.today}" max="${addDays(offer.today, offer.within)}" required></label><p>${L.t('paymentLink.start.why')}</p><button>${L.t('paymentLink.start.change')}</button></form>`
}
