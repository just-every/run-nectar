// One flow of the repository's own tests in an installation of its own: flow.mjs FILE FLOW (run from the repository)
import { pathToFileURL } from 'node:url'
const [file, flow] = process.argv.slice(2), base = pathToFileURL(`${process.cwd()}/tests/nectar/`)
const { runIsolated } = await import(new URL('isolated.mjs', base))
await runIsolated(file, flow, () => import(new URL(`${file}.mjs`, base)))
console.log('FLOW PASSED', file, flow)
