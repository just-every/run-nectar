import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { file } from './harness.mjs'

export const businessTimezone = 'America/New_York'
const fixture = async name => file(name, await readFile(new URL('../fixtures/chargebee/dashboard/' + name, import.meta.url)))
const base = { source: 'chargebee', site: 'cedar' }
const apply = async (h, owner, capture) => {
  const preview = await h.api('import.preview', owner, capture)
  const job = await h.api('import.apply', owner, { ...capture, fingerprint: preview.fingerprint })
  assert.equal(job.state, 'completed')
  return { preview, job }
}
const billing = customer => {
  const lists = { customers: [{ customer }], item_prices: [], subscriptions: [], invoices: [] }
  return {
    source: 'chargebee',
    manifest: file('manifest.json', JSON.stringify({ source: 'chargebee', site: 'cedar', files:
      Object.fromEntries(Object.entries(lists).map(([name, rows]) => [name, { count: rows.length, has_more: false }])) })),
    ...Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, file(name + '.json', JSON.stringify({ list }))])),
  }
}

export async function dashboardFilesFlow(h, owner) {
  const startMail = h.mails.length
  const capture = { ...base, customers: await fixture('customers.csv'), catalog: await fixture('catalog.zip'), subscriptions: await fixture('subscriptions.zip') }
  const csv = { ...capture, subscriptions: await fixture('import_subscription_for_items.csv') }
  const statuses = await Promise.all([capture, csv].map(body => h.raw('/api/nectar/import.preview', { cookie: owner, body }).then(r => r.status)))
  assert.deepEqual(statuses, [200, 200], 'both dashboard ZIP and extracted CSV preview')
  const form = new FormData()
  form.set('site', base.site)
  form.set('source', base.source)
  for (const key of ['customers', 'catalog', 'subscriptions']) {
    form.set(key, new Blob([Buffer.from(capture[key].base64, 'base64')]), capture[key].filename)
  }
  form.set('staff', new Blob([]), '')
  assert.equal((await h.raw('/api/nectar/import.preview', { cookie:owner, form })).status, 200)
  form.set('subscriptions', new Blob([]), 'subscriptions.zip')
  assert.equal((await h.raw('/api/nectar/import.preview', { cookie:owner, form })).status, 400)
  assert.equal((await h.api('customers', owner)).length, 0)
  const { preview, job } = await apply(h, owner, capture)
  assert.deepEqual(preview.receipt.map(r => [r.input, r.carried, r.notCarried]).sort(), [[1,1,0],[1,1,0],[1,1,0],[2,1,1]])
  assert.match(preview.rejected[0].reason, /status/)
  assert.match(preview.rejected[0].location, /import_subscription_for_items.csv.*3/)
  const [sub] = (await h.database.prepare('SELECT * FROM nc_subscriptions').all()).results
  assert.deepEqual([sub.external_id, sub.billing_mode, sub.anchor_day, sub.start_date], ['chargebee:cedar:sub-001','shadow',5,'2026-04-05'])
  const line = await h.database.prepare('SELECT i.quantity, p.unit_amount FROM nc_items i JOIN nc_prices p ON p.id=i.price_id').first()
  assert.equal(line.quantity, 2)
  assert.equal(line.unit_amount, '12.34')
  assert.equal((await apply(h, owner, capture)).job.job, job.job)
  const originalJob = (await h.api('imports', owner)).find(entry => entry.id === job.job)
  const original = originalJob.originalFiles.find(entry => entry.name.endsWith('/import_subscription_for_items.csv'))
  const download = await h.raw('/app/import/' + job.job + '/originals/' + original.id, { cookie: owner })
  assert.equal(download.status, 200)
  assert.equal(Buffer.from(await download.arrayBuffer()).toString('base64'), csv.subscriptions.base64)
  const invoice = { id:'INV-007', customer_id:'001', subscription_id:'sub-001', status:'paid', currency_code:'USD',
    date:1793854800, total:2468, tax:0, amount_paid:2468, amount_due:0, line_items:[{ id:'line-1', entity_type:'plan_item_price',
      entity_id:'plan-usd', quantity:2, unit_amount:1234, amount:2468, date_from:1793854800, date_to:1796446799 }] }
  const manifest = site => file('manifest.json', JSON.stringify({ source:'chargebee', site, files:{ invoices:{ count:1, has_more:false } } }))
  const hybrid = { ...csv, manifest:manifest('cedar'), invoices:file('invoices.json', JSON.stringify({ list:[{ invoice }] })) }
  await h.api('import.preview', owner, { ...hybrid, manifest:manifest('wrong-site') }, 422)
  await h.api('import.preview', owner, { ...hybrid, invoices:file('invoices.json', '{"list":[]}') }, 400)
  const combined = await apply(h, owner, hybrid)
  assert.deepEqual(combined.preview.receipt.find(r => r.file === 'invoices.json'), { file:'invoices.json', input:1, carried:1, notCarried:0 })
  assert.equal((await h.database.prepare("SELECT total_cents FROM nc_incumbent_invoices WHERE number='INV-007'").first()).total_cents, 2468)
  assert.equal((await apply(h, owner, hybrid)).job.job, combined.job.job)
  await h.api('import.preview', owner, { ...csv, dashboard:file('extra.csv','ID,Card Number\na,sample') }, 422)
  await apply(h, owner, csv)
  assert.equal((await h.api('customers', owner)).length, 1)
  assert.equal(h.mails.length, startMail)
  assert.equal((await h.database.prepare('SELECT count(*) AS n FROM nc_invoices').first()).n, 0)
}

