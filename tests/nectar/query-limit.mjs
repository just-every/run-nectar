// A plan's D1 limit, held against the built Worker: every invocation may make so
// many queries, a batch counts as one, and the next one is refused as Cloudflare
// refuses it. What each invocation used is posted to the harness.
export const METER = 'https://meter.example.test/'

/** An entry around `entry`. A journey may move the limit with the QUERY_LIMIT binding. `sizes` also weighs every result, which costs CPU. */
export const queryLimitEntry = (entry, limit, sizes = false) => `import app from './${entry}'
const native = globalThis.fetch.bind(globalThis)
let subrequests = 0
globalThis.fetch = (...args) => { subrequests++; return native(...args) }
function metered(env, use) {
  const DB = env.DB, inner = new WeakMap()
  const spend = async run => {
    if (++use.queries > Number(env.QUERY_LIMIT ?? ${Number(limit)})) { use.refused++; throw new Error('D1_ERROR: Too many API requests by single Worker invocation.') }
    const result = await run()
    if (${Boolean(sizes)}) use.largest = Math.max(use.largest, JSON.stringify(result)?.length ?? 0)
    return result
  }
  const wrap = statement => {
    // An erasure reads its own prepared text and values again, as it can on the platform's statements.
    const outer = { bind: (...values) => wrap(statement.bind(...values)), statement: statement.statement, params: statement.params }
    for (const name of ['first', 'all', 'run', 'raw']) outer[name] = (...args) => spend(() => statement[name](...args))
    inner.set(outer, statement)
    return outer
  }
  return { ...env, DB: { prepare: sql => wrap(DB.prepare(sql)), batch: list => spend(() => DB.batch(list.map(item => inner.get(item)))), exec: sql => spend(() => DB.exec(sql)) } }
}
async function measured(name, env, run) {
  const use = { name, queries: 0, refused: 0, largest: 0 }, before = subrequests
  try { return await run(metered(env, use)) }
  finally { await native('${METER}', { method: 'POST', body: JSON.stringify({ ...use, subrequests: subrequests - before }) }) }
}
export default { ...app,
  fetch: (request, env, ctx) => measured(request.method + ' ' + new URL(request.url).pathname, env, own => app.fetch(request, own, ctx)),
  scheduled: (event, env, ctx) => measured('scheduled ' + event.cron, env, own => app.scheduled(event, own, ctx)) }
`
