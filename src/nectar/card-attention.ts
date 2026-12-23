// Whose card needs a new one, and who has put one in. It reads Nectar's own
// records only: the newest card each customer saved or was charged on, what the
// bank last said about it, and when it expires. A default changed in Stripe
// itself shows here after the next charge or replacement.
import type { Bindings } from '../auth.server'
import { requireRead, type Actor } from './actor'
import { clockInstant } from './clock'
import { all, type Row } from './core'
import { currentLinkMode, providerKey } from './live-payment-links'
import { replacedBy } from './standing-authority'

export const CARD_REASONS = ['declined', 'expired', 'expires_soon'] as const
export const CARD_CHANGES = ['new_card', 'agreed'] as const
const CHANGED_DAYS = 90, PAGE = 500
const NEXT = 'A new card is the customer’s own act. Tell them to sign in at /portal with their billing email and open Payment methods, or prepare a page for one customer with POST /api/nectar/proposal.create {"kind":"amendment","title":"New card","payload":{"card_link":true,"customer":"ID or external_id"}}: after the owner approves, proposals/ID gives the address to send. Never ask for a card number.'

const known = `c.status='active' AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (b.id,c.id))`
const columns = (json: string, at: string) => `json_extract(${json},'$.brand') AS brand,json_extract(${json},'$.last4') AS last4,json_extract(${json},'$.expMonth') AS month,json_extract(${json},'$.expYear') AS year,${at} AS at`
/** A bill whose first card was refused may since have been tried on another one. The outcome on record is that one's. */
const nativeMethod = `COALESCE((SELECT json_extract(r.basis_json,'$.paymentMethodRef') FROM nc_native_reconfirmations r WHERE r.collection_id=n.id AND r.claimed_at IS NOT NULL),n.payment_method_ref)`
const automaticMethod = `COALESCE((SELECT json_extract(r.quote_json,'$.method.paymentMethodRef') FROM nc_retry_method_recoveries r JOIN nc_retry_method_recovery_events e ON e.recovery_id=r.id AND e.kind='claimed'
  WHERE r.collection_id=a.id ORDER BY e.at DESC,r.id DESC LIMIT 1),a.payment_method_ref)`

const attention = `WITH seen AS (
  SELECT customer_id,account_ref,customer_ref AS ref,json_extract(method_json,'$.methodRef') AS method,livemode AS live,2 AS rank,${columns('method_json', 'completed_at')} FROM nc_hosted_setups
    WHERE status='complete' AND method='card' AND default_choice=1
  UNION ALL SELECT n.customer_id,n.account_ref,n.customer_ref,json_extract(n.method_json,'$.methodRef'),COALESCE(json_extract(l.terms_json,'$.livemode'),0),1,${columns('n.method_json', 'n.created_at')}
    FROM nc_payment_link_attributions n JOIN nc_payment_links l ON l.id=n.link_id WHERE n.default_choice=1 AND n.method_json IS NOT NULL
  UNION ALL SELECT customer_id,account_ref,stripe_customer_ref,payment_method_ref,COALESCE(json_extract(basis_json,'$.livemode'),0),0,json_extract(basis_json,'$.card.brand'),json_extract(basis_json,'$.card.last4'),
    json_extract(basis_json,'$.card.expMonth'),json_extract(basis_json,'$.card.expYear'),prepared_at FROM nc_native_collections WHERE json_type(basis_json,'$.card')='object'
  UNION ALL SELECT customer_id,account_ref,stripe_customer_ref,payment_method_ref,COALESCE(json_extract(basis_json,'$.livemode'),0),0,json_extract(basis_json,'$.method.summary.brand'),json_extract(basis_json,'$.method.summary.last4'),
    json_extract(basis_json,'$.method.summary.expMonth'),json_extract(basis_json,'$.method.summary.expYear'),prepared_at FROM nc_automatic_collections WHERE method_kind='card' AND status<>'invalidated'
), newest AS (
  SELECT *,ROW_NUMBER() OVER (PARTITION BY account_ref,ref ORDER BY at DESC,rank DESC) AS place FROM seen WHERE ?1 IS NULL OR live=?1
), answers AS (
  SELECT n.account_ref,n.stripe_customer_ref AS ref,${nativeMethod} AS method,n.status='collected' AS paid,COALESCE(json_extract(n.proof_json,'$.declineCode'),n.error_code) AS code,n.reconciled_at AS at FROM nc_native_collections n
    WHERE n.status IN ('declined','customer_action_required','collected') AND n.reconciled_at IS NOT NULL
  UNION ALL SELECT a.account_ref,a.stripe_customer_ref,${automaticMethod},a.status='collected',a.error_code,
    COALESCE(a.settled_at,(SELECT MAX(attempted_at) FROM nc_retry_attempts WHERE collection_id=a.id),a.claimed_at) FROM nc_automatic_collections a WHERE a.method_kind='card' AND a.status IN ('refused','collected') AND a.claimed_at IS NOT NULL
), latest AS (
  SELECT *,ROW_NUMBER() OVER (PARTITION BY account_ref,ref,method ORDER BY at DESC,paid DESC) AS place FROM answers
)
SELECT * FROM (SELECT c.id AS customer,c.external_id,c.name,w.live,COALESCE(l.brand,w.brand) AS brand,COALESCE(l.last4,w.last4) AS last4,COALESCE(l.exp_month,w.month) AS month,COALESCE(l.exp_year,w.year) AS year,
    l.unusable_at IS NOT NULL OR t.paid=0 AS declined,COALESCE(l.unusable_at,t.at) AS declined_at,COALESCE(l.unusable_reason,t.code) AS decline_code
  FROM newest w JOIN nc_stripe_customer_bindings b ON b.customer_id=w.customer_id AND b.account_ref=w.account_ref AND b.stripe_customer_ref=w.ref JOIN nc_customers c ON c.id=b.customer_id
  LEFT JOIN nc_card_lifecycle l ON l.account_ref=w.account_ref AND l.stripe_customer_ref=w.ref AND l.payment_method_ref=w.method
  LEFT JOIN latest t ON t.account_ref=w.account_ref AND t.ref=w.ref AND t.method=w.method AND t.place=1
  WHERE w.place=1 AND ${known})
WHERE declined OR year*12+month<=?2+1 ORDER BY declined DESC,year,month,name,customer LIMIT ${PAGE + 1}`

