// The play's world: the built Worker on a local store with its schedule, and at its edge mail, the bank, Xero and a stand-in Business.
// Run in the built checkout: WORLD_PORT=4100 node /root/world/server.mjs STATE_DIR
import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
const APP = process.env.APP_DIR ?? '/root/play-app'
process.chdir(APP)
const { harness } = await import(`${APP}/tests/nectar/harness.mjs`)
const { relayBindings } = await import(`${APP}/tests/nectar/business-relay.mjs`)
const { createProtocol, errorCode, APPROVAL } = await import(`${APP}/src/modules/agent-door/conformance/protocol.mjs`)
const { accessToken, autonomousPolicy, signJws, seconds } = await import(`${APP}/src/modules/agent-door/conformance/crypto.mjs`)
const { totp } = await import(`${APP}/tests/nectar/mfa.mjs`)
const surface = JSON.parse(readFileSync(`${APP}/agent-surface.json`))
import * as X from './xero.mjs'
import { script } from './script.mjs'

const dir = process.argv[2], file = `${dir}/state.json`, CONTROL = Number(process.env.CONTROL_PORT ?? 7000)
mkdirSync(`${dir}/d1`, { recursive: true })
const OWNER = 'ruth@kowhaibooks.example.com'
const fresh = !existsSync(file)
const secret = () => randomBytes(32).toString('base64url')
const s = fresh ? { sim: null, vars: { SESSION_SECRET: secret(), SETUP_TOKEN: secret(), MFA_KEY: secret(), PORTAL_KEY: secret() }, mail: [], bank: [], xero: null, grants: ['setup:read'], requests: [], held: [], calls: [], done: {}, paid: {} } : JSON.parse(readFileSync(file))
const save = () => { s.sim = now(); writeFileSync(file, JSON.stringify(s)) }

// The clock: New Zealand has summer time until 4 April 2027.
const nz = (day, time = '09:00') => { const utc = Date.parse(`${day}T${time}:00Z`); return utc - (day >= '2027-04-04' ? 12 : 13) * 3600e3 }
const nzDay = ms => new Date(ms + (ms >= Date.parse('2027-04-03T14:00:00Z') ? 12 : 13) * 3600e3).toISOString()
globalThis.worldOffset = (s.sim ?? nz(process.env.START ?? '2027-01-25', '08:30')) - Date.now()
const now = () => Date.now() + globalThis.worldOffset
const today = () => nzDay(now()).slice(0, 10)
const note = row => appendFileSync(`${dir}/log.jsonl`, `${JSON.stringify({ at: nzDay(now()).slice(0, 16), ...row })}\n`)

const h = await harness({ assets: true, persistence: `${dir}/d1`, movableClock: true, applyMigrations: fresh, settings: { ...s.vars, OWNER_EMAIL: OWNER, MAIL_FROM: 'billing@kowhaibooks.example.com', ...relayBindings } })
h.relay.list.on = true
s.vars = Object.fromEntries(['SESSION_SECRET', 'SETUP_TOKEN', 'MFA_KEY', 'PORTAL_KEY'].map(k => [k, h.vars[k]]))
s.xero ??= X.seed()

// The signed stand-in for a Business, as the repository's own journeys pair it.
const issuer = 'https://business.example.test'
s.business ??= { installationId: randomUUID(), kid: randomUUID(), sub: randomUUID(), consent: randomUUID(), agentId: randomUUID(), seq: 0, revision: 0 }
let keys
if (s.business.jwk) keys = { privateKey: await crypto.subtle.importKey('jwk', s.business.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']), pub: s.business.pub }
else { const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']); s.business.jwk = await crypto.subtle.exportKey('jwk', k.privateKey); const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', k.publicKey); s.business.pub = { kty, crv, x, y, kid: s.business.kid, alg: 'ES256', use: 'sig' }; keys = { privateKey: k.privateKey, pub: s.business.pub } }
await h.setBindings({ RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: s.business.installationId, RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ [s.business.kid]: keys.pub }) })
let ownerCookie = ''
if (fresh) {
  const claimed = await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Ruth Ngata' } })
  if (claimed.status !== 303) throw Error(`claim ${claimed.status}`)
}
const agent = createProtocol({ fetch, origin: h.origin, surface, signer: { issuer, installationId: s.business.installationId, kid: s.business.kid, privateKey: keys.privateKey }, now, person: { email: OWNER, sub: s.business.sub, cookie: '' }, business: 'kowhai', consent: s.business.consent, points: [], agentId: s.business.agentId, seq: s.business.seq, revision: s.business.revision })
if (fresh) {
  const iat = seconds(now)
  const settings = await signJws(keys.privateKey, s.business.kid, 'rer-business-settings+jwt', { v: 1, iss: issuer, aud: h.origin, sub: s.business.installationId, business: 'kowhai', email: OWNER, owner_id: s.business.sub, jti: randomUUID(), iat, exp: iat + 300, rev: 1, values: {}, logo: null, team: null })
  const paired = await h.raw('/api/rer/business-settings', { body: { settings } })
  if (paired.status !== 200) throw Error(`pair ${paired.status} ${await paired.text()}`)
}
await agent.adopt(autonomousPolicy()); s.business.seq = agent.seq; s.business.revision = agent.revision
agent.renewPolicy = async () => { if (agent.adoptedPolicy.exp - seconds(now) < 120) { await agent.adopt(autonomousPolicy()); s.business.seq = agent.seq; s.business.revision = agent.revision } }

