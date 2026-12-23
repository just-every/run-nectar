// An evening's work on one page: every new bill and card payment that waits for
// a yes, line by line. Each answer goes through the ordinary decision of its own
// proposal, in a transaction of its own, so a line that cannot be done never
// holds back the others and nothing is ever done twice.
import type { Bindings } from '../auth.server'
import { requireCapability, requireMember, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { all, fingerprint, insist, NectarError, now, one, parseJson, type Row } from './core'
import { Input } from './input'
import { deliverOneOffInvoice, oneOffInvoiceState } from './invoice-proposals'
import { decide, proposalDetail } from './proposals'

export const WAITING_PATH = '/app/proposals/waiting'
/** What one person reads at once, and one request can finish. */
const PROPOSALS_A_PAGE = 20
const WAITS = "(json_extract(payload_json,'$.one_off_invoice')=1 OR json_extract(payload_json,'$.card_payments')=1)"

/** What a yes to a bill covers: all the page showed of it. */
const shown = (p: Row) => fingerprint({ impact: p.impact, card: p.cardPayment ?? null })

export async function waitingLines(env: Bindings, actor: Actor) {
  requireCapability(actor, 'read')
  const waiting = await all(env, `SELECT id FROM nc_proposals WHERE status='pending' AND ${WAITS} ORDER BY created_at,rowid`)
  const read = await Promise.all(waiting.slice(0, PROPOSALS_A_PAGE).map(row => proposalDetail(env, actor, row.id)))
  const proposals = await Promise.all(read.map(async p => p.payload.one_off_invoice ? { ...p, seen: await shown(p) } : p)) as Row[]
  const decided = await all(env, `SELECT p.id,p.title,p.status,p.decided_by,p.decision_note,p.result_json,json_extract(p.payload_json,'$.card_payment.reference') AS card,i.id AS invoice,i.number,i.status AS invoice_status,CASE WHEN i.status='issued' THEN ${BALANCE_SQL} END AS balance_cents,i.currency
    FROM nc_proposals p LEFT JOIN nc_invoices i ON i.id=json_extract(p.result_json,'$.invoice') WHERE p.status<>'pending' AND p.decided_at>? AND ${WAITS.replaceAll('payload_json', 'p.payload_json')} ORDER BY p.decided_at DESC,p.rowid DESC LIMIT 40`, now() - 86_400_000)
  return { bills: proposals.filter(p => p.payload.one_off_invoice), lists: proposals.filter(p => p.payload.card_payments), more: waiting.length - read.length,
    decided: decided.map(({ result_json, ...row }): Row => ({ ...row, payments: parseJson<Row | null>(result_json, null)?.payments ?? null })) }
}

interface Said { line: string; seen: string; answer: string; why: string }

const billState = async (env: Bindings, id: string, invoice: string, extra: Row = {}): Promise<Row> => {
  const { invoiceState } = await oneOffInvoiceState(env, invoice)
  return { proposal: id, state: invoiceState?.status === 'issued' ? 'issued' : 'not_issued', ...(invoiceState?.number ? { number: invoiceState.number, owed_cents: invoiceState.balanceCents } : {}), ...(invoiceState ? { url: invoiceState.url } : {}), ...extra }
}

/** One bill. A yes is used only while the bill is what the page showed. Sent twice, or after a lost answer, it finishes
 * what the first one began and answers with the same bill. */
async function decideBill(env: Bindings, actor: Actor, id: string, said: Said): Promise<Row> {
  const refused = (code: string): Row => ({ proposal: id, state: 'refused', code })
  for (let tries = 1; ; tries++) {
    try {
      const p = await proposalDetail(env, actor, id)
      if (p.status === 'rejected') return { proposal: id, state: said.answer === 'no' ? 'rejected' : 'already_rejected' }
      if (p.status === 'approved') {
        if (said.answer === 'yes' && p.invoiceState?.status === 'approved') await deliverOneOffInvoice(env, actor, p.result.invoice)
        return await billState(env, id, p.result.invoice, said.answer === 'yes' ? {} : { state: 'already_approved' })
      }
      if (said.answer === 'yes' && p.stale) return { proposal: id, state: 'stale' }
      if (said.answer === 'yes' && await shown(p) !== said.seen) return { proposal: id, state: 'changed' }
      const done = await decide(env, actor, Input.of({ proposal: id, decision: said.answer === 'yes' ? 'approved' : 'rejected', note: said.why })) as Row
      return said.answer === 'no' ? { proposal: id, state: 'rejected' } : await billState(env, id, done.invoice, done.issueRefused ? { code: done.issueRefused } : {})
    } catch (error) {
      if (!(error instanceof NectarError) || error.status >= 500) throw error
      // Something else was written at the same moment. Read again; nothing of this bill was done.
      if (error.status !== 409 || tries === 4) return refused(error.code)
    }
  }
}

/** The lines of one list, decided together. A list already decided answers with what became of each line. */
async function decideList(env: Bindings, actor: Actor, id: string, rows: Said[]): Promise<Row[]> {
  const about = (row: Said, line: Row | undefined): Row => ({ proposal: id, line: row.line, state: row.answer === 'left_out' ? 'left_out' : line?.state === 'moved' ? 'waiting' : line?.state ?? 'refused', ...(line?.code ? { code: line.code } : {}) })
  try {
    const { payments } = await decide(env, actor, Input.of({ proposal: id, decision: 'approved', line: rows.map(row => row.line), answer: rows.map(row => row.answer), why: rows.map(row => row.why) })) as Row
    return rows.map(row => about(row, payments.find((line: Row) => line.reference === row.line)))
  } catch (error) {
    if (!(error instanceof NectarError) || error.status >= 500) throw error
    if (error.code !== 'already_decided') return rows.map(row => ({ ...about(row, undefined), code: error.code }))
    const { cardPayments } = await proposalDetail(env, actor, id)
    return rows.map(row => {
      const now = about(row, cardPayments.find((line: Row) => line.reference === row.line))
      return row.answer === 'no' && now.state === 'recorded' ? { ...now, state: 'already_recorded' } : row.answer === 'yes' && now.state === 'rejected' ? { ...now, state: 'already_rejected' } : now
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
  insist(answer.some(value => value === 'yes' || value === 'no'), 'nothing_decided')
  const results: Row[] = []
  for (const [id, rows] of groups) {
    if (rows.every(row => row.answer === 'later' || row.answer === 'left_out')) { results.push(...rows.map(row => ({ proposal: id, ...(row.line ? { line: row.line } : {}), state: 'waiting' }))); continue }
    const list = await one(env, "SELECT json_extract(payload_json,'$.card_payments') AS cards FROM nc_proposals WHERE id=? AND " + WAITS, id)
    if (!list) results.push({ proposal: id, state: 'refused', code: 'proposal_not_found' })
    else if (list.cards) results.push(...await decideList(env, actor, id, rows))
    else { insist(rows.length === 1, 'answer_repeated'); results.push(await decideBill(env, actor, id, rows[0])) }
  }
  return { results, said: summary(results) }
}

/** One sentence for whoever pressed the button. */
function summary(results: Row[]) {
  const count = (...states: string[]) => results.filter(row => states.includes(row.state)).length
  const parts = ([[count('issued'), 'issued'], [count('recorded'), 'recorded'], [count('rejected'), 'refused']] as [number, string][]).filter(([n]) => n).map(([n, word]) => `${n} ${word}`)
  const changed = count('changed', 'stale'), look = results.length - count('issued', 'recorded', 'rejected', 'waiting', 'left_out')
  return [parts.length ? `Saved: ${parts.join(', ')}.` : 'Saved.', changed ? `${changed} changed after you opened this page and ${changed === 1 ? 'was' : 'were'} not approved. Read ${changed === 1 ? 'it' : 'them'} again below.` : '',
    look > changed ? `${look - changed} need${look - changed === 1 ? 's' : ''} another look; see what became of each below.` : ''].filter(Boolean).join(' ')
}
