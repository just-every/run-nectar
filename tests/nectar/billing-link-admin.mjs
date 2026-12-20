import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { parse } from 'parse5'
import { totp } from './mfa.mjs'

// Exercise the owner forms as rendered, including the exact option values and
// stale-edit fields. No identity (or authority) is written through D1.
const linkPath = '/app/access/billing-link', withdrawPath = '/app/access/billing-unlink'
const attr = (node, name) => node.attrs?.find(item => item.name === name)?.value
const nodes = (node, tag) => [...(node.tagName === tag ? [node] : []),
  ...(node.childNodes ?? []).flatMap(child => nodes(child, tag))]

export function billingAdmin(h, owner) {
  const page = async () => parse(await h.page('/app/access', owner))
  const post = async (path, fields, status = 303, cookie = owner, headers) => {
    const response = await h.raw(path, { cookie, form: new URLSearchParams(fields), headers })
    assert.equal(response.status, status, path + ' returned ' + response.status)
    if (status === 303) assert.equal(new URL(response.headers.get('location'), h.origin).pathname, '/app/access')
  }
  async function selection(who) {
    const form = nodes(await page(), 'form').find(node => attr(node, 'action') === linkPath)
    assert.ok(form, 'owner can link staff')
    const options = name => nodes(form, 'input').filter(node => attr(node, 'type') === 'radio' && attr(node, 'name') === name)
      .map(node => attr(node, 'value')).filter(Boolean)
    const operator = options('operator').find(value => value.startsWith(who.operatorId + '/'))
    assert.ok(operator && options('person').includes(who.member.id))
    return { ...Object.fromEntries(nodes(form, 'input').filter(input => attr(input, 'type') === 'hidden').map(input => [attr(input, 'name'), attr(input, 'value')])),
      operator, person: who.member.id }
  }
  const link = async who => {
    const fields = await selection(who)
    await post(linkPath, fields)
    return fields
  }
  const unlink = async who => {
    const row = nodes(await page(), 'tr').find(row => nodes(row, 'code').some(node => node.childNodes[0]?.value === who.operatorId))
    const form = nodes(row, 'form').find(node => attr(node, 'action') === withdrawPath)
    const fields = { link: attr(nodes(form, 'input')[0], 'value') }
    await post(withdrawPath, fields, 403, who.cookie)
    await post(withdrawPath, fields)
    await post(withdrawPath, fields, 409)
  }
  const enroll = async () => {
    const factor = await h.api('mfa.totp.start', owner, {})
    await h.api('mfa.totp.confirm', owner, { factor: factor.factor, code: totp(factor.secret, Date.parse(h.vars.NECTAR_LOCAL_TIME)) })
    return factor.secret
  }
  async function verify(staff, agent) {
    const [first, other] = staff
    const fields = await selection(first)
    await post(linkPath, fields, 403) // Even an owner session alone is insufficient.
    const at = Date.parse(h.vars.NECTAR_LOCAL_TIME)
    const secret = await enroll()
    await h.advanceClock(new Date(at + 960000).toISOString())
    await post(linkPath, fields, 403)
    await h.api('mfa.verify', owner, { code: totp(secret, at + 960000) })
    await post(linkPath, fields, 403, first.cookie)
    const admin = staff.find(row => row.member.role === 'admin')
    await post(linkPath, await selection(admin), 403, admin.cookie)
    await post(linkPath, fields, 403, owner, { origin: 'https://elsewhere.example.test' })
    await post(linkPath, fields, 403, owner, { authorization: 'Bearer ' + first.token })
    await post(linkPath, { ...fields, email: first.member.email }, 400)
    for (const person of [randomUUID(), first.claims.act.sub, first.member.email, agent.person.sub, other.member.id]) {
      await post(linkPath, { ...fields, person }, 409)
    }
    await post(linkPath, { ...fields, operator: randomUUID() }, 409)
    const before = await h.api('members', owner)
    const mails = h.mails.length
    for (const who of staff) await link(who)
    assert.deepEqual(await h.api('members', owner), before)
    assert.equal(h.mails.length, mails)
    await post(linkPath, fields, 409)
  }
  return { link, unlink, verify, stale: fields => post(linkPath, fields, 409) }
}
