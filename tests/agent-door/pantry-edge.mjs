// A synthetic Pantry for agent door conformance. It misses only the entry the
// phase fixture names, until that entry is sent.
const held = new Set()

export default {
  async fetch(request, { fixture }) {
    const path = new URL(request.url).pathname
    if (!path.startsWith('/api/pantry/integration/v1/sales-ledger')) return new Response(null, { status: 404 })
    if (request.method === 'GET') return Response.json({ currency: 'USD', booksStart: '2020-01-01', closedMonths: [], taxCodes: [],
      incomeAccounts: [{ id: 'sales', code: '4000', name: 'Sales' }], bankAccounts: [{ id: 'bank', code: '1000', name: 'Bank' }], badDebtAccounts: [] })
    const { from, entries } = await request.json()
    const missing = id => id === fixture?.missing && !held.has(id)
    if (path.endsWith('/check') && from) {
      const same = { tool: 0, pantry: 0, elsewhere: 0, difference: 0 }
      return Response.json({ agrees: true, figures: { customersOwe: same, taxOnSales: same, sales: same, money: same }, differences: [], elsewhere: [], elsewhereCount: 0 })
    }
    if (path.endsWith('/check')) return Response.json({ results: entries.map(({ id }) => ({ id, status: missing(id) ? 'missing' : 'recorded' })) })
    return Response.json({ results: entries.map(({ id }) => {
      const status = missing(id) ? 'recorded' : 'already'
      held.add(id)
      return { id, status }
    }) })
  },
}
