// Whether a recorded payment came from a real or a test card. Only captures
// Nectar verified have a mode; a transfer or check a person recorded has none.
import type { Bindings } from '../auth.server'
import { one } from './core'
import { providerKey } from './live-payment-links'

const mode = (json: string) => `CASE json_extract(${json},'$.livemode') WHEN 1 THEN 'live' ELSE 'test' END`
const paymentModes = `SELECT a.payment_id,${mode('l.terms_json')} AS mode FROM nc_payment_link_attributions a JOIN nc_payment_links l ON l.id=a.link_id WHERE a.payment_id IS NOT NULL
  UNION SELECT payment_id,${mode('proof_json')} FROM nc_native_collections WHERE payment_id IS NOT NULL AND json_type(proof_json,'$.livemode') IS NOT NULL
  UNION SELECT payment_id,'test' FROM nc_automatic_collections WHERE payment_id IS NOT NULL
  UNION SELECT id,${mode('evidence')} FROM nc_payments WHERE CASE WHEN json_valid(evidence) THEN json_extract(evidence,'$.kind')='verified_processor_capture' END`
export const testPayments = `SELECT payment_id FROM (${paymentModes}) WHERE mode='test'`
export const paymentMode = (payment: string) => `(SELECT mode FROM (${paymentModes}) WHERE payment_id=${payment} LIMIT 1)`

/** Company totals leave test payments out once the company takes real money:
 * on a live key, or after any live payment. Until then a rehearsal stays readable. */
export async function countsRealMoneyOnly(env: Bindings) {
  return providerKey(env) === 'live_mode' || !!await one(env, `SELECT 1 FROM (${paymentModes}) WHERE mode='live' LIMIT 1`)
}
