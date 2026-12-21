// Isolated retained-store rehearsal. Supply the original built Worker directory.
// Neither Worker receives a scheduled event. The rollback is inspection only.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { createPortability, readArchive } from '@runeditrun/rer/modules/portability'
import { migrationReplay } from '@runeditrun/rer/modules/portability/migration-history'
import { portabilityPolicy } from '../../scripts/installer/local.mjs'
import { coreMigrations, harness } from './harness.mjs'
import { applyPolicy } from './policy-helper.mjs'
import { workspace } from './renewal-review.mjs'

const base = process.argv[2]
assert.ok(base, 'Supply a pre-migration Worker directory')
const migrations = await coreMigrations()
const cut = migrations.findIndex(migration => migration.name === '0183_renewal_holds.sql')
assert.ok(cut > 0)
const localTime = '2026-10-22T17:00:00Z'
const persistence = await mkdtemp(join(homedir(), 'nectar-held-'))
const instruction = 'Original customer instruction to decline renewal.'
async function setup(h) {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Synthetic Reviewer' } })).status, 303)
  const owner = await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  return owner
}

async function holdFromPage(h, owner, sub) {
  const browser = await chromium.launch({ headless: true, ...(existsSync('/usr/bin/chromium') ? { executablePath: '/usr/bin/chromium' } : {}),
    args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] })
  try {
    const context = await browser.newContext()
    await context.addCookies(owner.split('; ').map(pair => {
      const index = pair.indexOf('=')
      return { name: pair.slice(0, index), value: pair.slice(index + 1), url: h.origin }
    }))
    const page = await context.newPage()
    await page.goto(h.origin + sub.page)
    await page.getByRole('link', { name: 'Review automatic renewal' }).click()
    const panel = page.locator('#renewal-review')
    await panel.getByLabel(/Original customer instruction/).fill(instruction)
    await panel.getByLabel(/I verified this subscriber/).check()
    await panel.getByRole('button', { name: 'Hold renewal for review' }).click()
    await panel.getByRole('heading', { name: /Renewal on hold/ }).waitFor()
    await panel.getByText('Private instruction and review history').click()
    assert.ok((await panel.innerText()).includes(instruction))
    assert.equal(await panel.getByRole('button', { name: 'Confirm nonrenewal' }).count(), 1)
    await panel.getByText('Restore after verifying a new customer request').click()
    assert.match(await panel.innerText(), /This form records your attestation/)
    assert.match(await panel.innerText(), /allows scheduled billing to resume/)
    assert.equal(await panel.getByLabel(/I verified fresh customer agreement/).isChecked(), false)
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'Review fits the subscription page')
    }
  } finally { await browser.close() }
}

async function restore(source, target) {
  const { exports } = await createPortability({ db: source.database, policy: portabilityPolicy })
  const archive = await exports.create()
  while ((await exports.advance(archive, { maxParts: 16 })).phase === 'building') {}
  const replay = migrationReplay(migrations, portabilityPolicy)
  const { imports } = await createPortability({ db: target.database, policy: portabilityPolicy, migrations: async () => replay })
  let transfer
  for await (const record of readArchive(await exports.download(archive))) {
    if (record.kind === 'manifest') transfer = await imports.create(record)
    if (record.kind === 'part') await imports.uploadPart(transfer, record.index, record)
    if (record.kind === 'closing') await imports.finalize(transfer, record)
  }
}

