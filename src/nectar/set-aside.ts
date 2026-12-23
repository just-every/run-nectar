// "Not now", kept. A proposal holds no result before its decision, so who left
// it, or one line of a list, for later stands there until the decision replaces it.
import type { Bindings } from '../auth.server'
import { actorLabel, type Actor } from './actor'
import { commit, guard, now, parseJson, stmt, type Row } from './core'

export interface SetAside { by: string; at: number }
/** The place of a bill, which is one line by itself. A line of a list has its position. */
export const WHOLE = 'bill'

export const setAsides = (row: Row): Record<string, SetAside> => row.status === 'pending' ? parseJson<Row | null>(row.result_json, null)?.set_aside ?? {} : {}
export const setAsideJson = (marks: Record<string, SetAside>) => Object.keys(marks).length ? JSON.stringify({ set_aside: marks }) : null
/** For whoever brought it and asks again. */
export const SET_ASIDE_NEXT = 'A person left this at “not now”. It stays set aside until a person answers it. Ask what they are waiting for.'
/** What a page showed of it. A yes given on another showing did not see that somebody set the line aside. */
export const asideSeen = (mark?: SetAside | null) => mark ? String(mark.at) : ''

/** Leaves these places for later. A place already set aside keeps its first mark. */
export async function keepAside(env: Bindings, actor: Actor, row: Row, places: string[], detail: Row) {
  const known = setAsides(row), fresh = places.filter(place => !known[place]), by = actorLabel(actor), at = now()
  if (!fresh.length) return
  await commit(env, [guard(env, 'already_decided', "EXISTS(SELECT 1 FROM nc_proposals WHERE id=? AND status='pending')", row.id),
    stmt(env, "UPDATE nc_proposals SET result_json=json_patch(COALESCE(result_json,'{}'),?) WHERE id=?", setAsideJson(Object.fromEntries(fresh.map(place => [place, { by, at }]))), row.id)],
  { actor: by, action: 'proposal.set_aside', subject: row.id, detail })
}
