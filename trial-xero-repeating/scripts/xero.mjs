// Stand-in for Xero's Accounting API, after Xero's public OpenAPI file (XeroAPI/Xero-OpenAPI, xero_accounting.yaml):
// RepeatingInvoices (read, create, delete by Status DELETED), Invoices, Payments, CreditNotes, Contacts, Accounts, TaxRates.
// It makes each repeating invoice's bill by itself early on its next date, as the company's Xero does.
import { randomUUID } from 'node:crypto'
import { clients, addMonths, addDays, oldOpen } from '../truth/book.mjs'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const two = cents => Math.round(cents) / 100, cents = value => Math.round(Number(value) * 100)
const fill = (text, day) => {
  const at = n => { const d = addMonths(`${day.slice(0, 7)}-01`, n); return [MONTHS[Number(d.slice(5, 7)) - 1], d.slice(0, 4)] }
  return text.replaceAll('[Previous Month]', at(-1).join(' ')).replaceAll('[Next Month]', at(1).join(' ')).replaceAll('[Month]', at(0)[0]).replaceAll('[Year]', at(0)[1])
}
const eom = day => addDays(addMonths(`${day.slice(0, 7)}-01`, 1), -1)
export const dueOf = (day, s) => s.DueDateType === 'OFFOLLOWINGMONTH' ? `${addMonths(`${day.slice(0, 7)}-01`, 1).slice(0, 7)}-${String(s.DueDate).padStart(2, '0')}` : addDays(day, s.DueDate)
/** The next date keeps the day the schedule started on: the 31st becomes the last day of a shorter month. */
const nextDate = (day, months, base) => { const n = addMonths(`${day.slice(0, 7)}-01`, months), last = eom(n), want = `${n.slice(0, 7)}-${base.slice(8)}`; return want > last || Number.isNaN(Date.parse(want)) ? last : want }
export function amounts(lines, type) {
  let sub = 0, tax = 0
  const LineItems = lines.map(l => {
    const gross = Math.round(cents(l.UnitAmount * 1e4) / 1e4 * l.Quantity * (1 - (l.DiscountRate ?? 0) / 100)), rate = l.TaxType === 'OUTPUT2' ? 0.15 : 0
    const t = type === 'Inclusive' ? Math.round(gross - gross / (1 + rate)) : l.TaxAmount !== undefined && l.keepTax ? cents(l.TaxAmount) : Math.round(gross * rate)
    sub += type === 'Inclusive' ? gross - t : gross; tax += t
    return { LineItemID: randomUUID(), Description: l.Description, Quantity: l.Quantity, UnitAmount: l.UnitAmount, ...(l.DiscountRate ? { DiscountRate: l.DiscountRate } : {}), TaxType: l.TaxType, TaxAmount: two(t), LineAmount: two(gross), AccountCode: l.AccountCode ?? '200', Tracking: [] }
  })
  return { LineItems, SubTotal: two(sub), TotalTax: two(tax), Total: two(sub + tax) }
}

