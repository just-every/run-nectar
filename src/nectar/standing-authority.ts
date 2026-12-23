// The authority behind automatic charges: one completed signup whose saved
// consent carries them. A buyer's or owner's stop is written on that signup.
// Archives leave signups and the live switch out, so a restored installation
// keeps the history of these charges and gains no right to make one.
import { linkModeSql } from './live-payment-links'

export interface StandingEvidence { attribution: string; link: string; consentHash: string }

/** Rows `n` (signup record), `t` (its consent) and `l` (the link), also after a stop. */
export const standingSignups = `nc_payment_link_attributions n
  JOIN nc_payment_link_attempts t ON t.id=n.id AND t.link_id=n.link_id AND t.customer_id=n.customer_id AND t.subscription_id=n.subscription_id
    AND t.status='complete' AND t.default_choice=1 AND t.consent_hash=n.consent_hash AND json_type(t.consent_json,'$.charges')='object'
  JOIN nc_payment_links l ON l.id=n.link_id AND l.basis_hash=json_extract(t.consent_json,'$.basis') AND json_extract(l.terms_json,'$.debitAuthority')=1`
export const standingOpen = 't.proof_json IS NULL'

/** Asked before every claim and retry. Closing the link is not a stop; losing its approval or the live
 * switch is. The active owner and approver are checked beside it, on the collection they stand behind. */
export const standingAuthoritySql = () => `EXISTS(SELECT 1 FROM ${standingSignups}
  WHERE n.id=? AND n.link_id=? AND n.consent_hash=? AND n.customer_id=? AND l.approval_status='approved' AND ${standingOpen} AND ${linkModeSql('l')})`
export const standingAuthorityParams = (standing: StandingEvidence, customer: string) => [standing.attribution, standing.link, standing.consentHash, customer]
