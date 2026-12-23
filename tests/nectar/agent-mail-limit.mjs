// The Business relay is at its sending limit while an agent mails bills and reminders. Nectar keeps them, sends each once
// when the relay allows it, and says only what is true and allowed by then.
import assert from 'node:assert/strict'
import { saidStopElsewhere } from './business-relay.mjs'

/** Both customers in `overdue` have an unpaid bill and no reminder yet. The owner has a lasting yes to reminders and none to bills. */
export async function agentMailAtLimit({ h, bill, pay, held, decide, sent, refused, read, mailsTo, overdue: [cy, uma], until }) {
  const { MAIL_PROVIDER, MAIL_API_KEY } = h.vars, HOURS = 2 * 3600
  // Lee and Cy told another tool of the company to stop. That holds back no bill and no reminder.
  await saidStopElsewhere(h, 'lee@customer.example', cy.email)
  const count = row => mailsTo(row.email).length, status = async row => (await read('nectar.invoice.delivery', { invoice: row.invoice }))

  // One yes covers one mail's exact words. Lee's bill stays as it was; Max pays a part while it waits.
  const lee = await bill('Lee'), max = await bill('Max')
  for (const row of [lee, max]) {
    const ask = await held('nectar.invoice.send', { invoice: row.invoice })
    h.relay.limited.set(row.email, HOURS)
    assert.equal((await decide(ask, 'approve', 'once')).state, 'executed')
    const { status: now, next } = await status(row)
    assert.deepEqual([now, count(row)], ['waiting', 0])
    assert.match(next, /sending limit/)
    await refused('nectar.invoice.send', { invoice: row.invoice }, 'invoice_mail_queued')
  }
  await pay(max, '46.00')

  // Under the lasting yes a reminder goes with what is owed by then, and not at all once the bill is paid.
  const before = [cy, uma].map(count)
  for (const row of [cy, uma]) {
    h.relay.limited.set(row.email, HOURS)
    const { status: now, next } = await sent('nectar.reminder.send', { invoice: row.invoice, has_bill: true })
    assert.equal(now, 'waiting')
    assert.match(next, /sending limit/)
    await refused('nectar.reminder.send', { invoice: row.invoice, has_bill: true }, 'reminder_waits')
  }
  await pay(cy, '46.00')
  await pay(uma, '92.00')

  const tick = () => h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(until)}&cron=${encodeURIComponent('* * * * *')}`)
  assert.equal((await tick()).status, 200)
  assert.deepEqual([lee, max, cy, uma].map(count), [0, 0, ...before], 'Nothing goes before the relay allows it')
  // A Stop when their time comes holds them all, and ends none.
  await h.advanceClock(new Date(Date.parse(until) - HOURS * 500).toISOString())
  const stop = value => h.database.prepare('UPDATE bs_settings SET stopped=?').bind(value).run()
  await stop(1)
  assert.equal((await tick()).status, 200)
  await stop(0)
  assert.deepEqual([lee, max, cy, uma].map(count), [0, 0, ...before], 'A Business Stop holds what waits')
  await h.advanceClock(until)
  for (const response of await Promise.all([tick(), tick(), tick()])) assert.equal(response.status, 200)
  assert.deepEqual([lee, max, cy, uma].map(count), [1, 0, before[0] + 1, before[1]], 'Each goes once, and only what is still true and allowed')
  assert.match(mailsTo(cy.email).at(-1).text, /GBP 46\.00 is still owed/)
  assert.equal((await status(lee)).status, 'accepted')
  const changed = await status(max)
  assert.deepEqual([changed.status, changed.sends[0].reason], ['not_sent', 'invoice_delivery_words_changed'])
  const { results } = await h.database.prepare('SELECT status FROM nc_cadence_deliveries WHERE invoice_id=?').bind(uma.invoice).all()
  assert.deepEqual(results.map(row => row.status), ['rate_limited'], 'A reminder that never went leaves its stage open')
  assert.deepEqual([...new Set(h.relay.calls.map(call => call.kind))], ['transactional'])
  await h.setBindings({ MAIL_PROVIDER, MAIL_API_KEY })
}
