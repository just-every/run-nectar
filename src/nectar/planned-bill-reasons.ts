// Why an approved bill did not go out on its day, and who does what next. Only
// another amount needs a new approval. Everything else goes out by itself, on
// the approved terms, once its cause is gone.
const SELF = 'Nectar then issues this bill by itself, on the approved terms.'
const AGAIN = 'or a person cancels this bill and the agent sends it again for approval, with replaces set to the cancelled proposal'

const REASONS: Record<string, { why: string; next: string }> = {
  approved_total_differs: { why: 'The company’s tax now gives another total or rate than the one a person approved.',
    next: `Nectar never issues another total. If the tax change was a mistake, the owner corrects the tax policy or the customer’s tax status and this bill goes out by itself; ${AGAIN}. For a signed total, agree the new total with the buyer first.` },
  tax_review_required: { why: 'The tax policy is waiting for the owner’s review.', next: `The owner reviews it at /app/settings. ${SELF}` },
  customer_not_found: { why: 'The customer is no longer active.', next: 'A person makes sure who owes this. Cancel this bill if the sale ended.' },
  invoice_blocked: { why: 'A required fact is missing, such as the customer’s purchase order number.', next: `A person records what is missing on the customer. ${SELF}` },
  consolidation_required: { why: 'This customer is now billed together with its parent.', next: `A person takes it out of the shared invoice. ${SELF} To bill it another way, cancel this bill.` },
  invoice_discarded: { why: 'A person discarded the invoice prepared for this bill.', next: 'Ask that person. If the bill is still owed, a person cancels it here and the agent sends it again for approval, with replaces set to the cancelled proposal.' },
  currency_mismatch: { why: 'The customer is billed in another currency than the approved one.', next: `Nectar never converts. A person cancels this bill, ${AGAIN.slice(3)}.` },
}

export const heldWhy = (reason: string) => REASONS[reason]?.why ?? `Nectar could not issue it: ${reason.replaceAll('_', ' ')}.`
/** `detail` is what the refusal recorded. Its missing facts are said in words, since not every reader sees it. */
export const heldNext = (reason: string, detail?: unknown) => [...(reason === 'invoice_blocked' && Array.isArray(detail) ? detail.map(fact => fact.message as string) : []),
  REASONS[reason]?.next ?? `A person opens the bill and removes the cause. ${SELF}`].join(' ')
