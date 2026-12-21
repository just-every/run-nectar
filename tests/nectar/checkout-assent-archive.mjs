import assert from 'node:assert/strict'
import { createPortability, readArchive } from '@runeditrun/rer/modules/portability'
import { migrationReplay } from '@runeditrun/rer/modules/portability/migration-history'
import { portabilityPolicy } from '../../scripts/installer/local.mjs'
import { coreMigrations, harness } from './harness.mjs'
import { manager } from './checkout-assent-access.mjs'

// The installation keeps the financial attribution. Neither the operational
// attempt nor a copy of the answers in an approval should travel with it.
export async function checkArchive(h, receipt, link, unknown) {
  const { exports } = await createPortability({ db: h.database, policy: portabilityPolicy })
  const archive = await exports.create()
  while ((await exports.advance(archive, { maxParts: 16 })).phase === 'building') {}
  const target = await harness({ databaseId: 'restored-nectar', settings: { OWNER_EMAIL: 'owner@restored.example.test' } })
  try {
    const replay = migrationReplay(await coreMigrations(), portabilityPolicy)
    const { imports } = await createPortability({ db: target.database, policy: portabilityPolicy, migrations: async () => replay })
    let transfer
    for await (const record of readArchive(await exports.download(archive))) {
      if (record.kind === 'manifest') transfer = await imports.create(record)
      if (record.kind === 'part') {
        assert.ok(!record.items.some(item => ['nc_payment_link_attempts', 'nc_payment_link_activations'].includes(item.table)))
        assert.ok(!/marketingChoice|marketingAnswer|marketingQuestion|acceptedText/.test(JSON.stringify(record)))
        await imports.uploadPart(transfer, record.index, record)
      }
      if (record.kind === 'closing') await imports.finalize(transfer, record)
    }
    const attribution = await target.database.prepare(`SELECT customer_id,payment_id,invoice_id
      FROM nc_payment_link_attributions WHERE id=? AND status='complete'`).bind(receipt.id).first()
    assert.deepEqual(attribution, { customer_id: receipt.customer, payment_id: receipt.payment, invoice_id: receipt.invoice })
    assert.equal((await target.raw(link.path)).status, 404)
    assert.equal((await target.raw('/auth/bootstrap', { body: { token: target.vars.SETUP_TOKEN, displayName: 'Lab owner' } })).status, 303)
    const owner = await target.signIn(target.vars.OWNER_EMAIL)
    await target.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
    // Continue the restored Business identity and revision counters, signing
    // fresh settings and policy for the destination origin.
    const prior = await target.database.prepare(`SELECT owner_id AS subject,rev+1 AS settingsRevision,
      json_extract(envelope,'$.seq') AS seq,json_extract(envelope,'$.revision') AS revision
      FROM bs_settings,agent_door_state WHERE singleton=1 AND id=1`).first()
    const lab = await manager(target, owner, prior)
    assert.deepEqual(await lab.read(receipt.customer), unknown)
  } finally {
    await target.close()
  }
}
