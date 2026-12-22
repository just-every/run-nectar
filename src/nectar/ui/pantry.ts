import type { Bindings } from '../../auth.server'
import { can, type Actor } from '../actor'
import { NectarError } from '../core'
import { formatInstant } from '../dates'
import { pantryAccounts } from '../ledger/pantry-mapping'
import { pantrySyncView } from '../ledger/pantry-sync'
import { cents, field, form, h, hidden, page, select, table } from './html'
import { booksSection } from './pantry-books'
import { shellOf } from './shell'

const path = '/app/pantry'
const invoicePath = (id: string) => `${path}?invoice=${encodeURIComponent(id)}`

const ERROR_LABELS: Record<string, string> = {
  pantry_origin_changed: 'This mapping is already linked to a different Pantry origin.',
  stale: 'The source or Pantry mapping changed. Reload this page and try again.',
  pantry_mapping_required: 'Confirm the account mapping with the connected Pantry credential before syncing.',
  pantry_book_unverified: 'Nectar could not verify the original Pantry book with this credential.',
  pantry_rotation_pending: 'Restore the original credential and resolve pending postings before rotating it.',
  pantry_customer_contact_unknown: 'Use the ID of an active customer contact in Pantry.',
  pantry_income_account_unknown: 'Choose an income account available in Pantry.',
  pantry_bank_account_unknown: 'Choose a bank or clearing account available in Pantry.',
  pantry_tax_code_unknown: 'Choose a tax code available in Pantry.',
  pantry_tax_mapping_required: 'Choose a Pantry tax code before syncing a taxed invoice.',
  pantry_tax_basis_unsupported: 'This invoice’s frozen tax basis cannot be represented with one Pantry tax code.',
  pantry_draft_review_required: 'The Pantry draft matches. Review and issue it in Pantry, then sync again to post payments.',
  pantry_use_send: 'Sales now go to Pantry with Send what is new on the Pantry page. Use that, so no payment is recorded twice.',
  pantry_unreachable: 'Pantry did not respond. Retry from this page.',
  pantry_invalid_response: 'Pantry returned an unreadable response.',
  pantry_retry_credential_changed: 'Restore the original Pantry credential before retrying this posting.',
  pantry_invoice_missing: 'Pantry did not return the synced invoice.',
  pantry_invoice_mismatch: 'Pantry returned invoice details that differ from Nectar.',
  pantry_payment_mismatch: 'Pantry returned payment or allocation details that differ from Nectar.',
  pantry_http_401: 'Pantry rejected the integration credential.',
  pantry_http_403: 'The Pantry credential lacks the required scope.',
  pantry_http_409: 'Pantry refused the posting. Check its period locks and existing records.',
  pantry_http_429: 'Pantry is rate limiting requests. Wait a minute before retrying.',
}
const errorLabel = (code: string) => ERROR_LABELS[code] ??
  (/^pantry_http_5\d\d$/.test(code) ? `Pantry did not confirm the posting (HTTP ${code.slice(-3)}). Retry from this page.` : code.replaceAll('_', ' '))

async function mappingForm(env: Bindings, returnTo: string, mapping: Awaited<ReturnType<typeof pantrySyncView>>['mapping']) {
  try {
    const { accounts, bankAccounts, taxCodes } = await pantryAccounts(env)
    const options = (rows: typeof accounts) => [{ value: '', label: 'Choose an account' }, ...rows.map(row => ({ value: row.id, label: row.name }))]
    return form('pantry.configure', returnTo, h`
      ${select('Pantry income account', 'income_account', options(accounts), mapping?.incomeAccountId ?? '')}
      ${select('Pantry bank or clearing account', 'bank_account', options(bankAccounts), mapping?.bankAccountId ?? '')}
      ${select('Pantry sales tax code', 'tax_code', taxCodes.map(row => ({ value: row.id, label: row.name })), mapping?.taxCodeId ?? '',
        { required: false, blank: 'No tax code mapped', hint: 'Set a code for the business’s declared sales tax. Taxed invoices are sent as drafts.' })}
    `, 'Save accounts')
  } catch (error) {
    if (!(error instanceof NectarError)) throw error
    return h`<p role="status">${errorLabel(error.code)}</p>`
  }
}

