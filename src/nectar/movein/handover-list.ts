// A fresh subscriptions list from the previous biller, read as: which one, and the day it stops there.
import type { Bindings } from '../../auth.server'
import { all, insist, NectarError, type Row } from '../core'
import { localDate } from '../dates'
import type { Input } from '../input'
import { captureDate, lineEnd } from './chargebee-invoice'
import { previousBiller } from './cutover'
import { instant } from './paddle-terms'
import { chargebeeCustomerSource, chargebeeReference, isMoveSource, MOVE_SOURCES, moveSourceName, type MoveSource } from './sources'

interface TheirSubscription { id: string; ref: string; stops: string | null; ended: boolean; unpaid: boolean }
interface Reader { rows(json: any): Row[] | null; hasMore(json: any): boolean; stops(row: Row, day: string, zone: string): string | null; ended(row: Row): boolean; unpaid?(row: Row): boolean }

const readers: Record<MoveSource, Reader> = {
  stripe: {
    rows: json => json?.object === 'list' && Array.isArray(json.data) ? json.data : null, hasMore: json => json.has_more !== false,
    stops: (row, day, zone) => {
      const renews = row.current_period_end ?? Math.max(0, ...(row.items?.data ?? []).map((item: Row) => item.current_period_end ?? 0))
      const stop = row.ended_at ?? row.cancel_at ?? (row.cancel_at_period_end ? renews : null)
      return row.status === 'incomplete_expired' ? day : stop ? localDate(stop * 1000, zone) : null
    },
    ended: row => row.status === 'canceled', unpaid: row => row.cancellation_details?.reason === 'payment_failed',
  },
  chargebee: {
    rows: json => Array.isArray(json?.list) ? json.list.map((entry: Row) => entry?.subscription) : null, hasMore: json => !(json.next_offset == null || json.next_offset === '') || json.has_more === true,
    stops: (row, day, zone) => row.status === 'cancelled' ? captureDate(row.cancelled_at, zone) ?? day : row.status === 'non_renewing' ? lineEnd(row.current_term_end ?? row.cancelled_at, zone) : null,
    ended: row => row.status === 'cancelled', unpaid: row => ['not_paid', 'no_card'].includes(row.cancel_reason),
  },
  paddle: {
    rows: json => Array.isArray(json?.data) && json.meta?.pagination ? json.data : null, hasMore: json => json.meta.pagination.has_more !== false,
    // Paddle keeps a cancelled subscription active, with a scheduled change, until its period ends.
    stops: (row, _day, zone) => {
      const stop = row.status === 'canceled' ? instant(row.canceled_at) : row.scheduled_change?.action === 'cancel' ? instant(row.scheduled_change.effective_at) : null
      return stop ? localDate(stop, zone) : null
    },
    ended: row => row.status === 'canceled',
  },
}

/** The list says itself which biller wrote it. */
export async function readHandoverList(env: Bindings, input: Input, day: string, zone: string): Promise<{ source: MoveSource; site: string; list: TheirSubscription[] }> {
  const file = (await input.file('subscriptions', { maxBytes: 6_000_000 }))!, asked = input.text('source', { max: 20, optional: true })
  let json: any
  try { json = JSON.parse(new TextDecoder().decode(file.bytes)) } catch { throw new NectarError('invalid_json_file', 400, { file: 'subscriptions' }) }
  insist(!asked || isMoveSource(asked), 'unknown_import_source')
  const wrote = (Object.keys(MOVE_SOURCES) as MoveSource[]).find(source => readers[source].rows(json)), source = wrote ?? await previousBiller(env, asked)
  insist(wrote && (!asked || asked === wrote), `not_a_${moveSourceName(asked || source).toLowerCase()}_list`, 400, { file: 'subscriptions' })
  const reader = readers[source], rows = reader.rows(json)!
  insist(rows.every(row => typeof row?.id === 'string'), `not_a_${source}_list`, 400, { file: 'subscriptions' })
  insist(!reader.hasMore(json), 'capture_incomplete', 400, { file: 'subscriptions' })
  const site = source === 'chargebee' ? await siteOf(env, input.text('site', { max: 63, optional: true })) : ''
  return { source, site, list: rows.map(row => ({ id: row.id, ref: source === 'chargebee' ? chargebeeReference(site, row.id) : row.id, stops: reader.stops(row, day, zone), ended: reader.ended(row), unpaid: !!reader.unpaid?.(row) })) }
}

export const chargebeeSites = async (env: Bindings) => [...new Set((await all(env, "SELECT provider_ref FROM nc_subscriptions WHERE created_by = 'import:chargebee'"))
  .map(row => chargebeeCustomerSource(row.provider_ref)?.site).filter(site => site !== undefined))].sort()

/** A Chargebee list does not name its site, so it has to be said when several moved in. */
async function siteOf(env: Bindings, asked: string) {
  const sites = await chargebeeSites(env)
  insist(asked || sites.length < 2, 'chargebee_site_required', 400, { sites })
  return asked || (sites[0] ?? '')
}
