import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { issued, rule } from './cadences.mjs'

export const previewName = 'nectar.reminder.preview', sendName = 'nectar.reminder.send'
export const readScope = 'read.reminder_preview', sendScope = 'send.reminder', scopes = sendScope + ' ' + readScope
export const instant = '2026-10-02T07:00:00Z'
export const external = (action, extra = {}) => ({ ...autonomousPolicy(), rules: [
  { id: 'books', class: 'sensitive', do: 'autonomous' },
  { id: 'contact', class: 'external', do: action, ...extra },
  { id: 'otherwise', class: '*', do: 'blocked' },
] })
export const approval = external('approval', { approver: ['role:owner'], wait: 'PT1H' })
export const selection = (row, stage = 1) => ({ invoice: row.id, stage })
export const request = ({ invoice, stage, confirmation }) => ({ invoice, stage, confirmation, idempotency_key: randomUUID() })

export function refused(answer, code) {
  assert.equal(errorCode(answer), code)
  assert.equal(answer.result?.structuredContent, undefined)
}

export async function manager(h, owner) {
  const api = (path, body) => h.api(path, owner, body)
  const agent = await pairedAgent(h, owner)
  const grant = async (scope = scopes, changes) => ({ token: await accessToken(agent, { scope, ...changes }) })
  const authorized = await grant()
  const list = async (options = authorized) => (await agent.mcp('tools/list', {}, options)).result.tools
  const tools = await list()
  assert.deepEqual(tools.map(t => t.name), [previewName, sendName])
  const result = (name, answer) => {
    assert.equal(errorCode(answer), null)
    const value = answer.result.structuredContent
    assert.deepEqual(schemaErrors(tools.find(t => t.name === name).outputSchema, value), [])
    assert.doesNotMatch(JSON.stringify(value), /@|private|provider_ref|transfer_terms|subject|body/i)
    return value
  }
  const preview = async (row, stage = 1, options = authorized) =>
    result(previewName, await agent.tool(previewName, selection(row, stage), options))
  const send = (args, options = authorized) => agent.tool(sendName, args, options)
  const act = async (args, options) => result(sendName, await send(args, options))
  const pending = async (args, options) => {
    const answer = await send(args, options)
    assert.equal(answer.result?.resultType, 'input_required', errorCode(answer) ?? 'prior approval')
    assert.equal(answer.result.structuredContent, undefined)
    return answer
  }
  const release = async (answer, action) => (await agent.decideApproval(answer, action)).body.approval
  const enroll = (row, segment = rule.segment) => api('cadence.enroll', {
    invoice: row.id, segment, transfer_terms: 'Private transfer terms agreed for this invoice.',
  })
  const issue = async (label, existing) => {
    const row = await issued(h, owner, label, undefined, existing)
    await enroll(row)
    return row
  }
  const policy = async (human = false, template = rule, enabled = true) => {
    const { request } = await api('cadence.policy.prepare', { enabled, require_human: human, rules: [template] })
    await api('cadence.policy.decide', { request, decision: 'approved', confirm_single: true })
  }
  const pay = async (row, amount = '150') => {
    const { payment } = await api('payment.record', { customer: row.customer, amount, received_on: '2026-10-02',
      method: 'bank_transfer', reference: randomUUID() })
    await api('payment.allocate', { invoice: row.id, payment, amount })
  }
  const records = async row => (await api('cadences')).deliveries.filter(d => d.invoice_id === row.id)
  const mail = row => h.mails.filter(message => [message.to].flat().includes(row.email))
  const delivery = async (row, stage = 1) => (await agent.tool('nectar.reminder.delivery', selection(row, stage),
    await grant('read.reminder_delivery'))).result.structuredContent
  return { agent, api, grant, authorized, list, tools, result, preview, send, act, pending, release,
    enroll, issue, policy, pay, records, mail, delivery }
}
