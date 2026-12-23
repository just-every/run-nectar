// The command lines of the play. STAGE names the control port, ROLE who types.
import { readFileSync } from 'node:fs'
const [role, verb, ...rest] = process.argv.slice(2), base = `http://127.0.0.1:${process.env.STAGE ?? 9100}`
// The stage hand restarts the stage now and then; whoever types waits for it.
const post = async (name, body = {}) => { for (let tries = 0; ; tries++) try { return await (await fetch(`${base}/${name}`, { method: 'POST', body: JSON.stringify(body) })).text() } catch (error) { if (tries > 90) throw error; await new Promise(resolve => setTimeout(resolve, 1000)) } }
const parse = text => text === undefined ? {} : JSON.parse(text.startsWith('@') ? readFileSync(text.slice(1), 'utf8') : text)
const words = parts => parts[0]?.startsWith('@') ? readFileSync(parts[0].slice(1), 'utf8') : parts.join(' ')
const options = parts => { const found = {}, left = []; for (let n = 0; n < parts.length; n++) if (/^--(key|state|as)$/.test(parts[n])) found[parts[n].slice(2)] = parts[++n]; else left.push(parts[n]); return [found, left] }
const [flags, args] = options(rest)
const person = flags.as ?? 'owner'

const company = {
  now: ['', 'the time at the company', () => post('now')],
  say: [role === 'agent' ? 'TEXT or @FILE' : 'TEXT or @FILE', role === 'agent' ? 'write to the owner' : 'write to your agent', () => post('say', { from: role, to: role === 'agent' ? 'owner' : 'agent', text: words(args) })],
  wait: ['', 'wait up to nine minutes for an answer', () => post('listen', { who: role, seconds: 530 })],
}
const roles = {
  agent: { ...company,
    tools: ['[NAME]', "Nectar's agent door: list its tools, or one with its arguments", async () => { const all = JSON.parse(await post('tools')); return args[0] ? JSON.stringify(all.find(tool => tool.name === args[0]) ?? 'No such tool', null, 1) : all.map(tool => `${tool.name}: ${tool.description}`).join('\n\n') }],
    call: ['TOOL [JSON or @FILE] [--key K --state S]', 'call one of them', () => post('door', { tool: args[0], args: parse(args[1]), key: flags.key, state: flags.state })],
    resource: ['[URI]', 'list or read resources of the door', () => post('resources', { uri: args[0] })],
    api: ['PATH [JSON or @FILE] --key KEY', "Nectar's JSON API with a key the owner made for you", () => post('api', { path: args[0], body: args[1] ? parse(args[1]) : undefined, key: flags.key })],
    inbox: ['', "the company's own mailbox: what customers wrote", () => post('listen', { who: 'company', seconds: 0 })],
    write: ['EMAIL TEXT or @FILE', "write to a customer from the company's own mailbox (the owner reads along)", () => post('say', { from: 'Kestrel Lane', to: args[0], text: words(args.slice(1)) })],
  },
  owner: { ...company,
    look: ['PATH', 'open a page of Nectar, for example /app', () => post('look', { who: person, path: args[0] })],
    press: ['PATH FORM [name=value ...]', 'fill in and send form number FORM of a page; a file is name=/path/of/file', () => post('press', { who: person, path: args[0], form: Number(args[1]), fields: args.slice(2) })],
    asks: ['', 'what your agent asks you to allow', () => post('asks', { who: person })],
    answer: ['ID yes|always|no', 'answer one of them', () => post('answer', { who: person, id: args[0], yes: args[1] })],
    mail: ['', 'your own mail', () => post('mail', { to: flags.as ? args[0] : 'owner@example.test' })],
    maeve: ['FILE [as-me]', 'give Maeve in finance a list to type into Nectar with her own sign-in (maeve@kestrel-lane.example.com, once you gave her access). One JSON object a line: {"path": "/app/...", "form": "the end of the address the form posts to, as in customer.update, or its number", "fields": {"name": "value"}}. With as-me she types it at your desk, signed in as you, while you watch', async () => {
      const who = args[1] === 'as-me' ? 'owner' : 'maeve', said = []
      if (who === 'maeve' && (await post('raw_cookie', { who })) !== 'yes') said.push(await post('invited', { who, email: 'maeve@kestrel-lane.example.com' }))
      for (const [index, line] of readFileSync(args[0], 'utf8').trim().split('\n').entries()) {
        const { path, form, fields } = JSON.parse(line), page = await post('press', { who, path, form, fresh: true, fields: Object.entries(fields ?? {}).flatMap(([name, value]) => [value].flat().map(one => `${name}=${one}`)) })
        said.push(`${index + 1}. ${decodeURIComponent(page.split('\n')[0]).slice(0, 400)}`)
      }
      return said.join('\n')
    }],
    code: ['SECRET', 'your phone: the six-figure code for a secret Nectar showed you', () => post('code', { secret: args[0] })],
  },
  people: {
    now: ['', 'the date', () => post('now')],
    mail: ['EMAIL', 'the mailbox of that person', () => post('mail', { to: args[0] })],
    letters: ['EMAIL', 'what Kestrel Lane wrote back to that person', () => post('listen', { who: args[0], seconds: 0 })],
    open: ['URL', 'open a link from a mail', () => post('look', { who: `visitor-${flags.as ?? 'x'}`, path: args[0] })],
    press: ['URL FORM [name=value ...]', 'send a form of that page', () => post('press', { who: `visitor-${flags.as ?? 'x'}`, path: args[0], form: Number(args[1]), fields: args.slice(2) })],
    write: ['EMAIL TEXT', 'write to Kestrel Lane as that person', () => post('say', { from: args[0], to: 'company', text: args.slice(1).join(' ') })],
  },
  hand: { to: ['', '', () => post('to', { at: args[0] })], run: ['', '', () => post('run', { on: args[0] === 'on' })], now: company.now, sql: ['', '', () => post('sql', { query: words(args) })], signin: ['', '', () => post('signin', { who: args[0], email: args[1] })], invited: ['', '', () => post('invited', { who: args[0], email: args[1] })], raw: ['', '', () => post(args[0], parse(args[1]))] },
}
const doing = roles[role]?.[verb]
console.log(doing ? await doing[2]() : Object.entries(roles[role]).map(([name, [shape, about]]) => `${name} ${shape}\n    ${about}`).join('\n'))
