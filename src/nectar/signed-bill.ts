// A bill another tool states in full: who agreed, to what, with which tax, to
// which total, under a reference that lasts. Any tool that keeps signed offers
// or orders can send it. Nectar still rates it itself and compares the two.
import type { Bindings } from '../auth.server'
import { savedTaxPolicy, type Business } from './business'
import { all, fingerprint, insist, newId, one, parseJson, type Row } from './core'
import { newCustomer } from './customers'
import { requireDate } from './dates'
import { cents, micros, plainMoney, roundHalfAway, SCALE } from './decimal'
import { Input } from './input'
import { CANCELLED } from './planned-bill-sql'

const BILL = ['reference', 'source', 'customer', 'currency', 'lines', 'tax', 'total', 'service_date', 'due_date', 'replaces', 'tax_on_top', 'tax_note']
const SOURCE = ['agreement', 'revision', 'stage', 'title', 'signed_on', 'changes', 'also_billed']
const CUSTOMER = ['external_id', 'name', 'billing_email', 'address', 'language', 'tax_exempt', 'tax_exempt_ref', 'tax_country', 'tax_number', 'tax_destination_state']

const object = (value: unknown, code: string, names: string[]) => {
  insist(value && typeof value === 'object' && !Array.isArray(value), code)
  const input = Input.of(value as Row)
  input.only(names)
  return input
}

/** Amounts that already contain tax at one rate, without it. The tax is taken out of the whole once, so nothing is lost to rounding. */
function withoutTax(gross: number[], rate: string) {
  const whole = gross.reduce((sum, amount) => sum + amount, 0), full = 100n * SCALE
  const net = (amount: number) => Number(roundHalfAway(BigInt(amount) * full, full + micros(rate)))
  const amounts = gross.map(net), subtotal = net(whole)
  // The largest line takes the odd cents, so a very small one never turns to zero.
  amounts[amounts.indexOf(Math.max(...amounts))] += subtotal - amounts.reduce((sum, amount) => sum + amount, 0)
  return { amounts, taxCents: whole - subtotal }
}