// Mail. Everything Nectar sends lands with the people it is for.
// The relay numbers its messages by this list. After a restart it goes on behind every earlier one, as a real service never uses an id twice.
for (let i = h.mails.length; i < s.mail.length; i++) h.mails.push({ to: [], subject: '', text: '' })
let read = h.mails.length
const box = value => String(value).replace(/^.*<|>.*$/g, '').trim().toLowerCase()
const text = html => String(html ?? '').replace(/<(style|head)[\s\S]*?<\/\1>/g, '').replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g, '$2 ($1)').replace(/<br\s*\/?>|<\/(p|div|tr|h\d|li)>/g, '\n').replace(/<[^>]+>/g, ' ').replaceAll('&amp;', '&').replaceAll('&#39;', "'").replaceAll('&quot;', '"').replaceAll('&nbsp;', ' ').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim()
function put(mail) { const row = { id: s.mail.length + 1, at: nzDay(now()).slice(0, 16), day: today(), read: false, ...mail, to: [mail.to].flat().map(box) }; s.mail.push(row); note({ kind: 'mail', id: row.id, from: row.from, to: row.to, subject: row.subject }); return row }
function collect() { for (; read < h.mails.length; read++) { const m = h.mails[read]; put({ from: 'billing@kowhaibooks.example.com', to: m.to, subject: m.subject, text: m.text || text(m.html), via: 'nectar', kind: m.kind ?? null }) } }

const db = async (sql, ...values) => (await h.database.prepare(sql).bind(...values).all()).results
const world = { s, X, db, put, now, nzDay, today, note, h }
const cron = async expression => { const r = await h.raw(`/cdn-cgi/local/scheduled?time=${Math.round(now())}&cron=${encodeURIComponent(expression)}`); if (r.status !== 200) note({ kind: 'cron', expression, status: r.status, text: (await r.text()).slice(0, 300) }); collect() }
const set = ms => { globalThis.worldOffset = ms - Date.now() }
async function hour(day, time) {
  const at = nz(day, time)
  if (at <= now()) return
  set(at); await h.raw('/health')
  if (time === '03:00') await cron('0 14 * * *')
  if (time === '06:00') for (const inv of X.runRepeating(s.xero, day)) {
    note({ kind: 'xero-made', number: inv.InvoiceNumber, client: inv.Contact.AccountNumber, total: inv.Total, status: inv.Status })
    if (inv.Status === 'AUTHORISED') put({ from: 'invoices@post.xero.example.com', to: s.xero.contacts.find(c => c.ContactID === inv.Contact.ContactID).EmailAddress, subject: `Invoice ${inv.InvoiceNumber} from Kōwhai Ledger Office Ltd`, text: `Here is invoice ${inv.InvoiceNumber} for NZD ${inv.Total.toFixed(2)}, due ${inv.DueDate}.\n${inv.LineItems.map(l => l.Description).join('\n')}`, via: 'xero', number: inv.InvoiceNumber })
  }
  await cron('* * * * *')
  if (time === '10:00') await script(world, day)
  collect()
}
const HOURS = ['00:05', '03:00', '06:00', '08:30', '10:00', '13:00', '17:00']
let moving = Promise.resolve()
async function advance(day, time) {
  const target = nz(day, time)
  for (let d = today(); ; d = new Date(Date.parse(`${d}T00:00:00Z`) + 864e5).toISOString().slice(0, 10)) {
    for (const t of HOURS) if (nz(d, t) < target) await hour(d, t)
    if (d >= day) break
  }
  if (target > now()) { set(target); await cron('* * * * *') }
  save()
  return { now: nzDay(now()).slice(0, 16) }
}

