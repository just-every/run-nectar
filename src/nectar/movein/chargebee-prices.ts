// Price versions when a Chargebee book moves in parts. Each item price arrives once, with the amounts customers of that
// part agreed. An amount first seen in a later part becomes a record of its own, so the earlier part stays as it was.
import type { Bindings } from '../../auth.server'
import { canonicalJson, sha256, type Json, type SourceRecord, type TargetEffect } from '../../modules/import-kit/src/d1/index'
import { sourceIdentity } from '../../modules/import-kit/src/provenance/identity'
import { all, type Row } from '../core'
import { micros } from '../decimal'
import { billingDestination } from './import-context'

/** One amount of an item price: the version that keeps it, and whether an earlier part brought the item price without it. */
export interface PriceVersion { id: string; amount: number; version: number; later: boolean }
export const AGREED_PRICE = 'agreed_price'

interface Wanted { source: SourceRecord; productId: string; amounts: Map<number, string>; effects: (versions: PriceVersion[]) => TargetEffect[] }

/** Numbers every amount. Without an earlier part they count up from one, as the capture lists them. */
export async function priceVersions(env: Bindings, wanted: Wanted[]): Promise<Map<string, PriceVersion[]>> {
  const identity = (source: SourceRecord) => sourceIdentity(billingDestination, source.namespace, source.kind, source.sourceId)
  const [claims, stored] = await Promise.all([
    all(env, `SELECT s.identity, s.effects_hash, p.target_id FROM ik_sources s JOIN ik_provenance p ON p.source_identity = s.identity AND p.target_kind = 'price' AND p.reversed = 0
      WHERE s.identity IN (SELECT value FROM json_each(?))`, JSON.stringify(wanted.map(row => identity(row.source)))),
    all(env, 'SELECT id, product_id, version, unit_amount FROM nc_prices WHERE product_id IN (SELECT value FROM json_each(?))', JSON.stringify(wanted.map(row => row.productId))),
  ])
  return new Map(wanted.map(({ source, productId, amounts, effects }) => {
    const fresh = [...amounts].map(([amount, id], index): PriceVersion => ({ id, amount, version: index + 1, later: false }))
    const earlier = claims.filter(row => row.identity === identity(source))
    if (!earlier.length || earlier[0].effects_hash === sha256(canonicalJson(effects(fresh) as unknown as Json))) return [source.sourceId, fresh]
    const own = new Set(earlier.map(row => row.target_id)), here: Row[] = stored.filter(row => row.product_id === productId), used = new Set(here.map(row => row.version))
    const free = () => { let next = 1; while (used.has(next)) next++; used.add(next); return next }
    // What the earlier part brought stays whole, also the amounts nobody in this part agreed.
    const kept = here.filter(row => own.has(row.id)).sort((a, b) => a.version - b.version).map((row): PriceVersion => ({ id: row.id, amount: Number(micros(row.unit_amount) / 10_000n), version: row.version, later: false }))
    return [source.sourceId, [...kept, ...fresh.filter(row => !own.has(row.id)).map(row => ({ ...row, version: here.find(one => one.id === row.id)?.version ?? free(), later: true }))]]
  }))
}
