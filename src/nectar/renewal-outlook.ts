// Service after the coming renewal day. A term that renews by itself has no last
// day for a change to respect, so a dated change may start on the renewal day or
// later. Its preview carries the renewals and uplift the daily job will record.
import type { Bindings } from '../auth.server'
import type { Business } from './business'
import { INTERVAL_RATING_VERSION, type BillingWindow } from './billing-calendar'
import { fingerprint, guard, one, type Row } from './core'
import { ratingInputs } from './inputs'
import { rate, type RatingInput } from './rating'
import { nextRenewalEnd, renewalReplacementIds } from './renewal-calendar'
import { RENEWAL_RATING_VERSION, type RenewalRate } from './renewal-rating'

const RENEWING = "status='active' AND auto_renew=1 AND cancelled_at IS NULL"

/** The term this subscription renews on by itself, or null when its service really ends. */
export async function renewingTerm(env: Bindings, sub: Row): Promise<Row | null> {
  return sub.end_date ? one(env, `SELECT * FROM nc_renewal_terms WHERE subscription_id=? AND end_date=? AND ${RENEWING}`, sub.id, sub.end_date) : null
}

/** A customer can cancel the renewal without touching the subscription's revision. */
export const stillRenewsGuard = (env: Bindings, subscription: string, renewalDay: string) =>
  guard(env, 'stale', `EXISTS(SELECT 1 FROM nc_renewal_terms WHERE subscription_id=? AND end_date=? AND ${RENEWING})`, subscription, renewalDay)

/** Items the renewal itself carries on: recorded to the term's last day, with nothing already replacing them. */
export async function continuingItems(env: Bindings, sub: Row, term: Row | null, items: { id: string; to: string | null }[]) {
  if (!term || !sub.billing_anchor_date) return new Set<string>()
  const replaced = await renewalReplacementIds(env, sub.id, term.end_date)
  return new Set(items.filter(item => item.to === term.end_date && !replaced.has(item.id)).map(item => item.id))
}

export function upcomingRenewals(sub: Row, term: Row, before: string): RenewalRate[] {
  const renewals: RenewalRate[] = []
  for (let next = term; next.end_date < before;) {
    renewals.push({ id: `next-${term.id}-${next.cycle}`, effectiveDate: next.end_date, upliftPercent: term.uplift_percent })
    next = { ...next, start_date: next.end_date, end_date: nextRenewalEnd(sub, next), cycle: Number(next.cycle) + 1 }
  }
  return renewals
}

/** The same inputs once the renewals before the period's end have happened. */
export function afterRenewals(input: RatingInput, sub: Row, term: Row | null): RatingInput {
  const renewals = term ? upcomingRenewals(sub, term, input.period.end) : []
  if (!renewals.length) return input
  return { ...input, version: input.version === INTERVAL_RATING_VERSION ? input.version : RENEWAL_RATING_VERSION,
    subscription: { ...input.subscription, endDate: null, ...(input.subscription.contractEndDate ? { contractEndDate: null } : {}) },
    renewals: [...input.renewals ?? [], ...renewals] }
}

export async function ratedAfterRenewals(env: Bindings, business: Business, sub: Row, term: Row | null, period: { start: string; end: string }, items: RatingInput['items'], billing?: BillingWindow) {
  const input = afterRenewals(await ratingInputs(env, business, sub.id, period, items, billing), sub, term)
  return { rating: rate(input), fingerprint: await fingerprint(input) }
}
