// What the applied Stripe moves say about themselves: the day the files were
// taken, and what they held that did not move, by kind. Reads the reviewed
// plans; no name, address or provider wording leaves here.
import type { Bindings } from '../../auth.server'
import { loadPlans } from '../../modules/import-kit/src/d1/plans'
import type { ImportPlan, PlanEntry } from '../../modules/import-kit/src/types'
import { all, parseJson, type Row } from '../core'
import { localDate } from '../dates'
import { billingDestination, importSources } from './import-context'
import { stripeReference } from './history'

export interface MoveRecords {
  /** The day the newest files were taken, in the company's timezone. Null when nothing from Stripe has moved in. */
  takenOn: string | null
  /** A book can move in parts: the day each subscription's own files were taken, by its Stripe ID, and the first of those days. */
  takenFor: Map<string, string>
  takenFirst: string | null
  /** Subscriptions still in Stripe, counted by the kind Nectar does not take. */
  staying: { kind: string; count: number }[]
  /** Invoices that could not be brought in, by the day Stripe wrote them. */
  refusedInvoices: string[]
}

/** Each refusal in movein/stripe.ts, as the kind of subscription it means. */
const KINDS: [RegExp, string][] = [
  [/collection is paused/, 'paused'],
  [/^currency |billed in/, 'in another currency'],
  [/tiered pricing/, 'with tiered prices'],
  [/includes? tax/, 'with tax already inside the price'],
  [/different intervals/, 'with items that renew at different intervals'],
  [/no billing interval/, 'on an interval Nectar does not bill'],
  [/coupon|discount/, 'with a discount Nectar cannot apply'],
  [/ items; the kit moves/, 'with too many items'],
  [/trial has no bill/, 'on a trial with another tax rate'],
  [/without a meter/, 'metered, without its meter in the files'],
  [/has no billing to move/, 'never started or paused by Stripe'],
]
const kindOf = (reason: string) => KINDS.find(([pattern]) => pattern.test(reason))?.[1] ?? 'refused for another reason'
const OVER = new Set(['canceled', 'incomplete_expired'])

/** The manifest is the one file that names the capture itself. */
function capturedAt(plan: ImportPlan): number | null {
  for (const artifact of plan.source.artifacts) {
    if (artifact.size > 100_000 || artifact.original?.status !== 'available') continue
    const file = parseJson<Row | null>(Buffer.from(artifact.original.base64, 'base64').toString('utf8'), null)
    const at = file?.source === 'stripe' ? Date.parse(String(file.captured_at)) : NaN
    if (Number.isFinite(at)) return at
  }
  return null
}

export async function moveRecords(env: Bindings, zone: string): Promise<MoveRecords> {
  const jobs = await all(env, `SELECT j.*, (SELECT MIN(a.at) FROM nc_audit a WHERE a.action = 'import.apply' AND a.subject = j.id) AS applied_at
    FROM ik_jobs j WHERE j.destination = ? AND j.namespace = ? AND j.state = 'completed' ORDER BY applied_at, j.id`, billingDestination, importSources.stripe.namespace)
  const moved = new Set((await all(env, "SELECT provider_ref FROM nc_subscriptions WHERE origin = 'import'")).map(row => row.provider_ref))
  const held = new Set((await all(env, "SELECT provider_ref FROM nc_incumbent_invoices WHERE provider = 'stripe'")).map(row => row.provider_ref))
  const latest = new Map<string, PlanEntry>(), prices = new Map<string, string>()
  const takenAt = new Map<string, number>()
  let taken: number | null = null
  for (const job of jobs) {
    // One plan at a time: a large book's plan is several megabytes.
    const plan = (await loadPlans([job], env.DB as never)).get(job.id)!, at = capturedAt(plan) ?? job.applied_at ?? 0
    taken = Math.max(taken ?? 0, at)
    for (const entry of plan.entries) {
      if (entry.source.kind === 'subscription') { const ref = (entry.source.payload as Row)?.id; takenAt.set(ref, Math.max(takenAt.get(ref) ?? 0, at)) }
      if (entry.source.kind === 'price' && entry.rejection) prices.set((entry.source.payload as Row)?.id, entry.rejection)
      if (['subscription', 'invoice'].includes(entry.source.kind) && !entry.erased) latest.set(`${entry.source.kind}:${(entry.source.payload as Row)?.id}`, entry)
    }
  }
  const staying = new Map<string, number>(), refusedInvoices: string[] = []
  for (const { source, rejection } of latest.values()) {
    const object = source.payload as Row
    if (!rejection || OVER.has(object.status)) continue
    if (source.kind === 'invoice') {
      if (object.status !== 'draft' && !held.has(object.id) && Number.isFinite(object.created)) refusedInvoices.push(localDate(object.created * 1000, zone))
    } else if (!moved.has(object.id)) {
      // A price that did not move is why its subscription did not.
      const blocked = rejection.startsWith('price ') && (object.items?.data ?? []).map((item: Row) => prices.get(stripeReference(item.price))).find(Boolean)
      const kind = kindOf(blocked || rejection)
      staying.set(kind, (staying.get(kind) ?? 0) + 1)
    }
  }
  const takenOn = taken ? localDate(taken, zone) : null, takenFor = new Map([...takenAt].filter(([ref]) => moved.has(ref)).map(([ref, at]) => [ref, localDate(at, zone)]))
  return { takenOn, takenFor, takenFirst: [...takenFor.values()].sort()[0] ?? takenOn, refusedInvoices,
    staying: [...staying].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind)) }
}
