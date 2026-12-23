// Cloudflare refuses a Worker request its 1,001st database query. Work that
// grows with the book counts its own queries, stops while there is room, and
// says how to go on. One batch is one query, however many statements it holds.
import type { Bindings } from '../auth.server'

/** What one request spends on repeated work. Signing in and closing the work need the rest of the 1,000. */
const REQUEST_QUERIES = 850

export function queryBudget(source: Bindings, limit = REQUEST_QUERIES) {
  let used = 0, largest = 40, mark: number | null = null
  const DB = new Proxy(source.DB, { get(db, name) {
    if (name === 'prepare') return (sql: string) => { used++; return db.prepare(sql) }
    if (name === 'batch') return (statements: D1PreparedStatement[]) => { used += 1 - statements.length; return db.batch(statements) }
    const value = Reflect.get(db, name, db)
    return typeof value === 'function' ? value.bind(db) : value
  } })
  return {
    env: { ...source, DB } as Bindings,
    /** Asked before each piece of work: whether one twice as costly as the largest so far still fits. The first always does. */
    next(): boolean {
      if (mark !== null) largest = Math.max(largest, used - mark)
      const fits = mark === null || used + 2 * largest <= limit
      mark = used
      return fits
    },
  }
}
