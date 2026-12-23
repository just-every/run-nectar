// NEC-11: a bank statement against the invoices it pays. Reading matches only.
// Recording saves the clear lines, and the lines a person answered, as ordinary
// bank transfers with their allocations, all in one transaction.
import type { Bindings } from '../auth.server'
import { actorLabel, requireCapability, requireRead, type Actor } from './actor'
import { matchLines, openBills, type Answer, type Bill, type Match } from './bank-matching'
import { arrivedFrom, bankWords, FROM_LINE, lineEvidence, lineReference } from './bank-reference'
import { readStatement, type DateOrder, type Statement, type StatementOptions } from './bank-statement'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, commit, guard, insist, NectarError, newId, parseJson, stmt, type Audit, type Row } from './core'
import { billingCurrency, customerCurrencyGuard } from './currency'
import { addDays, localDate, today } from './dates'
import { plainMoney } from './decimal'
import { chargeUnresolvedSql } from './invoice-voids'
import { statedDay } from './money-back'
import { invoicePageTakingSql } from './payment-links-invoice'
import { cardTakenOutside } from './payment-mode'
import { allocationFactStatements, BALANCE_SQL, paymentFactStatement, UNALLOCATED_SQL } from './receivables'

export interface StatementInput { content: string; currency?: string; account?: string; dateOrder?: DateOrder; columns?: StatementOptions['columns']; answers?: Answer[] }
/** One call records at most this many lines, so each stays one transaction. */
export const MAX_RECORDED = 60
const NOT_CUSTOMER_MONEY = 'not-customer-money'
const lineKey = (line: string) => `bank-line:${line}`

const moneyIn = (own: string) => (minor: number, currency = own) => `${currency} ${plainMoney(minor)}`

