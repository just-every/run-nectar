// The second office's owner says yes to what waits, in the order the guide gives. second-yes.mjs WORLD_PORT CONTROL_PORT
const [port, control] = process.argv.slice(2), origin = `http://127.0.0.1:${port}`, RUTH = 'ruth@kowhaibooks.example.com'
const w = (door, body = {}) => fetch(`http://127.0.0.1:${control}/${door}`, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json())
await fetch(`${origin}/auth/magic-link`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email: RUTH, returnTo: '/app' }) })
const inbox = (await w('mail', { boxes: [RUTH], all: true })).filter(m => /sign-in/i.test(m.subject)), mail = await w('read', { boxes: [RUTH], id: inbox.at(-1).id })
const token = new URL(mail.text.match(/https?:\/\/\S*token=[^\s)]+/)[0]).searchParams.get('token')
const signed = await fetch(`${origin}/auth/confirm`, { method: 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token }) })
const cookie = signed.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
const api = async (path, body) => { const r = await fetch(`${origin}/api/nectar/${path}`, { method: body ? 'POST' : 'GET', headers: { origin, cookie, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); return `${r.status} ${(await r.text()).slice(0, 160)}` }
const rows = await w('sql', { sql: `SELECT id,title FROM nc_proposals WHERE status='pending' AND (json_extract(payload_json,'$.bill_plan') IS NULL OR json_extract(payload_json,'$.bill_plan')=id)` })
for (const row of rows) {
  // Tom said 12 hours, the proposal has Xero's standing 10; and the test bill is not wanted in this count.
  const no = /Enner Glynn|TEST/.test(row.title)
  console.log(no ? 'no ' : 'yes', row.title, '|', await api('proposal.decide', { proposal: row.id, decision: no ? 'rejected' : 'approved' }))
}
