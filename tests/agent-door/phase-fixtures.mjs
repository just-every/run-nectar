// Each conformance phase issues one new $100 invoice through Nectar's own doors,
// so sending to the books always has exactly one new entry. The owner
// initializer has already set up the company.
import { randomUUID } from 'node:crypto'

let customer

export default async function prepare({ request, origin, cookie, now, fixtures }) {
  const api = async (action, body) => {
    const response = await request(`${origin}/api/nectar/${action}`, {
      method: body ? 'POST' : 'GET', headers: { cookie, origin, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    })
    if (!response.ok) throw new Error(`${action}: ${response.status}`)
    return response.json()
  }
  // Issued 20 days ago with 14 days to pay, so the same invoice can be mailed and is due a reminder.
  const day = new Date(now - 20 * 86_400_000).toISOString().slice(0, 10)
  if (!customer) {
    await request(`${origin}/setup`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes', redirect: 'manual' })
    customer = (await api('customer.create', { external_id: randomUUID(), name: 'Synthetic customer', billing_email: 'customer@example.test' })).id
  }
  const { charge } = await api('charge.add', { customer, amount: '100', description: 'Synthetic work', effective_date: day })
  const { id: invoice } = await api('invoice.manual', { customer, charges: [charge], service_date: day })
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: day })
  await fixtures.set('https://pantry.example.test', { missing: `invoice:${invoice}` })
  return { values: { books: { key: randomUUID(), invoice } } }
}
