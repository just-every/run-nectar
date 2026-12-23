// Helpers for scripted cases in a world of their own (not for the played company).
import { spawn } from 'node:child_process'
export async function world({ port, control, dir, start = '2027-01-28', app = '/root/play-app' }) {
  const child = spawn('node', ['/root/world/server.mjs', dir], { env: { ...process.env, WORLD_PORT: String(port), CONTROL_PORT: String(control), START: start, APP_DIR: app }, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''; child.stdout.on('data', d => { log += d }); child.stderr.on('data', d => { log += d })
  for (let i = 0; i < 200 && !log.includes('world ready'); i++) await new Promise(r => setTimeout(r, 200))
  if (!log.includes('world ready')) throw Error(log)
  const w = (door, body = {}) => fetch(`http://127.0.0.1:${control}/${door}`, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json())
  const { origin } = await w('origin'), RUTH = 'ruth@kowhaibooks.example.com'
  let cookie = ''
  const signIn = async () => {
    await fetch(`${origin}/auth/magic-link`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email: RUTH, returnTo: '/app' }) })
    const inbox = (await w('mail', { boxes: [RUTH], all: true })).filter(m => /sign-in/i.test(m.subject)), mail = await w('read', { boxes: [RUTH], id: inbox.at(-1).id })
    const token = new URL(mail.text.match(/https?:\/\/\S*token=[^\s)]+/)[0]).searchParams.get('token')
    const signed = await fetch(`${origin}/auth/confirm`, { method: 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token }) })
    cookie = signed.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  }
  await signIn()
  const raw = (path, body) => fetch(origin + path, { method: body ? 'POST' : 'GET', redirect: 'manual', headers: { origin, cookie, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const api = async (path, body, soft) => { const r = await raw(`/api/nectar/${path}`, body), t = await r.text(); let j; try { j = JSON.parse(t) } catch { j = t } if (!r.ok) { if (soft) return { status: r.status, ...j }; throw Error(`${path} ${r.status} ${t.slice(0, 500)}`) } return j }
  await fetch(`${origin}/setup`, { method: 'POST', redirect: 'manual', headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes' })
  return { w, api, raw, origin, signIn, cookie: () => cookie, log: () => log, stop: async () => { await w('stop'); await new Promise(r => child.once('exit', r)) } }
}
export async function setup(api, over = {}) {
  await api('business.configure', { legal_name: 'Kōwhai Ledger Office Ltd', address: '18 Trafalgar St, Nelson', address_country: 'NZ', timezone: 'Pacific/Auckland', currency: 'NZD', invoice_prefix: 'KLO', payment_terms_days: 14, invoice_remit_to: '12-3167-0045120-00', billing_email: 'office@kowhaibooks.example.com', ...over })
  const tax = await api('tax.declare', { tax_country: 'NZ', tax_mode: 'gst', tax_rate: '15', tax_registration: '123-456-789', tax_note: 'proof' })
  await api('policy.decide', { request: tax.request, decision: 'approved', confirm_single: true })
  await api('tax.review', { revision: (await api('business')).revision })
}