/** The stated bill, checked against itself. A repeat is compared on the agreed facts, never on the dates or answers added to it. */
export async function signedBill(stated: unknown) {
  const input = object(stated, 'invalid_bill', BILL)
  const reference = input.text('reference', { max: 120 })
  let lines = input.json('lines')
  insist(Array.isArray(lines) && lines.length > 0 && lines.length <= 20, 'invoice_lines_required')
  const from = object(input.json('source'), 'invalid_bill_source', SOURCE), revision = from.json('revision'), also = from.has('also_billed') ? from.json('also_billed') : []
  insist(Number.isSafeInteger(revision) && (revision as number) > 0, 'invalid_bill_source')
  insist(Array.isArray(also) && also.every(value => typeof value === 'string'), 'invalid_bill_source')
  const source = { agreement: from.text('agreement', { max: 120 }), revision: revision as number, stage: from.text('stage', { max: 200, optional: true }), title: from.text('title', { max: 200, optional: true }),
    signedOn: from.has('signed_on') ? requireDate(from.text('signed_on', { max: 10 }), 'signed_on') : null, changes: from.text('changes', { max: 120, optional: true }) || null }
  const party = object(input.json('customer'), 'invalid_new_customer', [...CUSTOMER, 'id', 'create'])
  const { id: _id, create: _create, ...facts } = input.json('customer') as Row
  const customer = { external_id: party.text('external_id', { max: 80 }), name: party.text('name', { max: 160 }), billing_email: party.text('billing_email', { max: 200 }).toLowerCase() }
  let read = lines.map(line => object(line, 'invalid_invoice_line', ['description', 'amount', 'taxable']))
  // Tax treatment is the company's fact. An agent states it; Nectar never assumes it.
  for (const line of read) { insist(line.has('taxable'), 'missing_taxable'); insist(typeof line.json('taxable') === 'boolean', 'invalid_taxable') }
  let tax: { label: string; rate: string; amountCents: number } | null = null
  if (input.has('tax')) {
    const stated = object(input.json('tax'), 'invalid_bill_tax', ['label', 'rate', 'amount', 'included']), rate = stated.text('rate', { max: 12 }), label = stated.text('label', { max: 60, optional: true })
    insist(/^\d{1,3}(\.\d{1,6})?$/.test(rate), 'invalid_bill_tax')
    if (stated.has('included')) {
      // The other tool knows only the amount with tax in it. Nectar takes the tax out at the stated rate; the total stays as signed.
      insist(stated.json('included') === true && !stated.has('amount') && (lines as Row[]).every(line => line.taxable), 'invalid_bill_tax')
      const split = withoutTax((lines as Row[]).map((_, index) => cents(read[index].text('amount', { max: 20 }))), rate)
      lines = (lines as Row[]).map((line, index) => ({ ...line, amount: plainMoney(split.amounts[index]) }))
      read = (lines as Row[]).map(line => Input.of(line))
      tax = { label, rate, amountCents: split.taxCents }
    } else {
      const amount = stated.text('amount', { max: 20 })
      tax = { label, rate, amountCents: /^0(\.0{1,2})?$/.test(amount) ? 0 : cents(amount) }
    }
  }
  const subtotalCents = read.reduce((sum, line) => sum + cents(line.text('amount', { max: 20 })), 0), totalCents = cents(input.text('total', { max: 20 }))
  insist(subtotalCents + (tax?.amountCents ?? 0) === totalCents, 'bill_does_not_add_up', 400, { lines_cents: subtotalCents, tax_cents: tax?.amountCents ?? 0, total_cents: totalCents })
  insist(input.has('due_date'), 'missing_due_date')
  const currency = input.text('currency', { max: 3 }), replaces = input.text('replaces', { max: 100, optional: true }) || null, onTop = input.has('tax_on_top') && input.flag('tax_on_top')
  insist(!onTop || !tax, 'unexpected_input')
  // Printed words, not an agreed amount, so a bill sent earlier without them is still the same bill.
  const taxNote = input.text('tax_note', { max: 400, optional: true })
  const request = { reference, customer: null, new_customer: null, lines: lines as Row[], due_date: requireDate(input.text('due_date', { max: 10 }), 'due_date'),
    service_date: input.has('service_date') ? requireDate(input.text('service_date', { max: 10 }), 'service_date') : null, currency, revises: replaces,
    signed: { source, customer, subtotalCents, tax, totalCents, ...(taxNote ? { taxNote } : {}), ...(onTop ? { taxOnTop: true } : {}) } }
  const key = await fingerprint({ reference, currency, lines, tax, totalCents, agreement: source.agreement, revision: source.revision, customer: customer.external_id, ...(onTop ? { onTop } : {}), ...(replaces ? { replaces } : {}) })
  return { request, key, alsoBilled: also as string[], party: { id: party.text('id', { max: 100, optional: true }) || null, create: party.has('create') && party.flag('create'), facts } }
}

export type SignedBill = Awaited<ReturnType<typeof signedBill>>

const BILLS = `nc_proposals WHERE json_extract(payload_json,'$.one_off_invoice')=1 AND status<>'rejected' AND NOT ${CANCELLED}`

/** The one customer a bill is for: the one named, the one already known by this external ID or an earlier bill, or a new one nobody else could be. */
export async function billCustomer(env: Bindings, business: Business, { request, party }: SignedBill): Promise<{ customer: Row; created: boolean }> {
  const { customer } = request.signed, active = "SELECT * FROM nc_customers WHERE status='active' AND erased_at IS NULL AND"
  if (party.id) {
    const named = await one(env, `${active} (id=? OR external_id=?) ORDER BY id=? DESC LIMIT 1`, party.id, party.id, party.id)
    insist(named, 'customer_not_found', 404)
    return { customer: named, created: false }
  }
  const known = await one(env, `${active} external_id=?`, customer.external_id)
  if (known) return { customer: known, created: false }
  const earlier = await one(env, `SELECT json_extract(payload_json,'$.customer') AS customer,json_extract(payload_json,'$.new_customer') AS made FROM ${BILLS}
    AND json_extract(payload_json,'$.signed.customer.external_id')=? ORDER BY created_at DESC,rowid DESC LIMIT 1`, customer.external_id)
  const billed = earlier && await one(env, `${active} id=?`, earlier.customer)
  if (billed) return { customer: billed, created: false }
  // Two waiting bills for one new customer create that customer once.
  if (earlier?.made) return { customer: parseJson<Row>(earlier.made, {}), created: true }
  if (!party.create) {
    const alike = await all(env, `SELECT id,external_id,name,billing_email FROM (${active} (lower(billing_email)=? OR lower(name)=lower(?))) ORDER BY name,id LIMIT 5`, customer.billing_email, customer.name)
    insist(!alike.length, 'customer_may_exist', 409, { candidates: alike })
  }
  const input = Input.of({ ...party.facts, currency: request.currency ?? business.currency })
  return { customer: await newCustomer(env, input, newId()), created: true }
}

