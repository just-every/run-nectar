// Decides which bill each bank line pays, and says why. Pure: it reads nothing
// and writes nothing. A line is clear only when its own words name the bill or
// the customer and the amount fits one way. An amount alone is never enough.
import { quoted } from './outside-text'
import type { StatementLine } from './bank-statement'

export interface Bill {
  id: string; number: string; customer: string; customerName: string
  issued: string; due: string; balance: number
  /** Set only on a bill in another currency than the statement's. Its amounts are then in that currency. */
  currency?: string
  /** The first day the bill charges for, when that is before the day it was issued. */
  from?: string
  /** Why no payment can be recorded on it now, such as an online payment under way. */
  held?: string
}
export interface Payer { id: string; name: string; also: string[] }
/** Money already in the books. `line` is set when it came from a bank line, `was` names customers it was moved away from, and `card` marks a card payment taken outside Nectar.
 * `held` is what is left of it on no bill, and `back` what a person recorded as sent back to the customer: `date` is the day the
 * money left, or with `dayUnknown` the day somebody recorded it, on or after the day it left. */
export interface Received { id: string; customer: string; date: string; amount: number; text: string; line: string | null; bills: string[]; was: string[]; card?: boolean; held: number; back: { amount: number; date: string; dayUnknown?: boolean }[] }
/** `currency` is set only for a bill in another currency than the statement's. */
export interface Pay { bill: string; number: string; customer: string; customerName: string; amount: number; stillOwed: number; currency?: string }
export interface OpenBill { number: string; customerName: string; currency: string; owed: number; due: string }
export type Status = 'clear' | 'question' | 'recorded' | 'money_back' | 'not_customer_money'
export interface Candidate { pays: Pay[]; left: number; for: string[] }
export interface Match extends StatementLine {
  status: Status; why: string; pays: Pay[]
  /** Money the customer paid beyond the bills in `pays`. It stays to their credit. */
  left: number; customer?: { id: string; name: string }; candidates: Candidate[]; payment?: string
  /** Where a person records money that went back. */
  page?: string
  /** Open bills in another currency that the line's words point to. Only an answer can choose one. */
  otherCurrency?: OpenBill[]
}
export interface Answer { line: string; bills?: { number: string; amount?: number }[]; customer?: string; notCustomerMoney?: boolean }
export interface Books {
  bills: Bill[]; payers: Payer[]; received: Received[]
  /** The statement's currency, and the same records in every other currency. There `amount` is what the bank took,
   *  in the statement's currency, or null when it is not known. */
  currency: string
  foreign: { bills: Bill[]; payers: Payer[]; received: (Omit<Received, 'amount'> & { amount: number | null })[] }
  /** Bank lines already dealt with: the payment recorded for each, or null for a line a person said is no customer's money. */
  known: Map<string, string | null>
  money: (minor: number, currency?: string) => string
  /** The company's name and what its bills are for. Payers write "windows" or "physio" beside their own name. */
  work?: string[]
}

const NOISE = new Set(('payment pay paid pmt from to by for the of and a on in at ref reference inv invoice invoices bill bills acct account no number transfer trf tfr xfer online internet mobile banking bank app direct credit deposit dep fast faster fps bacs chaps bgc bbp eft ach npp osko payid ap automatic auto bp pc cr dr dc ddr standing order so fpi fpo tfi tfo trsf ibt ibp dbt crd bac dpc chq cheque eb received rcvd thanks thank you thx via web net branch part balance bal final first second last deposit full settlement w o n z ' +
  'jan feb mar apr may jun jul aug sep sept oct nov dec january february march april june july august september october november december week month monthly mr mrs ms miss dr').split(' '))
