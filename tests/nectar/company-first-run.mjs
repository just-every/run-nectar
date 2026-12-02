import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { chromium } from '@playwright/test'
import { readArchive } from '@runeditrun/rer/modules/portability'
import { command, devKey, serving, signIn } from './cli.mjs'
import { coreMigrations } from './harness.mjs'

assert.equal(process.env.NECTAR_TEST_CHECKOUT, '1', 'Company setup needs a disposable checkout')
process.env.CI = 'true'
const root = process.cwd()
const socket = createServer()
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
const { port } = socket.address()
await new Promise(resolve => socket.close(resolve))
const origin = `http://127.0.0.1:${port}`
const answers = 'exports/company-answers.json'
const company = {
  name: 'Alder Cloud', email: 'billing@aldercloud.example', address: '100 Spruce Avenue',
  locale: 'es-US', currency: 'CAD', timeZone: 'America/Toronto',
  offers: [{ name: 'Managed Backup', description: 'Encrypted backups', price: 95 }, { name: 'Recovery Support' }],
}
await mkdir('exports', { recursive: true })
async function setup(details, options) {
  await writeFile(answers, JSON.stringify({ OWNER_EMAIL: 'owner@example.test', company: details }), { mode: 0o600 })
  return command(root, ['setup', '--answers', answers, '--non-interactive', '--port', String(port)], options)
}

