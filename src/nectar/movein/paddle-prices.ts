// A company can move its customers from Paddle in several batches. A price that came over with an earlier
// one keeps its version and kind; a new price takes the next free version of its product.
import type { Bindings } from '../../auth.server'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index'
import { all } from '../core'
import type { PaddleItem } from './paddle-terms'

export const targetId = (kind: string, ref: string) => sha256(canonicalJson(['nectar', 'paddle', kind, ref])).slice(0, 32)

export async function soldPrices(env: Bindings) {
  const rows = await all(env, 'SELECT id, product_id, version, kind FROM nc_prices')
  const latest = new Map<string, number>()
  for (const row of rows) latest.set(row.product_id, Math.max(latest.get(row.product_id) ?? 0, row.version))
  return { held: new Map(rows.map(row => [row.id as string, { version: row.version as number, kind: row.kind as string }])), latest }
}

export function priceVersions(items: PaddleItem[], { held, latest }: Awaited<ReturnType<typeof soldPrices>>) {
  const next = new Map(latest)
  return new Map(items.map(item => {
    const product = targetId('product', item.product.id), known = held.get(targetId('price', item.key))
    if (known) return [item.key, known.version]
    next.set(product, (next.get(product) ?? 0) + 1)
    return [item.key, next.get(product)!]
  }))
}
