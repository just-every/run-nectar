import { captureDueSubscriptionStates, captureSubscriptionStates } from './subscription-state-capture'
// Shared primitives: typed errors, ids, D1 helpers, audited atomic commits and
// in-batch preconditions (nc_guard rows abort the whole batch when false).
import type { Bindings } from '../auth.server'

export class NectarError extends Error {
  /** `reason` is the guard behind a precondition_failed, where one can be named. */
  constructor(readonly code: string, readonly status = 400, readonly detail?: unknown, readonly reason?: string) {
    super(code)
  }
}

export function insist(condition: unknown, code: string, status = 400, detail?: unknown): asserts condition {
  if (!condition) throw new NectarError(code, status, detail)
}

export const newId = () => crypto.randomUUID()
export const now = () => Date.now()

export type Row = Record<string, any>

export async function one<T = Row>(env: Bindings, sql: string, ...params: unknown[]): Promise<T | null> {
  return await env.DB.prepare(sql).bind(...params).first<T>()
}

export async function all<T = Row>(env: Bindings, sql: string, ...params: unknown[]): Promise<T[]> {
  return (await env.DB.prepare(sql).bind(...params).all<T>()).results
}

export const stmt = (env: Bindings, sql: string, ...params: unknown[]) => env.DB.prepare(sql).bind(...params)

/** A precondition evaluated inside the batch: `condition` is a scalar SQL boolean. */
export const guard = (env: Bindings, code: string, condition: string, ...params: unknown[]) => {
  const statement = stmt(env, `INSERT INTO nc_guard (code, ok) SELECT ?, CASE WHEN (${condition}) THEN 1 ELSE 0 END`, code, ...params)
  guards.set(statement, { code, condition, params })
  return statement
}
const guards = new WeakMap<D1PreparedStatement, { code: string; condition: string; params: unknown[] }>()

/** The database names only a few guards. The batch is undone by now, so the rest are asked again, and the first that
 * does not hold is why. A guard after a write may rest on that write, so it is never blamed. */
async function refusedGuard(env: Bindings, statements: D1PreparedStatement[]) {
  const write = statements.findIndex(statement => !guards.has(statement))
  const asked = (write < 0 ? statements : statements.slice(0, write)).map(statement => guards.get(statement)!)
  if (!asked.length) return undefined
  const reads = asked.map(({ condition, params }) => stmt(env, `SELECT CASE WHEN (${condition}) THEN 1 ELSE 0 END AS ok`, ...params))
  onlyReads.add(reads)
  const answers = await env.DB.batch<{ ok: number }>(reads).catch(() => [])
  return asked[answers.findIndex(answer => !answer.results[0]?.ok)]?.code
}

export interface Audit { actor: string; action: string; subject: string; detail?: unknown }

/** The same database for work that reads many records side by side: reads asked
 * for together travel as one D1 batch, which D1 counts as one of the 1,000
 * queries a request may make. A door that fences an agent's one write asks
 * `onlyReads`, so that reading together never passes for that write. */
export const onlyReads = new WeakSet<D1PreparedStatement[]>()
export function readsTogether(env: Bindings): Bindings {
  type Waiting = { statement: D1PreparedStatement; done: (value: D1Result) => void; failed: (error: unknown) => void }
  let waiting: Waiting[] = []
  const flush = async () => {
    const group = waiting; waiting = []
    for (let at = 0; at < group.length; at += 100) {
      const part = group.slice(at, at + 100), reads = part.map(entry => entry.statement)
      onlyReads.add(reads)
      try { (await env.DB.batch(reads)).forEach((result, index) => part[index].done(result)) }
      catch (error) { part.forEach(entry => entry.failed(error)) }
    }
  }
  const read = (statement: D1PreparedStatement) => new Promise<D1Result>((done, failed) => { if (!waiting.length) setTimeout(flush, 0); waiting.push({ statement, done, failed }) })
  const sources = new WeakMap<D1PreparedStatement, D1PreparedStatement>()
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const together = {
      bind: (...params: unknown[]) => wrap(statement.bind(...params)),
      all: () => read(statement),
      first: async () => (await read(statement)).results[0] ?? null,
    } as unknown as D1PreparedStatement
    sources.set(together, statement)
    return together
  }
  // Work that asks for its own batch keeps it: those reads belong to one moment.
  return { ...env, DB: { prepare: (sql: string) => wrap(env.DB.prepare(sql)), batch: (list: D1PreparedStatement[]) => env.DB.batch(list.map(row => sources.get(row)!)) } as D1Database }
}

/** Writes that may meet at once: one of them lands each time, so the last of ten needs ten tries. */
const STATE_TRIES = 10

/** Runs the statements atomically with audit events in the same batch. A failed guard raises its code. */
export async function commit(env: Bindings, statements: D1PreparedStatement[], audit: Audit | Audit[]) {
  for (let tries = 1; ; tries++) {
    try { return await commitOnce(env, statements, audit) } catch (error) {
      // Another write landed after this one read which states are due. Nothing was written, so the states are read again;
      // the caller's own guards are asked again with them. A payment already taken must not go unrecorded for this.
      if (!(error instanceof NectarError && error.reason === 'subscription_state_changed') || tries === STATE_TRIES) throw error
    }
  }
}

/** Saves what became of something already handed to a mail or payment service. False when that fails: the record made before
 * the send stands, and it may have gone. The caller says so, never that its work failed, so nobody does it again. */
export async function savesOutcome(saving: Promise<unknown>) {
  try { await saving; return true } catch (error) { console.error('nectar_outcome_not_saved', error); return false }
}

async function commitOnce(env: Bindings, statements: D1PreparedStatement[], audit: Audit | Audit[]) {
  const events = Array.isArray(audit) ? audit : [audit]
  let basis: D1PreparedStatement[] = []
  try {
    const due = await captureDueSubscriptionStates(env, events)
    basis = due.before
    await env.DB.batch([
      ...due.before,
      ...statements,
      // Source audits must reach revision-based webhook triggers before the
      // lifecycle observer records its derived facts for the same revision.
      ...events.map(event => stmt(env, 'INSERT INTO nc_audit (at, actor, action, subject, detail) VALUES (?, ?, ?, ?, ?)', now(), event.actor, event.action, event.subject, JSON.stringify(event.detail ?? {}))),
      ...due.after,
      ...await captureSubscriptionStates(env, events),
      stmt(env, 'DELETE FROM nc_guard'),
    ])
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const code = message.match(/nectar_guard_(\w+)/)?.[1]
    if (code === 'failed') throw new NectarError('precondition_failed', 409, undefined, await refusedGuard(env, statements) ?? await refusedGuard(env, basis))
    if (code) throw new NectarError(code, 409)
    if (/nectar_immutable/.test(message)) throw new NectarError('record_is_immutable', 409)
    if (/UNIQUE constraint failed/.test(message)) throw new NectarError('already_exists', 409, message.replace(/^.*UNIQUE constraint failed: /, ''))
    throw error
  }
}

export async function sha256Hex(bytes: Uint8Array | string): Promise<string> {
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Canonical JSON: object keys sorted, so equal values hash equally. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  return `{${Object.keys(value as object).sort().filter(key => (value as Row)[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonical((value as Row)[key])}`).join(',')}}`
}

export const fingerprint = (value: unknown) => sha256Hex(canonical(value))

export const parseJson = <T = unknown>(text: string | null | undefined, fallback: T): T => {
  if (!text) return fallback
  try { return JSON.parse(text) as T } catch { return fallback }
}
