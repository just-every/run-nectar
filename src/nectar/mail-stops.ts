// The people Nectar sends no letter to, because they said stop to any tool of the company. Nectar has no letter a person
// answers with a stop, so it hears one from an agent, or from the company's mail relay. Their own bills still go.
import type { Bindings } from '../auth.server'
import { clockInstant } from './clock'
import { NectarError, all, commit, one, sha256Hex, stmt, type Row } from './core'
import { RELAY_STOPS, readStops, relayStops, stopAddress, STOPS_AT_ONCE, type Stop } from './company-stops'

const RELAY = 'The company’s mail relay'
const marked = (email: string) => sha256Hex('nectar-mail-stop:' + email)
interface NewStop extends Stop { source: 'taken' | 'relay' }

/** Adds what is not there. A stop said again later takes the later time, because a yes to another tool may lie between the
 * two. It then counts as new: it is listed after every mark given out so far, and the relay is told again. An earlier or
 * equal time changes nothing, nor does one nobody stated (`stated` false). An erased address stays erased. */
async function save(env: Bindings, stops: NewStop[], by: string, stated = true) {
  const rows = await Promise.all(stops.map(async stop => ({ ...stop, key: await marked(stop.email) })))
  return stmt(env, `INSERT INTO nc_mail_stops(address_key,email,said_at,said_to,source,recorded_by,recorded_at)
    SELECT value->>'key',value->>'email',value->>'at',value->>'said_to',value->>'source',?,? FROM json_each(?) WHERE true
    ON CONFLICT(address_key) DO UPDATE SET id=excluded.id,said_at=excluded.said_at,said_to=excluded.said_to,source=excluded.source,
      recorded_by=excluded.recorded_by,recorded_at=excluded.recorded_at,told_at=NULL
      WHERE ? AND nc_mail_stops.email IS NOT NULL AND excluded.said_at>nc_mail_stops.said_at`, by, clockInstant(env), JSON.stringify(rows), Number(stated))
}

export async function stopFor(env: Bindings, address: string): Promise<{ at: string; said_to: string } | null> {
  const email = stopAddress(address)
  return email ? one(env, 'SELECT said_at AS at,said_to FROM nc_mail_stops WHERE address_key=?', await marked(email)) : null
}

/** Asked right before a letter leaves, whoever prepared or approved it. The relay is asked first, for a stop said to another tool. */
export async function stoppedNow(env: Bindings, address: string) {
  const known = await stopFor(env, address), email = stopAddress(address)
  if (known || !email) return known
  const answer = await relayStops(env)?.ask([email])
  // Without an answer the letter goes on to the relay, which refuses it itself.
  if (!answer || 'problem' in answer || !answer.stopped.has(email)) return null
  await learnStop(env, email, answer.stopped.get(email))
  return stopFor(env, email)
}
/** What the relay knows, kept here too. */
async function learnStop(env: Bindings, address: string, at?: string | null) {
  const email = stopAddress(address)
  if (email) await commit(env, [await save(env, [{ email, at: at ?? new Date(clockInstant(env)).toISOString(), said_to: RELAY, source: 'relay' }], 'system:mail-stops', !!at)],
    { actor: 'system:mail-stops', action: 'mail.stop.learned', subject: 'mail-stops' })
}
export const learnRefusal = async (env: Bindings, address: string, code?: string | null) => { if (code && RELAY_STOPS.includes(code)) await learnStop(env, address) }

/** A letter that did not leave, with why, beside the record of the mail itself. */
export const letterHeld = (env: Bindings, delivery: string, mail: string, stop: { at: string; said_to: string }) =>
  commit(env, [], { actor: 'system:mail-stops', action: 'mail.letter.held', subject: delivery, detail: { mail, saidAt: stop.at } })

const page = async (env: Bindings, since: number) => all(env, 'SELECT id,address_key,email,said_at,said_to FROM nc_mail_stops WHERE id>? ORDER BY id LIMIT ?', since, STOPS_AT_ONCE + 1)
/** The stops recorded after a mark. A mark from a store that was since restored from a backup starts again at the first.
 * `given` holds the time of each stop the caller just gave: one that stands here with a later time is still news to them. */
export async function readMailStops(env: Bindings, since: unknown, given: ReadonlyMap<string, string> = new Map()) {
  if (since !== undefined && since !== '' && !/^\d{1,15}$/.test(String(since))) throw new NectarError('stop_mark_unknown')
  const last = (await one(env, 'SELECT COALESCE(MAX(id),0) AS id FROM nc_mail_stops'))!.id as number
  const from = Number(since ?? 0) > last ? 0 : Number(since ?? 0), rows = await page(env, from), here = rows.slice(0, STOPS_AT_ONCE)
  return { stops: here.filter(row => row.email && !(given.get(row.address_key)! >= row.said_at)).map(row => ({ email: row.email, at: row.said_at, said_to: row.said_to })),
    mark: String(here.at(-1)?.id ?? from), more: rows.length > here.length, address_unknown: here.filter(row => !row.email).length }
}

/** Nectar keeps no yes to letters, so nothing here outlasts a stop. */
export async function takeMailStops(env: Bindings, given: readonly unknown[], since: unknown, by: string) {
  const { stops, unreadable } = readStops(given, clockInstant(env)), times = new Map(await Promise.all(stops.map(async stop => [await marked(stop.email), stop.at] as const)))
  const stood = (await one(env, `SELECT count(*) AS n FROM nc_mail_stops s JOIN json_each(?) g ON g.key=s.address_key WHERE s.email IS NULL OR s.said_at>=g.value`, JSON.stringify(Object.fromEntries(times))))!.n as number
  const taken = stops.length - stood
  if (stops.length) await commit(env, [await save(env, stops.map(stop => ({ ...stop, source: 'taken' })), by)],
    { actor: by, action: 'mail.stops.taken', subject: 'mail-stops', detail: { taken, already: stood } })
  return { taken, already: stood, newer_yes: [], unreadable, ...(since === undefined ? {} : await readMailStops(env, since, times)) }
}

/** Tells the relay every stop given to Nectar, with its own time. One it did not answer for is told again the next minute. */
export async function tellMailStops(env: Bindings) {
  const relay = relayStops(env)
  if (!relay) return
  const rows = await all<Row>(env, "SELECT id,email,said_at AS at FROM nc_mail_stops WHERE told_at IS NULL AND source<>'relay' AND email IS NOT NULL ORDER BY id LIMIT ?", STOPS_AT_ONCE)
  if (!rows.length) return
  const answer = await relay.tell(rows as unknown as Stop[])
  if ('problem' in answer) return console.error('mail_stops_not_told', answer.problem)
  await commit(env, [stmt(env, 'UPDATE nc_mail_stops SET told_at=? WHERE id IN (SELECT value FROM json_each(?))', clockInstant(env), JSON.stringify(rows.map(row => row.id)))],
    { actor: 'system:mail-stops', action: 'mail.stops.told', subject: 'mail-stops', detail: { told: rows.length, unreadable: answer.invalid.length } })
}
