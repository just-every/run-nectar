// The real built Worker on a store that lasts, its schedule, the clock, the signed stand-in for a Business, and Chargebee.
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import http from 'node:http'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Chargebee } from './chargebee.mjs'
import { stripeAccount, STRIPE_KEY } from './stripe.mjs'

process.chdir('/root/run-nectar')
const { harness } = await import('/root/run-nectar/tests/nectar/harness.mjs')
const { pairedAgent } = await import('/root/run-nectar/tests/nectar/billing-summary.mjs')
const { totp } = await import('/root/run-nectar/tests/nectar/mfa.mjs')
const { accessToken, autonomousPolicy, CATALOGUE } = await import('/root/run-nectar/src/modules/agent-door/conformance/crypto.mjs')
const { createProtocol } = await import('/root/run-nectar/src/modules/agent-door/conformance/protocol.mjs')
const { default: surface } = await import('/root/run-nectar/agent-surface.json', { with: { type: 'json' } })

/** What this owner's Business says: the agent works alone inside, and asks before anything reaches a customer or commits the company. */
export const policy = () => ({ ...autonomousPolicy(), rules: [...autonomousPolicy().rules,
  { id: 'mail', class: 'external', do: 'approval', approver: ['role:owner'], wait: 'P2D' },
  { id: 'promise', class: 'commitment', do: 'approval', approver: ['role:owner'], wait: 'P2D' }] })

