// node stage.mjs FOLDER CONTROL_PORT CHARGEBEE_PORT [START]
// One installation with its people. Each person's command line posts here; everything they saw and pressed is written down.
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { words } from './look.mjs'
import { world } from './world.mjs'
import { DECISION, APPROVAL } from '/root/run-nectar/src/modules/agent-door/conformance/protocol.mjs'

const [dir, control, chargebeePort, start = '2027-01-04T08:15:00Z'] = process.argv.slice(2)
const w = await world(dir, { start, chargebeePort: Number(chargebeePort), port: Number(control) + 50 }), { h, note, clock } = w
const rows = name => existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
const forms = new Map() // The forms of the page each person has open.

async function shown(who, response, path) {
  const type = response.headers.get('content-type') ?? ''
  if (response.status === 200 && type.includes('pdf')) {
    const name = `${/filename="?([^";]+?)(?:\.pdf)?"?(?:;|$)/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? basename(path, '.pdf')}`, folder = '/root/play/shared/pdf', file = join(folder, name)
    mkdirSync(folder, { recursive: true }); writeFileSync(`${file}.pdf`, Buffer.from(await response.arrayBuffer()))
    execFileSync('/usr/local/bin/pdftotext', ['-layout', `${file}.pdf`, `${file}.txt`])
    return `A PDF. Saved as ${file}.pdf, and its words as ${file}.txt:\n${readFileSync(`${file}.txt`, 'utf8')}`
  }
  if (!type.includes('html')) return type.includes('json') || type.includes('text') ? `${response.status} ${(await response.text()).slice(0, 200_000)}` : `${response.status} ${type}, ${(await response.arrayBuffer()).byteLength} bytes`
  const page = words(await response.text())
  forms.set(who, { path, forms: page.forms })
  return `${response.status === 200 ? '' : `${response.status} `}${path}\n${page.text}`
}
const cookieOf = who => w.cookies[who]
async function open(who, path, follow = 5) {
  const url = new URL(path, h.origin)
  if (url.origin !== h.origin) return `That address is not Nectar's: ${path}`
  const response = await h.raw(url.pathname + url.search, { cookie: cookieOf(who) })
  keep(who, response)
  if (response.status >= 300 && response.status < 400 && follow) return open(who, new URL(response.headers.get('location'), url).href, follow - 1)
  return shown(who, response, url.pathname + url.search)
}
function keep(who, response) {
  const jar = Object.fromEntries((cookieOf(who) ?? '').split('; ').filter(Boolean).map(one => [one.slice(0, one.indexOf('=')), one]))
  for (const line of response.headers.getSetCookie()) { const one = line.split(';')[0], name = one.slice(0, one.indexOf('=')); if (/max-age=0/i.test(line)) delete jar[name]; else jar[name] = one }
  w.cookies[who] = Object.values(jar).join('; ')
}
async function press(who, path, number, given) {
  if (!forms.get(who) || (path !== '.' && forms.get(who).path !== path)) await open(who, path)
  const page = forms.get(who), form = typeof number === "string" ? page.forms.find(one => one.action.split("?")[0].endsWith(number)) : page.forms[number - 1]
  if (!form) return `There is no form ${number} on ${page.path}.`
  const values = new Map()
  for (const field of form.fields) {
    if (!field.name || field.type === 'button' || field.type === 'file' || field.type === 'submit') continue
    if ((field.type === 'checkbox' || field.type === 'radio') && !field.checked) continue
    values.set(field.name, [...values.get(field.name) ?? [], field.value ?? (field.type === 'checkbox' ? 'on' : '')])
  }
  const typed = new Map()
  for (const one of given) { const cut = one.indexOf('='); if (cut < 1) return `Write fields as name=value; “${one}” is not.`; const name = one.slice(0, cut); if (!form.fields.some(field => field.name === name)) return `Form ${number} has no field “${name}”. It has: ${[...new Set(form.fields.filter(field => field.type !== 'hidden').map(field => field.name))].join(', ')}`; typed.set(name, [...typed.get(name) ?? [], one.slice(cut + 1)]) }
  for (const [name, list] of typed) values.set(name, list)
  const multipart = form.fields.some(field => field.type === 'file'), body = multipart ? new FormData() : new URLSearchParams()
  for (const [name, list] of values) for (const value of list) {
    const file = multipart && form.fields.find(field => field.name === name)?.type === 'file'
    if (file) { if (value) body.append(name, new Blob([readFileSync(value.replace(/^@/, ''))]), basename(value)) } else if (value !== '' || !typed.has(name) || !form.fields.some(field => field.name === name && field.type === 'checkbox')) body.append(name, value)
  }
  const action = new URL(form.action || page.path, new URL(page.path, h.origin))
  const response = form.method === 'get' ? await h.raw(`${action.pathname}?${new URLSearchParams([...values].flatMap(([name, list]) => list.map(value => [name, value])))}`, { cookie: cookieOf(who) }) : await h.raw(action.pathname + action.search, { cookie: cookieOf(who), form: body })
  keep(who, response); note('presses.jsonl', { at: clock(), who, page: page.path, action: action.pathname, given: given.map(one => one.slice(0, 200)), status: response.status, to: response.headers.get('location') })
  forms.delete(who)
  if (response.status >= 300 && response.status < 400) return open(who, new URL(response.headers.get('location'), action).href)
  return shown(who, response, action.pathname)
}

