// Local HappyToHelp ticket fixture. Its customer link and credential stay on the server.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const ticketPath = '/tickets/HT-1042'
const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char])
const money = (cents, currency) => new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'code' }).format(cents / 100)

function billingPanel({ customer, planItems, openInvoices, outstanding }) {
  const plans = planItems.map(item => `<li>${escape(item.product)}${item.price ? ` · ${escape(item.price)}` : ''}</li>`)
  const invoices = openInvoices.map(invoice => `<tr><td>${escape(invoice.number)}</td><td>${escape(invoice.due_date ?? '—')}</td><td>${money(invoice.balance_cents, invoice.currency)}</td></tr>`)
  return `<h3>${escape(customer.name)}</h3>
    <h4>Current plan</h4>${plans.length ? `<ul>${plans.join('')}</ul>` : '<p>No current plan.</p>'}
    <h4>Outstanding balance</h4>${outstanding.map(row => `<p class="amount">${money(row.balance_cents, row.currency)}</p>`).join('')}
    <h4>Open invoices</h4>${invoices.length ? `<table><thead><tr><th>Invoice</th><th>Due</th><th>Owed</th></tr></thead><tbody>${invoices.join('')}</tbody></table>` : '<p>No open invoices.</p>'}`
}

const styles = `body{margin:0;background:#f5f6f4;color:#213d35;font:16px/1.5 system-ui,sans-serif}header{border-bottom:1px solid #cbd6d0;padding:1rem 5vw;font-weight:700}
  main{display:grid;grid-template-columns:3fr 2fr;gap:2rem;max-width:68rem;margin:3rem auto;padding:0 5vw}article,aside{padding:1.5rem;background:white;border:1px solid #d5dfd9;border-radius:.6rem;align-self:start}
  h1,h2,h3,h4,p{margin:0 0 .7rem}h4{margin-top:1.4rem}small{color:#496c60}ul{padding-left:1.2rem}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:.4rem;border-bottom:1px solid #d5dfd9}th:last-child,td:last-child{text-align:right}.amount{font-size:1.4rem;font-variant-numeric:tabular-nums}@media(max-width:45rem){main{grid-template-columns:1fr}}`

export function ticketServer({ origin, customer, credential }) {
  const endpoint = new URL(`/api/nectar/customers/${encodeURIComponent(customer)}/support-context`, origin)
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    if (request.method !== 'GET' || request.url !== ticketPath || request.headers.host !== `127.0.0.1:${request.socket.localPort}`) {
      response.writeHead(404).end()
      return
    }
    let panel
    try {
      const context = await fetch(endpoint, { headers: { authorization: `Bearer ${credential}` }, redirect: 'error' })
      panel = context.ok ? billingPanel(await context.json()) : '<p>Billing context unavailable. Check ticket access in Nectar.</p>'
    } catch {
      panel = '<p>Billing context unavailable. Check the connection to Nectar.</p>'
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" })
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>HT-1042 · HappyToHelp</title><style>${styles}</style></head>
      <body><header>HappyToHelp</header><main><article><small>Ticket HT-1042</small><h1>Did our payment arrive?</h1><p>We sent a partial payment. How much do we still owe?</p></article>
      <aside><h2>Billing context</h2>${panel}</aside></main></body></html>`)
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { NECTAR_ORIGIN: origin, NECTAR_CUSTOMER_ID: customer, HAPPYTOHELP_KEY_FILE: file } = process.env
  if (!origin || !customer || !file) throw new Error('Set NECTAR_ORIGIN, NECTAR_CUSTOMER_ID and HAPPYTOHELP_KEY_FILE.')
  const server = ticketServer({ origin, customer, credential: (await readFile(file, 'utf8')).trim() })
  server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () => {
    console.log(`HappyToHelp ticket: http://127.0.0.1:${server.address().port}${ticketPath}`)
  })
}