const statement = (from, to) => ['Date,Amount,Payee,Particulars,Code,Reference,Balance', ...(() => { let balance = 1842055; return s.bank.map(l => { balance += l.amount; return { ...l, balance } }) })().filter(l => l.day >= from && l.day <= to).map(l => [l.day.split('-').reverse().join('/'), (l.amount / 100).toFixed(2), l.payee, l.particulars ?? '', l.code ?? '', l.reference ?? '', (l.balance / 100).toFixed(2)].map(v => /[",]/.test(v) ? `"${v}"` : v).join(','))].join('\r\n') + '\r\n'

const clean = answer => {
  const r = answer.result, out = { http: answer.status }
  if (errorCode(answer)) out.error = r?._meta?.['com.runeditrun/error'] ?? answer.body?.error ?? answer.body
  if (r?.structuredContent !== undefined) out.result = r.structuredContent
  else if (r?.content) out.text = r.content.map(c => c.text).join('\n')
  if (r?.content?.length > 1) out.also = r.content.slice(1).map(c => c.text).join('\n')
  if (r?.resultType === 'input_required') { out.waits_for_a_person = r._meta?.[APPROVAL]; out.requestState = r.requestState }
  return out
}
const doors = {
  now: () => ({ now: nzDay(now()).slice(0, 16), weekday: new Date(nzDay(now())).toLocaleDateString('en-NZ', { weekday: 'long', timeZone: 'UTC' }) }),
  advance: ({ day, time = '09:00' }) => (moving = moving.then(() => advance(day, time))),
  mail: ({ boxes, all }) => { collect(); return s.mail.filter(m => m.to.some(t => boxes.includes(t)) && (all || !m.read)).map(({ id, at, from, to, subject, read }) => ({ id, at, from, to, subject, read })) },
  sent: ({ boxes }) => s.mail.filter(m => boxes.includes(box(m.from))).map(({ id, at, to, subject }) => ({ id, at, to, subject })),
  read: ({ boxes, id }) => { collect(); const m = s.mail.find(m => m.id === Number(id) && [...m.to, box(m.from)].some(t => boxes.includes(t))); if (!m) return { error: 'no such mail in your mailbox' }; if (m.to.some(t => boxes.includes(t))) m.read = true; const { via, kind, ...shown } = m; return shown },
  send: ({ from, to, subject, text }) => ({ sent: put({ from, to: String(to).split(',').map(v => v.trim()), subject, text }).id }),
  xero: ({ method, path, query = {}, body }) => { const r = X.api(s.xero, method, path, query, body, today()); note({ kind: 'xero', method, path, status: r.status }); return { http: r.status, ...r.body } },
  bank: ({ from, to }) => ({ csv: statement(from, to) }),
  code: ({ secret: key }) => ({ code: totp(key.replace(/\s/g, '').toUpperCase(), now()) }),
  tools: async () => { await agent.renewPolicy(); const r = await agent.mcp('tools/list', {}, { token: await accessToken(agent, { scope: s.grants.join(' ') }) }); s.calls.push({ at: nzDay(now()).slice(0, 16), tool: 'tools/list' }); return { tools: r.result?.tools, notice: r.result?._meta?.['com.runeditrun/notice'], http: r.status } },
  call: async ({ name, args, requestState }) => {
    await agent.renewPolicy()
    const answer = clean(await agent.tool(name, args ?? {}, { token: await accessToken(agent, { scope: s.grants.join(' ') }), ...(requestState ? { requestState } : {}) }))
    collect(); s.calls.push({ at: nzDay(now()).slice(0, 16), tool: name, http: answer.http, error: answer.error?.code, waits: !!answer.waits_for_a_person }); note({ kind: 'door', tool: name, args, error: answer.error?.code, waits: !!answer.waits_for_a_person })
    if (answer.waits_for_a_person && !requestState) s.held.push({ at: today(), tool: name, id: answer.waits_for_a_person.id })
    save(); return answer
  },
  ask: ({ scopes, why }) => { const id = s.requests.length + 1; s.requests.push({ id, at: today(), scopes, why, status: 'waiting' }); note({ kind: 'grant-asked', scopes, why }); return { request: id, status: 'waiting for the owner' } },
  waiting: () => ({ grants: s.grants, requests: s.requests.filter(r => r.status === 'waiting'), nectar_asks_you: s.held.map(x => ({ ...x, where: `${h.origin}/agents` })) }),
  decide: ({ id, yes }) => { const r = s.requests.find(r => r.id === Number(id)); if (!r) return { error: 'no such request' }; r.status = yes ? 'allowed' : 'refused'; if (yes) s.grants = [...new Set([...s.grants, ...r.scopes])]; note({ kind: 'grant', id, yes }); save(); return r },
  sql: async ({ sql, values = [] }) => db(sql, ...values),
  state: () => ({ xero: s.xero, bank: s.bank, mail: s.mail, grants: s.grants, calls: s.calls, requests: s.requests, held: s.held }),
  // For keep.mjs and restore.mjs: everything but the keys and the pairing, which every world makes anew.
  keep: () => { const { vars, business, ...state } = s; return { now: now(), state } },
  restore: ({ state }) => { Object.assign(s, state); while (h.mails.length < s.mail.length) h.mails.push({ to: [], subject: '', text: '' }); read = h.mails.length; set(state.sim); save(); return { now: nzDay(now()).slice(0, 16), mail: s.mail.length } },
  origin: () => ({ origin: h.origin }),
  stop: () => { save(); setTimeout(async () => { await h.close(); process.exit(0) }, 50); return { stopped: true } },
}
collect(); save()
createServer(async (request, response) => {
  let raw = ''; for await (const chunk of request) raw += chunk
  let answer
  try { const door = doors[request.url.slice(1)]; answer = door ? await door(raw ? JSON.parse(raw) : {}) : { error: 'no such door' } } catch (error) { answer = { error: error.message, stack: error.stack?.split('\n').slice(0, 4) } }
  response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(answer ?? null))
}).listen(CONTROL, '127.0.0.1', () => console.log(`world ready: control ${CONTROL}, Nectar ${h.origin}, ${nzDay(now()).slice(0, 16)}`))
