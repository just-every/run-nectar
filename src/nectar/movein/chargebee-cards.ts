// Chargebee charges a card that a payment gateway holds. When that gateway is the company's own Stripe account,
// the customer's record names the Stripe customer, so the same card can be charged from here once it is linked.
import type { Bindings } from '../../auth.server'
import { all, type Row } from '../core'
import { billingDestination } from './import-context'
import { chargebeeReference, MOVE_SOURCES } from './sources'

/** Stripe's customer in `cus_…/card_…` or `cus_…/pm_…`; null for another gateway, a mandate or a lone token. */
function stripeCustomer(customer: Row): string | null {
  const method = customer.payment_method
  if (method?.gateway !== 'stripe' || method.type !== 'card' || typeof method.reference_id !== 'string') return null
  return /^(cus_[A-Za-z0-9]{1,250})(?:\/|$)/.exec(method.reference_id)?.[1] ?? null
}

/** The customers of one move as their kept original has them; none once the original is gone, as after an erasure. */
async function capturedCustomers(env: Bindings, job: string, file: string): Promise<{ customer: Row }[]> {
  const parts: string[] = []
  for (;;) {
    const rows = await all<{ bytes: string }>(env, `SELECT c.bytes FROM ik_originals o JOIN ik_original_sets s ON s.job_id = o.job_id AND s.version = 3
      JOIN ik_d1_original_chunks c ON c.job_id = o.job_id AND c.kind = o.kind AND c.original_key = o.original_key
      WHERE o.job_id = ? AND o.kind = 'artifact' AND o.sha256 = ? ORDER BY c.ordinal LIMIT 16 OFFSET ?`, job, file, parts.length)
    parts.push(...rows.map(row => row.bytes))
    if (rows.length < 16) break
  }
  return parts.length ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(parts.join('')), character => character.charCodeAt(0)))).list : []
}

/** The Stripe customer behind each moved-in Chargebee customer's card, by the customer's reference here. */
export async function chargebeeStripeCustomers(env: Bindings): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  // Every customer of a move came from the same file and site, so one of them names both.
  const moves = await all<{ job: string; file: string; source: string }>(env, `SELECT j.id AS job, json_extract(MIN(p.record_json), '$.artifactHash') AS file, json_extract(MIN(p.record_json), '$.sourceId') AS source
    FROM ik_jobs j JOIN ik_provenance p ON p.job_id = j.id AND p.target_kind = 'customer' AND p.reversed = 0 WHERE j.destination = ? AND j.mapping_version = ? GROUP BY j.id ORDER BY j.rowid`, billingDestination, MOVE_SOURCES.chargebee)
  for (const { job, file, source } of moves) {
    const site = source.split(':')[1]!
    for (const { customer } of await capturedCustomers(env, job, file)) {
      const ref = stripeCustomer(customer)
      if (ref) found.set(chargebeeReference(site, customer.id), ref)
    }
  }
  return found
}
