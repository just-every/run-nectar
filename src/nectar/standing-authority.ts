// The authority behind automatic charges: one completed signup whose saved
// consent carries them. A buyer's or owner's stop is written on that signup.
// Archives leave signups and the live switch out, so a restored installation
// keeps the history of these charges and gains no right to make one.
import { BALANCE_SQL } from './balance-sql'
import { linkModeSql } from './live-payment-links'

export interface StandingEvidence { attribution: string; link: string; consentHash: string }

/** Rows `n` (signup record), `t` (its consent) and `l` (the link), also after a stop. */
export const standingSignups = `nc_payment_link_attributions n
  JOIN nc_payment_link_attempts t ON t.id=n.id AND t.link_id=n.link_id AND t.customer_id=n.customer_id AND t.subscription_id=n.subscription_id
    AND t.status='complete' AND t.default_choice=1 AND t.consent_hash=n.consent_hash AND json_type(t.consent_json,'$.charges')='object'
  JOIN nc_payment_links l ON l.id=n.link_id AND l.basis_hash=json_extract(t.consent_json,'$.basis') AND json_extract(l.terms_json,'$.debitAuthority')=1`
export const standingOpen = 't.proof_json IS NULL'

/** Who starts a card replacement: the customer, in the portal. Every other hosted setup names the member who prepared it. */
export const replacedBy = (customer: string) => `customer:portal:${customer}`
/** The newest card with which the customer replaced the one saved at signup `n`, and the words `w` they agreed to with it. */
const newest = (value: string) => `(SELECT ${value} FROM nc_hosted_setups h, json_each(h.consent_json,'$.charges') w
  WHERE h.customer_id=n.customer_id AND h.account_ref=n.account_ref AND h.customer_ref=n.customer_ref AND h.created_by='customer:portal:'||n.customer_id
    AND h.status='complete' AND h.default_choice=1 AND json_extract(w.value,'$.signup')=n.id
  ORDER BY h.completed_at DESC,h.accepted_at DESC,h.id DESC LIMIT 1)`
/** The one card the customer authorized for signup `n`: the one saved at signup, or the one that replaced it since. */
export const standingMethodRef = `COALESCE(${newest("json_extract(h.method_json,'$.methodRef')")},json_extract(n.method_json,'$.methodRef'))`
export const standingReplacedAt = newest('h.completed_at')
export const standingCardColumns = `COALESCE(${newest('h.method_json')},n.method_json) AS card_json,${newest('w.value')} AS replaced_words,${newest('h.accepted_at')} AS replaced_accepted,${standingReplacedAt} AS replaced_at`

/** An invoice refused only for its card, before any charge of it, is asked again once the customer has replaced that card. */
export const refusedForCard = `a.status='invalidated' AND a.claimed_at IS NULL AND COALESCE(a.error_code,'') IN ('standing_charge_card_changed','payment_method_unusable','payment_method_removal_claimed','automatic_collection_method_changed')`
/** Invoice `i` of signup `n` has no automatic charge on record yet, or may be asked again on the replaced card.
 * A bill whose money went back and that a person opened again is never the minute job's: a person asks for it. */
export const standingUnrecorded = `i.currency='USD' AND ${BALANCE_SQL} BETWEEN 50 AND 99999999
    AND NOT EXISTS(SELECT 1 FROM nc_processor_reversals WHERE invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM nc_automatic_collections a WHERE a.invoice_id=i.id AND NOT (${refusedForCard} AND a.prepared_at<COALESCE(${standingReplacedAt},0)))`
const ofSignup = (what: string) => `EXISTS(SELECT 1 FROM ${standingSignups} WHERE n.subscription_id=i.subscription_id AND n.customer_id=i.customer_id AND ${what})`
/** The minute job is still to charge invoice `i` under its customer's signup. */
export const standingDue = ofSignup(`${standingOpen} AND ${standingUnrecorded}`)
/** Asked of any list of invoices `i` that a person charges at once: this one is still the minute job's to charge, or its customer stopped such charges. */
export const standingInvoice = ofSignup(`(NOT (${standingOpen}) OR ${standingUnrecorded})`)

/** Asked before every claim and retry. Closing the link is not a stop; losing its approval or the live
 * switch is. The active owner and approver are checked beside it, on the collection they stand behind. */
export const standingAuthoritySql = () => `EXISTS(SELECT 1 FROM ${standingSignups}
  WHERE n.id=? AND n.link_id=? AND n.consent_hash=? AND n.customer_id=? AND l.approval_status='approved' AND ${standingOpen} AND ${linkModeSql('l')})`
export const standingAuthorityParams = (standing: StandingEvidence, customer: string) => [standing.attribution, standing.link, standing.consentHash, customer]
/** Beside it: the card to charge is the one the customer authorized last. */
export const standingCardSql = `EXISTS(SELECT 1 FROM ${standingSignups} WHERE n.id=? AND n.customer_id=? AND ${standingOpen} AND ${standingMethodRef}=?)`
