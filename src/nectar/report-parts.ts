// A frozen report that is too long for one database row is saved in parts. A
// part is a slice of one list, inside the records that list belongs to, or whole
// CSV lines. So each part can be read, and erased, without the others.
import type { Bindings } from '../auth.server'
import { all, insist, parseJson, stmt, type Row } from './core'
import type { Report } from './reports'

/** The longest report that stays in its own row. D1 takes 2,000,000 bytes in a row, but an erasure carries the row
 * escaped twice, which can make it four times as long, in one value of at most 1,900,000. */
const ROW_BYTES = 450_000
/** The length of a part: a saved copy writes it as one statement, of which D1 takes 100,000 bytes, quotes included. */
const PART_BYTES = 60_000
/** A shorter list stays in its record when that record is divided. */
const SHORT_LIST = 2_000
/** What the row of a report in parts holds. A whole report always names its nine reports. */
const IN_PARTS = '[]'

type Place = (string | number)[]
type Inside = (held: unknown) => unknown
interface Long { list: unknown[]; place: Place; inside: Inside }
interface Part { place: Place; value: unknown }

const encoder = new TextEncoder()
const bytes = (text: string) => encoder.encode(text).length
const size = (value: unknown) => bytes(JSON.stringify(value) ?? 'null')

/** The record with its long lists empty; `long` gets those lists. The texts beside a list go along with each of its
 * slices, because the ids among them tell an erasure whose list it is. */
function withoutLists(value: unknown, place: Place, inside: Inside, long: Long[]): unknown {
  if (Array.isArray(value)) {
    if (size(value) <= SHORT_LIST) return value
    long.push({ list: value, place, inside })
    return []
  }
  if (!value || typeof value !== 'object') return value
  const entries = Object.entries(value), texts = Object.fromEntries(entries.filter(([, held]) => typeof held === 'string'))
  return Object.fromEntries(entries.map(([key, held]) => [key, withoutLists(held, [...place, key], slice => inside({ ...texts, [key]: slice }), long)]))
}

function* divide({ list, place, inside }: Long): Generator<Part> {
  const room = Math.max(PART_BYTES - size(inside([])), SHORT_LIST)
  let slice: unknown[] = [], used = 0
  for (const [index, item] of list.entries()) {
    const own = size(item) + 1
    if (slice.length && used + own > room) { yield { place, value: inside(slice) }; slice = []; used = 0 }
    if (own <= room) { slice.push(item); used += own; continue }
    // One record longer than a part comes first with its long lists empty. They follow, slice by slice.
    const long: Long[] = []
    yield { place, value: inside([withoutLists(item, [...place, index], held => inside([held]), long)]) }
    for (const next of long) yield* divide(next)
  }
  if (slice.length) yield { place, value: inside(slice) }
}

const whole = (list: unknown[]): Long => ({ list, place: [], inside: held => held })

function* csvParts(lines: string[]): Generator<string> {
  let text = '', used = 0
  for (const line of lines) {
    const own = bytes(line)
    if (text && used + own > PART_BYTES) { yield text; text = ''; used = 0 }
    text += line; used += own
  }
  if (text) yield text
}

/** What freezes a reserved report, all in one transaction: in its own row where that is safe, else in parts. */
export function freezeReport(env: Bindings, id: string, reports: Report[], sources: unknown[], lines: string[]): D1PreparedStatement[] {
  const freeze = (...held: (string | null)[]) => stmt(env, "UPDATE nc_report_deliveries SET reports_json=?,sources_json=?,csv=?,status='sending' WHERE id=? AND status='preparing'", ...held, id)
  const row = [JSON.stringify(reports), JSON.stringify(sources), lines.join('')]
  if (row.reduce((sum, text) => sum + bytes(text), 0) <= ROW_BYTES) return [freeze(...row)]
  const parts = [
    ...[...divide(whole(reports))].map(({ place, value }) => [place, JSON.stringify(value), null, null] as const),
    ...[...divide(whole(sources))].map(({ place, value }) => [place, null, JSON.stringify(value), null] as const),
    ...[...csvParts(lines)].map(text => [[], null, null, text] as const),
  ]
  return [...parts.map(([place, ...held], part) => stmt(env, 'INSERT INTO nc_report_parts(delivery_id,part,place,reports_json,sources_json,csv) VALUES (?,?,?,?,?,?)', id, part, JSON.stringify(place), ...held)),
    freeze(IN_PARTS, IN_PARTS, null)]
}

/** Puts a slice back at the end of the list it was taken from. */
function put(root: unknown[], place: Place, value: unknown) {
  let list: any = root, slice: any = value
  // A slice stands alone in each list around it.
  for (const step of place) { list = list[step]; slice = slice[typeof step === 'number' ? 0 : step] }
  for (const item of slice) list.push(item)
}

/** The frozen report of a delivery the caller may read, as it was when it was made. */
export async function frozenReport(env: Bindings, row: Row): Promise<{ reports: Report[]; sources: Row[]; csv: string | null }> {
  if (row.reports_json !== IN_PARTS) return { reports: parseJson<Report[]>(row.reports_json, []), sources: parseJson<Row[]>(row.sources_json, []), csv: row.csv }
  const parts = await all(env, 'SELECT * FROM nc_report_parts WHERE delivery_id=? ORDER BY part', row.id)
  insist(parts.length && parts.every((held, index) => held.part === index), 'report_parts_missing', 500)
  const reports: Report[] = [], sources: Row[] = []
  let csv = ''
  for (const held of parts) {
    if (held.csv !== null) csv += held.csv
    else put(held.reports_json !== null ? reports : sources, JSON.parse(held.place), JSON.parse(held.reports_json ?? held.sources_json))
  }
  return { reports, sources, csv }
}