export async function pantrySyncPage(env: Bindings, actor: Actor, url: URL) {
  const id = url.searchParams.get('invoice') || undefined
  const view = await pantrySyncView(env, actor, id)
  const editor = can(actor, 'approve')
  const selected = id ? view.invoices[0] : undefined
  const back = selected ? invoicePath(selected.id) : path
  const error = url.searchParams.get('error')
  return page('Pantry sync', actor, h`
    ${selected ? h`<p class="crumbs"><a href="${path}">Pantry sync</a> · <a href="/app/invoices/${selected.id}">Nectar invoice ${selected.number}</a></p>` : ''}
    <h1>Pantry sync</h1>
    ${error && ERROR_LABELS[error] ? h`<p role="status">${errorLabel(error)}</p>` : ''}
    ${!view.connected ? h`<section class="card"><h2>Connection</h2><p>${view.connectionChanged
      ? 'The Pantry connection changed or needs verification. Ask the owner to confirm the account mapping.'
      : 'Ask the owner to configure this installation’s Pantry origin and integration credential.'}</p></section>` : ''}
    ${editor && (view.connected || (actor.role === 'owner' && view.canRefreshMapping)) ? h`<section class="card"><h2>Account mapping</h2>
      ${await mappingForm(env, back, view.mapping)}</section>` : ''}
    ${view.connected && !selected ? await booksSection(env, actor, url) : ''}
    <section class="card"><h2>Outstanding balances</h2>
      <p>The earlier link for one USD invoice at a time. Pantry balances reflect the last sync. Differences are Nectar minus Pantry. It never sends credit notes, refunds, returned payments or write-offs. The month check covers those.</p>
      ${!selected ? h`<p>Showing up to 100 recent invoices, with posting errors first. Open an invoice to sync it or review its postings.</p>` : ''}
      ${table(['Invoice', 'Customer', 'Nectar open$', 'Pantry open$', 'Difference$', 'Status'], view.invoices.map(invoice => {
        const errors = invoice.postings.flatMap(posting => posting.error ? [posting.error] : [])
        if (invoice.balance?.error) errors.push(invoice.balance.error)
        const status = errors.length ? errors.map(code => h`<span class="sub">${errorLabel(code)}</span>`)
          : invoice.postings.some(posting => !posting.remoteId) ? 'Pending retry'
          : invoice.balance && invoice.notSentHere ? 'Not compared: this link never sent its credits, refunds or write-offs'
          : invoice.balance ? invoice.differenceCents === 0 ? 'Matched' : 'Balance differs'
          : invoice.totalCents <= 0 ? 'Nonpositive total' : 'Awaiting sync'
        const pending = invoice.pendingAllocations
        return [h`<a href="${invoicePath(invoice.id)}">${invoice.number}</a>`, invoice.customer,
          cents(invoice.balanceCents), cents(invoice.balance?.openCents), cents(invoice.differenceCents),
          h`${status}${pending ? h`<span class="sub">${pending} payment allocation${pending === 1 ? '' : 's'} pending</span>` : ''}`]
      }), { empty: 'No issued USD invoices for this business.' })}
    </section>
    ${selected ? h`
      ${editor && view.connected && view.mapping ? h`<section class="card"><h2>Sync ${selected.number}</h2>
        ${form('pantry.contact', back, h`${hidden('customer', selected.customerId)}
          ${field('Pantry customer contact ID', 'contact', { value: selected.contactId ?? '', hint: 'Use the existing customer contact ID from Pantry.' })}`, 'Save customer mapping', { secondary: true })}
        ${selected.taxCents > 0 ? h`<p>Nectar issued ${cents(selected.subtotalCents)} before tax, with ${cents(selected.taxCents)} in tax and a ${cents(selected.totalCents)} total. Verify these figures on the draft in Pantry before issuing it.</p>` : ''}
        ${selected.totalCents <= 0 ? h`<p>Pantry sync requires a positive invoice total.</p>`
          : selected.taxCents !== 0 && !view.mapping.taxCodeId && !selected.postings.length ? h`<p>Choose a Pantry sales tax code under Account mapping.</p>`
          : selected.contactId || selected.postings.length ? form('pantry.sync', back, hidden('invoice', selected.id), 'Sync invoice and payments', { primary: true }) : ''}
        </section>` : ''}
      <section class="card"><h2>Posting history</h2>
        ${selected.balance ? h`<p>Last Pantry balance check ${formatInstant(selected.balance.checkedAt, shellOf(actor)?.timezone ?? 'UTC')}.${selected.balance.error && selected.balance.openCents !== null ? ' Showing the last confirmed balance.' : ''}</p>` : ''}
        ${table(['Record', 'Pantry ID', 'Attempts', 'Result'], selected.postings.map(posting =>
          [posting.kind === 'invoice' ? 'Invoice' : 'Payment allocation', posting.remoteId ?? '—', posting.attempts,
            posting.error ? errorLabel(posting.error) : posting.remoteId
              ? posting.kind === 'invoice' && selected.taxCents !== 0 && selected.balance?.openCents == null ? 'Sent to Pantry for review' : 'Posted'
              : 'Pending']), { empty: 'No postings attempted.' })}
      </section>` : ''}
  `, { current: path, url })
}
