// How a payment recorded from a bank line is told apart from one somebody typed.
// Banks repeat a payer's words month after month and Nectar keeps one payment
// for each customer and reference, so the stored reference is the bank's words
// and then a short mark of the line.

/** The evidence of such a payment begins with these words. */
export const FROM_LINE = 'Bank line '
export const lineReference = (text: string, line: string) => `${text.slice(0, 100) || 'Bank transfer'} · ${line.slice(0, 8)}`
export const bankWords = (reference: string) => reference.replace(/ · [0-9a-f]{8}$/, '')

/** What the bank or the card processor itself calls the money, without Nectar's own marks: the bank's words, or the
 * processor's payment ID. The books find the bank line and the payout line by it. Their shape takes 80 characters. */
export const moneyReference = (reference: string) => bankWords(reference).replace(/^stripe:[^:]+:(?=\w+$)/, '').slice(0, 80).trim()

/** True for a statement payment whose bank words are exactly the bound reference. */
export const SAME_BANK_WORDS_SQL = `(evidence LIKE '${FROM_LINE}%' AND lower(substr(reference,1,length(reference)-11))=lower(?))`