async function openOwner(run) {
  const server = await serving(root, 'dev', port)
  try {
    const operator = await signIn(origin, await devKey(root))
    async function api(path, body) {
      const request = body === undefined ? { headers: { cookie: operator } } : {
        method: 'POST', headers: { cookie: operator, origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
      }
      const response = await raw(`/api/nectar/${path}`, request)
      assert.equal(response.status, 200, `operator API ${path}`)
      return response.json()
    }
    assert.equal((await raw('/setup', { method: 'POST', headers: { cookie: operator, origin }, body: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
    return await run(api, operator)
  } finally { await server.stop() }
}

const raw = (path, options = {}) => fetch(origin + path, { ...options, redirect: 'manual' })
const customerForm = email => ({ method: 'POST', headers: { origin }, body: new URLSearchParams({ email }) })

async function localSignInMail(email) {
  const directory = '.wrangler/state/v3/d1/miniflare-D1DatabaseObject'
  const files = (await readdir(directory)).filter(name => name.endsWith('.sqlite') && name !== 'metadata.sqlite')
  assert.equal(files.length, 1, 'the disposable install has one local D1 database')
  const store = new DatabaseSync(join(directory, files[0]), { readOnly: true })
  try {
    const mail = store.prepare(`SELECT message FROM rer_mail_development_outbox
      WHERE json_extract(message, '$.to[0]') = ? AND json_extract(message, '$.deliveryId') GLOB 'portal-sign-in-*'`).all(email)
    assert.equal(mail.length, 1, 'one ordinary sign-in message reaches the local sink')
    return JSON.parse(mail[0].message)
  } finally { store.close() }
}

if (process.argv.includes('--built')) {
  await setup(company)
  await test('concurrent first requests on two isolates both succeed and seed one catalog', async () => {
    const require = createRequire(import.meta.url)
    const { Miniflare, convertV4MiniflareOptions } = createRequire(require.resolve('wrangler'))('miniflare')
    const build = join(root, 'dist/server')
    const paths = (await readdir(build, { recursive: true })).filter(path => path.endsWith('.js'))
    // Both isolates read the empty shop before either starts its write batch.
    const wrapper = `import app from './index.js'
      let waited = false
      export default { fetch(request, env, ctx) {
        const native = env.DB
        const DB = {
          batch: native.batch.bind(native),
          prepare(sql) {
            const query = native.prepare(sql)
            if (waited || !/^SELECT.*nc_business/s.test(sql)) return query
            waited = true
            const afterRead = async row => {
              const value = await row
              await env.BARRIER.fetch('https://first-run.test/')
              return value
            }
            return {
              first: () => afterRead(query.first()),
              bind: (...args) => ({ first: () => afterRead(query.bind(...args).first()) }),
            }
          },
        }
        return app.fetch(request, { ...env, DB }, ctx)
      } }`
    const { promise, resolve } = Promise.withResolvers()
    let arrivals = 0
    const barrier = async () => {
      if (++arrivals === 2) resolve()
      await promise
      return new Response(null, { status: 204 })
    }
    const mf = new Miniflare(convertV4MiniflareOptions({ workers: ['one', 'two'].map(name => ({
      name, modulesRoot: build, compatibilityDate: '2026-09-08', compatibilityFlags: ['nodejs_compat'],
      modules: [{ type: 'ESModule', path: join(build, 'first-run-test.mjs'), contents: wrapper },
        ...paths.map(path => ({ type: 'ESModule', path: join(build, path) }))],
      d1Databases: { DB: 'company-concurrency' },
      bindings: { AUTH_ORIGIN: 'https://billing.example.test' }, serviceBindings: { BARRIER: barrier },
    })) }))
    let deadline
    try {
      const db = await mf.getD1Database('DB', 'one')
      for (const { statements } of await coreMigrations()) await db.batch(statements.map(sql => db.prepare(sql)))
      const first = await mf.getWorker('one'), second = await mf.getWorker('two')
      deadline = setTimeout(resolve, 15_000)
      const responses = await Promise.all([first, second].map(worker => worker.fetch('https://billing.example.test/health')))
      assert.equal(arrivals, 2)
      assert.deepEqual(responses.map(response => response.status), [200, 200])
      assert.equal(await db.prepare('SELECT count(*) AS total FROM nc_products').first('total'), company.offers.length)
      assert.equal(await db.prepare('SELECT count(*) AS total FROM nc_audit').first('total'), company.offers.length + 2)
    } finally {
      clearTimeout(deadline)
      await mf.dispose()
    }
  })
  await test('the production deployment bindings let customers request their sign-in links', async () => {
    const entry = new URL('./cli/hosted-output.mjs', import.meta.resolve('@runeditrun/rer/package.json'))
    const { serveHosted } = await import(entry)
    const hosted = await serveHosted(root, { bindings: { MAIL_FROM: 'billing@example.test' },
      outboundService: () => new Response(null, { status: 599 }) })
    try {
      const response = await hosted.fetch('portal/sign-in', {
        method: 'POST', headers: { origin: hosted.origin, 'content-type': 'application/x-www-form-urlencoded' },
        body: 'email=unknown%40example.test',
      })
      assert.equal(response.status, 202, 'the hosted runtime has the signing and mail bindings needed by the form')
    } finally { await hosted.close() }
  })
} else if (process.argv.includes('--invalid')) {
  await test('unsupported company currency fails before application build or startup', async () => {
    const output = await setup({ ...company, currency: 'JPY' }, { refuse: true })
    assert.ok(output.includes('company.currency') && output.includes('CAD'), 'setup names the input and supported currencies')
    assert.ok(!output.includes('Building your application'), 'setup rejects the value before starting application work')
  })
  await test('a company mailbox longer than the billing settings allow fails before startup', async () => {
    const email = `${'a'.repeat(50)}@${'b'.repeat(50)}.${'c'.repeat(50)}.${'d'.repeat(50)}.example`
    const output = await setup({ ...company, email }, { refuse: true })
    assert.ok(output.includes('company.email') && output.includes('200'), 'setup identifies the billing mailbox limit')
    assert.ok(!output.includes('Building your application'))
  })
} else if (process.argv.includes('--existing')) {
  test('company setup preserves a workspace with real customers and no billing profile', async () => {
    await setup(undefined)
    const email = 'accounting@existing.example.test'
    const customer = await openOwner(api => api('customer.create', { external_id: 'existing', name: 'Existing customer', billing_email: email }))
    await setup(company)
    await openOwner(async api => {
      assert.equal((await raw('/portal/sign-in', customerForm(email))).status, 403, 'existing customer records must stay behind the prior policy')
      assert.equal(await api('business'), null)
      assert.deepEqual((await api('customers')).map(row => [row.id, row.billing_email, row.currency]), [[customer.id, email, 'USD']])
      assert.deepEqual((await api('catalog')).products, [])
    })
  })
} else {
  await setup(company)
  let server = await serving(root, 'dev', port)
  const operator = await signIn(origin, await devKey(root))
  async function api(path, body) {
    const request = body === undefined ? { headers: { cookie: operator } } : {
      method: 'POST', headers: { cookie: operator, origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }
    const response = await raw(`/api/nectar/${path}`, request)
    assert.equal(response.status, 200, `operator API ${path}`)
    return response.json()
  }
  try {
    assert.equal((await raw('/setup', { method: 'POST', headers: { cookie: operator, origin }, body: new URLSearchParams({ confirm: 'yes' }) })).status, 303)
    const business = await api('business')
    assert.deepEqual(
      [business.legal_name, business.address, business.billing_email, business.currency, business.timezone, business.invoice_prefix, business.payment_terms_days, business.taxReady],
      [company.name, company.address, company.email, 'CAD', 'America/Toronto', 'INV', 30, false],
    )
    const catalog = await api('catalog')
    assert.deepEqual(catalog.products.map(p => [p.name, p.description]), [['Managed Backup', 'Encrypted backups'], ['Recovery Support', '']])
    assert.deepEqual(catalog.prices, [], 'company offer amounts do not create billable price versions')
    assert.equal((await raw('/api/nectar/customers')).status, 401)
    assert.equal((await raw('/portal/data')).status, 401)
    const staff = await raw('/', { headers: { cookie: operator } })
    assert.equal(staff.headers.get('location'), '/app')
    const workspace = await raw('/app', { headers: { cookie: operator } })
    assert.equal(workspace.status, 200)
    assert.ok((await workspace.text()).includes(`<h1>${company.name}</h1>`), 'owner confirmation opens the prefilled workspace')
    const home = await raw('/')
    assert.equal(home.status, 200)
    assert.equal(home.headers.get('cache-control'), 'no-store')
    const html = await home.text()
    assert.ok(html.includes(`href="mailto:${company.email}"`) && html.includes('action="/portal/sign-in"'))
    assert.equal(await (await raw('/', { method: 'HEAD' })).text(), '')

    await test('customer form and its submission use the configured supported locale', async () => {
      assert.ok(html.includes('<html lang="es-US"'), 'billing home identifies the Spanish configured locale')
      const accepted = await raw('/portal/sign-in', customerForm('unknown@example.test'))
      assert.equal(accepted.status, 202)
      assert.ok((await accepted.text()).includes('<html lang="es-US"'), 'submission preserves the form language')
    })

    await test('home form uses the customer sign-in flow and refuses foreign submissions', async () => {
      const email = 'billing@pine-desk.example'
      await api('customer.create', { external_id: 'pine-desk', name: 'Pine Desk', billing_email: email, language: 'es-US' })
      await api('customer.create', { external_id: 'oak-desk', name: 'Oak Desk', billing_email: 'billing@oak-desk.example' })
      const browser = await chromium.launch({ headless: true })
      try {
        const page = await browser.newPage()
        await page.goto(origin)
        await page.locator('form[action="/portal/sign-in"] input[name=email]').fill(email)
        const result = page.waitForResponse(response => new URL(response.url()).pathname === '/portal/sign-in')
        await page.locator('form[action="/portal/sign-in"] button').click()
        assert.equal((await result).status(), 202)
        const mail = await localSignInMail(email)
        const link = new URL(mail.text.split('\n').at(-1))
        assert.equal(link.origin, origin)
        assert.equal(link.pathname, '/portal/sign-in/confirm')
        const preview = await page.goto(link.href).catch(() => assert.fail('the local sign-in link did not load'))
        assert.equal(preview.status(), 200)
        await page.locator('form[action="/portal/sign-in/confirm"] button').click()
        assert.equal(new URL(page.url()).pathname, '/portal')
        const overview = await page.locator('main').innerText()
        assert.ok(overview.includes('Pine Desk') && !overview.includes('Oak Desk'), 'only the linked customer opens')
      } finally { await browser.close() }
      const foreign = customerForm('unknown@example.test')
      foreign.headers.origin = 'https://other.example.test'
      assert.equal((await raw('/portal/sign-in', foreign)).status, 403)
    })

    const privateEmail = 'private-ledger@aldercloud.example'
    await api('business.configure', {
      legal_name: 'Alder Cloud Incorporated', revision: business.revision, billing_email: privateEmail,
      timezone: business.timezone, currency: business.currency, invoice_prefix: 'ALD', payment_terms_days: 45,
    })
    await test('an invoice billing address entered by the owner stays private on the public homepage', async () => {
      const response = await raw('/')
      assert.equal(response.status, 200)
      const body = await response.text()
      assert.ok(!body.includes(privateEmail), 'the homepage exposes only explicitly published mailboxes')
      assert.ok(!body.includes(company.email), 'the superseded mailbox is removed from the homepage')
    })

    const saved = { business: await api('business'), products: catalog.products, audit: await api('audit') }
    await server.stop()
    server = null
    await test('oversized offer descriptions are rejected before setup rewrites billing records', async () => {
      const output = await setup({ ...company, offers: [{ name: 'Long offer', description: 'x'.repeat(501) }] }, { refuse: true })
      assert.ok(output.includes('company.offers[0].description') && output.includes('500'), 'setup identifies the offer and its limit')
    })
    await setup({ ...company, name: 'Superseding Name', offers: [{ name: 'Replacement' }] })
    server = await serving(root, 'dev', port)
    assert.deepEqual(await api('business'), saved.business)
    assert.deepEqual((await api('catalog')).products, saved.products)
    assert.deepEqual(await api('audit'), saved.audit)
    await server.stop()
    server = null

    async function archive(path) {
      const rows = []
      for await (const record of readArchive(new Blob([await readFile(path)]).stream())) {
        if (record.kind === 'manifest') {
          assert.ok(record.excludedTables.includes('rer_first_run'))
        }
        if (record.kind === 'part') rows.push(...record.items.map(({ index, ...row }) => row))
      }
      return rows
    }
    const before = 'exports/company-before.rer', after = 'exports/company-after.rer'
    await command(root, ['export', '--output', before])
    const original = await archive(before)
    assert.equal(original.filter(item => item.table === 'nc_products').length, company.offers.length)
    await command(root, ['reset', '--yes'])
    await command(root, ['import', '--input', before, '--yes'])
    await setup(company)
    await command(root, ['export', '--output', after])
    const restored = await archive(after)
    for (const table of ['nc_business', 'nc_customers', 'nc_products', 'nc_portal_policy', 'nc_audit']) {
      assert.deepEqual(restored.filter(item => item.table === table), original.filter(item => item.table === table), `${table} is preserved exactly on restore`)
    }
  } finally { await server?.stop() }
}
