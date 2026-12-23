// Reads a bank statement exactly as a bank exports it: CSV with whatever
// columns and date order the bank uses, or OFX. It knows nothing about bills.
// Amounts are whole minor units, signed: money in is positive, money out negative.

export interface StatementOptions {
  currency: string
  /** Separates two accounts whose exports could hold the same line. */
  account?: string
  dateOrder?: DateOrder
  /** The date order this company's banks normally use, tried only when the dates themselves do not settle it. */
  usualDateOrder?: 'DMY' | 'MDY' | null
  columns?: Partial<Record<'date' | 'amount' | 'moneyIn' | 'moneyOut', string>> & { text?: string[] }
  today: string
}
export type DateOrder = 'DMY' | 'MDY' | 'YMD'
export interface StatementLine { id: string; row: number; date: string; amount: number; text: string }
export interface Statement {
  format: 'csv' | 'ofx'; account: string; currency: string
  dateOrder: DateOrder; dateOrderFrom: 'dates' | 'given' | 'country'
  from: string; to: string; moneyIn: number; moneyOut: number
  lines: StatementLine[]; unread: { row: number; reason: string }[]
}
export class StatementProblem extends Error {
  constructor(public code: string, message: string, public next: string) { super(message) }
}
const problem = (code: string, message: string, next: string): never => { throw new StatementProblem(code, message, next) }

export const MAX_CONTENT = 400_000, MAX_LINES = 1000
const plain = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const key = (value: string) => plain(value).replace(/[^a-z0-9]/g, '')
const spaced = (value: string) => value.replace(/\s+/g, ' ').trim()

const HEADERS: Record<string, string[]> = {
  date: ['date', 'transactiondate', 'dateposted', 'posteddate', 'postingdate', 'bookingdate', 'entrydate', 'datecompletedutc', 'completeddate', 'effectivedate', 'processeddate', 'dateprocessed', 'valuedate'],
  amount: ['amount', 'transactionamount', 'netamount', 'value'],
  moneyIn: ['paidin', 'moneyin', 'credit', 'credits', 'creditamount', 'amountcredit', 'deposit', 'deposits', 'depositamount', 'in', 'received', 'receipts'],
  moneyOut: ['paidout', 'moneyout', 'debit', 'debits', 'debitamount', 'amountdebit', 'withdrawal', 'withdrawals', 'withdrawalamount', 'out', 'spent', 'payments'],
  direction: ['creditdebit', 'debitcredit', 'creditdebitindicator', 'drcr', 'crdr', 'drorcr'],
  currency: ['currency', 'ccy', 'accountcurrency', 'paymentcurrency'],
  state: ['state', 'status'],
  ignore: ['balance', 'runningbalance', 'closingbalance', 'accountbalance', 'availablebalance', 'accountnumber', 'accountno', 'bankaccount', 'sortcode', 'accountname', 'account', 'thisaccount', 'bsb', 'fee', 'serial', 'transactionid', 'uniqueid', 'id', 'fitid', 'time'],
}
const CURRENCY_SUFFIX = /(usd|cad|eur|gbp|aud|nzd)$/
function role(header: string) {
  const name = key(header), bare = name.replace(CURRENCY_SUFFIX, '')
  return Object.keys(HEADERS).find(kind => HEADERS[kind].includes(name) || bare && HEADERS[kind].includes(bare))
}