/** Bills already made for the same agreement under another revision, and for the agreement this one changes. */
export async function relatedBills(env: Bindings, { request, alsoBilled }: SignedBill) {
  const { source } = request.signed
  const rows = await all(env, `SELECT p.id AS proposal,json_extract(p.payload_json,'$.reference') AS reference,json_extract(p.payload_json,'$.signed.source.agreement') AS agreement,
      json_extract(p.payload_json,'$.signed.source.revision') AS revision,p.status,
      (SELECT b.status FROM nc_planned_bills b WHERE b.proposal_id=p.id) AS planned,(SELECT b.issue_on FROM nc_planned_bills b WHERE b.proposal_id=p.id) AS issue_on,json_extract(p.payload_json,'$.signed.totalCents') AS total_cents,json_extract(p.payload_json,'$.currency') AS currency
    FROM ${BILLS.replaceAll('nc_proposals.', 'p.').replace('nc_proposals', 'nc_proposals p')} AND json_extract(p.payload_json,'$.signed.source.agreement') IN (?,?) ORDER BY p.created_at,p.id`, source.agreement, source.changes)
  const other = rows.filter(row => row.agreement === source.agreement && row.revision !== source.revision)
  insist(other.every(row => alsoBilled.includes(row.reference)), 'other_revision_billed', 409, { already_billed: other })
  return { otherRevision: other, original: rows.filter(row => row.agreement === source.changes) }
}

/** Why the signed tax and Nectar's own do not fit. A rate nobody signed never fits, even where a small amount rounds the same. */
function taxMisfit(signed: SignedBill['request']['signed'], rating: { taxCents: number; totalCents: number; tax: Row }) {
  const { tax } = rating, stated = signed.tax && micros(signed.tax.rate) > 0n && (signed.tax.amountCents > 0 || tax.taxableBaseCents > 0) ? signed.tax : null
  if (signed.taxOnTop) return tax.mode === 'no_tax' ? 'policy_has_no_tax_to_add' : null
  if (stated) {
    if (tax.mode === 'no_tax') return 'policy_charges_no_tax'
    if (tax.exempt) return 'customer_is_exempt'
    if (tax.reverseCharge) return 'reverse_charge_applies'
    if (tax.rate && micros(tax.rate) !== micros(stated.rate)) return 'policy_has_another_rate'
  }
  return rating.totalCents === signed.totalCents ? null : !stated && rating.taxCents ? 'offer_states_no_tax' : 'tax_amount_differs'
}

/** Nectar's own total beside the signed one. They are equal at the signed rate, or this bill is not made. */
export function comparedTotal(signed: SignedBill['request']['signed'], rating: { subtotalCents: number; taxCents: number; totalCents: number; tax: Row }, business: Business) {
  const own = { rate: rating.tax.rate ?? null, rule: rating.tax.rule ?? null, tax_cents: rating.taxCents, total_cents: rating.totalCents }, why = taxMisfit(signed, rating)
  insist(!why, 'signed_total_differs', 409, { why,
    signed: { ...(signed.tax?.label ? { label: signed.tax.label } : {}), rate: signed.tax?.rate ?? null, tax_cents: signed.tax?.amountCents ?? null, total_cents: signed.totalCents }, nectar: own, saved_policy: savedTaxPolicy(business) })
  const ownTax = rating.tax.ownTaxCents as number | undefined
  // Without a day of signing nobody said the buyer signed, so the page does not say it either.
  const [did, word, same] = signed.source.signedOn ? ['The buyer signed', 'signed', 'what the buyer signed'] : ['The agreement names', 'agreed', 'the agreed amount sent with this bill']
  return signed.taxOnTop && !rating.taxCents ? { equal: true, note: `${did} an amount that states no tax. This company adds none to this bill, so the total is exactly ${same}.` }
    : signed.taxOnTop ? { equal: false, note: `${did} an amount that states no tax. This company’s tax is added on top, so the buyer is asked for more than the ${word} figure.` }
    : ownTax === undefined ? { equal: true, note: `The total is exactly ${same}.` }
      : { equal: true, ownTaxCents: ownTax, note: `The total is exactly ${same}. Rounding this bill alone would give another tax amount, so the ${word} tax is used.` }
}