let h
try {
  h = await harness({ persistence, localTime, serverDirectory: base, applyMigrations: migrations.slice(0, cut), assets: true })
  const owner = await setup(h)
  const api = (name, body, status) => h.api(name, owner, body, status)
  await api('business.configure', { legal_name: 'Synthetic billing', timezone: 'America/Los_Angeles', invoice_prefix: 'SY', payment_terms_days: 30 })
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'no_tax', tax_note: 'Synthetic review' })
  await api('tax.review', { revision: (await api('business')).revision })
  const { create, runs, pay } = await workspace(h, owner)
  const sub = await create('retained')
  await pay(sub, await runs('2026-01'))
  const cancellation = new URL((await api('term.link', { term: sub.term })).cancelUrl).pathname
  const before = await sub.detail()
  const receipt = (await api('customers/' + sub.customer)).billingRecord.receipts[0]
  await api(sub.reviewPath, undefined, 404)
  for (const migration of migrations.slice(cut)) {
    await h.database.batch(migration.statements.map(query => h.database.prepare(query)))
  }
  await h.restart(localTime, 'dist/server')
  assert.deepEqual(await sub.detail(), before)
  await holdFromPage(h, owner, sub)
  const review = await sub.review()
  assert.equal(review.reviews[0].instruction, instruction)
  const held = await sub.detail()
  assert.equal(held.renewal.terms[0].auto_renew, 0)
  assert.equal(held.renewal.terms[0].cancelled_at, null)
  assert.equal(held.end_date, before.end_date)
  const copy = await harness({ localTime, databaseId: 'renewal-copy', settings: { OWNER_EMAIL: 'copy@example.test' } })
  try {
    await restore(h, copy)
    const local = await setup(copy)
    await copy.api(sub.reviewPath, owner, undefined, 401)
    assert.deepEqual(await copy.api(sub.reviewPath, local), review)
    assert.deepEqual(await copy.api('payments/' + receipt.payment + '/receipt', local), receipt)
    assert.equal((await copy.api('job-runs', local)).runs.length, 0)
  } finally { await copy.close() }

  // Swap code only. Keep all tables, including the new decision and its
  // fail-closed switch. No scheduled billing or old-version business writes.
  await h.restart(localTime, base)
  await api(sub.reviewPath, undefined, 404)
  assert.deepEqual(await sub.detail(), held)
  assert.deepEqual(await api('payments/' + receipt.payment + '/receipt'), receipt)
  assert.equal((await api('job-runs')).runs.length, 0)
  await h.restart(localTime, 'dist/server')
  assert.deepEqual(await sub.review(), review)
  assert.deepEqual(await sub.detail(), held)
  assert.equal((await api('job-runs')).runs.length, 0)
  // Exercise the original customer link on compatible code. Inspect only
  // when running the pre-hold build, including across local midnight.
  assert.equal((await h.raw(cancellation, { form: new URLSearchParams({ confirm: 'cancel' }) })).status, 200)
  const cancelled = await sub.detail(), after = await sub.review()
  assert.ok(after.cancelledAt)
  assert.equal(after.canRestore, false)
  assert.equal(cancelled.renewal.terms[0].auto_renew, 0)
  assert.equal(cancelled.renewal.terms[0].cancelled_at, after.cancelledAt)
  assert.equal(cancelled.end_date, before.end_date)
  await h.restart('2027-01-01T07:59:59Z', base)
  assert.equal(await sub.access('2026-12-31'), true)
  await h.advanceClock('2027-01-01T08:00:00Z')
  assert.equal(await sub.access('2027-01-01'), false)
  assert.deepEqual((await sub.detail()).renewal, cancelled.renewal)
  assert.deepEqual(await api('payments/' + receipt.payment + '/receipt'), receipt)
  assert.equal((await api('job-runs')).runs.length, 0)
  await h.restart('2027-01-01T08:00:00Z', 'dist/server')
  const retained = await sub.review()
  assert.deepEqual(retained.reviews, after.reviews)
  assert.equal(retained.cancelledAt, after.cancelledAt)
  assert.equal(retained.canRestore, false)
  assert.deepEqual((await sub.detail()).renewal, cancelled.renewal)
  assert.equal((await api('job-runs')).runs.length, 0)
  console.log('SUB-004 retained upgrade, browser hold, isolated archive restore and code undo with jobs off passed')
} finally {
  await h?.close()
  await rm(persistence, { recursive: true, force: true })
}
