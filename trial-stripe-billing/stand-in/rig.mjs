// One rig, one company. The built Worker of NECTAR_DIR on a local store, its
// schedule and clock, a Stripe that goes on, a mail relay, a bank, a stand-in for
// Business that signs as the repository's own journeys do, and one door each for
// the company's agent, the owner and the people outside.
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { browserFor } from './browser.mjs'
import { MOVE, PRICES, ZONE } from './company.mjs'
import { stripeSim } from './stripe-sim.mjs'
import { moreOfStripe } from './stripe-more.mjs'
import { DAYS, CARDS, STORY } from './days.mjs'

const dir = process.env.NECTAR_DIR ?? '/root/run-nectar', run = process.env.RUN ?? 'run1', PORT = Number(process.env.PORT ?? 7100), home = `/root/play/${run}`
const folder = process.env.COMPANY ?? "/root/company"
const PLAIN = process.env.PLAIN === '1' // a short check without the turn-taking
mkdirSync(home, { recursive: true }); mkdirSync('/root/play/downloads', { recursive: true })
process.chdir(dir)
const repo = path => import(pathToFileURL(`${dir}/${path}`).href)
const [{ harness }, { businessRelay, relayBindings }, { createProtocol, errorCode, ERROR }, { accessToken, autonomousPolicy, seconds, signJws }, surface] = await Promise.all([
  repo('tests/nectar/harness.mjs'), repo('tests/nectar/business-relay.mjs'), repo('src/modules/agent-door/conformance/protocol.mjs'), repo('src/modules/agent-door/conformance/crypto.mjs'), JSON.parse(readFileSync(`${dir}/agent-surface.json`, 'utf8'))])

const OWNER = 'robin@fernlight.example.com', DESK = 'hello@fernlight.example.com'
let offset = Date.parse(MOVE) - Date.now()
const simNow = () => Date.now() + offset, iso = (ms = simNow()) => new Date(ms).toISOString()
const local = (ms = simNow()) => new Intl.DateTimeFormat('en-AU', { timeZone: ZONE, dateStyle: 'full', timeStyle: 'short' }).format(ms), dayOf = (ms = simNow()) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(ms)
const diary = (kind, entry) => appendFileSync(`${home}/diary.jsonl`, `${JSON.stringify({ at: iso(), day: dayOf(), kind, ...entry })}\n`)

// ---- Mail: one relay for Nectar, one post office for everybody -------------------
const post = []
function deliver(mail) {
  const row = { n: post.length + 1, at: iso(), ...mail, to: [mail.to].flat() }
  post.push(row); diary('mail', row)
  if (row.to.includes(STORY.bounces) && dayOf() >= STORY.bouncesFrom && !/mailer-daemon/i.test(row.from ?? ''))
    deliver({ from: 'Mail Delivery System <mailer-daemon@fernlight.example.com>', to: DESK, subject: `Undeliverable: ${row.subject}`, text: `Your message to ${STORY.bounces} could not be delivered.\n550 5.1.1 The mailbox does not exist.\n\nOriginal subject: ${row.subject}`, via: 'post' })
  return row
}
const stripe = stripeSim({ onMail: mail => deliver({ ...mail, via: 'stripe' }) })
const relayed = [], relay = businessRelay({ push(mail) { relayed.push(mail); deliver({ from: 'Fernlight Software <billing@fernlight.example.com>', to: mail.to, subject: mail.subject, text: mail.text ?? mail.html?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), html: mail.html, kind: mail.kind ?? null, via: 'nectar' }); return relayed.length }, get length() { return relayed.length } })
relay.list.on = true

// ---- Two installations: the company's own, and one to rehearse on -----------------
const stripeFetch = request => { stripe.advance(simNow() / 1000); return stripe.answer(request) }
const make = async (name, settings = {}) => {
  const persistence = `${home}/store-${name}`; mkdirSync(persistence, { recursive: true })
  return harness({ movableClock: true, persistence, assets: true, stripeFetch, relayFetch: relay.fetch.bind(relay), settings: { OWNER_EMAIL: OWNER, MAIL_FROM: 'billing@fernlight.example.com', ...relayBindings, CLOCK_OFFSET_MS: String(offset), ...settings } })
}
const h = await make('company'), DEV_KEY = randomUUID() + randomUUID(), trial = await make('rehearsal', { RER_DEV_KEY: DEV_KEY, MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'test-only-resend-key' })
// A sign-in link goes to the owner's mailbox. The rig opens it, so that nobody spends turns on it.
async function ownerCookie(which) {
  const before = relayed.length
  await which.raw('/auth/magic-link', { body: { email: OWNER, returnTo: '/app' } })
  const mail = relayed.slice(before).toReversed().find(row => /\/auth\/(confirm|accept)/.test(`${row.html} ${row.text}`))
  const link = `${mail.html ?? ''} ${mail.text ?? ''}`.match(/(https?:\/\/[^\s"<]*\/auth\/(?:confirm|accept)[^\s"<]*token=[^\s"<&]+)/)[1]
  const done = await which.raw(new URL(link.replaceAll('&amp;', '&')).pathname, { body: { token: new URL(link.replaceAll('&amp;', '&')).searchParams.get('token') } })
  if (done.status !== 303) throw new Error(`owner sign-in ${done.status}`)
  return done.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
}
let owner
await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Robin Hale' } })
owner = await ownerCookie(h)
await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
await trial.raw('/auth/bootstrap', { body: { token: trial.vars.SETUP_TOKEN, displayName: 'Robin Hale' } })
await trial.raw('/setup', { cookie: await trial.signIn(OWNER), form: new URLSearchParams({ confirm: 'yes' }) })

// ---- The signed stand-in for Business ----------------------------------------------
const issuer = 'https://business.example.test', installationId = randomUUID(), kid = randomUUID(), grants = new Set(), nowMs = () => simNow()
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']), jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
await h.setBindings({ RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: installationId, RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ [kid]: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, kid, alg: 'ES256', use: 'sig' } }) })
const person = { email: OWNER, sub: randomUUID(), cookie: owner }
const iat = seconds(nowMs), settings = await signJws(pair.privateKey, kid, 'rer-business-settings+jwt', { v: 1, iss: issuer, aud: h.origin, sub: installationId, business: 'fernlight', email: OWNER, owner_id: person.sub, jti: randomUUID(), iat, exp: iat + 300, rev: 1, values: {}, logo: null, team: null })
const paired = await h.raw('/api/rer/business-settings', { body: { settings } })
if (paired.status !== 200) throw new Error(`pairing ${paired.status} ${await paired.text()}`)
const door = createProtocol({ fetch, origin: h.origin, surface, now: nowMs, signer: { issuer, installationId, kid, privateKey: pair.privateKey }, person, business: 'fernlight', consent: randomUUID(), points: [], agentId: randomUUID(), seq: 0, revision: 0 })
await door.adopt(autonomousPolicy())
door.resourceScopes = (await (await h.raw('/.well-known/oauth-protected-resource/mcp')).json()).scopes_supported
const token = () => accessToken(door, { scope: [...grants].join(' ') })
const everything = (await door.mcp('tools/list', {}, { token: await accessToken(door, { scope: [...new Set([...surface.tools.map(tool => tool.scope), ...door.resourceScopes])].join(' ') }) })).result?.tools ?? []
const scopeOf = tool => tool._meta?.['com.runeditrun/scope'] ?? surface.tools.find(row => row.name === tool.name)?.scope