const SUFFIX = new Set('ltd limited pty llc llp plc inc incorporated corp corporation co company gmbh bv sa sarl the and group holdings trust trustee trustees trading as ta nz uk au usa mr mrs ms miss dr'.split(' '))
const OTHER_MONEY: [RegExp, string][] = [
  [/\b(interest|int paid|credit int)\b/, 'bank interest'],
  [/\b(hmrc|ato|ird|inland revenue|irs|cra|tax refund|gst refund|vat refund|bas refund)\b/, 'a tax office'],
  [/\b(savings|own account|between accounts|internal transfer|sweep|drawings|capital introduced|director loan|loan|overdraft)\b/, 'the company’s own money'],
  [/\b(stripe|square|squareup|paypal|sumup|zettle|izettle|tyro|gocardless|worldpay|eftpos settlement|merchant settlement|shopify|windcave|stripe payments)\b/, 'a card processor’s payout, whose payments are recorded one by one'],
  [/\b(cashback|reversal|chargeback|bank fee refund|reward)\b/, 'a bank adjustment'],
]
/** "SETTLEMENT 11-12 JAN", "settlement 11/01 to 12/01": the days a card machine pays out, unless it settles a bill. */
const MACHINE_PAYOUT = /^(?!.*\b(?:inv|invoices?|bills?|accounts?|acct?)\b).*\bsettlement\b.*\b\d{1,2}(?:[/.]\d{1,2}(?:[/.]\d{2,4})?| ?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)? ?(?:-|–|to) ?\d{1,2}(?:[/.]\d{1,2}(?:[/.]\d{2,4})?| ?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b/
const clean = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const words = (value: string) => clean(value).replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean)
const splitNames = new Map<string, string[]>()
const nameWords = (value: string) => {
  const known = splitNames.get(value)
  if (known) return known
  const all = words(value), kept = all.filter(word => !SUFFIX.has(word)), parts = kept.length ? kept : all
  splitNames.set(value, parts)
  return parts
}
const DAY = 86_400_000
const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY
/** The payer's own words, without numbers, dates and banking words. */
const payerWords = (text: string) => words(text).filter(word => !NOISE.has(word) && !/\d/.test(word))

