// A second office of the same clients, already set up by its owner, for a new agent with the corrected guide. Stays up until stopped.
// second.mjs WORLD_PORT CONTROL_PORT STATE_DIR FOLDER APP_DIR
import { rmSync, writeFileSync } from 'node:fs'
import { world, setup } from './lib.mjs'
const [port, control, dir, folder, app] = process.argv.slice(2)
rmSync(dir, { recursive: true, force: true })
const { w, api, origin } = await world({ port, control, dir, start: '2027-01-26', app })
await setup(api)
const f = await api('mfa.totp.start', {})
await api('mfa.totp.confirm', { factor: f.factor, code: (await w('code', { secret: f.secret })).code })
const auto = await api('invoice.automation.prepare', { enabled: true, hour: 6 })
await api('invoice.automation.decide', { request: auto.request, decision: 'approved', confirm_single: true })
await api('access.give', { email: 'agent@kowhaibooks.example.com', name: 'Office agent', role: 'finance' })
await w('ask', { scopes: ['read.invoice_preview', 'read.customers', 'read.subscriptions', 'read.invoices', 'read.payments', 'prepare.bills', 'read.planned_bills', 'books:entries'], why: 'the move' })
await w('decide', { id: 1, yes: true })
writeFileSync(`${folder}/address.txt`, `${origin}\n`)
console.log('second office ready', origin)