async function books(env: Bindings, statement: Statement) {
  const { timezone } = await requireBusiness(env), { currency } = statement, live = `c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=c.id)`
  const [bills, payers, received, known, work] = await Promise.all([
    all(env, `SELECT * FROM (SELECT i.id,i.number,i.customer_id,i.currency,c.name,i.issue_date,i.due_date,${BALANCE_SQL} AS balance,(SELECT MIN(period_start) FROM nc_invoice_lines WHERE invoice_id=i.id) AS service_from,
        EXISTS(SELECT 1 FROM nc_invoice_partial_reservations r WHERE r.invoice_id=i.id) OR ${invoicePageTakingSql('i.id')} OR ${chargeUnresolvedSql('i.id')} AS reserved
      FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
      WHERE i.status='issued' AND i.number IS NOT NULL AND ${live})
      WHERE balance>0 OR issue_date>=? ORDER BY due_date,number`, addDays(statement.from, -180)),
    all(env, `SELECT c.id,c.name,c.currency,(SELECT json_group_array(name) FROM nc_contacts WHERE customer_id=c.id) AS also
      FROM nc_customers c WHERE ${live} ORDER BY c.id`),
    all(env, `SELECT p.id,p.customer_id,p.currency,p.received_on,p.amount_cents,p.reference,p.evidence,p.method,(SELECT json_group_array(invoice_id) FROM nc_allocations WHERE payment_id=p.id) AS bills,
        (SELECT json_group_array(customer_id) FROM nc_payment_moves WHERE payment_id=p.id) AS was,${UNALLOCATED_SQL} AS held,
        (SELECT json_group_array(json_object('amount',e.amount_cents,'at',e.created_at,'day',${statedDay('q')})) FROM nc_balance_entries e JOIN nc_balance_requests q ON q.id=e.request_id WHERE e.kind='return' AND e.payment_id=p.id) AS from_credit,
        (SELECT json_group_array(json_object('amount',amount_cents,'date',json_extract(quote_json,'$.paymentReturn.returnedOn'))) FROM nc_invoice_refunds
          WHERE payment_id=p.id AND status='completed' AND json_type(quote_json,'$.paymentReturn')='object') AS from_bill
      FROM nc_payments p JOIN nc_customers c ON c.id=p.customer_id
      WHERE p.received_on>=? AND p.recorded_by<>'' AND (p.method<>'card_external' OR ${cardTakenOutside('p')}) AND ${live} ORDER BY p.received_on,p.id`, addDays(statement.from, -400)),
    all(env, 'SELECT source_key_hash,record_id FROM nc_remittance_source_keys WHERE source_key_hash IN (SELECT value FROM json_each(?))', JSON.stringify(statement.lines.map(line => lineKey(line.id)))),
    all(env, `SELECT legal_name AS words FROM nc_business UNION SELECT l.description FROM nc_invoice_lines l JOIN nc_invoices i ON i.id=l.invoice_id JOIN nc_customers c ON c.id=i.customer_id
      WHERE i.status='issued' AND i.issue_date>=? AND ${live}`, addDays(statement.from, -180)),
  ])
  const bill = (row: Row): Bill => ({ id: row.id, number: row.number, customer: row.customer_id, customerName: row.name, issued: row.issue_date, due: row.due_date, balance: row.balance, ...(row.service_from ? { from: row.service_from } : {}), ...(row.currency === currency ? {} : { currency: row.currency }), ...(row.reserved ? { held: 'an online payment for it is under way' } : {}) })
  const payer = (row: Row) => ({ id: row.id, name: row.name, also: parseJson<string[]>(row.also, []) })
  const money = (row: Row) => {
    const line = row.evidence.startsWith(FROM_LINE)
    const back = [...parseJson<{ amount: number; date: string }[]>(row.from_bill, []), ...parseJson<{ amount: number; at: number; day: string | null }[]>(row.from_credit, []).map(({ amount, at, day }) => ({ amount, date: day ?? localDate(at, timezone), dayUnknown: !day }))]
    return { held: row.held, back, id: row.id, customer: row.customer_id, date: row.received_on, amount: row.amount_cents, text: line ? bankWords(row.reference) : row.reference, line: line ? row.evidence.slice(FROM_LINE.length, FROM_LINE.length + 20) : null, bills: parseJson<string[]>(row.bills, []), was: parseJson<string[]>(row.was, []), ...(row.method === 'card_external' ? { card: true } : {}) }
  }
  const [mine, others] = [true, false].map(side => (rows: Row[]) => rows.filter(row => (row.currency === currency) === side))
  return {
    currency, work: work.map(row => row.words as string).filter(Boolean),
    bills: mine(bills).map(bill), payers: mine(payers).map(payer), received: mine(received).map(money),
    foreign: { bills: others(bills).map(bill), payers: others(payers).map(payer), received: others(received).map(row => {
      const arrived = arrivedFrom(row.evidence)
      return { ...money(row), amount: arrived?.currency === currency ? arrived.amount : null }
    }) },
    known: new Map(known.map(row => [row.source_key_hash.slice(lineKey('').length), row.record_id === NOT_CUSTOMER_MONEY ? null : row.record_id])),
    money: moneyIn(currency),
  }
}

export async function matchStatement(env: Bindings, actor: Actor, input: StatementInput) {
  for (const family of ['customers', 'invoices', 'payments'] as const) requireRead(actor, family)
  const business = await requireBusiness(env), currency = billingCurrency(input.currency, billingCurrency(business.currency))
  const statement = await readStatement(input.content, {
    currency, account: input.account, dateOrder: input.dateOrder, columns: input.columns, today: today(business.timezone, clockInstant(env)),
    usualDateOrder: currency === 'USD' ? 'MDY' : currency === 'CAD' ? null : 'DMY',
  })
  const answers = input.answers ?? []
  insist(new Set(answers.map(answer => answer.line)).size === answers.length, 'answer_repeated')
  const held = await books(env, statement), lines = matchLines(statement.lines, held, answers)
  const known = new Set(statement.lines.map(line => line.id))
  // Money that names nobody may have paid one of these, so whoever settles the questions sees them.
  const otherCurrencyBills = lines.some(line => line.status === 'question') ? openBills(held.foreign.bills.filter(bill => bill.balance > 0)) : []
  return { statement, lines, answers, otherCurrencyBills, unknownAnswers: answers.filter(answer => !known.has(answer.line)).map(answer => answer.line) }
}
export type Matched = Awaited<ReturnType<typeof matchStatement>>

/** What one recording call would save: the clear lines first in date order, then what is left for another call.
 *  The company's limits are in one currency, so one call settles bills in one: the statement's own first. */
