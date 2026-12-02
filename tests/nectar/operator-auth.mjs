import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { publicDevExchange } from '../../src/dev-exchange.mjs'
import { signInMail } from '../../src/mail.server.mjs'
import { withDevIdentity } from '../../src/modules/operator-auth/dev/index.mjs'
import { createEmailLinkLifecycle } from '../../src/modules/operator-auth/identity/email-link/index.mjs'

const origin = 'http://127.0.0.1:8787'
const secret = () => randomBytes(32).toString('base64url')
const config = { origin, local: true, OWNER_EMAIL: 'owner@example.test', SESSION_SECRET: secret(), MAIL_FROM: 'auth@example.test' }

test('the public dev exchange serves without reading the operator database', async () => {
  let reads = 0
  const devKey = secret()
  const app = withDevIdentity({ fetch: () => new Response(null, { status: 404 }) }, { config: () => config })
  const env = { AUTH_ORIGIN: origin, AUTH_LOCAL: 'true', RER_DEV_KEY: devKey, DB: {
    prepare() {
      reads++
      return { bind() { return this }, async first() { return { found: 1 } } }
    },
  } }
  const fetch = async request => await publicDevExchange(request, env, config.branding) ?? await app.fetch(request, env)
  for (const method of ['GET', 'HEAD']) {
    const response = await fetch(new Request(origin + '/__dev/key', { method }))
    assert.equal(response.status, 200)
    assert.equal(reads, 0, 'keyless exchange must not inspect the roster')
  }
  const response = await fetch(new Request(origin + '/__dev/key', { headers: { 'x-rer-dev-key': devKey } }))
  assert.equal(response.status, 200)
  assert.equal(reads, 1, 'local guidance can inspect the roster after the key gate')
})

for (const failure of ['exception', 'refusal', 'uncertain']) {
  test(`sign-in mail ${failure} revokes the link and keeps adapter details out of logs`, async t => {
    const marker = secret()
    const logs = t.mock.method(console, 'error', () => {})
    const revoke = t.mock.fn()
    const unused = () => assert.fail('unexpected persistence call')
    const lifecycle = createEmailLinkLifecycle({
      config, hash: () => 'unused', clientIp: unused,
      persistence: {
        limits: unused, token: unused, revokeLink: revoke, authorizedLink: unused,
        consumeLink: unused, byEmail: unused, authenticate: unused, requiredProvider: unused,
        stepUpPreview: unused, stepUpChallenge: unused, consumeStepUp: unused,
        revokeStepUp: unused, steppedUp: unused,
      },
      mailSender: signInMail({
        async send() {
          if (failure === 'exception') throw Object.assign(new Error('test adapter error'), { name: marker, code: marker })
          return { status: failure === 'uncertain' ? 'uncertain' : 'rejected', provider: marker, code: marker }
        },
      }),
    })
    const token = await lifecycle.newToken('magic', '/app')
    await assert.rejects(lifecycle.sendLink('owner@example.test', token), { code: 'mail_unavailable', status: 503 })
    assert.equal(revoke.mock.callCount(), 1)
    assert.equal(revoke.mock.calls[0].arguments[0], token.id)
    assert.equal(logs.mock.callCount(), 1)
    assert.ok(!JSON.stringify(logs.mock.calls[0].arguments).includes(marker), 'adapter data leaked into the log')
  })
}
