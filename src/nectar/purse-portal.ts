// Purse's supplier PO flip is an HTML form scoped to the buyer-issued link.
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { Bindings } from '../auth.server'
import { insist, NectarError } from './core'
import { money, plainMoney } from './decimal'

type Element = DefaultTreeAdapterTypes.Element
type Node = DefaultTreeAdapterTypes.Node
export type PurseStatus = 'received' | 'approved' | 'scheduled' | 'paid'

const elements = (node: Node): Element[] => [
  ...('tagName' in node ? [node] : []),
  ...('childNodes' in node ? node.childNodes.flatMap(elements) : []),
]
const attr = (node: Element, name: string) => node.attrs.find(item => item.name === name)?.value
const content = (node: Node): string => node.nodeName === '#text' && 'value' in node
  ? node.value
  : 'childNodes' in node ? node.childNodes.map(content).join('') : ''
const text = (node: Node) => content(node).replace(/\s+/g, ' ').trim()

export function purseLink(env: Bindings, input: string) {
  insist(env.PURSE_ORIGIN, 'purse_not_configured', 409)
  let origin: URL, link: URL
  try { origin = new URL(env.PURSE_ORIGIN); link = new URL(input) }
  catch { throw new NectarError('purse_invalid_link') }
  const local = env.AUTH_LOCAL === 'true' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  insist(origin.protocol === 'https:' || (local && origin.protocol === 'http:'), 'purse_invalid_link')
  insist(link.protocol === origin.protocol && link.origin === origin.origin &&
    !link.username && !link.password && !link.hash && link.pathname !== '/', 'purse_invalid_link')
  return link
}

async function request(link: URL, body?: FormData) {
  try {
    return await fetch(link, {
      method: body ? 'POST' : 'GET',
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(8_000),
      headers: { accept: 'text/html', ...(body ? { origin: link.origin } : {}) },
    })
  } catch {
    throw new NectarError('purse_unavailable', 409)
  }
}

