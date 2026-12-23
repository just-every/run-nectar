// Whether a recorded payment came from a real or a test card. Only captures
// Nectar verified have a mode; a transfer or check a person recorded has none,
// whatever that person wrote as its evidence.
import type { Bindings } from '../auth.server'
import { one } from './core'
import { providerKey } from './live-payment-links'

export const jsonMode = (json: string) => `CASE json_extract(${json},'$.livemode') WHEN 1 THEN 'live' ELSE 'test' END`
// Only a processor event records a payment without a person, so `recorded_by` is empty there and nowhere else.
const paymentModes = `SELECT a.payment_id,${jsonMode('l.terms_json')} AS mode FROM nc_payment_link_attributions a JOIN nc_payment_links l ON l.id=a.link_id WHERE a.payment_id IS NOT NULL
  UNION SELECT payment_id,${jsonMode('proof_json')} FROM (SELECT payment_id,proof_json FROM nc_native_collections UNION ALL SELECT payment_id,proof_json FROM nc_prepaid_topup_claims
    UNION ALL SELECT payment_id,proof_json FROM nc_processor_cash_applications) WHERE payment_id IS NOT NULL AND json_type(proof_json,'$.livemode') IS NOT NULL
  UNION SELECT payment_id,${jsonMode('basis_json')} FROM nc_automatic_collections WHERE payment_id IS NOT NULL
  UNION SELECT payment_id,'test' FROM nc_invoice_partial_payments WHERE payment_id IS NOT NULL
  UNION SELECT id,${jsonMode('evidence')} FROM nc_payments WHERE recorded_by='' AND CASE WHEN json_valid(evidence) THEN json_extract(evidence,'$.kind')='verified_processor_capture' END`
export const testPayments = `SELECT payment_id FROM (${paymentModes}) WHERE mode='test'`
/** The mode of the payment link that started a subscription; null when a person created it. */
export const subscriptionMode = (subscription: string) => `(SELECT ${jsonMode('l.terms_json')} FROM nc_payment_link_attributions a JOIN nc_payment_links l ON l.id=a.link_id WHERE a.subscription_id=${subscription})`
export const paymentMode = (payment: string) => `(SELECT mode FROM (${paymentModes}) WHERE payment_id=${payment} LIMIT 1)`

const collectedHere = ['nc_payment_link_attributions', 'nc_native_collections', 'nc_prepaid_topup_claims', 'nc_processor_cash_applications', 'nc_automatic_collections', 'nc_invoice_partial_payments']
/** Card money a person recorded: Nectar took no part in the charge and no processor confirmed it. */
export const cardTakenOutside = (p: string) => `(${p}.method='card_external' AND ${p}.recorded_by<>''${collectedHere.map(table => ` AND ${p}.id NOT IN (SELECT payment_id FROM ${table} WHERE payment_id IS NOT NULL)`).join('')})`

/** Company totals leave test payments out once the company takes real money:
 * on a live key, or after any live payment. Until then a rehearsal stays readable. */
export async function countsRealMoneyOnly(env: Bindings) {
  return providerKey(env) === 'live_mode' || !!await one(env, `SELECT 1 FROM (${paymentModes}) WHERE mode='live' LIMIT 1`)
}