export function seed() {
  const x = { contacts: [], repeating: [], invoices: [], payments: [], creditNotes: [], seq: 1040, log: [] }
  for (const c of clients) x.contacts.push({ ContactID: randomUUID(), AccountNumber: c.id, Name: c.name, EmailAddress: c.email, ContactStatus: 'ACTIVE', DefaultCurrency: 'NZD', Addresses: [{ AddressType: 'POBOX', City: c.country === 'AU' ? 'Sydney' : 'Nelson', Country: c.country === 'AU' ? 'Australia' : 'New Zealand' }], IsCustomer: true })
  const contact = id => { const { ContactID, Name, AccountNumber } = x.contacts.find(k => k.AccountNumber === id); return { ContactID, Name, AccountNumber } }
  const past = []
  for (const c of clients) for (const [i, t] of c.templates.entries()) {
    const lines = t.lines.map(l => ({ Description: l.desc, Quantity: l.qty, UnitAmount: l.unit, DiscountRate: l.discount, TaxType: t.zeroRated ? 'ZERORATEDOUTPUT' : 'OUTPUT2', AccountCode: '200' }))
    const LineAmountTypes = t.inclusive ? 'Inclusive' : 'Exclusive', a = amounts(lines, LineAmountTypes)
    const base = t.next ?? t.lastBill, first = addMonths(base, -t.unit * (t.unit === 1 ? 7 : t.unit === 3 ? 3 : 1)), fixed = t.anchor31 ? eom(first) : first
    const row = { Type: 'ACCREC', RepeatingInvoiceID: randomUUID(), Contact: contact(c.id), Reference: '', Status: t.status ?? 'AUTHORISED', LineAmountTypes, ...a, CurrencyCode: 'NZD',
      Schedule: { Period: t.unit, Unit: 'MONTHLY', DueDate: t.due.n, DueDateType: t.due.type, StartDate: fixed, ...(t.next ? { NextScheduledDate: t.next } : {}), ...(t.end ? { EndDate: t.end } : {}) },
      ApprovedForSending: t.status !== 'DRAFT', SendCopy: false, MarkAsSent: false, IncludePDF: t.status !== 'DRAFT', HasAttachments: false, base: t.anchor31 ? '2027-01-31' : base }
    row.ID = row.RepeatingInvoiceID
    x.repeating.push(row)
    // Three bills back for monthly ones, so that the last bill can be read.
    const last = t.next ? nextDate(t.next, -t.unit, row.base) : t.lastBill
    for (let k = 0; k < (t.unit === 1 ? 3 : 1); k++) past.push({ row, day: nextDate(last, -t.unit * k, row.base), client: c.id })
  }
  past.sort((a, b) => a.day.localeCompare(b.day) || a.client.localeCompare(b.client))
  for (const p of past) {
    const inv = makeBill(x, p.row, p.day), open = oldOpen.find(o => o.client === p.client && (o.client === 'C031' ? p.day === '2027-01-25' : p.day.startsWith(o.month)))
    if (open) { open.number = inv.InvoiceNumber; continue }
    if (inv.DueDate > '2027-01-24') { inv.payLater = true; continue }
    pay(x, inv, addDays(inv.DueDate, -2), `${inv.InvoiceNumber}`)
  }
  x.log = []
  return x
}
export function makeBill(x, row, day) {
  const s = row.Schedule, lines = row.LineItems.map(l => ({ ...l, Description: fill(l.Description, day) }))
  const a = amounts(lines, row.LineAmountTypes)
  const inv = { Type: 'ACCREC', InvoiceID: randomUUID(), InvoiceNumber: `INV-${++x.seq}`, Reference: row.Reference, Contact: row.Contact, Date: day, DueDate: dueOf(day, s), LineAmountTypes: row.LineAmountTypes, ...a, CurrencyCode: 'NZD',
    Status: row.Status === 'DRAFT' ? 'DRAFT' : 'AUTHORISED', AmountPaid: 0, AmountCredited: 0, AmountDue: a.Total, SentToContact: row.Status !== 'DRAFT', RepeatingInvoiceID: row.RepeatingInvoiceID }
  x.invoices.push(inv)
  return inv
}
export function pay(x, inv, day, reference) {
  const amount = inv.AmountDue, p = { PaymentID: randomUUID(), Date: day, Amount: amount, Reference: reference, Status: 'AUTHORISED', PaymentType: 'ACCRECPAYMENT', Invoice: { InvoiceID: inv.InvoiceID, InvoiceNumber: inv.InvoiceNumber }, Account: { Code: '090' } }
  x.payments.push(p); inv.AmountPaid = two(cents(inv.AmountPaid) + cents(amount)); inv.AmountDue = 0; inv.Status = 'PAID'; inv.FullyPaidOnDate = day
  return p
}
/** Makes every bill due up to and including `today`; returns those that were mailed. */
export function runRepeating(x, today) {
  const made = []
  for (const row of x.repeating) while (row.Status !== 'DELETED' && row.Schedule.NextScheduledDate && row.Schedule.NextScheduledDate <= today) {
    const day = row.Schedule.NextScheduledDate
    made.push(makeBill(x, row, day))
    const next = nextDate(day, row.Schedule.Period, row.base ?? day)
    if (row.Schedule.EndDate && next > row.Schedule.EndDate) delete row.Schedule.NextScheduledDate
    else row.Schedule.NextScheduledDate = next
  }
  return made
}