function rowsOf(content: string) {
  // The delimiter that splits the most lines into several cells.
  const sample = content.split(/\r?\n/).filter(Boolean).slice(0, 30)
  const delimiter = [',', ';', '\t', '|'].map(mark => [mark, sample.filter(line => line.split(mark).length > 2).length] as const).sort((a, b) => b[1] - a[1])[0][0]
  const rows: { at: number; cells: string[] }[] = []
  let cells: string[] = [], cell = '', quoted = false, line = 1, at = 1
  const end = () => { cells.push(spaced(cell)); cell = '' }
  for (let i = 0; i < content.length; i++) {
    const char = content[i]
    if (quoted) {
      if (char === '"' && content[i + 1] === '"') { cell += '"'; i++ }
      else if (char === '"') quoted = false
      else { if (char === '\n') line++; cell += char }
    } else if (char === '"' && !cell.trim()) { quoted = true; cell = '' }
    else if (char === delimiter) end()
    else if (char === '\n') { end(); if (cells.some(Boolean)) rows.push({ at, cells }); cells = []; at = ++line }
    else if (char !== '\r') cell += char
  }
  if (quoted) problem('statement_unreadable', 'The file ends inside a quoted value, so part of it is missing.', 'Send the whole export again exactly as the bank gave it.')
  end(); if (cells.some(Boolean)) rows.push({ at, cells })
  return rows
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
type DateParts = { fixed: string } | { first: number; second: number; year: number }
const year = (value: string) => value.length === 2 ? 2000 + Number(value) : Number(value)
function calendar(y: number, m: number, d: number) {
  const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  const parsed = new Date(iso + 'T00:00:00Z')
  return y > 1990 && y < 2100 && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : null
}
function dateParts(value: string): DateParts | null {
  const text = value.trim().replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+/i, '')
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(text) ?? /^(\d{4})(\d{2})(\d{2})(?:\d{6})?(?!\d)/.exec(text)
  if (m) { const fixed = calendar(+m[1], +m[2], +m[3]); return fixed ? { fixed } : null }
  m = /^(\d{1,2})[-/. ]?([a-z]{3})[a-z]*[-/., ]*(\d{4}|\d{2})(?!\d)/i.exec(text)
  if (m) { const fixed = calendar(year(m[3]), MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]); return fixed ? { fixed } : null }
  m = /^([a-z]{3})[a-z]* (\d{1,2}),? (\d{4})(?!\d)/i.exec(text)
  if (m) { const fixed = calendar(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]); return fixed ? { fixed } : null }
  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})(?!\d)/.exec(text)
  return m ? { first: +m[1], second: +m[2], year: year(m[3]) } : null
}

