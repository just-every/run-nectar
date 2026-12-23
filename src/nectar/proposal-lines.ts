// An evening's work on one page: every new bill and card payment that waits for
// a yes, line by line. Each answer goes through the ordinary decision of its own
// proposal, in a transaction of its own, so a line that cannot be done never
// holds back the others and nothing is ever done twice.
import type { Bindings } from '../auth.server'
import { requireCapability, requireMember, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { planBills } from './bill-plans'
import { all, fingerprint, insist, NectarError, now, one, parseJson, type Row } from './core'
import { Input } from './input'
import { deliverOneOffInvoice, oneOffInvoiceState } from './invoice-proposals'
import { cardTakenOutside } from './payment-mode'
import { ONE_PER_PLAN } from './planned-bill-sql'
import { decide, proposalDetail } from './proposals'
import { keepAside, WHOLE } from './set-aside'

export const WAITING_PATH = '/app/proposals/waiting'
/** What one person reads at once, and one request can finish. */
const PROPOSALS_A_PAGE = 20
const WAITS = `(json_extract(payload_json,'$.one_off_invoice')=1 OR json_extract(payload_json,'$.card_payments')=1) AND ${ONE_PER_PLAN}`

/** The card payment said with a bill, or with any bill of its plan. */
const saidCards = (p: Row): Row[] => p.bills ? p.bills.flatMap((bill: Row) => bill.cardPayment ? [bill.cardPayment] : []) : p.cardPayment ? [p.cardPayment] : []

/** What a yes to a bill covers: all the page showed of it and of every other bill of its plan, and whether somebody had
 * set it aside. What other lines wait with the same receipt is left out, because an answer to one of them in the same
 * save changes it. Each part has its own mark, so an answer that comes too late can say which one is different. */
const shown = async (p: Row) => {
  const cards = saidCards(p).map(({ sharedReceipt: _, next: __, ...card }) => card), bills = p.bills?.map(({ cardPayment: _, ...bill }: Row) => bill)
  return (await Promise.all([bills ? [p.impact, bills] : p.impact, cards.length ? cards : null, p.setAside ?? null].map(part => fingerprint(part)))).join('_')
}
const PARTS = ['what the bill says is different now', 'its card payment is different now', 'somebody set it aside or changed that']
const different = (seen: string, now: string) => { const was = seen.split('_'), is = now.split('_'); return PARTS.filter((_, index) => was[index] !== is[index]).join(', and ') }

export interface Slip { reference: string; amountCents: number; customer: string; waits: boolean }
export interface CardDay { day: string; currency: string; waitingCents: number; recordedCents: number; slips: Slip[] }

/** Card money per day, as a card machine lists it: what these lines would record and what is already recorded for that day. */
async function cardDays(env: Bindings, bills: Row[], lists: Row[]): Promise<CardDay[]> {
  const waits = [...bills.flatMap(p => saidCards(p).filter(card => card.state === 'waiting').map((card): Row => ({ ...card, currency: p.impact.invoice.currency, customerName: p.impact.invoice.customer.name }))),
    ...lists.flatMap(p => p.cardPayments.filter((line: Row) => line.state === 'fits'))].map((line: Row) => ({ day: line.receivedOn, currency: line.currency, reference: line.reference, amountCents: line.amountCents, customer: line.customerName, waits: true }))
  if (!waits.length) return []
  const recorded = await all(env, `SELECT p.received_on AS day,p.currency,p.reference,p.amount_cents AS amountCents,c.name AS customer FROM nc_payments p JOIN nc_customers c ON c.id=p.customer_id
    WHERE p.received_on IN (SELECT value FROM json_each(?)) AND ${cardTakenOutside('p')} AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=p.id)`, JSON.stringify([...new Set(waits.map(line => line.day))]))
  const lines = [...waits, ...recorded.map(row => ({ ...row, waits: false }) as typeof waits[number])], sum = (rows: Slip[]) => rows.reduce((total, row) => total + row.amountCents, 0)
  return [...new Set(waits.map(line => `${line.day} ${line.currency}`))].sort().map(key => {
    const slips = lines.filter(line => `${line.day} ${line.currency}` === key).sort((a, b) => a.reference.localeCompare(b.reference, 'en', { numeric: true }))
    return { day: slips[0].day, currency: slips[0].currency, waitingCents: sum(slips.filter(slip => slip.waits)), recordedCents: sum(slips.filter(slip => !slip.waits)), slips: slips.map(({ reference, amountCents, customer, waits: waiting }) => ({ reference, amountCents, customer, waits: waiting })) }
  })
}

export async function waitingLines(env: Bindings, actor: Actor) {
  requireCapability(actor, 'read')
  // What somebody set aside comes last, so it never keeps new lines off the page.
  const waiting = await all(env, `SELECT id FROM nc_proposals WHERE status='pending' AND ${WAITS} ORDER BY result_json IS NOT NULL,created_at,rowid`)
  const read = await Promise.all(waiting.slice(0, PROPOSALS_A_PAGE).map(row => proposalDetail(env, actor, row.id)))
  const proposals = await Promise.all(read.map(async p => p.payload.one_off_invoice ? { ...p, seen: await shown(p) } : p)) as Row[]
  const decided = await all(env, `SELECT p.id,p.title,p.status,p.decided_by,p.decision_note,p.result_json,json_extract(p.payload_json,'$.bill_plan') AS plan,json_extract(p.payload_json,'$.card_payment.reference') AS card,i.id AS invoice,i.number,i.status AS invoice_status,CASE WHEN i.status='issued' THEN ${BALANCE_SQL} END AS balance_cents,i.currency,
      (SELECT SUM(a.amount_cents) FROM nc_allocations a JOIN nc_payments x ON x.id=a.payment_id WHERE a.invoice_id=i.id AND x.reference=json_extract(p.payload_json,'$.card_payment.reference')) AS card_cents
    FROM nc_proposals p LEFT JOIN nc_invoices i ON i.id=json_extract(p.result_json,'$.invoice') WHERE p.status<>'pending' AND p.decided_at>? AND p.id IN (SELECT id FROM nc_proposals WHERE ${WAITS}) ORDER BY p.decided_at DESC,p.rowid DESC LIMIT 40`, now() - 86_400_000)
  const bills = proposals.filter(p => p.payload.one_off_invoice), lists = proposals.filter(p => p.payload.card_payments)
  return { bills, lists, days: await cardDays(env, bills, lists), more: waiting.length - read.length,
    decided: await Promise.all(decided.map(async ({ result_json, ...row }): Promise<Row> => ({ ...row, payments: parseJson<Row | null>(result_json, null)?.payments ?? null, bills: row.plan ? await planBills(env, row.plan) : null }))) }
}

interface Said { line: string; seen: string; answer: string; why: string }

const billState = async (env: Bindings, id: string, invoice: string, extra: Row = {}): Promise<Row> => {
  const { invoiceState } = await oneOffInvoiceState(env, invoice)
  return { proposal: id, state: invoiceState?.status === 'issued' ? 'issued' : 'not_issued', ...(invoiceState?.number ? { number: invoiceState.number, owed_cents: invoiceState.balanceCents } : {}), ...(invoiceState ? { url: invoiceState.url } : {}), ...extra }
}

/** A plan is approved as a whole. Its bills due today are issued by that yes, and each later one on its own day. */
const planState = (id: string, plan: string, bills: Row[], extra: Row = {}): Row => {
  const held = bills.filter(bill => bill.status === 'held')
  return { proposal: id, state: held.length ? 'not_issued' : bills.some(bill => bill.status === 'planned') ? 'planned' : 'issued', plan, bills: bills.map(({ reference, status, issueOn, totalCents }) => ({ reference, status, issue_on: issueOn, total_cents: totalCents })),
    ...(held.length ? { code: held[0].reason } : {}), ...extra }
}

/** One bill, or one plan of bills. A yes is used only while it is what the page showed. Sent twice, or after a lost answer, it finishes
 * what the first one began and answers with the same bill. */
async function decideBill(env: Bindings, actor: Actor, id: string, said: Said): Promise<Row> {
  const refused = (code: string): Row => ({ proposal: id, state: 'refused', code })
  for (let tries = 1; ; tries++) {
    try {
      const p = await proposalDetail(env, actor, id)
      if (p.status === 'rejected') return { proposal: id, state: said.answer === 'no' ? 'rejected' : 'already_rejected' }
      if (p.status === 'approved' && p.bills) return planState(id, p.payload.bill_plan, p.bills, said.answer === 'yes' ? {} : { state: 'already_approved' })
      if (p.status === 'approved') {
        if (said.answer === 'yes' && p.invoiceState?.status === 'approved') await deliverOneOffInvoice(env, actor, p.result.invoice)
        return await billState(env, id, p.result.invoice, said.answer === 'yes' ? {} : { state: 'already_approved' })
      }
      if (said.answer === 'later') {
        await keepAside(env, actor, p, [WHOLE], { kind: 'one_off_invoice' })
        return { proposal: id, state: 'waiting' }
      }
      const name = `${p.title} (${p.impact.invoice.reference})`
      if (said.answer === 'yes' && p.stale) return { proposal: id, state: 'stale', name, changes: p.changes }
      const is = await shown(p)
      if (said.answer === 'yes' && is !== said.seen) return { proposal: id, state: 'changed', name, changes: [different(said.seen, is)] }
      const done = await decide(env, actor, Input.of({ proposal: id, decision: said.answer === 'yes' ? 'approved' : 'rejected', note: said.why })) as Row
      return said.answer === 'no' ? { proposal: id, state: 'rejected' } : done.plan ? planState(id, done.plan, done.bills) : await billState(env, id, done.invoice, done.issueRefused ? { code: done.issueRefused } : {})
    } catch (error) {
      if (!(error instanceof NectarError) || error.status >= 500) throw error
      // Something else was written at the same moment. Read again; nothing of this bill was done.
      if (error.status !== 409 || tries === 4) return refused(error.code)
    }
  }
}

/** The lines of one list, decided together. A list already decided answers with what became of each line. */
async function decideList(env: Bindings, actor: Actor, id: string, rows: Said[]): Promise<Row[]> {
  const about = (row: Said, line: Row | undefined): Row => ({ proposal: id, line: row.line, state: row.answer === 'left_out' ? 'left_out' : line?.code === 'set_aside_meanwhile' ? 'changed' : line?.state === 'moved' ? 'waiting' : line?.state ?? 'refused', ...(line?.code ? { code: line.code } : {}) })
  try {
    const { payments } = await decide(env, actor, Input.of({ proposal: id, decision: 'approved', line: rows.map(row => row.line), answer: rows.map(row => row.answer), why: rows.map(row => row.why), seen: rows.map(row => row.seen) })) as Row
    return rows.map(row => about(row, payments.find((line: Row) => line.reference === row.line)))
  } catch (error) {
    if (!(error instanceof NectarError) || error.status >= 500) throw error
    if (error.code !== 'already_decided') return rows.map(row => ({ ...about(row, undefined), code: error.code }))
    const { cardPayments } = await proposalDetail(env, actor, id)
    return rows.map(row => {
      const now = about(row, cardPayments.find((line: Row) => line.reference === row.line))
      return row.answer !== 'yes' && now.state === 'recorded' ? { ...now, state: 'already_recorded' } : row.answer !== 'no' && now.state === 'rejected' ? { ...now, state: 'already_rejected' } : now
    })
  }
}

/** Answers to the page above: parallel lists, one place for each line. */
export async function decideLines(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  input.only(['proposal', 'line', 'seen', 'answer', 'why', 'returnTo'])
  const [proposal, line, seen, answer, why] = [input.list('proposal', { keepEmpty: true }), input.list('line', { keepEmpty: true }), input.list('seen', { keepEmpty: true }), input.list('answer', { keepEmpty: true }), input.list('why', { keepEmpty: true })]
  insist(proposal.length > 0 && proposal.length <= 1000 && [line, seen, answer, why].every(list => list.length === proposal.length), 'line_answers_incomplete')
  insist(answer.every(value => ['yes', 'no', 'later', 'left_out'].includes(value)), 'invalid_answer')
  insist(why.every(value => value.length <= 500), 'too_long_why')
  const groups = new Map<string, Said[]>()
  proposal.forEach((id, index) => groups.set(id, [...groups.get(id) ?? [], { line: line[index], seen: seen[index], answer: answer[index], why: why[index] }]))
  // The lines a page only names do not decide a list by themselves.
  insist(answer.some(value => value !== 'left_out'), 'nothing_decided')
  const results: Row[] = []
  for (const [id, rows] of groups) {
    if (rows.every(row => row.answer === 'left_out')) { results.push(...rows.map(row => ({ proposal: id, line: row.line, state: 'left_out' }))); continue }
    const list = await one(env, "SELECT json_extract(payload_json,'$.card_payments') AS cards FROM nc_proposals WHERE id=? AND " + WAITS, id)
    if (!list) results.push({ proposal: id, state: 'refused', code: 'proposal_not_found' })
    else if (list.cards) results.push(...await decideList(env, actor, id, rows))
    else { insist(rows.length === 1, 'answer_repeated'); results.push(await decideBill(env, actor, id, rows[0])) }
  }
  return { results, said: summary(results) }
}

/** A line that changed, by its name and with what is different. The facts of a stale bill can name a customer, so they stand on the page and not in this sentence, which travels in an address. */
const named = (row: Row) => row.line ? `payment ${row.line}: somebody set it aside` : `${row.name}: ${row.state === 'stale' ? 'the page says what is different' : row.changes[0]}`

/** One sentence for whoever pressed the button. */
function summary(results: Row[]) {
  const count = (...states: string[]) => results.filter(row => states.includes(row.state)).length
  const parts = ([[count('issued'), 'issued'], [count('planned'), count('planned') === 1 ? 'plan of bills approved' : 'plans of bills approved'], [count('recorded'), 'recorded'], [count('rejected'), 'refused'], [count('waiting'), 'left for later']] as [number, string][]).filter(([n]) => n).map(([n, word]) => `${n} ${word}`)
  const changed = count('changed', 'stale'), look = results.length - count('issued', 'planned', 'recorded', 'rejected', 'waiting', 'left_out')
  return [parts.length ? `Saved: ${parts.join(', ')}.` : 'Saved.', changed ? `${changed} changed after you opened this page and ${changed === 1 ? 'was' : 'were'} not approved. ${results.filter(row => ['changed', 'stale'].includes(row.state)).slice(0, 5).map(named).join('; ')}. Read ${changed === 1 ? 'it' : 'them'} again below.` : '',
    look > changed ? `${look - changed} need${look - changed === 1 ? 's' : ''} another look; see what became of each below.` : ''].filter(Boolean).join(' ')
}