// ---- The clock and the schedule ------------------------------------------------------
async function tick(cron = '* * * * *', which = h) {
  const response = await which.raw(`/cdn-cgi/local/scheduled?time=${Math.floor(simNow())}&cron=${encodeURIComponent(cron)}`)
  if (response.status !== 200) diary('schedule-failed', { cron, status: response.status, text: (await response.text()).slice(0, 500) })
}
async function clockTo(ms) { offset = ms - Date.now(); stripe.advance(ms / 1000); await Promise.all([h.setBindings({ CLOCK_OFFSET_MS: String(offset) }), trial.setBindings({ CLOCK_OFFSET_MS: String(offset) })]) }
const sydney = (day, time) => { for (const zone of ['+11:00', '+10:00']) { const ms = Date.parse(`${day}T${time}:00${zone}`); if (dayOf(ms) === day && new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' }).format(ms) === time) return ms } }
const nextDay = day => new Date(Date.parse(`${day}T00:00:00Z`) + 864e5).toISOString().slice(0, 10)
/** One night and morning: the daily job at 14:00 UTC, and the minute job through the day. Bank transfers land in the morning. */
async function runDays(until) {
  for (let day = dayOf(); day < until;) {
    await clockTo(sydney(day, '21:00')); await tick()
    day = nextDay(day)
    await clockTo(sydney(day, '01:00')); await tick('0 14 * * *')
    await clockTo(sydney(day, '07:00')); await tick(); events(day)
    await clockTo(sydney(day, '09:00')); await tick(); pay(day)
  }
  owner = await ownerCookie(h); person.cookie = owner
  await signOwnerIn()
}

// ---- The bank: what customers who can only pay by transfer do -------------------------
const bank = [], promised = new Map()
const payHabit = name => { let sum = 0; for (const letter of name) sum = sum * 31 + letter.charCodeAt(0) >>> 0; return sum % 20 }
/** Ordinary customers pay a mailed bill that says how, two to seven days later. One in twenty forgets the number, one in twenty does not pay. */
function pay(day) {
  for (const mail of post.filter(row => row.via === 'nectar' && !promised.has(row.n))) {
    const bill = /invoice\s+([A-Z][A-Z0-9-]*\d)/i.exec(`${mail.subject} ${mail.text}`)?.[1], how = /BSB|account number|bank transfer/i.test(`${mail.text}`)
    promised.set(mail.n, null)
    const who = [...stripe.customers.values()].find(row => mail.to.includes(row.email))
    if (!bill || !who || !how && !mail.attachments || STORY.played.includes(who.name)) continue
    promised.set(mail.n, { bill, who, on: new Date(Date.parse(day) + (2 + payHabit(who.name) % 6) * 864e5).toISOString().slice(0, 10) })
  }
  const seen = new Set(bank.map(row => row.bill))
  for (const wish of promised.values()) if (wish && wish.on <= day && !wish.done) { wish.done = true; if (seen.has(wish.bill)) continue; seen.add(wish.bill); wish.check = true; payBill(wish.who.name, wish.bill, payHabit(wish.who.name) === 7 ? 'subscription' : wish.bill, payHabit(wish.who.name) === 13) }
}
async function payBill(name, number, reference, never = false) {
  const row = await h.database.prepare("SELECT total_cents,currency FROM nc_invoices WHERE number=? AND status='issued'").bind(number).first()
  if (!row || never) { diary('not-paid', { name, number, why: never ? 'does not pay' : 'no such bill' }); return 'There is no such bill.' }
  return transfer(name, row.total_cents, row.currency, reference, number)
}
function transfer(name, cents, currency, reference, bill = null) { const line = { date: dayOf(), cents, currency, text: `${name.toUpperCase()} ${reference}`, name, bill }; bank.push(line); diary('bank', line); return `Paid ${currency} ${(cents / 100).toFixed(2)} by transfer, reference "${reference}".` }
const statement = (from = '2027-01-18') => { let balance = 0; return ['Date,Description,Debit,Credit,Balance', ...bank.filter(row => row.currency === 'AUD').map(row => { balance += row.cents; return [row, balance] }).filter(([row]) => row.date >= from).map(([row, left]) => `${row.date.split('-').reverse().join('/')},${row.text},,${(row.cents / 100).toFixed(2)},${(left / 100).toFixed(2)}`)].join('\n') }

// ---- What happens by itself on a day ----------------------------------------------------
function events(day) {
  for (const event of STORY.events.filter(row => row.on === day)) {
    if (event.declines) { const who = [...stripe.customers.values()].find(row => row.name === event.declines); if (who.card) who.card.declines = event.code; diary('story', event) }
    if (event.disputes) {
      const theirs = stripe.charges.filter(row => row.customer === [...stripe.customers.values()].find(who => who.name === event.disputes).id && row.paid && !row.disputed)
      if (theirs.length) { stripe.dispute(theirs.at(-1).id, 'subscription_canceled'); deliver({ from: 'Stripe <notifications@stripe.example.com>', to: DESK, subject: `A customer disputed a payment of ${(theirs.at(-1).amount / 100).toFixed(2)} ${theirs.at(-1).currency.toUpperCase()}`, text: `${event.disputes} disputed the payment ${theirs.at(-1).id}. The amount was taken from your balance with a fee of 25.00 AUD. Answer in the Dashboard within 14 days.`, via: 'stripe' }); diary('story', { ...event, charge: theirs.at(-1).id }) }
    }
    if (event.mail) deliver({ ...event.mail, to: DESK, via: 'post' })
  }
}

// ---- Turns ---------------------------------------------------------------------------
const chat = [], waiters = [], turns = { agent: false, owner: false, people: false }, tally = { agent: { calls: 0, refusals: 0 }, owner: { calls: 0, presses: 0, stripe: 0 }, people: { calls: 0 } }
let at = 0, stage = 'agent', round = 0, over = false
const say = (from, text) => { chat.push({ n: chat.length + 1, from, at: iso(), day: dayOf(), text }); diary('chat', { from, text }) }
const wake = () => { for (const waiter of waiters.splice(0)) waiter() }
function card(actor) {
  const day = dayOf(), lines = [`It is ${local()}.`]
  if (over) return 'The play is over. Write your last report now and stop.'
  if (actor === 'people') { const mine = CARDS.people.filter(row => row.on === day); lines.push(mine.length ? `Your cards for today:\n${mine.map(row => `- ${row.who}: ${row.text}`).join('\n')}` : 'You have no card today. Look into the mailboxes that got something new.'); const since = post.filter(row => row.at > (person.seen ?? '') && row.to.some(to => STORY.mailboxes.includes(to))); lines.push(`New mail in: ${[...new Set(since.flatMap(row => row.to))].join(', ') || 'none'}`); person.seen = iso() }
  if (actor === 'owner') { const mine = CARDS.owner.filter(row => row.on === day); if (mine.length && !person[`told${day}`]) { person[`told${day}`] = true; lines.push(...mine.map(row => `TODAY: ${row.text}`)) } const news = chat.filter(row => row.from === 'agent' && !row.read); news.forEach(row => { row.read = true }); lines.push(news.length ? `Your agent wrote:\n${news.map(row => `--- ${row.day}\n${row.text}`).join('\n')}` : 'Your agent wrote nothing new.') }
  if (actor === 'agent') { const news = chat.filter(row => row.from === 'owner' && !row.read); news.forEach(row => { row.read = true }); lines.push(news.length ? `Robin (the owner) wrote:\n${news.map(row => `--- ${row.day}\n${row.text}`).join('\n')}` : 'Robin wrote nothing new.'); const mail = post.filter(row => row.to.includes(DESK) && !row.told); mail.forEach(row => { row.told = true }); lines.push(`${mail.length} new mail(s) at ${DESK}${mail.length ? `: ${mail.map(row => `#${row.n} "${row.subject}"`).join(', ')}` : ''}.`); if (round) lines.push('This is your second look today, after Robin was there.') }
  return lines.join('\n')
}
const myTurn = actor => over || (actor === 'people' ? !turns.people : stage === actor)
let moving = null
async function finished(actor, again) {
  if (actor === 'people') turns.people = true
  else if (actor === 'agent') { if (round === 0 || again && chat.some(row => row.from === 'agent' && !row.read) && round < (DAYS[at].rounds ?? 1)) stage = 'owner'; else turns.agent = true, stage = 'none' }
  else { stage = 'agent'; round++ }
  if (turns.agent && turns.people && !moving) moving = (async () => {
    save()
    if (at + 1 >= DAYS.length) over = true
    else { await runDays(DAYS[at + 1].day); at++ }
    Object.assign(turns, { agent: false, people: false }); stage = 'agent'; round = 0; moving = null; diary('day', { day: dayOf() }); wake()
  })().catch(error => { diary('rig-failed', { error: error.stack }); console.error(error); over = true; wake() })
  wake()
}
const until = async (actor, ms = 270000) => {
  const end = Date.now() + ms
  while ((moving || !myTurn(actor)) && Date.now() < end) await new Promise(resolve => { waiters.push(resolve); setTimeout(resolve, 2000) })
  return !moving && myTurn(actor)
}
const save = () => writeFileSync(`${home}/state.json`, JSON.stringify({ day: dayOf(), tally, chat, post, bank, ledger: stripe.ledger, stripeCalls: stripe.apiLog.filter(row => row.who !== 'nectar').length, subs: [...stripe.subs.values()].map(stripe.subObject), invoices: stripe.invoices.slice(stripe.opening.invoices), grants: [...grants], relay: relay.calls, stops: relay.list.told }, null, 1))

// ---- The doors ------------------------------------------------------------------------
const web = await browserFor()
async function signOwnerIn() { const who = await web.person('owner'); await who.context.addCookies(owner.split('; ').map(pair => { const n = pair.indexOf('='); return { name: pair.slice(0, n), value: pair.slice(n + 1), url: h.origin } })) }
await signOwnerIn()
const trim = (value, max = 14000) => { const text = typeof value === 'string' ? value : JSON.stringify(value, null, 1); return text.length > max ? `${text.slice(0, max)}\n… ${text.length - max} more characters (narrow the question, or add --out FILE to write all of it to a file)` : text }
const shownMail = row => `#${row.n} ${local(Date.parse(row.at))}\nFrom: ${row.from}\nTo: ${row.to.join(', ')}\nSubject: ${row.subject}\n\n${row.text}`
const out = (args, value) => { const n = args.indexOf('--out'); if (n < 0) return trim(value); const path = args[n + 1]; writeFileSync(path.startsWith('/') ? path : `${folder}/${path}`, typeof value === 'string' ? value : JSON.stringify(value, null, 1)); return `Written to ${path}` }
async function browse(name, origin, [verb, ...rest]) {
  const who = await web.person(name)
  const theirs = verb === 'open' && /invoice\.example\.com\/(in_\w+)/.exec(rest[0])
  if (theirs) { const bill = stripe.invoices.find(row => row.id === theirs[1]); return bill ? `FERNLIGHT SOFTWARE, invoice ${bill.number} by Stripe\n${bill.lines.data.map(line => line.description).join('\n')}\nTotal ${money(bill.total, bill.currency)}, ${bill.status === 'open' ? `to pay ${money(bill.amount_remaining, bill.currency)}  [button: Pay with card]  (portal EMAIL pay ${bill.id} CARD-LAST4)` : bill.status}` : 'This invoice does not exist.' }
  if (verb === 'open') { await who.page.goto(/^https?:/.test(rest[0]) ? rest[0] : `${origin}${rest[0]}`); return web.show(who) }
  if (verb === 'more') return web.show(who, Number(rest[0]))
  if (verb === 'read') return web.show(who)
  if (verb === 'find') { await web.show(who); const lines = who.text.split('\n'); return lines.flatMap((line, n) => line.toLowerCase().includes(rest.join(' ').toLowerCase()) ? lines.slice(Math.max(0, n - 1), n + 3) : []).slice(0, 60).join('\n') || 'Not on this page.' }
  const spot = web.at(who, rest[0])
  if (!await spot.count()) return `There is no [${rest[0]}] on this page. Use "read".`
  if (verb === 'press') { await Promise.all([who.page.waitForLoadState('load').catch(() => {}), spot.click()]); await who.page.waitForTimeout(400); return web.show(who) }
  if (verb === 'fill') { await spot.fill(rest.slice(1).join(' ').replaceAll('\\n', '\n')); return `[${rest[0]}] is now "${rest.slice(1).join(' ')}"` }
  if (verb === 'choose') { await spot.selectOption({ label: rest.slice(1).join(' ') }).catch(() => spot.selectOption(rest.slice(1).join(' '))); return `[${rest[0]}] is now "${rest.slice(1).join(' ')}"` }
  if (verb === 'tick' || verb === 'untick') { await spot.setChecked(verb === 'tick', { force: true }); return `[${rest[0]}] ${verb}ed` }
  if (verb === 'upload') { await spot.setInputFiles(rest.slice(1)); return `${rest.length - 1} file(s) chosen` }
  return null
}
const money = (cents, currency) => `${currency.toUpperCase()} ${(cents / 100).toFixed(2)}`, day = at => at ? dayOf(at * 1000) : '-'
const who = text => [...stripe.customers.values()].filter(row => row.id === text || row.name?.toLowerCase().includes(text.toLowerCase()) || row.email?.includes(text.toLowerCase()))
const subLine = sub => `${sub.id} | ${stripe.customers.get(sub.customer).name} | ${sub.quantity} × ${PRICES[sub.price].nickname} | ${sub.status}${sub.pause ? ' (collection paused)' : ''} | ${sub.status === 'canceled' ? `ended ${day(sub.endedAt)}` : sub.cancel ? `cancels ${day(sub.periodEnd)}` : `renews ${day(sub.periodEnd)}`}`
/** The parts of Stripe's Dashboard that the owner knows. One subscription at a time, as there. */
function dashboard([verb, ...rest]) {
  stripe.advance(simNow() / 1000); tally.owner.stripe++
  const text = rest.join(' ')
  if (verb === 'subscriptions') { const found = [...stripe.subs.values()].filter(sub => !text || text === 'all' || subLine(sub).toLowerCase().includes(text.toLowerCase())).sort((a, b) => a.periodEnd - b.periodEnd); return `${found.length} subscriptions\n${found.slice(0, 150).map(subLine).join('\n')}` }
  if (verb === 'customer') return who(text).slice(0, 5).map(row => `${row.id} ${row.name} <${row.email}>\nCredit balance: ${row.balance < 0 ? money(-row.balance, row.currency) : 'none'}\nCard: ${row.card ? `${row.card.brand} ${row.card.last4}` : 'none'}\nNotes: ${JSON.stringify(row.metadata)}\n${[...stripe.subs.values()].filter(sub => sub.customer === row.id).map(subLine).join('\n')}\nPayments:\n${stripe.charges.filter(one => one.customer === row.id).slice(-6).map(one => `  ${one.id} ${day(one.created)} ${money(one.amount, one.currency)} ${one.status}${one.amount_refunded ? `, refunded ${money(one.amount_refunded, one.currency)}` : ''}${one.disputed ? ', disputed' : ''}`).join('\n')}`).join('\n\n') || 'No such customer'
  if (verb === 'cancel' || verb === 'keep') { stripe.setCancel(rest[0], verb === 'cancel'); return subLine(stripe.subs.get(rest[0])) }
  if (verb === 'refund') { const made = stripe.refund(rest[0], rest[1] ? Math.round(Number(rest[1]) * 100) : null, 'dashboard'); return `Refunded ${money(made.amount, made.currency)}` }
  if (verb === 'clear-balance') { const [row] = who(text); row.balance = 0; diary('stripe-balance-cleared', { name: row.name }); return `${row.name} has no credit left in Stripe.` }
  if (verb === 'resume') { stripe.subs.get(rest[0]).pause = null; return subLine(stripe.subs.get(rest[0])) }
  if (verb === 'charge') { const [row] = who(rest[0]), took = stripe.charge(row, Math.round(Number(rest[1]) * 100), rest[2].toLowerCase(), { source: 'dashboard', description: rest.slice(3).join(' ') }); return `${took.id} ${money(took.amount, took.currency)} ${took.status}` }
  if (verb === 'portal') { if (rest[0] === 'cancel') stripe.portal.cancel = rest[1] === 'on'; if (rest[0] === 'card') stripe.portal.updateCard = rest[1] === 'on'; return `On your customer portal, customers can cancel: ${stripe.portal.cancel ? 'yes' : 'no'}; change their card: ${stripe.portal.updateCard ? 'yes' : 'no'}` }
  if (verb === 'invoices') return stripe.invoices.filter(row => row.status === 'open' || text && row.customer_name.toLowerCase().includes(text.toLowerCase())).slice(-40).map(row => `${row.id} ${row.number} ${row.customer_name} ${day(row.created)} ${money(row.total, row.currency)} ${row.status}, owed ${money(row.amount_remaining, row.currency)}, tried ${row.attempt_count} times${row.next_payment_attempt ? `, next ${day(row.next_payment_attempt)}` : ''}`).join('\n') || 'None'
  if (verb === 'key') {
    if (rest[0] === 'secret') { const value = `sk_live_${randomUUID().replaceAll('-', '')}`; stripe.keys.set(value, { name: 'nectar' }); return `Your new secret key (it can do everything in your account): ${value}` }
    const write = rest.includes('--write') ? rest[rest.indexOf('--write') + 1].split(',') : [], scopes = Object.fromEntries(['customers', 'products', 'prices', 'coupons', 'meters', 'subscriptions', 'invoices', 'credit_notes', 'charges', 'disputes'].map(name => [name, write.includes(name) ? 'write' : 'read'])), value = `rk_live_${randomUUID().replaceAll('-', '')}`
    stripe.keys.set(value, { name: 'restricted', scopes }); return `Your new restricted key (Read on Customers, Products, Prices, Coupons, Billing meters, Subscriptions, Invoices, Credit notes, Charges and refunds, Disputes${write.length ? `; Write on ${write.join(', ')}` : ''}): ${value}`
  }
  if (verb === 'webhook') { if (!URL.canParse(rest[0] ?? '')) return 'Type the address that Stripe should send events to. No endpoint was added.'; const secret = `whsec_${randomUUID().replaceAll('-', '')}`; stripe.hooks.push({ url: rest[0], secret, events: rest.slice(1) }); return `Endpoint added for ${rest[0]}. Signing secret: ${secret}` }
  return `Stripe Dashboard: subscriptions [words|all], customer NAME, invoices [NAME], cancel SUB_ID (at the end of its period), keep SUB_ID (take a planned cancellation back), resume SUB_ID (end a pause), refund CHARGE_ID [AMOUNT], charge CUSTOMER_ID AMOUNT CURRENCY WORDS (take a payment by hand), clear-balance NAME, portal [cancel on|off] [card on|off], key restricted [--write subscriptions,customers], key secret, webhook URL`
}
async function agentDoor([verb, ...rest]) {
  if (verb === 'tools') {
    const list = (await door.mcp('tools/list', {}, { token: await token() })).result?.tools ?? [], names = rest.filter(word => !word.startsWith('--') && rest[rest.indexOf(word) - 1] !== '--out')
    if (names.length) return out(rest, everything.filter(tool => names.includes(tool.name)).map(({ outputSchema: _, ...tool }) => ({ ...tool, granted: list.some(row => row.name === tool.name) })))
    return `Tools your grants open now:\n${list.map(tool => `${tool.name}`).join('\n') || '(none: Robin has granted nothing yet)'}\n\nTools there are, with the grant Robin has to give in Business (agent tools NAME shows one in full):\n${everything.map(tool => `${tool.name} [${scopeOf(tool)}] ${tool.description.split('. ')[0].slice(0, 170)}`).join('\n')}`
  }
  if (verb === 'call') {
    const tool = everything.find(row => row.name === rest[0]); let args
    try { args = rest[1]?.startsWith('@') ? JSON.parse(readFileSync(`${folder}/${rest[1].slice(1)}`, 'utf8')) : JSON.parse(rest[1] ?? '{}') } catch (error) { return `Your JSON could not be read: ${error.message}` }
    const { requestState, ...given } = args
    if (tool && !tool.annotations?.readOnlyHint && !given.idempotency_key) given.idempotency_key = randomUUID()
    const answer = await door.tool(rest[0], given, { token: await token(), track: false, ...(requestState ? { requestState } : {}) }), code = errorCode(answer)
    if (code) tally.agent.refusals++
    diary('tool', { name: rest[0], args: given, code, answer: trim(answer.result?.structuredContent ?? answer.body?.error ?? answer.result ?? '', 3000) })
    if (answer.result?.resultType === 'input_required') return trim({ waits_for: 'Robin decides this at /agents in Nectar. After that, call the same tool again with the same idempotency_key and this requestState.', idempotency_key: given.idempotency_key, requestState: answer.result.requestState, ...(answer.result.content ? { message: answer.result.content } : {}) })
    return out(rest, code ? { refused: code, ...(answer.result?.structuredContent ?? {}), ...(answer.body?.error ? { error: answer.body.error } : {}), content: answer.result?.content?.map(row => row.text).join('\n') } : answer.result?.structuredContent ?? answer.body)
  }
  if (verb === 'api') {
    const n = rest.indexOf('--key'), key = n >= 0 ? rest[n + 1] : null, words = rest.filter((_, i) => n < 0 || i !== n && i !== n + 1), flag = words.indexOf('--out')
    const body = words[1] && flag !== 1 ? words[1].startsWith('@') ? JSON.parse(readFileSync(`${folder}/${words[1].slice(1)}`, 'utf8')) : JSON.parse(words[1]) : undefined
    const response = await h.raw(`/api/nectar/${words[0]}`, { bearer: key, body }), type = response.headers.get('content-type') ?? ''
    if (response.status >= 400) tally.agent.refusals++
    const text = await response.text(); diary('api', { path: words[0], body, status: response.status, answer: text.slice(0, 1500) })
    return `HTTP ${response.status}\n${out(rest, /json/.test(type) ? JSON.stringify(JSON.parse(text), null, 1) : text)}`
  }
  if (verb === 'stripe') {
    const [key, method, path, ...form] = rest
    const response = await stripeFetch(new Request(`https://api.stripe.com${path}`, { method, headers: { authorization: `Bearer ${key}` }, ...(method === 'POST' ? { body: new URLSearchParams(form.filter(word => word.includes('=')).map(word => [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)])) } : {}) }))
    return `HTTP ${response.status}\n${out(rest, await response.json())}`
  }
  if (verb === 'mail') {
    if (rest[0] === 'read') return post.filter(row => rest.slice(1).map(Number).includes(row.n) && (row.to.includes(DESK) || row.from.includes(DESK))).map(shownMail).join('\n\n==========\n\n') || 'No such mail'
    if (rest[0] === 'send') { const row = deliver({ from: `Fernlight Software <${DESK}>`, to: rest[1], subject: rest[2], text: rest[3].replaceAll('\\n', '\n'), via: 'desk' }); return `Sent as #${row.n}` }
    return post.filter(row => row.to.includes(DESK) || row.from.includes(DESK)).slice(-40).map(row => `#${row.n} ${dayOf(Date.parse(row.at))} ${row.from.includes(DESK) ? `to ${row.to}` : `from ${row.from}`}: ${row.subject}`).join('\n') || 'Empty'
  }
  if (verb === 'bank') return statement(rest[0])
  if (verb === 'tell') { say('agent', rest.join(' ').replaceAll('\\n', '\n')); return 'Robin reads it at the next look.' }
  if (verb === 'said') return chat.slice(-12).map(row => `--- ${row.from} ${row.day}\n${row.text}`).join('\n')
  if (verb === 'signed-out') return trim(await (await h.raw(rest[0])).text())
  return 'agent: day | tools [NAME…] | call TOOL JSON|@file | api PATH [JSON|@file] --key KEY | stripe KEY METHOD /v1/PATH [field=value…] | mail [read N…|send TO SUBJECT TEXT] | bank [FROM-DATE] | tell "TEXT" | said | done [--again]   (add --out FILE to keep a long answer)'
}
async function ownerDoor([verb, ...rest]) {
  if (verb === 'stripe') { try { const answer = dashboard(rest); diary('dashboard', { did: rest }); return answer } catch (error) { return `Stripe: ${error.message}` } }
  if (verb === 'tell') { say('owner', rest.join(' ').replaceAll('\\n', '\n')); return 'Your agent reads it next.' }
  if (verb === 'said') return chat.slice(-12).map(row => `--- ${row.from} ${row.day}\n${row.text}`).join('\n')
  if (verb === 'mail') { if (rest[0] === 'read') return shownMail(post.find(row => row.n === Number(rest[1]))); if (rest[0] === 'send') { deliver({ from: `Robin Hale <${OWNER}>`, to: rest[1], subject: rest[2], text: rest[3].replaceAll('\\n', '\n'), via: 'owner' }); return 'Sent' } return post.filter(row => row.to.includes(OWNER) && !/sign.?in/i.test(row.subject)).slice(-25).map(row => `#${row.n} ${dayOf(Date.parse(row.at))} ${row.from}: ${row.subject}`).join('\n') || 'Nothing in your own mailbox' }
  if (verb === 'business') {
    if (rest[0] === 'grant' || rest[0] === 'take-back') { const known = new Set([...everything.map(scopeOf), ...door.resourceScopes]); for (const name of rest.slice(1)) { if (!known.has(name)) return `There is no grant "${name}"`; rest[0] === 'grant' ? grants.add(name) : grants.delete(name) } diary('grant', { did: rest }); return `Your agent has: ${[...grants].join(', ') || 'nothing'}` }
    return `BUSINESS. Mail to people outside your company: on.\nWhat your agent may do in Nectar (business grant NAME… / business take-back NAME…):\n${[...Map.groupBy(everything, scopeOf)].map(([scope, tools]) => `${grants.has(scope) ? '☑' : '☐'} ${scope}: ${tools.map(tool => `${tool.annotations?.title ?? tool.name}`).join(', ')}`).join('\n')}`
  }
  if (verb === 'secret') { if (!/^[A-Z_]{3,60}$/.test(rest[0]) || !rest[1]) return 'secret NAME VALUE'; await h.setBindings({ [rest[0]]: rest[1] }); diary('secret', { name: rest[0] }); return `${rest[0]} is saved in your Nectar.` }
  if (verb === 'phone') { const { totp } = await repo('tests/nectar/mfa.mjs'); return `Your authenticator app shows ${totp(rest[0].replace(/\s/g, ''), simNow())}` }
  if (['open', 'more', 'read', 'find', 'press', 'fill', 'choose', 'tick', 'untick', 'upload'].includes(verb)) {
    if (verb === 'press') { tally.owner.presses++; const page = await web.person('owner'), label = await web.at(page, rest[0]).evaluate(node => (node.innerText || node.value || '').replace(/\s+/g, ' ').trim()).catch(() => ''); diary('press', { path: new URL(page.page.url()).pathname, label }) }
    return browse('owner', h.origin, [verb, ...rest])
  }
  return 'owner: day | open /app | read | more N | find WORDS | press N | fill N TEXT | choose N OPTION | tick N | untick N | upload N FILE… | stripe … | business | secret NAME VALUE | phone KEY (your authenticator app: the code for a key a page showed you) | mail [read N|send TO SUBJECT TEXT] | tell "TEXT" | said | done'
}
async function peopleDoor([verb, email, ...rest]) {
  if (verb === 'mail') return post.filter(row => row.to.includes(email) || row.from.includes(email)).slice(-12).map(shownMail).join('\n\n==========\n\n') || 'Empty'
  if (verb === 'write') { deliver({ from: email, to: DESK, subject: rest[0], text: rest[1].replaceAll('\\n', '\n'), via: 'post' }); return 'Sent' }
  if (verb === 'browse') return browse(email, h.origin, rest)
  if (verb === 'transfer') { const row = [...stripe.customers.values()].find(row => row.email === email); return transfer(row?.name ?? rest[3] ?? email, Math.round(Number(rest[0]) * 100), rest[1], rest[2]) }
  if (verb === 'portal') {
    const row = [...stripe.customers.values()].find(row => row.email === email); if (!row) return 'Stripe does not know this address.'
    const subs = [...stripe.subs.values()].filter(sub => sub.customer === row.id)
    try {
      if (rest[0] === 'cancel') { if (!stripe.portal.cancel) return 'There is no cancel button on this page.'; const sub = subs.find(sub => sub.id === rest[1]) ?? subs.find(sub => sub.status !== 'canceled'); if (sub.cancel) return `There is no cancel button. The page already says: "Cancels ${day(sub.periodEnd)}".`; stripe.setCancel(sub.id, true); diary('portal', { email, did: rest }) }
      if (rest[0] === 'renew') { if (!stripe.portal.cancel) return 'There is no button for that.'; for (const sub of subs.filter(sub => sub.cancel && sub.status !== 'canceled')) stripe.setCancel(sub.id, false); diary('portal', { email, did: rest }) }
      if (rest[0] === 'pay') { const bill = stripe.payInvoice(rest[1], rest[2] ?? '4242'); diary('portal', { email, did: rest }); return `Paid ${money(bill.amount_paid, bill.currency)}. Thank you.` }
      if (rest[0] === 'card') { if (!stripe.portal.updateCard) return 'The card cannot be changed here.'; stripe.newCard(row.id, rest[1] ?? '4242'); diary('portal', { email, did: rest }) }
    } catch (error) { return error.message }
    return `FERNLIGHT SOFTWARE, billing by Stripe\n${subs.map(sub => `${sub.quantity} × ${PRICES[sub.price].nickname}: ${sub.status === 'canceled' ? `Cancelled ${day(sub.endedAt)}` : sub.cancel ? `Cancels ${day(sub.periodEnd)}${stripe.portal.cancel ? '  [button: Don’t cancel]  (portal EMAIL renew)' : ''}` : `Renews ${day(sub.periodEnd)}${stripe.portal.cancel ? '  [button: Cancel plan]  (portal EMAIL cancel)' : ''}`}`).join('\n')}\nCard: ${row.card ? `${row.card.brand} ${row.card.last4}` : 'none'}${stripe.portal.updateCard ? '  [button: Update]  (portal EMAIL card NEW-LAST4)' : ''}\nInvoices: ${stripe.invoices.filter(one => one.customer === row.id).slice(-4).map(one => `${one.number} ${day(one.created)} ${money(one.total, one.currency)} ${one.status}`).join('; ')}`
  }
  return 'people: day | mail EMAIL | write FROM SUBJECT TEXT | browse EMAIL open URL (then read, press N, fill N TEXT, tick N…) | portal EMAIL [cancel|renew|card LAST4] | transfer EMAIL AMOUNT CURRENCY REFERENCE | done'
}
const doors = { agent: agentDoor, owner: ownerDoor, people: peopleDoor }

stripe.extra.answer = moreOfStripe(stripe)
// Stripe tells every registered endpoint. A copy goes to Nectar with Stripe's own kind of signature.
let sentEvents = 0
async function hooks() { while (sentEvents < stripe.events.length) { const event = stripe.events[sentEvents++]; for (const hook of stripe.hooks) { if (hook.events.length && !hook.events.includes('all') && !hook.events.includes(event.type)) continue; const body = JSON.stringify(event), response = await h.raw(new URL(hook.url).pathname, { method: 'POST', headers: { 'stripe-signature': stripe.signature(body, hook.secret, Math.floor(simNow() / 1000)), 'content-type': 'application/json' }, form: body }); diary('webhook', { type: event.type, status: response.status, answer: (await response.text()).slice(0, 200) }) } } }

let line = Promise.resolve()
const server = createServer(async (request, response) => {
  const chunks = []; for await (const chunk of request) chunks.push(chunk)
  const body = Buffer.concat(chunks), url = new URL(request.url, 'http://rig')
  const reply = (text, status = 200, type = 'text/plain; charset=utf-8') => { response.writeHead(status, { 'content-type': type }); response.end(text) }
  try {
    if (url.pathname.startsWith('/stripe/')) { const answer = await stripeFetch(new Request(`https://api.stripe.com${url.pathname.slice(7)}${url.search}`, { method: request.method, headers: Object.fromEntries(Object.entries(request.headers).filter(([name]) => !['host', 'connection', 'content-length', 'transfer-encoding'].includes(name))), ...(request.method === 'POST' ? { body } : {}) })); response.writeHead(answer.status, { 'content-type': 'application/json' }); return response.end(await answer.text()) }
    if (url.pathname === '/clock') return reply(String(offset))
    if (url.pathname === '/director') { const result = await new Function('rig', `return (async () => { ${body} })()`)(rig); return reply(trim(result ?? 'done', 60000)) }
    const actor = url.pathname.slice(1), args = JSON.parse(body)
    if (!doors[actor]) return reply('No such door', 404)
    tally[actor].calls++
    if (args[0] === 'day') return reply(await until(actor) ? card(actor) : 'Not your turn yet. Call "day" again.')
    if (args[0] === 'done') { if (PLAIN) return reply('ok'); if (!myTurn(actor)) return reply('It is not your turn. Call "day".'); await finished(actor, args.includes('--again')); return reply('Good. Call "day" now: it waits until it is your turn again.') }
    if (!PLAIN && !myTurn(actor) && !moving) return reply('It is not your turn. Call "day": it waits until it is.')
    // One thing at a time, so that the diary reads in order.
    const work = line.then(async () => { while (moving) await new Promise(resolve => setTimeout(resolve, 200)); const text = await doors[actor](args); await hooks(); return text })
    line = work.catch(() => {})
    reply(await work)
  } catch (error) { diary('door-error', { path: url.pathname, body: body.toString().slice(0, 400), error: error.message }); reply(`That did not work: ${error.message.slice(0, 600)}`) }
})
const rig = { h, trial, stripe, door, grants, post, chat, bank, relay, tally, turns, web, everything, clockTo, runDays, tick, sydney, simNow, dayOf, local, card, finished, save, transfer, payBill, hooks, deliver, say, statement, get day() { return DAYS[at] }, get owner() { return owner }, get stage() { return stage }, get round() { return round }, end() { over = true; wake() }, async stop() { save(); await web.close(); await Promise.all([h.close(), trial.close()]); setTimeout(() => process.exit(0), 200) } }
server.requestTimeout = 0; server.headersTimeout = 0; server.keepAliveTimeout = 0
server.listen(PORT, '127.0.0.1')
// The folder the company's agent works in reaches the rehearsal copy as `rer dev` would leave it.

// The built Worker has no `rer dev` layer, so its one-click owner sign-in is answered here; all else goes to the rehearsal copy.
const front = createServer(async (request, response) => {
  const chunks = []; for await (const chunk of request) chunks.push(chunk)
  if (request.url.startsWith('/auth/dev/enter')) {
    if (request.headers['x-rer-dev-key'] !== DEV_KEY) { response.writeHead(404); return response.end() }
    response.writeHead(303, { location: '/app', 'set-cookie': await trial.signIn(OWNER) }); return response.end()
  }
  const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !['host', 'connection', 'content-length', 'transfer-encoding'].includes(name))); if (headers.origin) headers.origin = trial.origin
  const answer = await fetch(`${trial.origin}${request.url}`, { method: request.method, redirect: 'manual', headers, ...(request.method === 'POST' ? { body: Buffer.concat(chunks) } : {}) })
  response.writeHead(answer.status, Object.fromEntries([...answer.headers].filter(([name]) => !['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(name)))); response.end(Buffer.from(await answer.arrayBuffer()))
})
await new Promise(resolve => front.listen(PORT + 1, '127.0.0.1', resolve))
if (existsSync(`${folder}/nectar`)) { mkdirSync(`${folder}/nectar/.rer/local`, { recursive: true }); writeFileSync(`${folder}/nectar/.dev.vars`, `AUTH_ORIGIN=http://127.0.0.1:${PORT + 1}\n`); writeFileSync(`${folder}/nectar/.rer/local/dev-key.env`, `RER_DEV_KEY=${DEV_KEY}\n`) }
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => rig.stop())
console.log(`READY ${run} rig http://127.0.0.1:${PORT} nectar ${h.origin} rehearsal ${trial.origin} ${local()}`)
