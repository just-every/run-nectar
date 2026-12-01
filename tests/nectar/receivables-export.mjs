// RPT-004. Drive the built Worker through its public doors and daily handler.
// The loopback S3 emulator independently checks SigV4 and enforces create-only PUT.
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runIsolated } from './isolated.mjs'

const digest = data => createHash('sha256').update(data).digest('hex')
const mac = (key, data) => createHmac('sha256', key).update(data).digest()
const accessKeyId = randomBytes(12).toString('hex')
const secretAccessKey = randomBytes(32).toString('hex')
const region = 'us-east-1'
const objects = new Map(), requests = []
let loseResponse = true
let holdUpload

const bucket = createServer(async (req, res) => {
  const chunks = []
  for await (const part of req) chunks.push(part)
  const body = Buffer.concat(chunks)
  const auth = req.headers.authorization?.match(/^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([a-f0-9]{64})$/)
  const contentHash = req.headers['x-amz-content-sha256']
  if (!auth || auth[1] !== accessKeyId || auth[3] !== region ||
    (req.method === 'PUT' && contentHash !== digest(body))) {
    res.writeHead(403).end()
    return
  }
  const [, , date, , signedHeaders, signature] = auth
  const time = req.headers['x-amz-date'], scope = `${date}/${region}/s3/aws4_request`
  const names = signedHeaders.split(';')
  const canonicalHeaders = names.map(name => `${name}:${req.headers[name]?.trim().replace(/\s+/g, ' ')}\n`).join('')
  const canonical = [req.method, req.url, '', canonicalHeaders, signedHeaders, contentHash].join('\n')
  const signingKey = [date, region, 's3', 'aws4_request'].reduce(mac, `AWS4${secretAccessKey}`)
  const expected = mac(signingKey, ['AWS4-HMAC-SHA256', time, scope, digest(canonical)].join('\n'))
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
    res.writeHead(403).end()
    return
  }
  requests.push(req.method)
  const existing = objects.get(req.url)
  if (req.method === 'HEAD') {
    res.writeHead(existing ? 200 : 404, existing?.metadata).end()
  } else if (req.method === 'PUT' && req.headers['if-none-match'] === '*' && names.includes('if-none-match')) {
    if (existing) {
      res.writeHead(412).end()
      return
    }
    objects.set(req.url, { body, metadata: {
      'x-amz-meta-nectar-run': req.headers['x-amz-meta-nectar-run'],
      'x-amz-meta-nectar-as-of': req.headers['x-amz-meta-nectar-as-of'],
    } })
    if (holdUpload) {
      holdUpload.entered()
      await holdUpload.release
    }
    res.writeHead(loseResponse ? 503 : 200).end()
    loseResponse = false
  } else res.writeHead(400).end()
})

function age(snapshot) {
  const amounts = (table, id, field = 'amount_cents') =>
    table.filter(row => row.invoice_id === id).reduce((total, row) => total + row[field], 0)
  const open = {}
  for (const invoice of snapshot.invoices) {
    const id = invoice.id
    const balance = invoice.total_cents
      - amounts(snapshot.credits, id, 'applied_cents')
      - amounts(snapshot.allocations, id)
      - amounts(snapshot.write_offs, id)
      + amounts(snapshot.write_off_recoveries, id)
      - amounts(snapshot.carried_credit_applications, id)
      - amounts(snapshot.goodwill_credit_applications, id)
      + amounts(snapshot.allocation_reversals, id)
    if (balance <= 0) continue
    const days = (Date.parse(snapshot.as_of) - Date.parse(invoice.due_date)) / 86_400_000
    const band = [[0, 'current'], [30, '1-30'], [60, '31-60'], [90, '61-90']].find(([end]) => days <= end)?.[1] ?? '90+'
    open[id] = { balance, band }
  }
  return open
}