export async function world(dir, { start, chargebeePort, port } = {}) {
  mkdirSync(join(dir, 'files'), { recursive: true })
  const at = name => join(dir, name), load = name => existsSync(at(name)) ? JSON.parse(readFileSync(at(name), 'utf8')) : null
  const note = (name, row) => appendFileSync(at(name), `${JSON.stringify(row)}\n`)
  const saved = load('keys.json'), signing = saved?.webhook ?? randomBytes(32).toString('base64')
  let base = Date.parse(saved?.clock ?? start), since = Date.now()
  const clock = () => new Date(base + (w.running ? Date.now() - since : 0)).toISOString().replace(/\.\d+Z$/, 'Z')
  if (port) { const listen = http.Server.prototype.listen; http.Server.prototype.listen = function (asked, ...rest) { http.Server.prototype.listen = listen; return listen.call(this, asked || port, ...rest) } }
  const w = { running: false, read: saved?.read ?? {}, dir, clock, note }
  const stripe = w.stripe = stripeAccount(at('stripe.json'), clock)
  const h = w.h = await harness({ persistence: at('d1'), applyMigrations: !saved, localTime: new Date(base).toISOString(), stripeFetch: stripe.fetch,
    settings: { MAIL_RESEND_WEBHOOK_SECRET: `whsec_${signing}`, ...(saved ? saved.vars : {}) } })
  h.mails.push(...load('mails.json') ?? [])
  const cookies = w.cookies = saved?.cookies ?? {}
  if (!saved) {
    await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Orla Kestrel' } })
    cookies.owner = await h.signIn(h.vars.OWNER_EMAIL)
    await h.raw('/setup', { cookie: cookies.owner, form: new URLSearchParams({ confirm: 'yes' }) })
    w.agent = await pairedAgent(h, cookies.owner)
    await w.agent.adopt(policy())
  } else {
    const a = saved.agent, algorithm = { name: 'ECDSA', namedCurve: 'P-256' }
    w.agent = createProtocol({ fetch, origin: h.origin, surface, signer: { ...a.signer, privateKey: await crypto.subtle.importKey('jwk', a.signer.privateKey, algorithm, true, ['sign']) }, person: a.person, business: a.business, consent: a.consent, points: [], agentId: a.agentId, seq: a.seq, revision: a.revision })
    w.agent.resourceScopes = a.resourceScopes
    await w.agent.adopt(policy())
  }
  const agent = w.agent
  w.save = async () => {
    const { SESSION_SECRET, SETUP_TOKEN, MFA_KEY, PORTAL_KEY } = h.vars, business = Object.fromEntries(Object.entries(h.vars).filter(([name]) => name.startsWith('RER_') || name.startsWith('STRIPE_')))
    writeFileSync(at('keys.json'), JSON.stringify({ clock: clock(), read: w.read, webhook: signing, cookies, vars: { SESSION_SECRET, SETUP_TOKEN, MFA_KEY, PORTAL_KEY, ...business },
      agent: { signer: { ...agent.signer, privateKey: await crypto.subtle.exportKey('jwk', agent.signer.privateKey) }, person: agent.person, business: agent.business, consent: agent.consent, agentId: agent.agentId, seq: agent.seq, revision: agent.revision, resourceScopes: agent.resourceScopes } }))
    writeFileSync(at('mails.json'), JSON.stringify(h.mails))
  }

  // One thing at a time: a clock step reloads the Worker, and nobody's request may be cut by it.
  let last = Promise.resolve()
  w.alone = work => { const mine = last.then(work); last = mine.catch(() => {}); return mine }

  const cb = w.cb = new Chargebee(at('chargebee.json'))
  await cb.listen(chargebeePort, clock)
  w.shown = h.mails.length
  const text = pdf => [...pdf.matchAll(/<([0-9a-f]+)> Tj/g)].map(([, line]) => Buffer.from(line, 'hex').toString('latin1')).join('\n')
  /** Mail that left since the last look, with the moment it left and the words inside its PDF. */
  w.flush = () => {
    for (; w.shown < h.mails.length; w.shown++) {
      const mail = h.mails[w.shown], id = `test-${w.shown + 1}`
      const attachments = (mail.attachments ?? []).map((one, index) => { const file = `${id}-${index + 1}-${one.filename}`, bytes = Buffer.from(one.content, 'base64'); writeFileSync(at(`files/${file}`), bytes); return { filename: one.filename, file, words: text(bytes.toString('latin1')) } })
      note('mail.jsonl', { n: w.shown + 1, id, at: clock(), to: [mail.to].flat(), cc: [mail.cc ?? []].flat(), bcc: [mail.bcc ?? []].flat(), from: mail.from, reply_to: mail.reply_to, headers: mail.headers, subject: mail.subject, text: mail.text ?? mail.html?.replace(/<[^>]+>/g, ' '), attachments })
      const bounced = [mail.to, mail.cc ?? []].flat().find(to => w.dead.has(to))
      if (bounced) w.bounces.push({ id, to: bounced })
    }
  }
  w.dead = new Set(['office@northgate.example.com']); w.bounces = []
  async function bounce({ id, to }) {
    const body = { type: 'email.bounced', created_at: clock(), data: { email_id: id, to: [to], bounce: { type: 'Permanent', message: 'No such mailbox' } } }, event = randomUUID(), stamp = String(Math.floor(Date.parse(clock()) / 1000))
    const answer = await h.raw('/api/nectar/mail/resend-events', { body, headers: { 'svix-id': event, 'svix-timestamp': stamp, 'svix-signature': `v1,${createHmac('sha256', Buffer.from(signing, 'base64')).update(`${event}.${stamp}.${JSON.stringify(body)}`).digest('base64')}` } })
    note('schedule.jsonl', { at: clock(), bounce: to, mail: id, status: answer.status })
  }
  const scheduled = async cron => {
    const response = await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(clock())}&cron=${encodeURIComponent(cron)}`), said = await response.text()
    note('schedule.jsonl', { at: clock(), cron, status: response.status, ...(response.ok ? {} : { said: said.slice(0, 600) }) })
  }
  const set = async iso => { base = Date.parse(iso); since = Date.now(); await h.advanceClock(new Date(base).toISOString()) }
  const minute = async () => { await scheduled('* * * * *'); w.flush(); for (const one of w.bounces.splice(0)) await bounce(one) }
  const bill = () => { for (const line of cb.tick(clock())) note('chargebee.jsonl', { at: clock(), did: line }) }
  /** The clock runs on, day by day, with the schedule a deployed Worker has. */
  w.to = iso => w.alone(async () => {
    const goal = Date.parse(iso), running = w.running
    w.running = false
    for (let day = new Date(base); ;) {
      const date = day.toISOString().slice(0, 10)
      for (const [hour, cron] of [['06:00', '* * * * *'], ['14:00', '0 14 * * *'], ['14:02', '* * * * *'], ['14:04', '* * * * *'], ['14:09', '* * * * *'], ['20:00', '* * * * *']]) {
        const moment = Date.parse(`${date}T${hour}:00Z`)
        if (moment <= base || moment > goal) continue
        await set(new Date(moment).toISOString()); bill()
        if (cron[0] === '0') await scheduled(cron); else await minute()
      }
      day = new Date(Date.parse(date) + 86400000)
      if (day.getTime() > goal) break
    }
    await set(iso); bill(); await minute(); w.running = running; since = Date.now()
    await w.save()
    return clock()
  })
  /** While people work, the business clock runs at its own speed, with the schedule each minute. */
  w.beat = setInterval(() => { if (w.running) w.alone(async () => { await set(clock()); bill(); await minute(); await w.save() }).catch(error => note('schedule.jsonl', { at: clock(), failed: error.message })) }, 60_000)
  w.connectStripe = () => h.setBindings({ STRIPE_BILLING_SECRET: STRIPE_KEY })
  w.stop = () => { base = Date.parse(clock()); w.running = false }
  w.code = secret => totp(secret, Date.parse(clock()))
  w.token = () => accessToken(agent, { scope: agent.resourceScopes.join(' ') })
  await w.save(); w.flush()
  return w
}
export { CATALOGUE }