export function recordable({ statement, lines, answers }: Matched) {
  const said = new Set(answers.filter(answer => answer.notCustomerMoney).map(answer => answer.line))
  const all = lines.filter(line => line.status === 'clear').sort((a, b) => a.date.localeCompare(b.date)), settles = (line: Match) => line.pays[0]?.currency ?? statement.currency
  const currency = all.some(line => settles(line) === statement.currency) || !all.length ? statement.currency : settles(all[0])
  const clear = all.filter(line => settles(line) === currency).slice(0, MAX_RECORDED)
  const total = clear.reduce((sum, line) => sum + (currency === statement.currency ? line.amount : line.pays.reduce((n, pay) => n + pay.amount, 0)), 0)
  return { clear, currency, total, later: all.length - clear.length, dismissed: lines.filter(line => line.status === 'not_customer_money' && said.has(line.id)) }
}

export async function recordStatement(env: Bindings, actor: Actor, matched: Matched, requestedFor: string) {
  requireCapability(actor, 'receivables')
  const { clear, currency, dismissed } = recordable(matched), { account } = matched.statement, crossed = currency !== matched.statement.currency
  const statements: D1PreparedStatement[] = [], audits: Audit[] = [], payments = new Map<string, string[]>()
  const claim = (line: Match, record: string) => stmt(env, 'INSERT INTO nc_remittance_source_keys(source_key_hash,payload_hash,record_id) VALUES(?,?,?)', lineKey(line.id), String(line.amount), record)
  for (const line of clear) {
    // A payment belongs to one customer, so a transfer that covers two becomes two payments.
    const owners = [...new Set(line.customer ? [line.customer.id] : line.pays.map(pay => pay.customer))], ids: string[] = []
    for (const customer of owners) {
      const pays = line.pays.filter(pay => pay.customer === customer), amount = pays.reduce((sum, pay) => sum + pay.amount, 0) + (owners.length === 1 ? line.left : 0)
      const paymentId = newId(), reference = lineReference(line.text, line.id), arrived = crossed ? { currency: matched.statement.currency, amount: line.amount } : undefined
      ids.push(paymentId)
      statements.push(
        guard(env, 'customer_erased', 'EXISTS(SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL)', customer), customerCurrencyGuard(env, customer, currency),
        paymentFactStatement(env, actor, { paymentId, customerId: customer, amountCents: amount, receivedOn: line.date, method: 'bank_transfer', reference, evidence: lineEvidence(line.id, account, arrived), currency }),
      )
      audits.push({ actor: actorLabel(actor), action: 'payment.record', subject: paymentId, detail: { customer, amount, ...(arrived ? { currency, arrived } : {}), received: line.date, method: 'bank_transfer', reference, bankLine: line.id, why: line.why, requestedFor } })
      for (const pay of pays) {
        const id = newId()
        statements.push(guard(env, 'bank_match_changed', `NOT EXISTS(SELECT 1 FROM nc_invoices i WHERE i.id=? AND (${invoicePageTakingSql('i.id')} OR ${chargeUnresolvedSql('i.id')}))`, pay.bill), ...allocationFactStatements(env, actor, paymentId, { id: pay.bill }, pay.amount, id))
        audits.push({ actor: actorLabel(actor), action: 'payment.allocate', subject: id, detail: { payment: reference, invoice: pay.number, amount: pay.amount } })
      }
    }
    statements.push(claim(line, ids[0])); payments.set(line.id, ids)
  }
  for (const line of dismissed) {
    statements.push(claim(line, NOT_CUSTOMER_MONEY))
    audits.push({ actor: actorLabel(actor), action: 'bank.line.dismiss', subject: line.id, detail: { amount: line.amount, currency: matched.statement.currency, received: line.date, text: line.text, requestedFor } })
  }
  if (statements.length) {
    try { await commit(env, statements, audits) } catch (error) {
      // Another call recorded a line, or a bill changed, after this statement was matched.
      if (error instanceof NectarError && ['already_exists', 'exceeds_balance', 'invoice_partial_reserved', 'customer_erased', 'currency_mismatch'].includes(error.code)) throw new NectarError('bank_match_changed', 409)
      throw error
    }
  }
  return payments
}