/** Exact minor units from the bank's own digits. No float ever holds an amount. */
export function minorUnits(value: string, decimalComma = false): number | null {
  let text = value.trim().toUpperCase().replace(/[\s'\u2212]/g, mark => mark === '\u2212' ? '-' : '')
  let sign = 1
  if (/^\(.*\)$/.test(text)) { sign = -1; text = text.slice(1, -1) }
  if (/\d(DR|D)$/.test(text)) { sign = -sign; text = text.replace(/(DR|D)$/, '') } else text = text.replace(/(\d)(CR|C)$/, '$1')
  text = text.replace(/^(-?)(?:NZ|AU|A|US|CA|C)?[$£€]/, '$1').replace(/^(-?)(?:USD|CAD|EUR|GBP|AUD|NZD)/, '$1').replace(/(USD|CAD|EUR|GBP|AUD|NZD|[$£€])$/, '')
  if (text.endsWith('-')) { sign = -sign; text = text.slice(0, -1) }
  if (/^[+-]/.test(text)) { if (text[0] === '-') sign = -sign; text = text.slice(1).replace(/^(?:NZ|AU|A|US|CA|C)?[$£€]/, '') }
  const [thousands, decimal] = decimalComma ? ['.', ','] : [',', '.']
  if (text.includes(thousands)) {
    if (!new RegExp(`^\\d{1,3}(\\${thousands}\\d{2,3})*\\${thousands}\\d{3}(\\${decimal}\\d*)?$`).test(text)) return null
    text = text.split(thousands).join('')
  }
  const m = /^(\d{0,12})(?:[.,](\d*))?$/.exec(text)
  if (!m || !m[1] && !m[2] || text.includes(thousands)) return null
  const part = m[2] ?? ''
  if (/[1-9]/.test(part.slice(2))) return null
  return sign * (Number(m[1] || 0) * 100 + Number(part.slice(0, 2).padEnd(2, '0'))) || 0
}

const digest = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('')

interface Raw { row: number; date: string; amount: number | null; text: string; reason?: string }
interface Columns { date: number; amount: number; moneyIn: number; moneyOut: number; direction: number; currency: number; state: number; text: number[] }

function chosen(cells: string[], wanted: NonNullable<StatementOptions['columns']>): Columns {
  const find = (name: string | undefined) => {
    if (name === undefined) return -1
    const at = /^#\d+$/.test(name) ? Number(name.slice(1)) - 1 : cells.findIndex(cell => key(cell) === key(name))
    if (at < 0 || at >= cells.length) problem('column_not_found', `The export has no column ${name}.`, `Use a heading from this row, or #1 for the first column: ${cells.join(' | ').slice(0, 300)}`)
    return at
  }
  const columns = { date: find(wanted.date), amount: find(wanted.amount), moneyIn: find(wanted.moneyIn), moneyOut: find(wanted.moneyOut), direction: -1, currency: -1, state: -1, text: (wanted.text ?? []).map(find) }
  if (columns.date < 0 || columns.amount < 0 && columns.moneyIn < 0) problem('columns_incomplete', 'Naming columns needs date, and either amount or moneyIn.', `Name them from this row: ${cells.join(' | ').slice(0, 300)}`)
  if (!columns.text.length) columns.text = cells.map((_, i) => i).filter(i => !Object.values(columns).includes(i) && role(cells[i]) !== 'ignore')
  return columns
}

function headed(cells: string[]): Columns | null {
  const roles = cells.map(role)
  const first = (kind: string) => {
    // The best-known heading wins, so "Transaction Date" is used before "Value Date".
    const found = roles.flatMap((r, i) => r === kind ? [i] : [])
    const rank = (i: number) => { const name = key(cells[i]), at = HEADERS[kind].indexOf(name); return at < 0 ? HEADERS[kind].indexOf(name.replace(CURRENCY_SUFFIX, '')) : at }
    return found.sort((a, b) => rank(a) - rank(b))[0] ?? -1
  }
  const columns = { date: first('date'), amount: first('amount'), moneyIn: first('moneyIn'), moneyOut: first('moneyOut'), direction: first('direction'), currency: first('currency'), state: first('state'), text: [] as number[] }
  if (columns.date < 0 || columns.amount < 0 && (columns.moneyIn < 0 || columns.moneyOut < 0)) return null
  if (columns.moneyIn >= 0 && columns.moneyOut >= 0) columns.amount = -1
  else columns.moneyIn = columns.moneyOut = -1
  columns.text = cells.map((_, i) => i).filter(i => !roles[i] || roles[i] === 'moneyIn' && columns.moneyIn < 0)
  return columns
}

/** Some banks export no headings at all: a date, an amount, words and sometimes a balance. */
function unheaded(rows: { cells: string[] }[]): Columns | null {
  const width = rows[0].cells.length, sample = rows.slice(0, 50)
  if (sample.some(row => row.cells.length !== width)) return null
  const every = (test: (cell: string) => boolean) => rows[0].cells.map((_, i) => i).filter(i => sample.every(row => test(row.cells[i])))
  const dates = every(cell => !!dateParts(cell)), money = every(cell => /\d[.,]\d{2}\D*$/.test(cell) && (minorUnits(cell) ?? minorUnits(cell, true)) !== null)
  if (!dates.length || !money.length || money.length > 2) return null
  return { date: dates[0], amount: money[0], moneyIn: -1, moneyOut: -1, direction: -1, currency: -1, state: -1, text: rows[0].cells.map((_, i) => i).filter(i => !dates.includes(i) && !money.includes(i)) }
}

const MARKED = /(NZ|AU|A|US|CA|C)?\$|£|€|(?<![A-Z])(USD|CAD|EUR|GBP|AUD|NZD)(?![A-Z])/i
const DOLLARS: Record<string, string> = { NZ: 'NZD', AU: 'AUD', A: 'AUD', US: 'USD', CA: 'CAD', C: 'CAD' }
/** The currency a heading or an amount states. A bare `$` says only that it is some dollar. */
function stated(value: string): string | null {
  const m = MARKED.exec(value)
  if (!m) return null
  if (m[2]) return m[2].toUpperCase()
  return m[0] === '£' ? 'GBP' : m[0] === '€' ? 'EUR' : DOLLARS[m[1]?.toUpperCase() ?? ''] ?? '$'
}

const CROSSING = 'Money for a bill in another currency is recorded by an answer that names the bill, never by its amount.'
/** Amounts the file itself marks as another currency are never read as this one. */
function requireCurrency(headings: string[], amounts: string[], currency: string) {
  const named = headings.flatMap(heading => CURRENCY_SUFFIX.exec(key(heading))?.[1].toUpperCase() ?? [])
  const marks = [...named, ...[...headings, ...amounts].flatMap(value => stated(value) ?? [])]
  const other = marks.find(mark => mark === '$' ? currency === 'GBP' || currency === 'EUR' : mark !== currency)
  if (!other) return
  problem('statement_currency', `The file’s amounts are in ${other === '$' ? 'dollars' : other}, not ${currency}.`, `Call again with ${other === '$' ? 'the currency of this dollar account' : `currency ${other}`}. ${CROSSING}`)
}

function csv(content: string, options: StatementOptions): Raw[] {
  const rows = rowsOf(content)
  if (!rows.length) problem('statement_empty', 'The file has no rows.', 'Export the statement again and send its full text.')
  let start = -1, columns: Columns | null = null
  if (options.columns && Object.keys(options.columns).length) {
    const names = [options.columns.date, options.columns.amount, options.columns.moneyIn].filter((n): n is string => !!n && !n.startsWith('#'))
    start = names.length ? rows.findIndex(row => names.every(name => row.cells.some(cell => key(cell) === key(name)))) : -1
    if (names.length && start < 0) problem('column_not_found', `No row holds the headings ${names.join(', ')}.`, `The first rows are: ${rows.slice(0, 3).map(row => row.cells.join(' | ')).join(' // ').slice(0, 400)}`)
    columns = chosen(rows[Math.max(0, start)].cells, options.columns)
  } else {
    for (let i = 0; i < Math.min(rows.length, 25) && !columns; i++) if (columns = headed(rows[i].cells)) start = i
    columns ??= unheaded(rows)
  }
  if (!columns) return problem('columns_unknown', 'The date and amount columns could not be told apart.', `Send columns with date and amount (or moneyIn and moneyOut), by heading or as #1 for the first column. The first rows are: ${rows.slice(0, 3).map(row => row.cells.join(' | ')).join(' // ').slice(0, 400)}`)
  const c = columns, body = rows.slice(start + 1)
  const money = [c.amount, c.moneyIn, c.moneyOut].filter(i => i >= 0)
  const amounts = body.flatMap(row => money.map(i => row.cells[i] ?? '')).filter(Boolean)
  requireCurrency(money.map(i => rows[start]?.cells[i] ?? ''), amounts, options.currency)
  const comma = amounts.some(value => /,\d{2}\D*$/.test(value)) && !amounts.some(value => /\.\d{2}\D*$/.test(value))
  const units = (i: number, cells: string[]) => cells[i] ? minorUnits(cells[i], comma) : 0
  return body.map(({ at, cells }): Raw => {
    const text = spaced(c.text.map(i => cells[i] ?? '').filter(Boolean).join(' ')), raw = { row: at, date: cells[c.date] ?? '', text }
    const refuse = (reason: string): Raw => ({ ...raw, amount: null, reason })
    if (!dateParts(raw.date)) return refuse('no transaction date in this row')
    if (c.currency >= 0 && cells[c.currency] && key(cells[c.currency]).toUpperCase() !== options.currency) return refuse(`${cells[c.currency]} is not the statement currency ${options.currency}`)
    if (c.state >= 0 && /pend|declin|revert|fail|cancel|reject/i.test(cells[c.state] ?? '')) return refuse(`the bank marks this line ${cells[c.state]}`)
    let amount: number | null
    if (c.moneyIn >= 0) {
      const paid = units(c.moneyIn, cells), spent = c.moneyOut < 0 ? 0 : units(c.moneyOut, cells)
      if (paid === null || spent === null) return refuse('the amount could not be read')
      if (paid && spent) return refuse('the row has money both in and out')
      amount = Math.abs(paid) - Math.abs(spent)
    } else {
      amount = units(c.amount, cells)
      if (amount !== null && c.direction >= 0) { const mark = key(cells[c.direction] ?? ''); if (/^(d|dr|debit)$/.test(mark)) amount = -Math.abs(amount) }
    }
    if (amount === null) return refuse('the amount could not be read exactly')
    if (!amount) return refuse('no money moved')
    return { ...raw, amount }
  })
}

function ofx(content: string, options: StatementOptions): Raw[] {
  const currency = /<CURDEF>\s*([A-Z]{3})/i.exec(content)?.[1].toUpperCase()
  if (currency && currency !== options.currency) problem('statement_currency', `The file is in ${currency}, not ${options.currency}.`, `Call again with currency ${currency}. ${CROSSING}`)
  const entity = (value: string) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  return [...content.matchAll(/<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>|$)/gi)].map(([, block], index) => {
    const tag = (name: string) => spaced(entity(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(block)?.[1] ?? ''))
    const amount = minorUnits(tag('TRNAMT')), date = tag('DTPOSTED').slice(0, 8)
    return { row: index + 1, date, amount: amount || null, text: spaced([tag('NAME'), tag('MEMO'), tag('CHECKNUM')].filter(Boolean).join(' ')), ...(!dateParts(date) ? { reason: 'no transaction date in this row' } : amount ? {} : { reason: 'the amount could not be read exactly' }) }
  })
}

export async function readStatement(content: string, options: StatementOptions): Promise<Statement> {
  const body = content.replace(/^\ufeff/, '')
  if (!body.trim()) problem('statement_empty', 'The statement has no text.', 'Send the full text of the bank export in content.')
  if (body.length > MAX_CONTENT) problem('statement_too_long', `The statement is over ${MAX_CONTENT} characters.`, 'Send a shorter date range. Overlapping days are safe.')
  const format = /<OFX>|<STMTTRN>/i.test(body) ? 'ofx' : 'csv'
  const raw = format === 'ofx' ? ofx(body, options) : csv(body, options)
  const good = raw.filter(line => !line.reason), unread = raw.flatMap(line => line.reason ? [{ row: line.row, reason: line.reason }] : [])
  if (!good.length) problem('statement_empty', 'No line with a date and an amount was found.', 'Check that content is the bank’s transaction export. Name the columns with columns if its headings are unusual.')
  if (good.length > MAX_LINES) problem('statement_too_long', `The statement has over ${MAX_LINES} lines.`, 'Send a shorter date range. Overlapping days are safe.')

  const parts = good.map(line => dateParts(line.date)!), loose = parts.flatMap(p => 'first' in p ? [p] : [])
  const dayFirst = loose.some(p => p.first > 12), monthFirst = loose.some(p => p.second > 12)
  let order: DateOrder = 'YMD', from: Statement['dateOrderFrom'] = 'dates'
  if (loose.length) {
    const unclear = (why: string) => problem('date_order_unclear', why, 'Look at the bank’s own statement for one date, then call again with dateOrder DMY or MDY.')
    if (dayFirst && monthFirst) unclear('Some dates only read as day first and others only as month first.')
    if (options.dateOrder && options.dateOrder !== 'YMD') [order, from] = [options.dateOrder, 'given']
    else if (dayFirst || monthFirst) order = dayFirst ? 'DMY' : 'MDY'
    else if (options.usualDateOrder) [order, from] = [options.usualDateOrder, 'country']
    else unclear(`Every date, such as ${good[0].date}, could be day first or month first.`)
  }
  const at = (p: DateParts) => 'fixed' in p ? p.fixed : order === 'MDY' ? calendar(p.year, p.first, p.second) : calendar(p.year, p.second, p.first)
  const account = spaced(options.account ?? '') || 'main', seen = new Map<string, number>(), lines: StatementLine[] = []
  for (const [i, line] of good.entries()) {
    const date = at(parts[i])
    if (!date) { unread.push({ row: line.row, reason: `${line.date} is not a date when read as ${order}` }); continue }
    if (date > options.today) {
      if (from === 'country') problem('date_order_unclear', `Read as ${order}, ${line.date} has not happened yet.`, 'Call again with dateOrder DMY or MDY.')
      unread.push({ row: line.row, reason: 'the date has not happened yet' }); continue
    }
    // The same line in next week's overlapping export gets the same id. Two
    // identical transfers on one day are told apart by counting them.
    const same = [key(account), options.currency, date, line.amount, key(line.text)].join('|'), nth = (seen.get(same) ?? 0) + 1
    seen.set(same, nth)
    lines.push({ id: (await digest(`${same}|${nth}`)).slice(0, 20), row: line.row, date, amount: line.amount!, text: line.text.slice(0, 300) })
  }
  if (!lines.length) problem('statement_empty', 'No line with a usable date was found.', 'Check the dates in the export and the dateOrder.')
  const dates = lines.map(line => line.date).sort(), total = (sign: number) => lines.reduce((sum, line) => sum + Math.max(0, sign * line.amount), 0)
  return { format, account, currency: options.currency, dateOrder: order, dateOrderFrom: from, from: dates[0], to: dates.at(-1)!, moneyIn: total(1), moneyOut: total(-1), lines, unread: unread.sort((a, b) => a.row - b.row) }
}
