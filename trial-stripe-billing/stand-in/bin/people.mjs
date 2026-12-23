#!/opt/node22/bin/node
// Your door into this play. Run "people" alone for what it can do.
const r = await fetch('http://127.0.0.1:' + (process.env.PLAY_PORT ?? 7100) + '/people', { method: 'POST', body: JSON.stringify(process.argv.slice(2)), signal: AbortSignal.timeout(590000) }).catch(e => ({ text: async () => 'No answer: ' + (e.cause?.message ?? e.message) }))
console.log(await r.text())
