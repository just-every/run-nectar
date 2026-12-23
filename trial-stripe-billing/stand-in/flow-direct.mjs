// node flow-direct.mjs REPO FILE EXPORT: one journey module of the repository that no list names, on its own installation.
const [repo, file, name] = process.argv.slice(2)
const { runIsolated } = await import(`${repo}/tests/nectar/isolated.mjs`)
await runIsolated(file, name, () => import(`${repo}/tests/nectar/${file}.mjs`))
console.log(`${file} passed`)
process.exit(0)