const json = async (who, path, body) => { const response = await h.raw(path, { cookie: cookieOf(who), ...(body ? { body } : {}) }); return { status: response.status, body: await response.json().catch(() => null) } }
const approvals = async who => { const { body } = await json(who, '/agents/api/approvals'); return (body.approvals ?? body.items ?? []).filter(one => ['pending', 'waiting'].includes(one.state)) }

async function door(name, args, options = {}) {
  const began = Date.now(), listed = w.agent.surface.tools.find(tool => tool.name === name)
  const sent = listed?.readOnly || !listed ? args : { idempotency_key: randomUUID(), ...args }
  const answer = await w.agent.tool(name, sent, { ...options, token: await w.token() }), result = answer.result
  const held = result?._meta?.[APPROVAL] ?? answer.body?.error?.data?.approval
  const code = answer.body?.error?.data?.code ?? (result?.isError ? result.structuredContent?.code ?? 'error' : null)
  note('agent.jsonl', { at: clock(), tool: name, args, status: answer.status, code, held: held?.id ?? null, ms: Date.now() - began, answer: JSON.stringify(answer.body).slice(0, 4000) })
  if (result?.resultType === 'input_required') return `HELD for the owner. ${JSON.stringify({ ...held, idempotency_key: sent.idempotency_key, requestState: result.requestState })}\nAfter the owner decides, call the same tool again with the same arguments, --key ${sent.idempotency_key} and --state.`
  if (answer.body?.error) return `REFUSED ${JSON.stringify(answer.body.error)}`
  return `${result?.isError ? 'REFUSED ' : ''}${JSON.stringify(result?.structuredContent ?? result, null, 1)}`
}

const waiting = []
const say = (from, to, text) => { const row = { n: rows('talk.jsonl').length + 1, at: clock(), from, to, text }; note('talk.jsonl', row); for (const one of waiting.splice(0)) one(); return row }
const unread = who => rows('talk.jsonl').filter(row => row.to === who && row.n > (w.read?.[who] ?? 0))
async function listen(who, seconds) {
  const until = Date.now() + Math.min(seconds, 540) * 1000
  while (!unread(who).length && Date.now() < until) await new Promise(resolve => { const timer = setTimeout(resolve, Math.max(0, until - Date.now())); waiting.push(() => { clearTimeout(timer); resolve() }) })
  const fresh = unread(who); (w.read ??= {})[who] = rows('talk.jsonl').length
  return fresh.length ? fresh.map(row => `[${row.at}] ${row.from}: ${row.text}`).join('\n\n') : 'Nothing new.'
}

