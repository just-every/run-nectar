import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'

export const summary = 'nectar.billing.summary', detail = 'nectar.invoice.allocations'
export const scope = 'read.invoice_allocations'
export const reportPath = window => 'reports/allocations?' + new URLSearchParams(window)
export const evidencePath = ({ invoice, asOf }) => 'reports/allocations/' + invoice + '?asOf=' + asOf

export async function allocationReads(agent, api) {
  const grant = { token: await accessToken(agent, { scope }) }
  const aggregate = { token: await accessToken(agent, { scope: 'read.reports' }) }
  const list = async options => (await agent.mcp('tools/list', {}, options)).result.tools
  const [invoiceTool] = await list(grant)
  const [reportTool] = await list(aggregate)
  assert.deepEqual([invoiceTool.name, invoiceTool.annotations.readOnlyHint, reportTool.name], [detail, true, summary])
  async function compare(tool, args, options, path) {
    const response = await agent.tool(tool.name, args, options)
    assert.equal(errorCode(response), null)
    const result = response.result.structuredContent
    assert.deepEqual(schemaErrors(tool.outputSchema, result), [])
    assert.equal(result.available, result.coverage === 'complete')
    assert.doesNotMatch(JSON.stringify(result), /@|private|synthetic|example\.test|stripe:|account_ref|recipient|provider_ref/i)
    assert.deepEqual(result, await api(path))
    return result
  }
  const book = async window => {
    const result = await compare(reportTool, { metric: 'allocation_balances', ...window }, aggregate, reportPath(window))
    assert.doesNotMatch(JSON.stringify(result), /[a-f0-9]{8}-[a-f0-9]{4}-|\/app\/|subscriptionId|customerId|invoiceId|paymentId/i)
    return result
  }
  const evidence = args => compare(invoiceTool, args, grant, evidencePath(args))
  return { grant, aggregate, book, evidence, list }
}

// An attempt, including a rejection, can precede an application without
// any dated delivery. Compare the actual invoice and event clocks.
export async function checkReminderApplications(agent, api, rows, window, recovery) {
  const { evidence, book } = await allocationReads(agent, api)
  const { deliveries } = await api('cadences')
  const attempts = deliveries.filter(d => d.stage === -3 && d.claimed_at !== null)
  assert.equal(attempts.length, recovery.invoices)
  let applied = 0, older = 0, reversed = 0, refunded = 0, afterDelivery = 0
  for (const d of attempts) {
    const { evidence: invoice } = await evidence({ invoice: d.invoice_id, asOf: window.asOf })
    assert.equal(invoice.invoice, d.invoice_id)
    for (const a of invoice.applications) {
      if (Date.parse(a.appliedAt) <= d.claimed_at) continue
      applied += a.amountCents
      if (Date.parse(a.recordedAt) <= d.claimed_at) older += a.amountCents
      if (d.delivered_at > d.claimed_at && !d.bounced_at && Date.parse(a.recordedAt) > d.delivered_at &&
          Date.parse(a.appliedAt) > d.delivered_at) {
        assert.equal(d.invoice_id, rows.c.id)
        afterDelivery += a.amountCents
      }
    }
    for (const r of invoice.reversals) {
      assert.ok(invoice.applications.some(a => a.allocation === r.allocation))
      if (Date.parse(r.effectiveAt) > d.claimed_at) reversed += r.amountCents
    }
    for (const r of invoice.refunds) {
      assert.ok(invoice.applications.some(a => a.payment === r.payment))
      if (Date.parse(r.effectiveAt) > d.claimed_at) refunded += r.amountCents
    }
  }
  assert.deepEqual([applied, older, reversed, refunded], [recovery.laterAppliedCents, recovery.appliedFromPriorPaymentsCents,
    recovery.reversedCents, recovery.refundedCents])
  assert.equal(afterDelivery, 15000, 'chronology alone establishes no credit')
  const [usd] = (await book({ ...window, to: window.asOf })).amounts
  assert.deepEqual([usd.activity.firstAppliedPaymentCents, usd.activity.appliedCents, usd.activity.reversedCents,
    usd.activity.refundedCents, usd.atCutoff.unappliedCents], [27200, 26200, 4000, 2900, 5000])
}

export async function checkTrialApplications(agent, api, invoices, asOf, totals) {
  const { evidence, book } = await allocationReads(agent, api)
  const rows = []
  for (const invoice of invoices) {
    const { evidence: row } = await evidence({ invoice: invoice.id, asOf })
    const native = await api('invoices/' + invoice.id)
    assert.equal(native.subscription_id, invoice.subscription_id)
    assert.deepEqual([row.invoice, row.allocatedCents, row.balanceCents], [invoice.id, native.paidCents, native.balanceCents])
    rows.push(row)
  }
  assert.deepEqual([rows.filter(i => i.applications.length).length, rows.filter(i => i.reversals.length).length,
    rows.filter(i => i.refunds.length).length], [totals.withAppliedPayment, totals.withReversal, totals.withVerifiedRefund])
  assert.deepEqual(rows.map(i => i.refunds.map(r => r.amountCents)), [[2500], [400], []])
  assert.deepEqual(rows[0].refunds[0], { payment: rows[0].applications[0].payment, amountCents: 2500,
    source: 'processor', effectiveAt: '2026-10-22T10:00:02.000Z', firstNoticeAt: '2026-10-22T10:00:01.000Z' })
  const [usd] = (await book({ from: '2026-10-22T10:00:00Z', to: asOf, asOf })).amounts
  assert.deepEqual([usd.atCutoff.appliedCents, usd.atCutoff.allocatedCents, usd.atCutoff.reversedCents,
    usd.atCutoff.reopenedCents, usd.atCutoff.refundedCents], [20000, 16000, 4000, 4000, 2900])
}
