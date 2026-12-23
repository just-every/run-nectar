// What went wrong with the link to Pantry, and who can put it right.
const SCOPES = 'contacts:write, invoices:write, payments:write and post'

export const BOOKS_REFUSALS: Record<string, { message: string; next: string }> = {
  pantry_connection_missing: { message: 'Nectar is not connected to Pantry.', next: `Ask the owner to create an integration credential in Pantry with the scopes ${SCOPES}. They set PANTRY_ORIGIN to Pantry’s https address and PANTRY_INTEGRATION_TOKEN to the credential in this Nectar installation’s private settings. Then call again.` },
  pantry_mapping_required: { message: 'The Pantry credential changed since a person last confirmed the accounts.', next: 'Ask the owner to open /app/pantry in Nectar and save the account mapping again. Then call again.' },
  pantry_origin_changed: { message: 'The saved accounts belong to a different Pantry address.', next: 'Ask the owner to restore the original PANTRY_ORIGIN. One company keeps one set of books.' },
  pantry_unreachable: { message: 'Pantry did not answer. Some entries may have been recorded.', next: 'Send again. Pantry knows each entry by its ID and never records one twice.' },
  pantry_invalid_response: { message: 'Pantry’s answer could not be read. Some entries may have been recorded.', next: 'Check that Pantry is up to date, then send again. Nothing is recorded twice.' },
  pantry_http_401: { message: 'Pantry rejected the credential.', next: 'Ask the owner to replace PANTRY_INTEGRATION_TOKEN with an active Pantry integration credential.' },
  pantry_http_403: { message: 'The Pantry credential lacks a scope.', next: `Ask the owner for a Pantry credential with the scopes ${SCOPES}.` },
  pantry_http_404: { message: 'This Pantry does not have the sales ledger yet.', next: 'Ask the owner to update Pantry, then call again.' },
  pantry_http_409: { message: 'Pantry refused the whole call.', next: 'Read what Pantry said. If it is paused or stopped, ask the owner to resume it. If a month is closed, choose recordLateOn in an open month.' },
  pantry_http_429: { message: 'Pantry has had too many calls.', next: 'Wait a minute, then send again.' },
  books_payment_moved: { message: 'A payment was moved to another bill while this send was being prepared, so its entries did not go.', next: 'Send again. It reads the payments as they are now.' },
  books_choose_account: { message: 'Pantry has more than one account or sales tax code for this and none is chosen.', next: 'Ask the owner which one to use. Call again with its ID in the argument named here, or ask a person to save it at /app/pantry.' },
  books_account_unknown: { message: 'Pantry has no such account or sales tax code for this.', next: 'Use an ID from choices, or the account’s code.' },
  books_worth_unknown: { message: 'inBooks names an entry that takes neither a rate nor an amount, or names one twice.', next: 'Use the entry IDs that attention gives with rate_needed and amount_needed, each once.' },
  books_worth_invalid: { message: 'inBooks does not say what this entry is worth in the books.', next: 'An invoice needs rate and source: the book currency for one unit of its own, as text such as "0.79", with at most 8 decimals. A payment or refund needs amount, the whole minor units the bank moved.' },
  books_period_invalid: { message: 'The period is not valid.', next: 'Send from and to as YYYY-MM-DD, with from on or before to.' },
  books_period_ahead: { message: 'The period ends after today.', next: 'Use today or an earlier day for to.' },
  books_period_before_books: { message: 'The books in Pantry start after this period.', next: 'Choose a period that ends on or after booksStart.' },
  books_check_too_large: { message: 'There are more than 5,000 entries from the start of the books to the end of this period, which is the most Pantry compares at once.', next: 'Tell the owner. Send still works, and nectar.books.entries lists every entry for a comparison elsewhere.' },
  invalid_record_late_on: { message: 'recordLateOn is not a date.', next: 'Send it as YYYY-MM-DD, in an open month.' },
  business_not_configured: { message: 'Nectar has no company details yet.', next: 'Call nectar.setup.status and follow its next steps.' },
}

const SERVER = { message: 'Pantry had a problem. Some entries may have been recorded.', next: 'Send again. Nothing is recorded twice.' }
export const booksRefusal = (code: string) => Object.hasOwn(BOOKS_REFUSALS, code) ? BOOKS_REFUSALS[code]
  : /^pantry_http_/.test(code) ? SERVER : undefined