export async function customerIdentityFlow(h, owner) {
  const legacy = { source: 'chargebee', chargebee_customers: file('old.csv', 'customer[id]\nold') }
  await apply(h, owner, legacy)
  const mixed = await apply(h, owner, billing({ id: 'old' }))
  assert.equal((await h.api('customers', owner)).length, 1, 'unscoped customer cannot silently become two accounts')
  assert.match(mixed.preview.rejected[0].reason, /site/i)
  const scoped = { ...base, chargebee_customers: await fixture('customers.csv') }
  await apply(h, owner, scoped)
  const row = { id: '001', company: 'Acme, Inc.', email: 'billing@example.test', created_at: 1780000000 }
  const same = await apply(h, owner, billing(row))
  assert.equal(same.preview.receipt[0].carried, 1)
  assert.equal((await h.api('customers', owner)).length, 2)
  await apply(h, owner, { ...scoped, site: 'independent' })
  assert.equal((await h.api('customers', owner)).length, 3)
  const reverse = await h.api('import.preview', owner, { source:'chargebee', chargebee_customers: scoped.chargebee_customers })
  assert.equal(reverse.receipt[0].notCarried, 1)
  assert.match(reverse.rejected[0].reason, /site/)
  const reverseJson = billing({ id:'002', company:'Second', extra:'original-only' })
  await apply(h, owner, reverseJson)
  const reverseCsv = { ...base, customers:file('second.csv', 'customer[id],customer[company]\n002,Second') }
  assert.equal((await apply(h, owner, reverseCsv)).preview.receipt[0].carried, 1)
  assert.equal((await h.api('customers', owner)).length, 4)
  const changed = { ...reverseCsv, customers:file('second.csv', 'customer[id],customer[company]\n002,Other') }
  await h.api('import.preview', owner, changed, 409)
}