const doors = {
  now: () => clock(),
  // The agent.
  tools: async () => { const { result } = await w.agent.mcp('tools/list', {}, { token: await w.token() }); return JSON.stringify(result.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))) },
  resources: async ({ uri }) => JSON.stringify((await w.agent.mcp(uri ? 'resources/read' : 'resources/templates/list', uri ? { uri } : {}, { token: await w.token() })).body, null, 1),
  door: ({ tool, args, key, state }) => door(tool, { ...args, ...(key ? { idempotency_key: key } : {}) }, state ? { requestState: state } : {}),
  api: async ({ path, body, key }) => { const response = await h.raw(`/api/nectar/${path.replace(/^\/?(api\/nectar\/)?/, '')}`, { bearer: key, body }), text = await response.text(); note('agent.jsonl', { at: clock(), api: path, body, status: response.status, code: response.ok ? null : text.slice(0, 600) }); return `${response.status} ${text}` },
  // People at the company.
  look: async ({ who, path }) => { const text = await open(who, path); note('looks.jsonl', { at: clock(), who, path, length: text.length }); return text },
  press: ({ who, path, form, fields, fresh }) => { if (fresh) forms.delete(who); return press(who, path, form, fields) },
  asks: async ({ who }) => { const open_ = await approvals(who), pages = []; for (const one of open_) pages.push(`ASK ${one.id}\n${await open(who, `/agents/approvals/${one.id}`)}`); return pages.join('\n\n') || 'Your agent asks for nothing.' },
  answer: async ({ who, id, yes }) => {
    const { body } = await json(who, `/agents/api/approvals/${id}`), one = body.approval
    const done = await json(who, `/agents/api/approvals/${id}/${yes === 'no' ? 'reject' : 'approve'}`, { revision: one.revision, summary_sha256: one.summary_sha256, ...(yes === 'always' ? { yes: 'standing' } : {}) })
    note('presses.jsonl', { at: clock(), who, approval: id, tool: one.tool, answered: yes, status: done.status, state: done.body?.approval?.state, code: done.body?.approval?.code })
    return JSON.stringify(done.body?.approval ? { state: done.body.approval.state, code: done.body.approval.code } : done)
  },
  raw_cookie: ({ who }) => w.cookies[who] ? 'yes' : 'no',
  code: ({ secret }) => w.code(secret),
  signin: async ({ who, email }) => { w.cookies[who] = await h.signIn(email); return 'Signed in.' },
  invited: async ({ who, email }) => { w.cookies[who] = await h.signIn(email, { requested: true }); return 'Signed in.' },
  // Mail, and the public pages a mail links to.
  mail: ({ to, since = 0 }) => rows('mail.jsonl').filter(row => row.n > since && [...row.to, ...row.cc, ...row.bcc].some(one => one.includes(to))).map(row => `#${row.n} ${row.at} From: ${row.from} To: ${row.to} ${row.cc.length ? `Cc: ${row.cc} ` : ''}\nSubject: ${row.subject}\n${row.text}\n${row.attachments.map(one => `[attached ${one.filename}]\n${one.words}`).join('\n')}`).join('\n\n----\n') || 'No mail.',
  say: ({ from, to, text }) => { say(from, to, text); return 'Said.' },
  // The stage hand.
  to: ({ at }) => w.to(at),
  run: ({ on }) => { if (on && !w.running) return w.alone(() => { w.running = true }).then(() => 'The clock runs.'); if (on) return 'The clock runs.'; w.stop(); return 'The clock stands.' },
  // Reads only, for the checker.
  sql: async ({ query }) => { if (!/^\s*select/i.test(query)) return 'Only reads.'; return JSON.stringify((await h.database.prepare(query).all()).results) },
  save: () => w.save(),
  stripe: async () => { await w.connectStripe(); await w.save(); return 'Connected.' },
}
createServer(async (request, response) => {
  const chunks = []; for await (const chunk of request) chunks.push(chunk)
  const name = request.url.slice(1), body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
  let text
  try { text = name === 'listen' ? await listen(body.who, body.seconds ?? 500) : ['to', 'say', 'run', 'now'].includes(name) ? await doors[name](body) : await w.alone(async () => { const said = await doors[name](body); w.flush(); return said }) }
  catch (error) { text = `FAILED ${error.message}`; appendFileSync(join(dir, 'errors.log'), `${clock()} ${name} ${error.stack}\n`) }
  response.end(typeof text === 'string' ? text : JSON.stringify(text ?? null))
}).listen(Number(control), '127.0.0.1', () => console.log(`stage ready: nectar ${h.origin}, control ${control}, chargebee ${chargebeePort}`))
process.on('SIGTERM', async () => { clearInterval(w.beat); await w.save(); await h.close(); process.exit(0) })
