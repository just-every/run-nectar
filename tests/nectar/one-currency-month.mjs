// A company that never bills in US dollars reads its own month: the credit note gives back tax, every money
// report totals its one currency without a daily rate, and a late payer is reminded in that currency.
import assert from 'node:assert/strict'

export async function oneCurrencyMonth(h, owner, { currency, month, today, late, ledger }) {
  const api = (action, body, status) => h.api(action, owner, body, status)
  for (const [metric, cents] of Object.entries(ledger.reports)) {
    const report = await api(`reports/${metric}?period=${month}`)
    assert.deepEqual([metric, report.reportingCurrency, report.totalCents], [metric, currency, cents])
  }
  const sources = await api('reports/tax-sources')
  assert.deepEqual([sources.currency, sources.totals.knownTaxCents, sources.unsupported], [currency, ledger.reports.tax, []])
  const { currency: revenueCurrency, months } = await api(`revenue?period=${month}`)
  assert.equal(revenueCurrency, currency)
  assert.equal(months.find(row => row.period === month).netBillingsCents, ledger.beforeTaxCents)

  await h.advanceClock(today)
  assert.deepEqual((({ currency, totals }) => [currency, totals.total])(await api('ageing')), [currency, ledger.owedCents])
  const { id } = await api('reminder.prepare', { customer: late })
  const notice = (await api('notices')).find(row => row.id === id)
  assert.ok(notice.body.includes(`${currency} ${(ledger.owedCents / 100).toFixed(2)}`), notice.body)
  assert.ok(!/\$|USD/.test(notice.subject + notice.body))
}
