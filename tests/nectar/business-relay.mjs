// The Business mail relay at the network edge, with its rules about people: someone who opted out gets only `auth` and
// `transactional` mail, someone who did not ask gets none, and past a limit it answers 429 with Retry-After.
import assert from 'node:assert/strict'

const KINDS = ['auth', 'transactional']

export function businessRelay(mails) {
  const optedOut = new Set(), didNotAsk = new Set(), limited = new Map(), calls = []
  const refuse = (status, error, headers) => Response.json({ error }, { status, headers })
  const answer = ({ to, kind }) => {
    if (didNotAsk.has(to)) return refuse(403, 'business_mail_recipient_did_not_ask')
    if (optedOut.has(to) && !kind) return refuse(403, 'business_mail_recipient_opted_out')
    if (!limited.has(to)) return null
    const seconds = limited.get(to)
    limited.delete(to)
    return refuse(429, 'business_mail_recipient_limit', { 'retry-after': String(seconds) })
  }
  // The two questions outside mail: who said stop to any tool, and the stops a tool heard itself. A relay with neither
  // answers no address, as an old one would. `down` is one that does not answer at all.
  const list = { on: false, down: false, told: [], asked: [], times: new Map() }
  const outside = (path, body) => {
    if (list.down) return refuse(503, 'unavailable')
    if (path === 'opt-outs') {
      list.told.push(body.opt_outs)
      for (const { email, at } of body.opt_outs) {
        optedOut.add(email)
        if (!(list.times.get(email) <= at)) list.times.set(email, at)
      }
      return Response.json({ invalid: [] })
    }
    list.asked.push(body.emails)
    const stopped = body.emails.filter(email => optedOut.has(email))
    return Response.json({ outside: true, opted_out: stopped, opt_outs: stopped.flatMap(email => list.times.has(email) ? [{ email, at: list.times.get(email) }] : []), sends: [] })
  }
  return { optedOut, didNotAsk, limited, calls, list,
    async fetch(request) {
      const question = /\/api\/managed-mail\/outside\/(opt-outs|status)$/.exec(new URL(request.url).pathname)
      if (list.on && question) return outside(question[1], await request.json())
      if (!request.url.endsWith('/send')) return new Response(null, { status: 201 })
      const body = await request.json()
      assert.deepEqual(Object.keys(body).filter(key => !['to', 'subject', 'text', 'html', 'kind'].includes(key)), [], 'The relay takes no other field')
      assert.ok(!('kind' in body) || KINDS.includes(body.kind))
      const refused = answer(body)
      calls.push({ to: body.to, subject: body.subject, kind: body.kind ?? null, status: refused?.status ?? 202 })
      if (refused) return refused
      mails.push({ ...body, to: [body.to] })
      return Response.json({ messageId: `<business-relay-${mails.length}@mail.relay.example>` }, { status: 202 })
    } }
}

/** From now on mail goes through the company's relay, and these people told another of its tools to stop. */
export async function saidStopElsewhere(h, ...emails) {
  await h.setBindings(relayBindings)
  h.relay.list.on = true
  for (const email of emails) h.relay.optedOut.add(email)
}
export const relayBindings = { MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: 'https://relay.example.test/api/managed-mail/send', MAIL_API_KEY: 'synthetic-relay-key' }
