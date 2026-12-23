// The installation this checkout runs with `rer dev`, signed in as its owner.
// Only a loopback address is accepted: a rehearsal never writes to a deployed one.
import { readFile } from 'node:fs/promises'

const setting = (text, name) => text.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1].trim().replace(/^(["'])(.*)\1$/, '$2')

export class NectarRefusal extends Error {
  constructor(door, status, body) {
    super(`Nectar answered ${status} for ${door}: ${body?.error ?? 'no reason given'}${body?.detail ? ` ${JSON.stringify(body.detail).slice(0, 600)}` : ''}${body?.next ? `. ${typeof body.next === 'string' ? body.next : JSON.stringify(body.next)}` : ''}`)
  }
}

export async function localNectar(checkout = '.') {
  const read = path => readFile(`${checkout}/${path}`, 'utf8').catch(() => { throw new Error('Run `rer dev` in this checkout first, then run this from the same folder') })
  const [settings, saved] = await Promise.all([read('.dev.vars'), read('.rer/local/dev-key.env')])
  const origin = setting(settings, 'AUTH_ORIGIN'), key = setting(saved, 'RER_DEV_KEY')
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(origin ?? '')) throw new Error('This checkout is not set up for a local address')
  if (!key) throw new Error('This checkout has no local sign-in. Start it with `rer dev`')
  const entry = await fetch(`${origin}/auth/dev/enter?as=owner&returnTo=/app`, { redirect: 'manual', headers: { 'x-rer-dev-key': key } })
    .catch(() => { throw new Error(`Nothing answers at ${origin}. Start it with \`rer dev\``) })
  const cookie = entry.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
  if (entry.status !== 303 || !cookie) throw new Error('Local sign-in was refused. Stop the installation and start it again with `rer dev`')
  return { origin, call: door(origin, cookie) }
}

/** `call('business')` reads a view; `call('import.preview', {...})` sends an action. */
export const door = (origin, cookie) => async (path, body) => {
  const response = await fetch(`${origin}/api/nectar/${path}`, { redirect: 'manual', headers: { cookie, ...(body ? { origin, 'content-type': 'application/json' } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
  const text = await response.text()
  let answer
  try { answer = JSON.parse(text) } catch { /* A refusal without JSON is reported by its status. */ }
  if (!response.ok || answer === undefined) throw new NectarRefusal(path, response.status, answer)
  return answer
}
