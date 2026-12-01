// RPT-004. Drive the built Worker through its public doors and daily handler.
// The loopback S3 emulator independently checks SigV4 and enforces create-only PUT.
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { runIsolated } from './isolated.mjs'

const digest = data => createHash('sha256').update(data).digest('hex')
const mac = (key, data) => createHmac('sha256', key).update(data).digest()
const accessKeyId = randomBytes(12).toString('hex')
const secretAccessKey = randomBytes(32).toString('hex')
const region = 'us-east-1'
const objects = new Map(), requests = []
let loseResponse = true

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
  const tick = async (iso, cron = '0 14 * * *') => {
    const result = await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(iso)}&cron=${encodeURIComponent(cron)}`)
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

  const customer = (await api('customer.create', {
    external_id: 'EXPORT-TEST', name: 'Sensitive customer label', billing_email: 'private-contact@example.test',
  })).id
  const makeInvoice = async (date, issue = true) => {
    const { charge } = await api('charge.add', { customer, amount: '120.00', description: 'Sensitive invoice line', effective_date: date })
    const { id } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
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
  await makeInvoice('2026-09-30')
  const writtenOff = await makeInvoice('2026-05-01')
  const draft = await makeInvoice('2026-09-30', false)
  const payment = (amount, reference) => api('payment.record', {
    customer, amount, reference, received_on: '2026-10-04', method: 'bank_transfer', evidence: 'Sensitive bank evidence',
  })

  await api('credit.issue', { invoice: overdue, amount: '12.00', reason: 'Sensitive credit reason' })
  const paid = await payment('20.00', 'TEST-ALLOCATED')
  await api('payment.allocate', { payment: paid.payment, invoice: overdue, amount: '20.00' })
  const off = await api('writeoff.issue', { invoice: writtenOff, amount: '120.00', reason: 'Sensitive write-off reason' })
  const recovery = await payment('24.00', 'TEST-RECOVERY')
  await api('writeoff.recover', { write_off: off.writeOff, payment: recovery.payment, amount: '24.00' })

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
  assert.equal(payload.credits[0].applied_cents, 1200)
  assert.deepEqual(payload.allocations.map(row => row.amount_cents).sort(), [2000, 2400])
  assert.equal(payload.write_offs[0].amount_cents, 12000)
  assert.equal(payload.write_off_recoveries[0].amount_cents, 2400)
  assert.ok(!/Sensitive|private-contact|TEST-ALLOCATED/.test(stored.body.toString()))

  const aged = age(payload)
  assert.deepEqual(aged[overdue], { balance: 8800, band: '90+' })
  assert.equal(aged[writtenOff], undefined)
  const total = rows => rows.reduce((sum, row) => sum + row.balance, 0)
  assert.equal(total(Object.values(aged)), 56_800)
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
  console.log('RPT-004 scheduled S3 export, retries, visible outcomes and independent native AR aging passed')
}

bucket.listen(0, '127.0.0.1')
await once(bucket, 'listening')
const bucketOrigin = `http://127.0.0.1:${bucket.address().port}`
try {
  const harnessOptions = () => ({
    bucketOrigin, localTime: '2026-10-05T06:00:00Z',
    settings: { NECTAR_RECEIVABLES_S3: JSON.stringify({ endpoint: bucketOrigin, bucket: 'test-ar', prefix: 'finance', region, accessKeyId, secretAccessKey }) },
  })
  await runIsolated('receivables-export', 'receivablesExportFlow', async () => ({ harnessOptions, receivablesExportFlow }))
} finally {
  await new Promise((resolve, reject) => bucket.close(error => error ? reject(error) : resolve()))
}
