// A fresh subscriptions list from the previous biller, read as: which one, and the day it stops there.
import { insist, NectarError, type Row } from '../core'
import { localDate } from '../dates'
import type { Input } from '../input'
import { instant } from './paddle-terms'
import { moveSourceName, type CutoverSource } from './sources'

interface TheirSubscription { id: string; stops: string | null }

const stripeStop = (row: Row): number | null => {
  const renews = row.current_period_end ?? Math.max(0, ...(row.items?.data ?? []).map((item: Row) => item.current_period_end ?? 0))
  const stop = row.ended_at ?? row.cancel_at ?? (row.cancel_at_period_end ? renews : null)
  return stop ? stop * 1000 : null
}
// Paddle keeps a cancelled subscription active, with a scheduled change, until its period ends.
const paddleStop = (row: Row) => row.status === 'canceled' ? instant(row.canceled_at) : row.scheduled_change?.action === 'cancel' ? instant(row.scheduled_change.effective_at) : null

const readers: Record<CutoverSource, { isList(json: any): boolean; hasMore(json: any): boolean; stops(row: Row, day: string, zone: string): string | null }> = {
  stripe: { isList: json => json?.object === 'list' && Array.isArray(json.data), hasMore: json => json.has_more !== false,
    stops: (row, day, zone) => { const stop = stripeStop(row); return row.status === 'incomplete_expired' ? day : stop ? localDate(stop, zone) : null } },
  paddle: { isList: json => Array.isArray(json?.data) && !!json.meta?.pagination, hasMore: json => json.meta.pagination.has_more !== false,
    stops: (row, _day, zone) => { const stop = paddleStop(row); return stop ? localDate(stop, zone) : null } },
}

export async function readHandoverList(input: Input, source: CutoverSource, day: string, zone: string): Promise<TheirSubscription[]> {
  const file = (await input.file('subscriptions', { maxBytes: 6_000_000 }))!, reader = readers[source]
  let list: any
  try { list = JSON.parse(new TextDecoder().decode(file.bytes)) } catch { throw new NectarError('invalid_json_file', 400, { file: 'subscriptions' }) }
  insist(reader.isList(list), `not_a_${moveSourceName(source).toLowerCase()}_list`, 400, { file: 'subscriptions' })
  insist(!reader.hasMore(list), 'capture_incomplete', 400, { file: 'subscriptions' })
  return (list.data as Row[]).map(row => ({ id: row.id, stops: reader.stops(row, day, zone) }))
}