export async function staffMoveFlow(h, owner) {
  const capture = { ...base, customers: await fixture('customers.csv'), staff: await fixture('team.csv') }
  await h.api('access.give', owner, { email: 'fin@example.test', name: 'Finance', role: 'finance' })
  const finance = await h.signIn('fin@example.test', { requested: true })
  const mail = h.mails.length
  const preview = await h.api('import.preview', owner, capture)
  await h.api('import.preview', finance, capture, 403)
  await h.api('import.apply', finance, { ...capture, fingerprint: preview.fingerprint }, 403)
  assert.ok(!(await h.api('members', owner)).some(row => row.email === 'lee@example.test'))
  const { job } = await apply(h, owner, capture)
  assert.deepEqual(preview.receipt.find(r => r.file === 'team.csv'), { file:'team.csv', input:3, carried:1, notCarried:2 })
  const member = (await h.api('members', owner)).find(row => row.email === 'lee@example.test')
  assert.deepEqual([member.name, member.role, member.status], ['Lee','accountant','active'])
  assert.equal((await apply(h, owner, capture)).job.job, job.job)
  assert.equal(h.mails.length, mail)
  await h.api('import.job', finance, { job: job.job, action: 'resume' }, 403)
  assert.equal((await h.api('import.job', owner, { job: job.job, action:'undo' })).state, 'undone')
  assert.ok(!(await h.api('members', owner)).some(row => row.email === 'lee@example.test'))
  const reapplied = await apply(h, owner, capture)
  assert.equal(h.mails.length, mail)
  const lee = await h.signIn('lee@example.test')
  await h.api('customers', lee)
  await h.api('members', lee, undefined, 403)
  await h.api('import.job', owner, { job: reapplied.job.job, action:'undo' }, 409)
  await h.api('access.end', owner, { member:member.id })
  await h.api('import.preview', owner, capture, 409)
  assert.equal((await h.api('members', owner)).find(row => row.id === member.id).status, 'ended')
}


export async function dashboardRehearsalFlow(h, owner) {
  const customers = await readFile(new URL('../fixtures/chargebee/cedar-customers.csv', import.meta.url))
  const template = await readFile(new URL('../fixtures/chargebee/dashboard/import_subscription_for_items.csv', import.meta.url), 'utf8')
  const [header, active] = template.split(/\r?\n/)
  const rows = Array.from({ length: 240 }, (_, index) => {
    const n = String(index + 1).padStart(4, '0')
    return active.replace('sub-001,001,', `sub-${n},cedar-cus-${n},`)
  })
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  await zip.add('import_subscription_for_items.csv', new TextReader([header, ...rows].join('\r\n')))
  const upload = { ...base, customers: file('customers.csv', customers), catalog: await fixture('catalog.zip'),
    subscriptions: file('subscriptions.zip', await zip.close()), staff: await fixture('team.csv') }
  const snapshot = () => h.database.prepare(`SELECT
    (SELECT count(*) FROM nc_customers) AS customers, (SELECT count(*) FROM nc_subscriptions WHERE billing_mode='shadow') AS subscriptions,
    (SELECT count(*) FROM nc_members WHERE id GLOB 'cb-staff-*' AND status='active') AS staff,
    (SELECT count(*) FROM nc_invoices) AS invoices, (SELECT count(*) FROM nc_audit) AS audit`).first()
  const api = (action, body) => h.api(action, owner, body)
  const mail = h.mails.length
  const start = performance.now()
  const preview = await api('import.preview', upload)
  const counts = ['input', 'carried', 'notCarried'].map(key => preview.receipt.reduce((sum, row) => sum + row[key], 0))
  assert.deepEqual(counts, [485, 483, 2])
  assert.deepEqual(preview.rejected.map(row => row.location.split(' #')[0]), ['dashboard/cedar/staff/team.csv', 'dashboard/cedar/staff/team.csv'])
  const reviewed = performance.now()
  const payload = { ...upload, fingerprint: preview.fingerprint }
  let job = await api('import.apply', payload)
  const id = job.job
  let resumes = 0
  while (job.state === 'applying' && resumes < 20) {
    job = await api('import.job', { job: id, action: 'resume' })
    resumes++
  }
  assert.equal(job.state, 'completed')
  const applied = performance.now()
  const state = await snapshot()
  assert.deepEqual([state.customers, state.subscriptions, state.staff, state.invoices], [240, 240, 1, 0])
  assert.deepEqual((await api('import.preview', upload)).receipt, preview.receipt)
  assert.equal((await api('import.apply', payload)).job, id)
  assert.deepEqual(await snapshot(), state)
  assert.equal(h.mails.length, mail)
  console.log('CHARGEBEE DASHBOARD REHEARSAL', JSON.stringify({ counts, resumes,
    previewMs: Math.round(reviewed - start), applyMs: Math.round(applied - reviewed), replayMs: Math.round(performance.now() - applied) }))
}
