// node one-flow.mjs REPO FILE: one isolated journey of the repository, on its own installation.
const [repo, name] = process.argv.slice(2), at = path => import(`${repo}/tests/nectar/${path}`)
const [{ runIsolated }, { isolatedJourneys }] = await Promise.all([at('isolated.mjs'), at('isolated-cases.mjs')])
const cases = isolatedJourneys.filter(row => row.file === name)
if (!cases.length) throw new Error(`no journey ${name}`)
for (const row of cases) await runIsolated(row.file, row.name, row.load)
console.log(`${name} passed`)
process.exit(0)