const changed = `SELECT h.customer_id AS customer,c.external_id,c.name,h.livemode AS live,h.completed_at AS at,h.created_by,m.name AS member,json_type(h.consent_json,'$.card') IS NOT NULL AS agreed,
    json_extract(h.method_json,'$.brand') AS brand,json_extract(h.method_json,'$.last4') AS last4,json_extract(h.method_json,'$.expMonth') AS month,json_extract(h.method_json,'$.expYear') AS year
  FROM nc_hosted_setups h JOIN nc_stripe_customer_bindings b ON b.id=h.binding_id JOIN nc_customers c ON c.id=h.customer_id LEFT JOIN nc_members m ON m.id=h.created_by
  WHERE h.status='complete' AND h.method='card' AND h.default_choice=1 AND h.completed_at>=?2 AND (?1 IS NULL OR h.livemode=?1) AND ${known}
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=h.id) ORDER BY h.completed_at DESC,h.id LIMIT ${PAGE + 1}`

const iso = (at: number | null) => at === null ? null : new Date(at).toISOString()
const cardOf = (row: Row) => ({ brand: row.brand as string, last4: row.last4 as string, expires: `${row.year}-${String(row.month).padStart(2, '0')}` })
const who = (row: Row) => ({ customer: row.customer as string, externalId: row.external_id as string | null, name: row.name as string, livemode: row.live === 1 })

export async function cardAttention(env: Bindings, actor: Actor) {
  requireRead(actor, 'customers'); requireRead(actor, 'payments')
  const at = clockInstant(env), today = new Date(at), month = today.getUTCFullYear() * 12 + today.getUTCMonth() + 1
  // While real cards are taken, a card saved with test keys is no customer's card, and the other way round.
  const live = providerKey(env) === 'missing' ? null : Number((await currentLinkMode(env)).mode === 'live')
  const [cards, changes] = await Promise.all([all(env, attention, live, month), all(env, changed, live, at - CHANGED_DAYS * 86_400_000)])
  return {
    asOf: new Date(at).toISOString().slice(0, 10), more: cards.length > PAGE || changes.length > PAGE,
    attention: cards.slice(0, PAGE).map(row => {
      const until = row.year * 12 + row.month
      const reasons: (typeof CARD_REASONS)[number][] = [...(row.declined ? ['declined' as const] : []), ...(until < month ? ['expired' as const] : until <= month + 1 ? ['expires_soon' as const] : [])]
      return { ...who(row), reasons, card: cardOf(row), declinedAt: row.declined ? iso(row.declined_at) : null, declineCode: row.declined ? row.decline_code as string | null : null }
    }),
    changed: changes.slice(0, PAGE).map(row => {
      const own = row.created_by === replacedBy(row.customer), change: (typeof CARD_CHANGES)[number] = row.agreed ? 'agreed' : 'new_card'
      return { ...who(row), at: iso(row.at)!, change, by: own ? 'customer' as const : 'member' as const, member: own ? null : row.member as string | null, card: cardOf(row) }
    }),
    next: NEXT,
  }
}
