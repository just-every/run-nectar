// How a payment recorded from a bank line is told apart from one somebody typed.
// Banks repeat a payer's words month after month and Nectar keeps one payment
// for each customer and reference, so the stored reference is the bank's words
// and then a short mark of the line.
import { plainMoney } from './decimal'

/** The evidence of such a payment begins with these words. */
export const FROM_LINE = 'Bank line '
export const lineReference = (text: string, line: string) => `${text.slice(0, 100) || 'Bank transfer'} · ${line.slice(0, 8)}`

/** What the bank took for a payment of a bill in another currency. It stays in the payment's evidence as the bank's own figure. */
export interface Arrived { currency: string; amount: number }
export const lineEvidence = (line: string, account: string, arrived?: Arrived) =>
  `${FROM_LINE}${line}, ${arrived ? `${arrived.currency} ${plainMoney(arrived.amount)} arrived, ` : ''}account ${account}`
export function arrivedFrom(evidence: string): Arrived | undefined {
  const [, currency, whole, part] = /^Bank line [0-9a-f]{20}, ([A-Z]{3}) (\d+)\.(\d{2}) arrived, account /.exec(evidence) ?? []
  return currency ? { currency, amount: Number(whole + part) } : undefined
}
export const bankWords = (reference: string) => reference.replace(/ · [0-9a-f]{8}$/, '')

/** What the bank or the card processor itself calls the money, without Nectar's own marks: the bank's words, or the
 * processor's payment ID. The books find the bank line and the payout line by it. Their shape takes 80 characters. */
export const moneyReference = (reference: string) => bankWords(reference).replace(/^stripe:[^:]+:(?=\w+$)/, '').slice(0, 80).trim()

/** True for a statement payment whose bank words are exactly the bound reference. */
export const SAME_BANK_WORDS_SQL = `(evidence LIKE '${FROM_LINE}%' AND lower(substr(reference,1,length(reference)-11))=lower(?))`