export async function purseOrder(link: URL, purchaseOrder: string) {
  const response = await request(link)
  insist(response.ok && response.headers.get('content-type')?.startsWith('text/html') && response.body, 'purse_link_unavailable', 409)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let html = '', size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      insist(size <= 512_000, 'purse_link_unavailable', 409)
      html += decoder.decode(value, { stream: true })
    }
  } catch {
    await reader.cancel().catch(() => {})
    throw new NectarError('purse_link_unavailable', 409)
  }
  const nodes = elements(parse(html + decoder.decode()))
  insist(nodes.some(node => /^h[1-3]$/.test(node.tagName) &&
    text(node).replace(/^(?:purchase order|order|PO)[: #]* /i, '').replace(/^#/, '') === purchaseOrder), 'purse_po_mismatch', 409)
  return nodes
}

const cells = (row: Element) => row.childNodes.filter((node): node is Element => 'tagName' in node && ['td', 'th'].includes(node.tagName))
const statuses = new Set<string>(['received', 'approved', 'scheduled', 'paid'])

export function purseStatus(nodes: Element[], invoiceNumber: string): PurseStatus | null {
  const matches = nodes.filter(node => node.tagName === 'table').flatMap(table => {
    const rows = elements(table).filter(node => node.tagName === 'tr')
    const header = rows.find(row => cells(row).some(cell => cell.tagName === 'th'))
    if (!header) return []
    const labels = cells(header).map(cell => text(cell).toLowerCase())
    const reference = labels.findIndex(label => /^(?:invoice(?: number| reference)?|reference)$/.test(label))
    const status = labels.indexOf('status')
    if (reference < 0 || status < 0) return []
    return rows.filter(row => row !== header && cells(row)[reference] && text(cells(row)[reference]) === invoiceNumber)
      .map(row => cells(row)[status])
  })
  insist(matches.length <= 1, 'purse_invoice_ambiguous', 409)
  if (!matches.length) return null
  const status = matches[0] && text(matches[0]).toLowerCase()
  insist(statuses.has(status), 'purse_status_unrecognized', 409)
  return status as PurseStatus
}

type InvoiceForm = {
  number: string
  issueDate: string
  quantity: string
  unitCents: bigint
  taxCents: number
  currency: string
  pdf: ArrayBuffer
}

export function purseSubmission(nodes: Element[], link: URL, invoice: InvoiceForm) {
  const forms = nodes.filter(node => node.tagName === 'form' &&
    attr(node, 'method')?.toLowerCase() === 'post' &&
    attr(node, 'enctype')?.toLowerCase() === 'multipart/form-data' &&
    elements(node).some(input => attr(input, 'type') === 'file') &&
    elements(node).some(button => button.tagName === 'button' && /submit.*invoice/i.test(text(button))))
  insist(forms.length === 1, 'purse_invoice_access_required', 409)
  const form = forms[0]
  let target: URL
  try { target = new URL(attr(form, 'action') || link, link) }
  catch { throw new NectarError('purse_form_unsupported', 409) }
  insist(target.protocol === link.protocol && target.origin === link.origin &&
    !target.username && !target.password && !target.hash, 'purse_form_unsupported', 409)
  const fields = elements(form).filter(node => node.tagName === 'input' && attr(node, 'name') && attr(node, 'disabled') === undefined)
  const field = (pattern: RegExp, type?: string) => {
    const matching = fields.filter(node => (!type || attr(node, 'type') === type) && pattern.test(attr(node, 'name')!))
    insist(matching.length === 1, 'purse_form_unsupported', 409)
    return matching[0]
  }
  const reference = field(/^(?:invoice[_-]?)?(?:number|reference|ref)$/i)
  const date = field(/^(?:invoice[_-]?)?(?:issue[_-]?)?date$/i, 'date')
  const quantity = field(/^(?:quantity|qty)(?:$|[_\[.-])/i)
  const freight = field(/^freight(?:[_-]?amount)?$/i)
  const tax = field(/^tax(?:[_-]?amount)?$/i)
  const pdf = field(/.*/, 'file')
  // Match the PO's displayed unit price and currency before releasing the PDF.
  // This slice accepts a single billable line at the exact issued unit price.
  const quantityRow = nodes.find(node => node.tagName === 'tr' && elements(node).includes(quantity))
  const digits = money(invoice.unitCents).slice(1)
  const table = nodes.find(node => node.tagName === 'table' && quantityRow && elements(node).includes(quantityRow))
  const heading = table && elements(table).find(node => node.tagName === 'tr' && cells(node).some(cell => cell.tagName === 'th'))
  const unitColumn = heading ? cells(heading).findIndex(cell => /^(?:unit price|unit cost)$/i.test(text(cell))) : -1
  const priceCell = quantityRow && cells(quantityRow)[unitColumn]
  const priced = priceCell && [`${invoice.currency} ${digits}`, `${digits} ${invoice.currency}`].includes(text(priceCell))
  insist(priced, 'purse_po_price_mismatch', 409)

  const known = [reference, date, quantity, freight, tax, pdf]
  insist(fields.every(node => attr(node, 'required') === undefined || attr(node, 'type') === 'hidden' || known.includes(node)), 'purse_form_unsupported', 409)
  const payload = new FormData()
  for (const node of fields.filter(node => attr(node, 'type') === 'hidden')) payload.append(attr(node, 'name')!, attr(node, 'value') ?? '')
  for (const [node, value] of [[reference, invoice.number], [date, invoice.issueDate], [quantity, invoice.quantity],
    [freight, '0.00'], [tax, plainMoney(invoice.taxCents)]] as const) payload.set(attr(node, 'name')!, value)
  payload.set(attr(pdf, 'name')!, new Blob([invoice.pdf], { type: 'application/pdf' }), 'invoice.pdf')
  return { target, payload }
}

export async function submitPurseForm(target: URL, payload: FormData) {
  const response = await request(target, payload).catch(() => null)
  await response?.body?.cancel().catch(() => null)
  // Redirects, conflicts, and missing responses can follow a successful write.
  return response !== null && [400, 413, 415, 422].includes(response.status)
}