/** Does this text state the whole bill number, whatever its spacing or punctuation? */
export function namesBill(text: string, number: string) {
  const parts = clean(number).match(/[a-z]+|\d+/g)
  if (!parts || !/\d/.test(number) || !words(text).join('').includes(parts.join(''))) return false
  const body = parts.join('[^a-z0-9]*'), lettered = /^[a-z]/.test(parts[0])
  // A bare number must stand alone; a lettered one may be run together with a name.
  return new RegExp(`${lettered && number.replace(/\D/g, '').length > 2 ? '' : '(?<![a-z0-9])'}${body}(?![0-9]|[^a-z0-9]?\\d{5})`).test(clean(text))
}
/** The last digits people type when they leave out the prefix: "inv 42" for INV-2026-0042. */
function shortNumber(text: string, number: string) {
  const tail = /(\d+)\D*$/.exec(number)?.[1].replace(/^0+/, '')
  if (!tail || !text.includes(tail)) return false
  const body = clean(text)
  if (new RegExp(`\\b(?:inv|invoice|bill|no|number|ref|#)[^a-z0-9]*0*${tail}(?!\\d)`).test(body)) return true
  return tail.length > 2 && new RegExp(`(?<![a-z0-9])0*${tail}(?![a-z0-9])`).test(body)
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const monthOf = (word: string) => word === 'sept' ? 8 : word.length === 3 ? MONTHS.findIndex(month => month.startsWith(word)) : MONTHS.indexOf(word)
/**
 * Words that say the money is for some other bill than these: an invoice number that is none of ours, or a month that
 * none of them covers. A company that moved here still has old bills being paid, often for the same amount each month.
 */
function otherBill(text: string, name: string, date: string, bills: Bill[], ours: boolean): string | null {
  const number = /(?<![a-z0-9])(?:inv|invoice|bill)[^a-z0-9]*(\d{3,})(?![a-z0-9])/.exec(clean(text))?.[1]
  if (!ours && number && number !== date.slice(0, 4)) return `it names invoice ${number}, which is not one of these bills`
  const own = nameWords(name), months = words(text).filter(word => !own.includes(word)).map(monthOf).filter(month => month >= 0)
  const covered = new Set(bills.flatMap(bill => {
    const end = [bill.due, date].sort().at(-1)!.slice(0, 7), all: number[] = []
    for (let [year, month] = [bill.from ?? '', bill.issued].filter(Boolean).sort()[0].split('-').map(Number); all.length < 12 && `${year}-${String(month).padStart(2, '0')}` <= end; [year, month] = month === 12 ? [year + 1, 1] : [year, month + 1]) all.push(month - 1)
    return all
  }))
  return months.length && !months.some(month => covered.has(month)) ? `it says ${months.map(month => MONTHS[month][0].toUpperCase() + MONTHS[month].slice(1)).join(' and ')}, and no such bill is open here` : null
}

type Named = { payer: Payer; strength: 'full' | 'part'; said: string }
function namedPayers(text: string, payers: Payer[], frequency: Map<string, Set<string>>, history: Map<string, Set<string>>): Named[] {
  const said = words(text), joined = said.join(''), core = payerWords(text), habit = history.get(core.join(' '))
  const found = payers.flatMap((payer): Named[] => {
    let best: Named | null = null
    for (const name of [payer.name, ...payer.also]) {
      const parts = nameWords(name)
      if (!parts.length) continue
      const solid = parts.join('')
      // Banks cut long names short, so a cut last word still counts.
      const hit = (part: string) => said.find(word => word === part || word.length > 3 && part.startsWith(word) || part.length > 5 && word.startsWith(part) && !NOISE.has(word))
      const hits = parts.map(hit), long = parts.flatMap((part, i) => hits[i] && part.length > 1 ? [part] : [])
      if (solid.length > 5 && joined.includes(solid) || long.length && hits.every(Boolean)) { best = { payer, strength: 'full', said: name }; break }
      const surname = parts.at(-1)!
      // "J SMITH" or "SMITH J" for a person called Jane Smith.
      if (parts.length > 1 && surname.length > 2 && said.includes(surname) && parts.slice(0, -1).every(part => said.some(word => word === part || word === part[0]))) { best = { payer, strength: 'full', said: name }; break }
      const own = long.filter(part => part.length > 3 && frequency.get(part)?.size === 1)
      if (own.length) best ??= { payer, strength: 'part', said: own[0].toUpperCase() }
    }
    if (best?.strength !== 'full' && core.length && habit?.size === 1 && habit.has(payer.id)) return [{ payer, strength: 'full', said: core.join(' ').toUpperCase() }]
    return best ? [best] : []
  })
  const full = found.filter(match => match.strength === 'full')
  // "Smith Kitchens" named in full beats "Smith" who is only part of it.
  if (full.length > 1) {
    const longest = Math.max(...full.map(match => nameWords(match.said).join('').length)), top = full.filter(match => nameWords(match.said).join('').length === longest)
    if (top.length === 1 && full.every(match => match === top[0] || nameWords(top[0].said).join(' ').includes(nameWords(match.said).join(' ')))) return top
  }
  return full.length ? full : found
}

/** Every way to reach the exact amount with two to six whole bills, up to a second way. */
function exactSets(bills: Bill[], amount: number): Bill[][] {
  const found: Bill[][] = [], sorted = bills.slice(0, 18)
  const walk = (from: number, left: number, chosen: Bill[]) => {
    if (found.length > 1) return
    if (!left && chosen.length > 1) { found.push(chosen); return }
    if (chosen.length > 5) return
    for (let i = from; i < sorted.length; i++) if (sorted[i].balance <= left) walk(i + 1, left - sorted[i].balance, [...chosen, sorted[i]])
  }
  walk(0, amount, [])
  return found
}

/** How often each part of a name occurs, and whose money each set of bank words has been before. */
function habits(payers: Payer[], received: Pick<Received, 'line' | 'text' | 'customer'>[]) {
  const frequency = new Map<string, Set<string>>(), history = new Map<string, Set<string>>()
  for (const payer of payers) for (const part of [payer.name, ...payer.also].flatMap(nameWords)) frequency.set(part, (frequency.get(part) ?? new Set()).add(payer.id))
  for (const row of received) if (row.line) { const core = payerWords(row.text).join(' '); if (core) history.set(core, (history.get(core) ?? new Set()).add(row.customer)) }
  return { frequency, history }
}

export function matchLines(lines: StatementLine[], books: Books, answers: Answer[] = []): Match[] {
  splitNames.clear()
  const { money, foreign } = books, bills = books.bills.map(bill => ({ ...bill })), open = () => bills.filter(bill => bill.balance > 0)
  const abroad = foreign.bills.map(bill => ({ ...bill })), moneyOf = (minor: number, bill: { currency?: string }) => money(minor, bill.currency)
  const name = new Map([...books.payers, ...foreign.payers].map(payer => [payer.id, payer.name]))
  const { frequency, history } = habits(books.payers, books.received), far = habits(foreign.payers, foreign.received)
  // A payment somebody typed in can explain one bank line, not two.
  const typed = new Set(books.received.filter(row => !row.line && !row.card).map(row => row.id)), payments = new Map([...books.received, ...foreign.received].map(row => [row.id, row]))
  const explained = new Set<Received['back'][number]>()
  const said = new Map(answers.map(answer => [answer.line, answer])), inFile = new Set(lines.map(line => line.id))

  const pay = (bill: Bill, amount: number): Pay => ({ bill: bill.id, number: bill.number, customer: bill.customer, customerName: bill.customerName, amount, stillOwed: bill.balance - amount, ...(bill.currency ? { currency: bill.currency } : {}) })
  const settle = (chosen: Bill[], amount: number) => { let left = amount; const pays = chosen.map(bill => { const part = Math.min(left, bill.balance); left -= part; return pay(bill, part) }).filter(row => row.amount > 0); return { pays, left } }

  function decide(line: StatementLine): Match {
    const result = (status: Status, why: string, rest: Partial<Match> = {}): Match => ({ ...line, status, why, pays: [], left: 0, candidates: [], ...rest })
    if (books.known.has(line.id)) {
      const payment = books.known.get(line.id)
      return payment ? result('recorded', 'This bank line was recorded before.', { payment }) : result('not_customer_money', 'An earlier answer set this line aside: it pays no bill here.')
    }
    const { amount } = line, answer = said.get(line.id)
    const people = namedPayers(line.text, books.payers, frequency, history)
    if (answer) return answered(line, answer, result)
    if (amount < 0) return outgoing(line, people, result)

    const numbered = bills.filter(bill => namesBill(line.text, bill.number)), other = numbered.length ? null : elsewhere(line)
    // Words that point only to a bill in another currency are a question: no amount or rate can settle it here.
    if (other && (other.named || !people.some(match => match.strength === 'full' || !other.open))) return result('question', other.why, other.rest)
    const own = ours(line, people, numbered, result)
    return other?.open && own.status === 'question' ? { ...own, why: `${own.why} ${other.why}`, otherCurrency: other.rest.otherCurrency } : own
  }

  /** The same arrival from this customer may be in already, from an export that worded the line differently. */
  const arrivedBefore = (line: StatementLine, whose: string[]) => foreign.received.find(row => whose.includes(row.customer) && row.amount === line.amount && !(row.line && inFile.has(row.line)) && daysApart(row.date, line.date) <= 3)

  /** What the words say about a bill in another currency, by its number or its customer's full name. Never by amount. */
  function elsewhere(line: StatementLine) {
    const named = abroad.filter(bill => namesBill(line.text, bill.number))
    const whose = named.length ? [...new Set(named.map(bill => bill.customer))] : namedPayers(line.text, foreign.payers, far.frequency, far.history).filter(match => match.strength === 'full').map(match => match.payer.id)
    if (!whose.length) return null
    const theirs = abroad.filter(bill => whose.includes(bill.customer) && bill.balance > 0), owing = named.length ? named.filter(bill => bill.balance > 0) : theirs
    const currencies = [...new Set((named.length ? named : theirs).map(bill => bill.currency!))].join(' and ')
    // Or somebody typed it in on the bill it names.
    const twin = arrivedBefore(line, whose) ?? (owing.length ? undefined : foreign.received.findLast(row => row.bills.some(id => named.some(bill => bill.id === id))))
    const who = named.length ? `It names ${named.map(bill => bill.number).join(' and ')}, billed in ${currencies}` : `The payer is ${whose.map(id => quoted(name.get(id))).join(' or ')}, ${currencies ? `billed in ${currencies}` : 'who owes nothing in another currency'}`
    const why = twin ? `${who}. This money may already be in, as the payment of ${twin.date}. If so, leave this line.`
      : !owing.length ? `${who}${named.length ? ', which is already paid' : ''}. Ask a person what this money is.`
      : `${who}, and this account is in ${books.currency}. If it paid ${owing.length > 1 ? 'one of these bills' : owing[0].number}, answer with the bill and the amount of ${currencies} it settles. Nectar never converts it.`
    return { named: named.length > 0, open: owing.length > 0 || !!twin, why, rest: { otherCurrency: openBills(theirs.slice(0, 10)), ...(whose.length === 1 ? { customer: { id: whose[0], name: name.get(whose[0])! } } : {}), ...(twin ? { payment: twin.id } : {}) } satisfies Partial<Match> }
  }

  function ours(line: StatementLine, people: Named[], numbered: Bill[], result: (status: Status, why: string, rest?: Partial<Match>) => Match): Match {
    const { amount } = line, short = numbered.length ? [] : bills.filter(bill => shortNumber(line.text, bill.number))
    // The same amount from this customer may already be in: typed in, put on another bill or moved since, or
    // recorded from an export that worded the line differently. Money is never taken twice on a guess.
    const already = (customer: string, billIds: string[]): Match | null => {
      const from = (row: Received) => row.amount === amount && (row.customer === customer || row.was.includes(customer))
      const near = books.received.filter(row => typed.has(row.id) && from(row) && daysApart(row.date, line.date) <= 5)
      const same = near.find(row => row.customer === customer && (!billIds.length || !row.bills.length || row.bills.some(id => billIds.includes(id))))
      if (same) {
        typed.delete(same.id)
        return result('recorded', `Someone already entered ${money(amount)} from ${quoted(name.get(customer))} on ${same.date}.`, { payment: same.id })
      }
      const twin = near[0] ?? books.received.find(row => row.line && !inFile.has(row.line) && from(row) && daysApart(row.date, line.date) <= 3)
      // Card money can reach the bank under the customer's name. A line that names another bill is other money.
      const card = twin ? undefined : books.received.find(row => row.card && from(row) && daysApart(row.date, line.date) <= 7 && (!billIds.length || !row.bills.length || row.bills.some(id => billIds.includes(id))))
      if (!card && !twin) return null
      const places = fits(bill => billIds.includes(bill.id) || !billIds.length && bill.customer === customer, []), who = name.get(customer)!
      // With nothing left to pay, other money is a second payment. It can only stay with the customer.
      const about = { customer: { id: customer, name: who }, payment: (card ?? twin)!.id, candidates: places.length ? places : [{ pays: [], left: amount, for: [`other money: keep ${money(amount)} to the credit of ${quoted(who)}`] }] }
      const other = places.length ? 'answer with its bill' : 'the customer paid twice: answer with the customer, and it stays to their credit'
      if (card) return result('question', `${money(amount)} from ${quoted(who)} on ${card.date} is already in, as a card payment taken outside Nectar. If this is that money arriving, leave it; if it is other money, ${other}.`, about)
      return result('question', `${money(amount)} from ${quoted(who)} on ${twin!.date} is already in, ${twin!.line ? 'from a bank line worded differently or under another account name' : 'entered against another bill or moved since'}. If this is that transfer, leave it; if it is other money, ${other}.`, about)
    }
    const fits = (test: (bill: Bill) => boolean, why: string[]): Candidate[] => open().filter(bill => !bill.held && test(bill)).slice(0, 5).map(bill => ({ ...settle([bill], amount), for: [...why, ...(bill.balance === amount ? ['the amount is exactly what is owed'] : []), `due ${bill.due}`] }))

    if (numbered.length) {
      const label = numbered.map(bill => bill.number).join(' and '), owing = numbered.filter(bill => bill.balance > 0), customers = [...new Set(numbered.map(bill => bill.customer))]
      if (customers.length === 1) { const found = already(customers[0], numbered.map(bill => bill.id)); if (found) return found }
      const held = owing.find(bill => bill.held)
      if (held) return result('question', `It names ${held.number}, but ${held.held}.`)
      const customer = customers.length === 1 ? { id: customers[0], name: numbered[0].customerName } : undefined
      const due = owing.reduce((sum, bill) => sum + bill.balance, 0)
      if (!owing.length) return result('question', `It names ${label}, which is already paid. The customer may have paid twice.`, { customer, candidates: customer ? [{ pays: [], left: amount, for: [`keep ${money(amount)} to the credit of ${quoted(customer.name)} until a person decides`] }, ...fits(bill => bill.customer === customer.id, [`${quoted(customer.name)} also owes this bill`])] : [] })
      if (amount === due) return result('clear', `It names ${owing.map(bill => bill.number).join(' and ')} and ${owing.length > 1 ? 'pays them' : 'pays it'} exactly.`, { ...settle(owing, amount), customer })
      if (owing.length === 1 && amount < due) return result('clear', `It names ${owing[0].number}. This is a part payment; ${money(due - amount)} is still owed.`, { ...settle(owing, amount), customer })
      if (customer && amount > due) {
        const more = exactSets(open().filter(bill => bill.customer === customer.id && !bill.held), amount).filter(set => owing.every(bill => set.some(row => row.id === bill.id)))
        if (more.length === 1) return result('clear', `It names ${label}, and with ${more[0].filter(bill => !owing.some(row => row.id === bill.id)).map(bill => bill.number).join(' and ')} the amount is exact.`, { ...settle(more[0], amount), customer })
        if (more.length > 1) return result('question', `It names ${label} but pays ${money(amount - due)} more, which fits the customer’s other bills in more than one way.`, { customer, candidates: more.map(set => ({ ...settle(set, amount), for: ['together these are the exact amount'] })) })
        return result('clear', `It names ${label} and pays ${money(amount - due)} too much. The extra stays to the customer’s credit.`, { ...settle(owing, amount), customer })
      }
      return result('question', `It names ${label}, which come to ${money(due)}, not ${money(amount)}.`, { customer, candidates: [{ ...settle([...owing].sort((a, b) => a.due.localeCompare(b.due)), amount), for: ['oldest bill first'] }] })
    }

    const full = people.filter(match => match.strength === 'full')
    if (full.length === 1 || !full.length && people.length === 1) {
      const { payer, strength, said: heard } = (full[0] ?? people[0]), theirs = open().filter(bill => bill.customer === payer.id && !bill.held && bill.issued <= line.date)
      const customer = { id: payer.id, name: payer.name }, found = already(payer.id, [])
      if (found) return found
      const exact = theirs.filter(bill => bill.balance === amount), hinted = exact.filter(bill => short.some(row => row.id === bill.id)), pick = hinted.length === 1 ? hinted : exact
      const because = strength === 'full' ? `The payer is ${quoted(payer.name)}` : `Only ${quoted(payer.name)} has ${quoted(heard)} in its name`
      const others = open().some(bill => bill.customer !== payer.id && bill.balance === amount)
      // Part of a name can be somebody else's, so other words or another bill for the same amount leave it open.
      const stray = strength === 'part' && payerWords(line.text).some(word => ![payer.name, ...payer.also, ...books.work ?? []].some(known => nameWords(known).some(part => part.startsWith(word) || word.startsWith(part))))
      const unsure = strength === 'part' && (others || stray)
      // The same words on a payment already recorded for this customer are a standing order nobody updated.
      const same = words(line.text).join(' '), usual = books.received.some(row => row.line && row.customer === payer.id && words(row.text).join(' ') === same)
      const older = usual ? null : otherBill(line.text, payer.name, line.date, theirs, short.length > 0)
      if (older && theirs.length) return result('question', `${because}, but ${older}. It may pay an older bill kept somewhere else.`, { customer, candidates: fits(bill => theirs.some(row => row.id === bill.id), [because]) })
      if (pick.length === 1 && !unsure) return result('clear', `${because}, and ${money(amount)} is exactly what ${pick[0].number} owes.`, { ...settle(pick, amount), customer })
      if (pick.length > 1) return result('question', `${because}, and ${pick.length} of its bills are for ${money(amount)}.`, { customer, candidates: pick.slice(0, 5).map(bill => ({ ...settle([bill], amount), for: ['the amount is exactly what is owed', `issued ${bill.issued}, due ${bill.due}`] })) })
      const sets = pick.length ? [] : exactSets(theirs, amount)
      if (sets.length === 1 && !unsure) return result('clear', `${because}, and ${sets[0].map(bill => bill.number).join(' and ')} together are exactly ${money(amount)}.`, { ...settle(sets[0], amount), customer })
      if (strength === 'full' && theirs.length === 1 && amount < theirs[0].balance) return result('clear', `${because}, whose only open bill is ${theirs[0].number}. This is a part payment; ${money(theirs[0].balance - amount)} is still owed.`, { ...settle(theirs, amount), customer })
      const candidates = pick.length ? pick.map(bill => ({ ...settle([bill], amount), for: [because, 'the amount is exactly what is owed'] })) : sets.length ? sets.map(set => ({ ...settle(set, amount), for: ['together these are the exact amount'] })) : fits(bill => bill.customer === payer.id, [because])
      return result('question', unsure ? `${because}, but ${others ? 'another customer owes the same amount' : 'the other words do not match that customer'}.` : !theirs.length ? `${because}, which owes nothing on that date.` : sets.length > 1 ? `${because}, and its bills reach ${money(amount)} in more than one way.` : `${because}, but ${money(amount)} fits none of its ${theirs.length} open bill${theirs.length === 1 ? '' : 's'}.`, { customer, candidates: candidates.length ? candidates : [{ pays: [], left: amount, for: [`keep ${money(amount)} to the credit of ${quoted(payer.name)}`] }] })
    }
    if (people.length > 1) {
      const ids = new Set(people.map(match => match.payer.id))
      return result('question', `The words fit ${people.length} customers: ${people.slice(0, 4).map(match => quoted(match.payer.name)).join(', ')}.`, { candidates: fits(bill => ids.has(bill.customer) && bill.balance === amount, ['the name fits']) })
    }
    const exact = open().filter(bill => bill.balance === amount && bill.issued <= line.date), numberedShort = exact.filter(bill => short.some(row => row.id === bill.id))
    if (numberedShort.length === 1 && !numberedShort[0].held && short.filter(bill => bill.balance > 0).length === 1) return already(numberedShort[0].customer, [numberedShort[0].id])
      ?? result('clear', `It gives the end of ${numberedShort[0].number} and pays it exactly.`, { ...settle(numberedShort, amount), customer: { id: numberedShort[0].customer, name: numberedShort[0].customerName } })
    const other = OTHER_MONEY.find(([pattern]) => pattern.test(clean(line.text)))
    if (other && !short.length) return result('not_customer_money', `The words say this is ${other[1]}.`)
    if (!short.length && !exact.length && MACHINE_PAYOUT.test(clean(line.text))) return result('not_customer_money', 'A settlement over a range of days is a card machine’s payout, whose payments are recorded one by one.')
    if (short.length) return result('question', 'It may give the end of a bill number, but the name and amount do not settle it.', { candidates: fits(bill => short.some(row => row.id === bill.id), ['the number ends the same']) })
    return exact.length ? result('question', 'Only the amount matches. The words name no customer or bill.', { candidates: fits(bill => exact.includes(bill), []) })
      : result('question', `No bill, customer or amount matches this money.${abroad.some(bill => bill.balance > 0) ? ' It may have paid a bill in another currency: otherCurrencyBills lists those still open. Ask a person which one, and how much of it.' : ''}`)
  }

  function outgoing(line: StatementLine, people: Named[], result: (status: Status, why: string, rest?: Partial<Match>) => Match): Match {
    const amount = -line.amount, numbered = bills.find(bill => namesBill(line.text, bill.number))
    const refund = /\b(refund|refunded|reimburse\w*|returned|overpa\w+)\b/.test(clean(line.text)), whole = people.filter(match => match.strength === 'full')
    const customer = numbered ? { id: numbered.customer, name: numbered.customerName } : whole.length === 1 ? { id: whole[0].payer.id, name: whole[0].payer.name } : people.length === 1 && refund ? { id: people[0].payer.id, name: people[0].payer.name } : undefined
    if (!customer) return result('not_customer_money', 'Money out that names no customer or bill.')
    const paid =books.received.filter(row => !row.card && row.customer === customer.id && row.date <= line.date && row.amount >= amount)
    // One recorded return explains one bank line, first one of these days.
    const same = paid.flatMap(payment => payment.back.filter(back => !explained.has(back) && back.amount === amount).map(back => ({ payment, back })))
    const sent = same.find(({ back }) => daysApart(back.date, line.date) <= 5) ?? same.find(({ back }) => back.dayUnknown && line.date <= back.date)
    if (sent) {
      explained.add(sent.back)
      const near = daysApart(sent.back.date, line.date) <= 5
      return result('recorded', `The ${money(amount)} sent back to ${quoted(customer.name)} is recorded, ${near ? `dated ${sent.back.date}.` : `entered on ${sent.back.date} without the day it left the bank. If this line is another transfer, a person records that one too.`}`, { customer, payment: sent.payment.id })
    }
    const source = paid.sort((a, b) => Number(b.held >= amount) - Number(a.held >= amount) || Number(b.amount === amount) - Number(a.amount === amount) || b.date.localeCompare(a.date))[0]
    if (!refund && !numbered && source?.amount !== amount) return result('question', `Money went out to ${quoted(customer.name)}, and the words do not say it is a refund.`, { customer })
    const held = !!source && source.held >= amount, bill = source && !held && source.bills.length === 1 ? source.bills[0] : undefined
    const balance = '“Record return of balance” under Credit balance on the customer’s page. It makes no credit note.'
    const how = held ? `That money is held on no bill, so a person uses ${balance}`
      : `For money that paid a bill, a person uses “Record a returned payment” on that bill, and Nectar makes the credit note itself. For a second payment by mistake, first keep that payment to the customer’s credit; then a person uses ${balance}`
    return result('money_back', `Money back to ${quoted(customer.name)}${source ? `, who paid ${money(source.amount)} on ${source.date}` : ''}. It is not recorded yet. ${how} Give them the page, the amount, ${line.date} as the day it went back and the bank’s reference.`, { customer, page: bill ? `/app/invoices/${bill}` : `/app/customers/${customer.id}#balance`, ...(source ? { payment: source.id } : {}) })
  }

  function answered(line: StatementLine, answer: Answer, result: (status: Status, why: string, rest?: Partial<Match>) => Match): Match {
    const refuse = (why: string) => result('question', `The answer was not used: ${why}`)
    if (answer.notCustomerMoney) return answer.bills?.length || answer.customer ? refuse('it names a customer and also says this is not a customer’s money.') : result('not_customer_money', 'The answer sent for this line set it aside: it pays no bill here. If it pays an old bill in another system, record it there.')
    if (line.amount < 0) return refuse('money out is never recorded as a payment.')
    const chosen: { bill: Bill; amount?: number }[] = []
    for (const row of answer.bills ?? []) {
      const bill = [...bills, ...abroad].find(bill => bill.number === row.number || bill.id === row.number)
      if (!bill) return refuse(`there is no issued bill ${row.number}.`)
      if (bill.held) return refuse(`${bill.number}: ${bill.held}.`)
      if (chosen.some(other => other.bill === bill)) return refuse(`${bill.number} is given twice.`)
      // Money in this currency cannot be kept to the credit of a customer billed in another.
      if (!bill.balance) return refuse(`${bill.number} is already paid.${bill.currency ? '' : ` To keep the money to the credit of ${quoted(bill.customerName)}, answer with the customer ${bill.customer} and no bill.`}`)
      if (row.amount !== undefined && (row.amount <= 0 || row.amount > bill.balance)) return refuse(`${bill.number} owes ${moneyOf(bill.balance, bill)}.${bill.currency ? ` Its amount is in ${bill.currency}. Settle at most what it owes, and tell a person about any money beyond it.` : ''}`)
      chosen.push({ bill, amount: row.amount })
    }
    if (chosen.some(row => row.bill.currency)) return crossed(line, answer, chosen, result, refuse)
    let left = line.amount
    const pays: Pay[] = []
    for (const row of chosen) {
      const amount = row.amount ?? Math.min(left, row.bill.balance)
      if (amount > left || !amount) return refuse(`the bills come to more than ${money(line.amount)}.`)
      left -= amount; pays.push(pay(row.bill, amount))
    }
    const owners = [...new Set(chosen.map(row => row.bill.customer))], id = answer.customer ?? owners[0]
    if (!id || !name.has(id)) return refuse('name a bill, a customer from this tool, or notCustomerMoney.')
    if (foreign.payers.some(payer => payer.id === id)) return refuse(`${quoted(name.get(id))} is billed in another currency, so ${books.currency} cannot be kept to its credit. Name the bills it paid, each with its amount in their currency.`)
    if (answer.customer && owners.some(owner => owner !== answer.customer)) return refuse('a bill belongs to another customer.')
    if (left && owners.length > 1) return refuse(`${money(left)} is left over between ${owners.length} customers. Give each bill its amount.`)
    return result('clear', 'The answer sent for this line chose this; Nectar did not match it by itself.', { pays, left, customer: owners.length > 1 ? undefined : { id, name: name.get(id)! } })
  }

  /** Money that arrived in one currency and paid bills in another. The answer says what it settled; the bank says what arrived. */
  function crossed(line: StatementLine, answer: Answer, chosen: { bill: Bill; amount?: number }[], result: (status: Status, why: string, rest?: Partial<Match>) => Match, refuse: (why: string) => Match): Match {
    const [{ bill: first }] = chosen, missing = chosen.find(row => row.amount === undefined)
    if (chosen.some(row => row.bill.currency !== first.currency)) return refuse('its bills are in more than one currency. Name bills in one currency.')
    if (chosen.some(row => row.bill.customer !== first.customer) || answer.customer && answer.customer !== first.customer) return refuse('money that arrived in another currency can pay the bills of one customer only.')
    if (missing) return refuse(`${missing.bill.number} is in ${first.currency} and this money arrived in ${books.currency}. Give amount: the ${first.currency} minor units it settles, from the payer’s advice or a person. It owes ${moneyOf(missing.bill.balance, first)}.`)
    const pays = chosen.map(row => pay(row.bill, row.amount!)), settled = pays.reduce((sum, row) => sum + row.amount, 0), owed = pays.reduce((sum, row) => sum + row.stillOwed, 0)
    const before = arrivedBefore(line, [first.customer])
    return result('clear', `The answer says that the ${money(line.amount)} which arrived settles ${moneyOf(settled, first)}. By those two amounts 1 ${first.currency} was ${(line.amount / settled).toFixed(4)} ${books.currency}. ${owed ? `${moneyOf(owed, first)} is still owed.` : 'Nothing is left to pay.'}${before ? ` Check first: ${money(line.amount)} from the same customer is already in, as the payment of ${before.date}.` : ''}`, { pays, customer: { id: first.customer, name: first.customerName } })
  }

  // Oldest first, so several transfers for one bill each see what is still owed.
  const order = lines.map((line, i) => ({ line, i })).sort((a, b) => a.line.date.localeCompare(b.line.date) || a.i - b.i), out: Match[] = []
  // A person's choice is settled before the rules look at the same bills.
  for (const first of [true, false]) for (const { line, i } of order) if (said.has(line.id) === first) {
    const match = out[i] = decide(line)
    if (match.status === 'clear') for (const row of match.pays) (row.currency ? abroad : bills).find(bill => bill.id === row.bill)!.balance -= row.amount
  }
  return out.map(match => match.status === 'recorded' && match.payment && !match.customer && payments.has(match.payment) ? { ...match, customer: { id: payments.get(match.payment)!.customer, name: name.get(payments.get(match.payment)!.customer) ?? '' } } : match)
}

export const openBills = (bills: Bill[]) => bills.map((bill): OpenBill => ({ number: bill.number, customerName: bill.customerName, currency: bill.currency!, owed: bill.balance, due: bill.due }))

/** The plain shape both the read and the record tool return. */
export function matchView(match: Match) {
  const { id: line, row, date, amount, text, status, why, pays, left, customer, candidates, payment, page, otherCurrency } = match
  return { line, row, date, amount, text, status, why, ...(customer ? { customer } : {}), ...(pays.length ? { pays } : {}), ...(left ? { left } : {}), ...(candidates.length ? { candidates } : {}), ...(payment ? { payment } : {}), ...(page ? { page } : {}), ...(otherCurrency?.length ? { otherCurrency } : {}) }
}