async function receivablesExportFlow(h, owner) {
  const api = (name, body) => h.api(name, owner, body)
  const settingsPath = '/app/receivables-export'
  const save = 'receivables.export.schedule'
  const view = who => h.api('receivables-export', who ?? owner)
  const scheduled = (iso, cron = '0 14 * * *') =>
    h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(iso)}&cron=${encodeURIComponent(cron)}`)
  const tick = async (iso, cron) => {
    const result = await scheduled(iso, cron)
    assert.equal(result.status, 200)
    await result.text()
  }
  assert.deepEqual(await view(), { configured: true, schedule: { enabled: false, day: 1 }, runs: [] })
  const people = {}
  for (const role of ['finance', 'accountant']) {
    const email = `${role}@receivables.example.test`
    await api('access.give', { email, name: role, role })
    people[role] = await h.signIn(email, { requested: true })
  }
  const agent = { bearer: (await api('credential.issue', { name: 'Receivables test agent', scopes: ['prepare'] })).key }
  const enabled = { enabled: true, day: 5 }
  for (const who of [people.accountant, agent, undefined]) {
    const status = who ? 403 : 401
    await h.api('receivables-export', who, undefined, status)
    await h.api(save, who, enabled, status)
  }
  await h.page(settingsPath, people.accountant, 403)
  await h.api(save, people.finance, { ...enabled, bucket: 'unapproved' }, 400)
  await h.api(save, people.finance, { ...enabled, day: 29 }, 400)
  const changed = await h.submit(save, people.finance, { enabled: 'yes', day: '5' }, settingsPath)
  assert.equal(changed.searchParams.get('notice'), 'Saved.')
  assert.deepEqual((await view()).schedule, enabled)
  assert.match(await h.page('/app/reports/ar', people.finance), /href="\/app\/receivables-export"/)
  assert.match(await h.page('/app/more', people.finance), /href="\/app\/receivables-export"/)
  assert.doesNotMatch(await h.page('/app/more', people.accountant), /href="\/app\/receivables-export"/)

  const customer = (await api('customer.create', {
    external_id: 'EXPORT-TEST', name: 'Sensitive customer label', billing_email: 'private-contact@example.test',
  })).id
  const subsidiary = (await api('customer.create', {
    external_id: 'EXPORT-SUB', name: 'Sensitive subsidiary customer', billing_email: 'private-subsidiary@example.test',
  })).id
  const revision = async () => (await api('business')).revision
  const entity = (await api('entity.create', {
    revision: await revision(), legal_name: 'Sensitive subsidiary issuer', address: '1 Sensitive Street',
    ein: '12-3456789', invoice_prefix: 'SUB', invoice_number_width: 4, payment_terms_days: 30,
    processor_account_ref: 'synthetic-processor', ledger_company_ref: 'synthetic-ledger', tax_registration: 'synthetic-tax',
  })).id
  await api('customer.entity', { revision: await revision(), customer: subsidiary, entity, confirm: true })
  const makeInvoice = async (date, { issue = true, billedCustomer = customer } = {}) => {
    const { charge } = await api('charge.add', { customer: billedCustomer, amount: '120.00', description: 'Sensitive invoice line', effective_date: date })
    const { id } = await api('invoice.manual', { customer: billedCustomer, charges: [charge], service_date: date })
    if (issue) {
      await api('invoice.approve', { invoice: id, acknowledge: true })
      await api('invoice.finalise', { invoice: id, issue_date: date })
    }
    return id
  }
  const overdue = await makeInvoice('2026-06-01')
  await makeInvoice('2026-07-01')
  await makeInvoice('2026-08-01')
  await makeInvoice('2026-09-01')
  const subsidiaryInvoice = await makeInvoice('2026-09-30', { billedCustomer: subsidiary })
  const writtenOff = await makeInvoice('2026-05-01')
  const draft = await makeInvoice('2026-09-30', { issue: false })
  const payment = (amount, reference) => api('payment.record', {
    customer, amount, reference, received_on: '2026-10-04', method: 'bank_transfer', evidence: 'Sensitive bank evidence',
  })

  await api('credit.issue', { invoice: overdue, amount: '12.00', reason: 'Sensitive credit reason' })
  const paid = await payment('20.00', 'TEST-ALLOCATED')
  await api('payment.allocate', { payment: paid.payment, invoice: overdue, amount: '20.00' })
  const off = await api('writeoff.issue', { invoice: writtenOff, amount: '120.00', reason: 'Sensitive write-off reason' })
  const recovery = await payment('24.00', 'TEST-RECOVERY')
  await api('writeoff.recover', { write_off: off.writeOff, payment: recovery.payment, amount: '24.00' })
  await api('balance.goodwill', { customer: subsidiary, amount: '5.00', reason: 'Sensitive goodwill reason' })
  await api('balance.apply', { invoice: subsidiaryInvoice })

  await tick('2026-10-05T06:00:00Z') // Still October 4 in Los Angeles.
  await tick('2026-10-05T14:00:00Z', '* * * * *')
  assert.deepEqual(requests, [])
  const due = '2026-10-05T14:00:00Z'
  await h.advanceClock(due)
  await tick(due)
  const storedPath = '/test-ar/finance/nectar-receivables/v1/2026-09.json'
  const stored = objects.get(storedPath)
  assert.ok(stored, `Expected the bucket to retain one object. Export outcome: ${JSON.stringify((await view()).runs[0])}`)
  assert.equal(objects.size, 1)
  const payload = JSON.parse(stored.body)
  assert.deepEqual([payload.schema_version, payload.period, payload.as_of, payload.timezone],
    [1, '2026-09', '2026-10-05', 'America/Los_Angeles'])
  assert.equal(payload.captured_at, Date.parse(due))
  assert.equal(payload.invoices.length, 6)
  assert.ok(!payload.invoices.some(row => row.id === draft))
  assert.deepEqual(payload.invoices.find(row => row.id === subsidiaryInvoice), {
    id: subsidiaryInvoice, number: 'SUB-0001', customer_id: subsidiary, billing_entity_id: entity,
    issue_date: '2026-09-30', due_date: '2026-10-30', currency: 'USD', total_cents: 12000, tax_cents: 0,
  })
  assert.ok(payload.invoices.filter(row => row.id !== subsidiaryInvoice).every(row => row.billing_entity_id === null))
  assert.equal(payload.credits[0].applied_cents, 1200)
  assert.deepEqual(payload.allocations.map(row => row.amount_cents).sort(), [2000, 2400])
  assert.equal(payload.write_offs[0].amount_cents, 12000)
  assert.equal(payload.write_off_recoveries[0].amount_cents, 2400)
  assert.equal(payload.goodwill_credit_applications[0].amount_cents, 500)
  assert.ok(!/Sensitive|private-contact|TEST-ALLOCATED|synthetic-processor|synthetic-ledger/.test(stored.body.toString()))
  await h.assertStorageExcludes([accessKeyId, secretAccessKey])

  const aged = age(payload)
  assert.deepEqual(aged[overdue], { balance: 8800, band: '90+' })
  assert.equal(aged[writtenOff], undefined)
  const total = rows => rows.reduce((sum, row) => sum + row.balance, 0)
  assert.equal(total(Object.values(aged)), 56_300)
  const report = await api('reports/ar')
  assert.equal(report.period, payload.as_of)
  assert.equal(report.totalCents, total(Object.values(aged)))
  for (const band of ['current', '1-30', '31-60', '61-90', '90+']) {
    const report = await api(`reports/ar?bucket=${encodeURIComponent(band)}`)
    const entries = Object.entries(aged).filter(([, item]) => item.band === band)
    assert.deepEqual(report.entries.map(row => [row.invoiceId, row.amountCents]).sort(),
      entries.map(([id, row]) => [id, row.balance]).sort())
    assert.equal(report.totalCents, total(entries.map(([, row]) => row)))
  }
  assert.equal((await view()).runs[0].error_code, 'bucket_http_503')
  assert.match(await h.page(settingsPath, people.finance), /Failed · Bucket upload returned HTTP 503/)

  // The bucket kept the first upload. Change the ledger and retry on another
  // date, then prove the first bytes and aging date are still authoritative.
  await api('credit.issue', { invoice: overdue, amount: '10.00', reason: 'Later adjustment' })
  const retry = '2026-10-06T14:00:00Z'
  await h.advanceClock(retry)
  await Promise.all([tick(retry), tick(retry)])
  await tick(retry)
  assert.deepEqual(requests, ['PUT', 'PUT', 'HEAD'])
  assert.equal(objects.size, 1)
  assert.equal(objects.get(storedPath), stored)
  const history = (await view(people.finance)).runs
  assert.equal(history.length, 1)
  assert.deepEqual([history[0].status, history[0].attempts, history[0].as_of, history[0].object_key],
    ['published', 2, payload.as_of, 'finance/nectar-receivables/v1/2026-09.json'])
  assert.match(await h.page(settingsPath, people.finance), /2026-09[\s\S]*2026-10-05[\s\S]*Published/)
  const audit = await api('audit')
  const scheduleEvent = audit.find(row => row.action === save)
  assert.equal(scheduleEvent.actor, 'finance@receivables.example.test')
  const publishEvents = audit.filter(row => row.action === 'receivables.export.publish').reverse()
  assert.deepEqual(publishEvents.map(row => [row.actor, row.subject, JSON.parse(row.detail).attempt]),
    [1, 2].map(attempt => ['system:receivables-export', payload.run_id, attempt]))
  const policy = JSON.parse(publishEvents[0].detail)
  assert.deepEqual(JSON.parse(publishEvents[1].detail), { ...policy, attempt: 2 })
  assert.deepEqual(JSON.parse(scheduleEvent.detail), { ...enabled, revision: policy.scheduleRevision })
  assert.equal(policy.period, payload.period)
  assert.match(policy.scheduleRevision, /^[0-9a-f-]{36}$/)

  // A foreign object with the right key is never classified as our snapshot.
  const foreign = { body: Buffer.from('{}'), metadata: {} }
  objects.set('/test-ar/finance/nectar-receivables/v1/2026-10.json', foreign)
  await tick('2026-11-05T14:00:00Z')
  assert.equal((await view()).runs[0].error_code, 'bucket_object_conflict')
  assert.equal(objects.get('/test-ar/finance/nectar-receivables/v1/2026-10.json'), foreign)
  await api(save, { enabled: false, day: 5 })
  await tick('2026-12-05T14:00:00Z')
  assert.equal((await view()).runs.length, 2)
  await api(save, enabled)
  const next = '2026-12-05T14:00:00Z'
  await h.advanceClock(next)
  await tick(next)
  await tick(next)
  const nextRun = (await view()).runs[0]
  assert.deepEqual([nextRun.period, nextRun.status, nextRun.attempts, nextRun.as_of],
    ['2026-11', 'published', 1, '2026-12-05'])
  assert.ok(objects.has('/test-ar/finance/nectar-receivables/v1/2026-11.json'))

  // Refused audit storage must stop the upload before it leaves Nectar.
  const interrupted = '2027-01-28T14:00:00Z'
  await h.advanceClock(interrupted)
  const interruptedKey = '/test-ar/finance/nectar-receivables/v1/2026-12.json'
  await h.rejectAudit('receivables.export.publish')
  try {
    await tick(interrupted)
    assert.equal((await view()).runs[0].status, 'failed')
    assert.ok(!objects.has(interruptedKey))
  } finally { await h.rejectAudit() }

  // Stop workerd after the emulator accepts a PUT but before it replies.
  const entered = new Promise(resolve => { holdUpload = { entered: resolve } })
  let release
  holdUpload.release = new Promise(resolve => { release = resolve })
  const pending = scheduled(interrupted).then(response => response.status, () => 0)
  try {
    await Promise.race([entered, pending.then(() => assert.fail('Scheduled tick ended before its PUT'))])
    assert.equal((await view()).runs[0].status, 'running')
    await h.restart('2027-02-01T14:00:00Z')
  } finally {
    release()
    holdUpload = undefined
  }
  await pending
  await api(save, { enabled: false, day: 5 })
  await tick('2027-02-01T14:00:00Z')
  const expired = (await view()).runs[0]
  assert.deepEqual([expired.period, expired.status, expired.attempts, expired.error_code],
    ['2026-12', 'failed', 2, 'export_interrupted'])
  assert.match(await h.page(settingsPath, people.finance), /Interrupted · Publication unconfirmed/)
  assert.ok(objects.has(interruptedKey))
  console.log('RPT-004 scheduled S3 export, retries, visible outcomes and independent native AR aging passed')
}

async function separateInstallationFlow(h, owner) {
  const api = (name, body, status) => h.api(name, owner, body, status)
  const view = () => api('receivables-export')
  const tick = async date => {
    const response = await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(date)}&cron=${encodeURIComponent('0 14 * * *')}`)
    assert.equal(response.status, 200)
    await response.text()
  }
  const schedule = { enabled: true, day: 5 }
  assert.deepEqual(await view(), { configured: false, schedule: { enabled: false, day: 1 }, runs: [] })
  assert.equal((await api('receivables.export.schedule', schedule, 409)).error, 'receivables_bucket_not_configured')

  const retainedKey = '/test-ar/finance/nectar-receivables/v1/2026-09.json'
  const original = objects.get(retainedKey)
  assert.ok(original)
  const date = '2026-10-05T14:00:00Z'
  h.vars.NECTAR_RECEIVABLES_S3 = bucketSettings('finance')
  await h.restart(date)
  await api('receivables.export.schedule', schedule)
  await tick(date)
  const history = (await view()).runs
  assert.deepEqual(history.map(row => [row.status, row.error_code, row.as_of]), [['failed', 'bucket_object_conflict', null]])
  assert.equal(objects.get(retainedKey), original)
  assert.deepEqual((await api('invoices')).data, [])

  const next = '2026-11-05T14:00:00Z'
  h.vars.NECTAR_RECEIVABLES_S3 = bucketSettings('finance-separate')
  await h.restart(next)
  const customer = (await api('customer.create', {
    external_id: 'EXPORT-AUD', name: 'Separate customer', billing_email: 'separate@example.test', currency: 'AUD',
  })).id
  const dateInOctober = '2026-10-01'
  const { charge } = await api('charge.add', { customer, amount: '55.00', description: 'Monthly support', effective_date: dateInOctober })
  const invoice = (await api('invoice.manual', { customer, charges: [charge], service_date: dateInOctober })).id
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: dateInOctober })
  assert.equal((await api('reports/ar', undefined, 409)).error, 'usd_report_requires_currency_report')
  assert.match(await h.page('/app/more', owner), /href="\/app\/receivables-export"/)
  await tick(next)
  const separate = objects.get('/test-ar/finance-separate/nectar-receivables/v1/2026-10.json')
  assert.ok(separate)
  const snapshot = JSON.parse(separate.body)
  assert.deepEqual(snapshot.invoices.map(row => [row.id, row.currency, row.total_cents]), [[invoice, 'AUD', 5500]])
  assert.deepEqual(age(snapshot), { [invoice]: { band: '1-30', balance: 5500 } })
  console.log('RPT-004 separate installation refuses another installation’s object and exports only its own AUD ledger')
}

bucket.listen(0, '127.0.0.1')
await once(bucket, 'listening')
const bucketOrigin = `http://127.0.0.1:${bucket.address().port}`
const bucketSettings = prefix =>
  JSON.stringify({ endpoint: bucketOrigin, bucket: 'test-ar', prefix, region, accessKeyId, secretAccessKey })
const persistence = await mkdtemp(join(tmpdir(), 'nectar-receivables-'))
try {
  const harnessOptions = () => ({
    bucketOrigin, persistence: join(persistence, 'original'), localTime: '2026-10-05T06:00:00Z',
    settings: { NECTAR_RECEIVABLES_S3: bucketSettings('finance') },
  })
  await runIsolated('receivables-export', 'receivablesExportFlow', async () => ({ harnessOptions, receivablesExportFlow }))
  await runIsolated('receivables-export', 'separateInstallationFlow', async () => ({
    harnessOptions: () => ({ bucketOrigin, persistence: join(persistence, 'separate'), localTime: '2026-10-05T14:00:00Z' }),
    separateInstallationFlow,
  }))
} finally {
  await new Promise((resolve, reject) => bucket.close(error => error ? reject(error) : resolve()))
  await rm(persistence, { recursive: true, force: true })
}