const refuse = (status, message) => ({ status, body: { ErrorNumber: 10, Type: 'ValidationException', Message: message } })
const shown = ({ base, payLater, ...row }) => row
export function api(x, method, path, query, body, today) {
  const [, collection, id, sub] = path.split('/')
  const list = { RepeatingInvoices: x.repeating, Invoices: x.invoices, Payments: x.payments, CreditNotes: x.creditNotes, Contacts: x.contacts }[collection]
  if (collection === 'Organisation') return { status: 200, body: { Organisations: [{ Name: 'Kōwhai Ledger Office Ltd', BaseCurrency: 'NZD', CountryCode: 'NZ', TaxNumber: '123-456-789', SalesTaxBasis: 'INVOICE', Timezone: 'NEWZEALANDSTANDARDTIME' }] } }
  if (collection === 'Accounts') return { status: 200, body: { Accounts: [{ Code: '090', Name: 'Business bank account', Type: 'BANK' }, { Code: '200', Name: 'Sales', Type: 'REVENUE' }, { Code: '610', Name: 'Accounts Receivable', Type: 'CURRENT' }] } }
  if (collection === 'TaxRates') return { status: 200, body: { TaxRates: [{ Name: '15% GST on Income', TaxType: 'OUTPUT2', EffectiveRate: 15 }, { Name: 'Zero Rated', TaxType: 'ZERORATEDOUTPUT', EffectiveRate: 0 }, { Name: 'No GST', TaxType: 'NONE', EffectiveRate: 0 }] } }
  if (!list) return refuse(404, `The stand-in for Xero has no ${collection}. It has RepeatingInvoices, Invoices, Payments, CreditNotes, Contacts, Accounts, TaxRates and Organisation.`)
  const key = { RepeatingInvoices: 'RepeatingInvoiceID', Invoices: 'InvoiceID', Payments: 'PaymentID', CreditNotes: 'CreditNoteID', Contacts: 'ContactID' }[collection]
  const one = value => list.find(r => r[key] === value || value && (r.InvoiceNumber === value || r.CreditNoteNumber === value || r.AccountNumber === value))
  if (method === 'GET') {
    if (id) { const row = one(id); return row ? { status: 200, body: { [collection]: [shown(row)] } } : refuse(404, 'The resource you are looking for cannot be found') }
    let rows = list
    if (query.Statuses) rows = rows.filter(r => query.Statuses.split(',').includes(r.Status))
    if (query.ContactIDs) rows = rows.filter(r => query.ContactIDs.split(',').includes(r.Contact?.ContactID))
    if (query.InvoiceNumbers) rows = rows.filter(r => query.InvoiceNumbers.split(',').includes(r.InvoiceNumber))
    if (query.DateFrom) rows = rows.filter(r => r.Date >= query.DateFrom)
    if (query.DateTo) rows = rows.filter(r => r.Date <= query.DateTo)
    return { status: 200, body: { [collection]: rows.map(shown) } }
  }
  if (!['POST', 'PUT'].includes(method)) return refuse(405, 'Method not allowed')
  if (sub === 'Allocations' && collection === 'CreditNotes') {
    const note = one(id), results = []
    if (!note) return refuse(404, 'No such credit note')
    for (const a of body?.Allocations ?? [body]) {
      const inv = x.invoices.find(r => r.InvoiceID === a.Invoice?.InvoiceID || r.InvoiceNumber === a.Invoice?.InvoiceNumber), amount = cents(a.Amount)
      if (!inv || amount <= 0 || amount > cents(inv.AmountDue) || amount > cents(note.RemainingCredit)) return refuse(400, 'The amount is more than the invoice is due or the credit has left')
      inv.AmountCredited = two(cents(inv.AmountCredited) + amount); inv.AmountDue = two(cents(inv.AmountDue) - amount); note.RemainingCredit = two(cents(note.RemainingCredit) - amount)
      if (!cents(inv.AmountDue)) inv.Status = 'PAID'
      if (!cents(note.RemainingCredit)) note.Status = 'PAID'
      note.Allocations.push({ Date: a.Date ?? today, Amount: two(amount), Invoice: { InvoiceID: inv.InvoiceID, InvoiceNumber: inv.InvoiceNumber } }); results.push(note.Allocations.at(-1))
    }
    return { status: 200, body: { Allocations: results } }
  }
  const items = body?.[collection] ?? (Array.isArray(body) ? body : [body ?? {}]), out = []
  for (const item of items) {
    const found = one(id ?? item[key]) ?? (collection === 'Invoices' && item.InvoiceNumber ? one(item.InvoiceNumber) : undefined)
    const answer = change(x, collection, found, item, today)
    if (answer.status !== 200) return items.length > 1 ? { status: 400, body: { ...answer.body, Done: out.length, Failed: item } } : answer
    x.log.push({ day: today, method, collection, id: answer.row[key], status: answer.row.Status, number: answer.row.InvoiceNumber ?? answer.row.CreditNoteNumber })
    out.push(shown(answer.row))
  }
  return { status: 200, body: { [collection]: out } }
}
function contactOf(x, given) { const c = x.contacts.find(k => k.ContactID === given?.ContactID || k.Name === given?.Name || given?.AccountNumber && k.AccountNumber === given.AccountNumber); return c && { ContactID: c.ContactID, Name: c.Name, AccountNumber: c.AccountNumber } }
function change(x, collection, found, item, today) {
  const ok = row => ({ status: 200, row })
  if (collection === 'Contacts') {
    if (found) return ok(Object.assign(found, item))
    if (!item.Name) return refuse(400, 'The contact name must be specified.')
    if (x.contacts.some(k => k.Name === item.Name)) return refuse(400, `The contact name ${item.Name} is already assigned to another contact.`)
    const row = { ContactStatus: 'ACTIVE', IsCustomer: true, ...item, ContactID: randomUUID() }; x.contacts.push(row); return ok(row)
  }
  if (collection === 'RepeatingInvoices') {
    if (found) {
      if (item.Status !== 'DELETED') return refuse(400, 'A repeating invoice can only be deleted through the API. Create a new one instead.')
      found.Status = 'DELETED'; return ok(found)
    }
    const contact = contactOf(x, item.Contact), s = item.Schedule
    if (!contact) return refuse(400, 'Contact is required')
    if (!s?.Period || !['WEEKLY', 'MONTHLY'].includes(s.Unit) || !s.StartDate) return refuse(400, 'Schedule needs Period, Unit (WEEKLY or MONTHLY), DueDate, DueDateType and StartDate')
    if (s.StartDate < today) return refuse(400, 'StartDate cannot be in the past')
    if (!item.LineItems?.length) return refuse(400, 'One or more line items must be specified')
    const type = item.LineAmountTypes ?? 'Exclusive', a = amounts(item.LineItems.map(l => ({ Quantity: 1, TaxType: 'OUTPUT2', ...l })), type), id = randomUUID()
    const row = { Type: 'ACCREC', RepeatingInvoiceID: id, ID: id, Contact: contact, Reference: item.Reference ?? '', Status: item.Status ?? 'DRAFT', LineAmountTypes: type, ...a, CurrencyCode: 'NZD', Schedule: { DueDate: 14, DueDateType: 'DAYSAFTERBILLDATE', ...s, NextScheduledDate: s.NextScheduledDate ?? s.StartDate }, ApprovedForSending: item.ApprovedForSending ?? false, base: s.StartDate }
    x.repeating.push(row); return ok(row)
  }
  if (collection === 'Invoices') {
    if (found && (item.InvoiceID || !item.LineItems || found.InvoiceNumber === item.InvoiceNumber && item.Status)) {
      if (!item.LineItems) {
        if (item.Status === 'VOIDED') { if (cents(found.AmountPaid) || cents(found.AmountCredited)) return refuse(400, 'This document cannot be voided because it has payments or credits'); found.Status = 'VOIDED'; found.AmountDue = 0; return ok(found) }
        if (item.Status === 'DELETED' && found.Status === 'DRAFT') { found.Status = 'DELETED'; found.AmountDue = 0; return ok(found) }
        if (item.Status === 'AUTHORISED' && found.Status === 'DRAFT') { found.Status = 'AUTHORISED'; return ok(found) }
        if (item.Status) return refuse(400, `Invoice not of valid status for modification: it is ${found.Status}`)
        for (const f of ['Reference', 'DueDate', 'SentToContact']) if (item[f] !== undefined) found[f] = item[f]
        return ok(found)
      }
      if (found.Status !== 'DRAFT') return refuse(400, `Invoice # must be unique. ${found.InvoiceNumber} exists with status ${found.Status}`)
      Object.assign(found, amounts(item.LineItems.map(l => ({ Quantity: 1, TaxType: 'OUTPUT2', ...l })), item.LineAmountTypes ?? found.LineAmountTypes)); found.AmountDue = found.Total; if (item.Status) found.Status = item.Status
      return ok(found)
    }
    const contact = contactOf(x, item.Contact)
    if (!contact) return refuse(400, 'A Contact must be specified for this type of transaction')
    if (!item.LineItems?.length) return refuse(400, 'One or more line items must be specified')
    if (item.InvoiceNumber && x.invoices.some(r => r.InvoiceNumber === item.InvoiceNumber)) return refuse(400, `Invoice # must be unique. ${item.InvoiceNumber} is used`)
    const type = item.LineAmountTypes ?? 'Exclusive', a = amounts(item.LineItems.map(l => ({ Quantity: 1, TaxType: 'OUTPUT2', ...l, keepTax: l.TaxAmount !== undefined })), type)
    const row = { Type: 'ACCREC', InvoiceID: randomUUID(), InvoiceNumber: item.InvoiceNumber ?? `INV-${++x.seq}`, Reference: item.Reference ?? '', Contact: contact, Date: item.Date ?? today, DueDate: item.DueDate ?? item.Date ?? today, LineAmountTypes: type, ...a, CurrencyCode: item.CurrencyCode ?? 'NZD', Status: item.Status ?? 'DRAFT', AmountPaid: 0, AmountCredited: 0, AmountDue: a.Total, SentToContact: item.SentToContact ?? false }
    x.invoices.push(row); return ok(row)
  }
  if (collection === 'Payments') {
    if (found) { if (item.Status !== 'DELETED') return refuse(400, 'A payment can only be deleted'); const inv = x.invoices.find(r => r.InvoiceID === found.Invoice.InvoiceID); found.Status = 'DELETED'; inv.AmountPaid = two(cents(inv.AmountPaid) - cents(found.Amount)); inv.AmountDue = two(cents(inv.AmountDue) + cents(found.Amount)); inv.Status = 'AUTHORISED'; return ok(found) }
    const inv = x.invoices.find(r => r.InvoiceID === item.Invoice?.InvoiceID || item.Invoice?.InvoiceNumber && r.InvoiceNumber === item.Invoice.InvoiceNumber)
    if (!inv) return refuse(400, 'The payment needs an invoice. Money for no invoice is an overpayment: this stand-in keeps it as a credit note or leaves it on the bank statement.')
    if (inv.Status !== 'AUTHORISED') return refuse(400, `Payments can only be made against Authorised documents; ${inv.InvoiceNumber} is ${inv.Status}`)
    if (!(cents(item.Amount) > 0) || cents(item.Amount) > cents(inv.AmountDue)) return refuse(400, `Payment amount exceeds the amount outstanding on this document (${inv.AmountDue})`)
    const p = { PaymentID: randomUUID(), Date: item.Date ?? today, Amount: two(cents(item.Amount)), Reference: item.Reference ?? '', Status: 'AUTHORISED', PaymentType: 'ACCRECPAYMENT', Invoice: { InvoiceID: inv.InvoiceID, InvoiceNumber: inv.InvoiceNumber }, Account: item.Account ?? { Code: '090' } }
    x.payments.push(p); inv.AmountPaid = two(cents(inv.AmountPaid) + cents(p.Amount)); inv.AmountDue = two(cents(inv.AmountDue) - cents(p.Amount)); if (!cents(inv.AmountDue)) { inv.Status = 'PAID'; inv.FullyPaidOnDate = p.Date }
    return ok(p)
  }
  if (found) { if (item.Status === 'VOIDED' && !found.Allocations.length) { found.Status = 'VOIDED'; found.RemainingCredit = 0; return ok(found) } return refuse(400, 'Credit note cannot be changed') }
  const contact = contactOf(x, item.Contact)
  if (!contact || !item.LineItems?.length) return refuse(400, 'A credit note needs a Contact and LineItems')
  const type = item.LineAmountTypes ?? 'Exclusive', a = amounts(item.LineItems.map(l => ({ Quantity: 1, TaxType: 'OUTPUT2', ...l })), type)
  const row = { Type: 'ACCRECCREDIT', CreditNoteID: randomUUID(), CreditNoteNumber: item.CreditNoteNumber ?? `CN-${String(x.creditNotes.length + 1).padStart(4, '0')}`, Reference: item.Reference ?? '', Contact: contact, Date: item.Date ?? today, LineAmountTypes: type, ...a, Status: item.Status ?? 'AUTHORISED', RemainingCredit: a.Total, Allocations: [] }
  x.creditNotes.push(row); return ok(row)
}
