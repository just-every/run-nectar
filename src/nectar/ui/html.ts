// Page frame and small form helpers. Every value is escaped; pages need no script.
import branding from '../../branding.json'
import { canReviewPantry } from '../ledger/pantry-sync'
import { can, canRead, roleName, type Actor } from '../actor'
import { givenWords } from '../credit-given'
import { formatInstant } from '../dates'
import { money } from '../decimal'
import { icon, type IconName } from './icons'
import { Html } from './markup'
import { personName, shellOf } from './shell'

export const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!))

export { Html }
export const raw = (html: string): Html => new Html(html)
export function h(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0]
  values.forEach((value, index) => { out += render(value) + strings[index + 1] })
  return new Html(out)
}

// An email address in running text may wrap only after its "@" or before a ".",
// never mid-word: <wbr> marks those points, and a hyphen stays joined to its neighbours.
const ADDRESS = /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[A-Za-z]{2,}/g
export function addresses(text: unknown): Html {
  const value = String(text ?? '')
  let out = '', last = 0
  for (const found of value.matchAll(ADDRESS)) {
    out += esc(value.slice(last, found.index)) + esc(found[0]).replace(/\w(?:-+\w)+/g, joined => `<span class="joined">${joined}</span>`).replace('@', '@<wbr>').replace(/\./g, '<wbr>.')
    last = found.index! + found[0].length
  }
  return raw(out + esc(value.slice(last)))
}

/** Who did something, by name; an address only when the person has no name on record. */
export const who = (actor: Actor, label: unknown) => addresses(personName(actor, label))

function render(value: unknown): string {
  if (value === null || value === undefined || value === false) return ''
  if (Array.isArray(value)) return value.map(render).join('')
  if (Html.is(value)) return value.html
  return esc(value)
}

// Keep day-to-day work and pending proposals visible. The grouped tools
// and proposals also appear with descriptions on More.
// Each destination shows only to a role that can open it (GOV-001).
export const NAV: { href: string; label: string; icon: IconName; show: (actor: Actor) => boolean }[] = [
  { href: '/app', label: 'Home', icon: 'home', show: () => true },
  { href: '/app/receivables', label: 'Receivables', icon: 'receivables', show: actor => canRead(actor, 'invoices') && canRead(actor, 'payments') && canRead(actor, 'customers') },
  { href: '/app/customers', label: 'Customers', icon: 'customers', show: actor => canRead(actor, 'customers') },
  { href: '/app/usage', label: 'Usage', icon: 'usage', show: actor => can(actor, 'read') },
  { href: '/app/billing', label: 'Billing', icon: 'billing', show: actor => can(actor, 'read') },
]
type Destination = (typeof NAV)[number] & { about: string }
const proposals: Destination = { href: '/app/proposals', label: 'Proposals', icon: 'proposals', about: 'Work an agent or a colleague prepared for your approval.', show: actor => can(actor, 'read') }
const groups: { label: string; items: Destination[] }[] = [
  { label: 'Billing tools', items: [
    { href: '/app/planned-bills', label: 'Planned bills', icon: 'clock', about: 'Approved bills with a later day: what goes out when, what is held and why.', show: actor => canRead(actor, 'invoices') && canRead(actor, 'customers') },
    { href: '/app/card-charges', label: 'Charge saved cards', icon: 'card', about: 'Every issued bill a saved card can pay now, charged together after you read the list.', show: actor => actor.kind === 'member' && actor.role === 'owner' },
    { href: '/app/catalog', label: 'Catalog', icon: 'catalog', about: 'Products, versioned prices, meters and the features each product grants.', show: actor => canRead(actor, 'catalog') },
    { href: '/app/answers', label: 'Billing answers', icon: 'sparkle', about: 'Ask about saved invoice calculations, source events and billing terms.', show: actor => canRead(actor, 'customers') && canRead(actor, 'invoices') },
    { href: '/app/cadences', label: 'Collections cadences', icon: 'receivables', about: 'Transfer reminders, promise holds, disputed amounts and owner escalation.', show: actor => can(actor, 'read') || can(actor, 'receivables') },
    { href: '/app/numbering', label: 'Number register', icon: 'billing', about: 'Captured and issued invoice numbers, credit notes, gaps and invoice series.', show: actor => canRead(actor, 'invoices') },
  ] },
  { label: 'Customer records', items: [
    { href: '/app/hierarchies', label: 'Customer hierarchies', icon: 'customers', about: 'Parent payers, division billing and shared commitment tracking.', show: actor => actor.kind === 'member' && actor.role === 'owner' },
    { href: '/app/erasures', label: 'Privacy erasure', icon: 'customers', about: 'Verify requests, erase personal data and review financial retention receipts.', show: actor => actor.kind === 'member' && can(actor, 'read') },
  ] },
  { label: 'Reporting', items: [
    { href: '/app/reports/billings', label: 'Reports', icon: 'exports', about: 'Billings, collections, receivables, credits, tax and unbilled usage, each figure drilled to its source.', show: actor => !can(actor, 'read') && canRead(actor, 'reports') },
    { href: '/app/reports/tax-nexus', label: 'Economic nexus', icon: 'exports', about: 'Track US sales and transactions against state thresholds.', show: actor => canRead(actor, 'reports') },
    { href: '/app/audit', label: 'Audit trail', icon: 'audit', about: 'Every change, approval and issue, with who made it.', show: actor => can(actor, 'export') && can(actor, 'read') },
    { href: '/app/exports', label: 'Exports', icon: 'exports', about: 'Invoices, usage, subscriptions and bill runs to keep or hand to your accountant.', show: actor => can(actor, 'export') },
  ] },
  { label: 'Data & integrations', items: [
    { href: '/app/import', label: 'Move in', icon: 'movein', about: 'Import customer or billing records from your previous biller and compare captured invoices in shadow.', show: actor => can(actor, 'records') },
    { href: '/app/pantry', label: 'Pantry sync', icon: 'exports', about: 'Post invoices and allocated payments, then compare outstanding balances.', show: canReviewPantry },
    { href: '/app/webhooks', label: 'Outbound webhooks', icon: 'access', about: 'Register receivers, rotate signing secrets and review delivery attempts.', show: actor => actor.kind === 'member' && can(actor, 'credentials') },
  ] },
  { label: 'Administration', items: [
    { href: '/app/settings', label: 'Business and tax', icon: 'settings', about: 'Billing identity, timezone, invoice numbering and the declared tax policy.', show: actor => can(actor, 'read') },
    { href: '/app/access', label: 'Access', icon: 'access', about: 'Who can sign in, their roles, and agent credentials.', show: actor => actor.kind === 'member' && can(actor, 'credentials') },
    { href: '/app/security', label: 'Sign-in security', icon: 'access', about: 'Your authenticator app, passkeys and recovery codes.', show: actor => actor.kind === 'member' },
  ] },
]
export const MORE = [proposals, ...groups.flatMap(group => group.items)]

const headers = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'strict-origin',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'content-security-policy': "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
}

const initials = (name: string) => name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(word => word[0]!.toUpperCase()).join('')
const ago = (ms: number, zone: string) => {
  const minutes = Math.max(1, Math.round((Date.now() - ms) / 60000))
  return minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.round(minutes / 60)} hr ago` : `on ${new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric' }).format(new Date(ms))}`
}
const clock = (zone: string) => {
  const at = new Date()
  const day = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(at).replace(/^(\w+),/, '$1')
  return h`<span>${day}</span> <span>${new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(at)}</span>`
}

export function page(title: string, actor: Actor | null, body: Html, { current = '', heading, url, status = 200, showNav = true, lang = 'en', script = '' }: { current?: string; heading?: Html; url?: URL; status?: number; showNav?: boolean; lang?: string; script?: string } = {}): Response {
  const notice = url?.searchParams.get('notice'), error = url?.searchParams.get('error')
  const shell = shellOf(actor)
  const link = (item: { href: string; label: string; icon: IconName }, count = 0) => h`<li><a href="${item.href}"${item.href === current ? raw(' aria-current="page"') : ''}>${icon(item.icon)}<span>${item.label}</span>${count ? h`<span class="count-pill" aria-label="${count} waiting">${count}</span>` : ''}</a></li>`
  const nav = actor && showNav ? h`<nav aria-label="Main">
    <ul aria-label="Workspace">${NAV.filter(item => item.show(actor)).map(item => link(item))}
      ${proposals.show(actor) ? link(proposals, shell?.pending ?? 0) : ''}</ul>
    ${groups.map(group => {
      const visible = group.items.filter(item => item.show(actor))
      if (!visible.length) return ''
      const expanded = visible.some(item => item.href === current)
      return h`<details${expanded ? raw(' open') : ''}><summary>${group.label}</summary>
        <ul>${visible.map(item => link(item))}</ul></details>`
    })}
  </nav>` : ''
  const role = roleName(actor)
  const name = actor && (!actor.name.trim() || actor.name.trim() === role) && actor.email ? actor.email : actor?.name ?? ''
  const who = actor ? h`<div class="side-foot"><p class="who"><span class="avatar" aria-hidden="true">${initials(name)}</span><span class="who-lines"><span class="who-name">${addresses(name)}</span>${role ? h`<span class="role">${role}</span>` : ''}${shell ? h`<span>${shell.legalName}</span>${shell.place ? h`<span>${shell.place}</span>` : ''}` : ''}</span></p>
    ${shell && nav ? h`<p class="synced">${icon('synced')}<span>${shell.lastUsage ? h`Usage imported<br>${ago(shell.lastUsage, shell.timezone)}` : h`No usage imported yet`}</span></p>` : ''}</div>` : ''
  const top = actor && shell && nav ? h`<header class="top"><p class="top-place">${shell.legalName}<span>Billing in ${new Intl.DateTimeFormat('en-US', { timeZone: shell.timezone, timeZoneName: 'longGeneric' }).formatToParts(new Date()).find(part => part.type === 'timeZoneName')?.value ?? shell.timezone}</span></p><p class="top-time">${clock(shell.timezone)}</p>${can(actor, 'records') ? h`<a class="button top-action" href="/app/billing#prepare">Prepare a bill run</a>` : ''}</header>` : ''
  const menu = nav ? h`<label class="menu-button" for="menu">${icon('menu')}<span>Menu</span></label>` : ''
  const search = actor && nav && canRead(actor, 'customers') ? h`<section class="card lookup"><form role="search" aria-label="Customer lookup" method="get" action="/app/customers">${field('Find a customer', 'search', { required: false, value: url?.pathname === '/app/customers' ? url.searchParams.get('search') ?? '' : '', hint: 'Name, email, customer ID, invoice or credit number, payment reference or metadata.' })}<button class="secondary" type="submit">Search</button></form></section>` : ''
  const document = h`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · ${branding.name}</title><link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" href="/brand/favicon-32.svg" type="image/svg+xml"><link rel="preload" href="/fonts/hanken-grotesk/hanken-grotesk-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin="anonymous"><link rel="stylesheet" href="/fonts/fonts.css"><link rel="stylesheet" href="/rer-theme.css"><link rel="stylesheet" href="/nectar.css">${script ? h`<script src="${script}" defer></script>` : ''}</head><body>
<div class="shell${nav ? '' : ' bare'}"><aside class="side"><div class="side-head"><a class="brand${branding.name.length > 8 ? ' long' : ''}" href="/app"><img src="/brand/mark.svg" alt="" width="36" height="36"><span data-rer-name>${branding.name}</span></a>${menu}</div>${nav ? raw('<input type="checkbox" id="menu" class="menu-toggle" aria-label="Show the menu">') : ''}${nav}${who}</aside>
<div class="column">${top}<main>${notice ? h`<p class="flash" role="status">${icon('paid')}<span>${notice}</span></p>` : ''}${error ? h`<p class="flash error" role="alert">${icon('alert')}<span>That did not work: ${describeError(error)}${error === 'second_approver_required' || error === 'exceeds_support_limit' ? givenWords(url?.searchParams.get('given')) : ''}</span></p>` : ''}${heading ?? ''}${search}${body}</main></div></div></body></html>`
  // Only a page that names its own same-origin script may run one (GOV-007 passkeys).
  return new Response(document.html, { status, headers: script ? { ...headers, 'content-security-policy': headers['content-security-policy'].replace("default-src 'none';", "default-src 'none'; script-src 'self'; connect-src 'self';") } : headers })
}

const ERRORS: Record<string, string> = {
  nothing_decided: 'no line had an answer, so nothing was changed.',
  card_payments_set_aside: 'every payment on this list was set aside. Answer each one by itself.',
  invoice_delivery_settings_changed: 'the invoice email policy changed. Reload and try issuing the invoice again.',
  invoice_delivery_held: 'this invoice was voided, credited or written off, or has a promise or dispute hold. Review the receivables record.',
  invoice_money_held: 'money is waiting that may already pay this bill, and nobody has said yet whether it does. Look at each amount under Credit held on the bill. Then use it, or ask for the bill in full. Nothing was sent or charged.',
  processor_cash_application_unconfirmed: 'Stripe has not put this transfer on the bill. If an automatic charge is authorized for the bill, withdraw it there first. Then try again.',
  automatic_charge_paused: 'the automatic charge of this bill waits for the owner, who releases it on the bill. Nothing was charged.',
  automatic_charge_confirmation_required: 'tick the box to confirm that this amount may be taken.',
  automatic_charge_not_found: 'no automatic charge waits for this bill any more. Reload and look again. Nothing was charged.',
  charge_review_changed: 'something about this bill changed since you opened this page: the amount, a payment in Stripe or money kept apart. Look at it again, then choose. Nothing was charged.',
  held_money_kept_apart: 'a person kept this money apart from this bill. Only a person with approval can change that, under Credit held on the bill.',
  invoice_charge_unresolved: 'a card charge of this bill has no answer yet, so it may be paid already. Nothing was used. Press Check existing payment on the bill first.',
  held_money_changed: 'the money held changed since you opened this page. Look at it again, then choose.',
  invoice_delivery_unavailable: 'invoice email is off, or this customer is not active. The owner turns invoice email on under Billing.',
  paid_invoice_required: 'this invoice is not paid, so there is no paid copy to send.',
  invoice_delivery_review_required: 'review and confirm the saved resend while its approval is still open.',
  invoice_delivery_source_changed: 'the invoice, recipient, mail settings or attachment changed after review.',
  invoice_delivery_recipient_unchanged: 'this address was already sent the invoice, or may have been. To send it there once more on purpose, use Send it again. A person who said they did not ask for your mail gets no more of it, bills included.',
  invoice_never_mailed: 'this invoice was never emailed, so there is nothing to send again.',
  erasure_mail_unclear: 'the confirmation email of this customer’s request may have been sent, so another is not sent for a day. Look at the request below and at the mail service. The owner can verify it by another method.',
  invoice_delivery_resend_unavailable: 'an email of this invoice is still on its way, or this one was already sent. Read the outcome under Invoice email.',
  invoice_details_unchanged: 'the bill already shows this name and address.',
  invoice_pdf_character_unsupported: 'the invoice’s PDF cannot print a character in this name.',
  invoice_not_wholly_unpaid: 'a payment or a credit is already on this bill, so it cannot be voided. Issue a credit note instead.',
  invoice_collection_unresolved: 'a payment of this bill may still arrive. Look again once it is settled.',
  confirmation_required: 'tick the box that confirms it.',
  invoice_delivery_stopped: 'the Business is stopped, so its mail relay is not used. Start it again, then approve the resend.',
  invoice_delivery_transport_unavailable: 'configure Resend, SendGrid, Cloudflare or the Business relay, with its sender.',

  stripe_secret_required: 'no Stripe key is saved. The owner sets the installation secret STRIPE_BILLING_SECRET to a test-mode key (sk_test_) from the company’s own Stripe account.',
  stripe_saved_card_required: 'this customer has chosen no default card. A card saved at signup is not charged without that choice. Send them a page that pays this invoice, which an agent can prepare as a proposal, or record money received another way. Nothing was charged.',
  invoice_payment_in_progress: 'the customer is paying this invoice on its pay page now. Look again in a few minutes. Nothing was charged.',
  invoice_pay_page_unavailable: 'this invoice cannot be paid on a pay page: it must be issued, unpaid and in US dollars, with no dispute or other collection at work.',
  payment_link_invoice_not_public: 'this link pays one customer’s invoice, so it cannot be shown in the public pricing table.',
  payment_link_test_mode_required: 'live payment links are off. The owner turns them on under Payment links, Live payments. To rehearse instead, save an sk_test_ key in STRIPE_BILLING_SECRET.',
  payment_link_mode_changed: 'this offer or link was prepared for the other Stripe mode or another account. Prepare it again.',
  payment_link_live_key_required: 'the saved Stripe key is not a live key. Save the live key (sk_live_) as the installation secret STRIPE_BILLING_SECRET first.',
  payment_link_live_account_changed: 'the Stripe account changed since this page was opened. Reload and read which account receives the money.',
  payment_link_live_charges_disabled: 'Stripe does not allow this account to take charges yet. Finish the account’s activation in Stripe, then try again.',
  payment_link_charges_authorization_required: 'this link charges each invoice automatically, so the buyer must agree to that to sign up.',
  payment_link_charges_not_offered: 'this link has no automatic charges to agree to.',
  standing_charge_confirmation_required: 'tick the box to confirm that automatic charges stop.',
  standing_charge_not_found: 'this subscription has no automatic charges.',
  standing_charge_changed: 'the automatic charges changed at the same moment. Reload and look again.',
  payment_link_live_already_on: 'live payment links are already on.',
  payment_link_live_already_off: 'live payment links are already off.',
  tax_review_required: 'the owner must declare the tax policy and review it in Business and tax first.',
  code_in_use: 'a product already uses that code.',
  stale: 'someone changed this record first. Reload and try again.',
  restored_member_details_mismatch: 'use Restore sign-in on the member’s saved row to keep their existing role and name.',
  source_changed: 'the usage, prices, contract terms or tax behind this invoice changed after it was prepared or approved. Prepare the bill run again and review it.',
  already_billed: 'some of this usage has already been billed on an issued invoice.',
  exceeds_balance: 'that is more than the invoice still owes.',
  cancellation_source_written_off: 'an invoice for this service has a write-off that is not fully recovered, so its unused days cannot be credited. End the plan at the end of the term instead, with no credit.',
  plan_change_source_written_off: 'an invoice for this period has a write-off that is not fully recovered, so no credit can be given. Make the change at period end instead, or record the recovery first.',
  plan_change_source_disputed: 'the customer disputed the card payment of an invoice for this period, so no credit can be given. Make the change at period end instead.',
  correction_event_already_voided: 'this reading was already voided. Reject any pending re-addition and remove the reading from your selection.',
  usage_debit_held: 'a correction added a voided reading again. Review the unissued debit in historical usage replay and prepare the affected bill again.',
  usage_debit_review_changed: 'open historical usage replay again and confirm the current debit and tax. Leave the debit on hold if you cannot verify both.',
  unissued_usage_debit_required: 'check the invoice and its credits. Only an unissued debit can be retired.',
  correction_stale: 'the records have changed. Reject this request and preview the correction again.',
  duplicate_credit_review_required: 'preview again and reconcile each credit and any other relief across this account.',
  invalid_duplicate_credit_review: 'check each note in a fresh preview. Choose a whole amount or split it once per destination with exact amounts before tax and tax.',
  confirm_duplicate_credit_review: 'verify the account, allocations and tax, then confirm the amount still to credit before approving.',
  duplicate_credit_exceeds_charge: 'the selected notes exceed the duplicate charge or its tax. Ask finance to check the split before proceeding.',
  duplicate_adjustment_review_required: 'the amount of the duplicate is unclear. Hold the correction and ask finance to reconcile the billed lines, tax and credits.',
  correction_source_written_off: 'an invoice this correction would credit has a write-off that is not fully recovered. Record the recovery first, then prepare the correction again.',
  write_off_carried_credit: 'a correction on this invoice left credit the customer has not used. Use it up first: bill an untaxed charge for the carried correction credit on the customer’s record, issue that invoice, then write this one off.',
  returned_on_already_given: 'whoever prepared this return already gave the day the money left. If that day is wrong, prepare another request.',
  return_reference_exists:'this money sent back is already recorded under that reference, out of the balance or on a paid bill. If it is the same transfer, do not record it again. For another transfer, use the bank’s own reference.',
  reference_in_use: 'that reference already names a different record. Use its own reference.',
  payment_reference_exists: 'this customer already has a payment under that reference. If it is the same money, do not record it again. For different money, enter the reference followed by the date received.',
  due_date_before_issue: 'the due date is before the invoice date.',
  currency_refund_not_supported: 'the processor recorded this refund in another currency than the invoice. Compare both in the processor.',
  hierarchy_currency_mismatch: 'a parent and its division must be billed in the same currency.',
  exceeds_returnable_amount: 'that is more than this payment still holds on the invoice.',
  payment_not_allocated: 'that payment is not applied to this invoice. Return unapplied money from the customer balance.',
  processor_refund_required: 'a payment processor collected this payment, so refund it with an invoice refund, or there and then credit it on the invoice.',
  card_refund_reference_required: 'the card company will report this refund too. Enter its own refund reference, which starts with re_ or pyr_, so it counts once.',
  money_back_not_open: 'nothing on this bill waits for that decision any more. Open the bill again to see where it stands.',
  money_back_changed: 'this bill or its payment changed a moment ago. Open the bill again and decide on what it shows now.',
  money_back_needs_check: 'the records of this refund need a check first. Compare it on the processor events page.',
  refund_already_credited: 'this refund already has its credit. Nothing more is needed.',
  processor_refund_not_credited:'the processor already refunded this invoice. Credit that refund on the invoice before sending another.',
  invalid_returned_on: 'the return date must be between the day the payment arrived and today. Only a return has one.',
  exceeds_payment: 'that is more than is left unallocated on this payment.',
  tax_not_reviewed: 'the owner must review the declared tax policy before invoices can be finalized.',
  tax_not_declared: 'declare the tax policy first.',
  blocking_exception: 'this draft has an exception that must be fixed before approval.',
  exceptions_not_acknowledged: 'tick that you reviewed the exceptions listed for this draft.',
  shadow_invoice: 'this is a shadow draft for comparison with the previous biller; it cannot be approved until the subscription is adopted.',
  price_request_stale: 'another price version was published. Reject this request and prepare it again.',
  price_already_decided: 'this price request was already decided.',
  policy_changed: 'this policy changed after preparation. Reject the request and prepare it again.',
  single_confirmation_required: 'confirm the exact change as single approver before applying it.',
  policy_already_decided: 'this policy request was already decided.',
  second_approver_required: 'another approver must approve this action; the person who prepared it cannot approve it.',
  exceeds_support_limit: 'this is more than Support may credit this customer in 24 hours. An owner or finance member decides it.',
  processor_cash_return_customer_invalid: 'Stripe needs a customer email before it can request return bank details. Update the customer in Stripe, then review the return again.',
  processor_cash_return_stale: 'the cash balance, customer or approval policy changed. Review the return again.',
  processor_cash_return_unconfirmed: 'the return outcome is not confirmed. Check the existing processor result before authorizing another return.',
  processor_cash_allocation_exceeds_balance: 'the selected amount exceeds the available transfer or the invoice balance.',
  price_switch_needs_preparation: 'this older price switch has no saved preparer identity. Discard it and preview it again.',
  price_override_needs_preparation: 'this older contract price has no saved preparer identity. Reject it and propose it again.',
  price_proposal_needs_preparation: 'this older price proposal has no saved preparer identity. Reject it and prepare a new proposal.',
  proposal_stale: 'the records changed after this proposal was prepared. Ask for a new proposal.',
  card_payment_changed: 'what becomes of the card payment changed after you opened this page. Nothing was issued or recorded. Read it again before you answer.',
  orbit_review_stale: 'the customer or billing entity changed. Review the updated draft and confirm the terms again.',
  orbit_price_unavailable: 'the mapped price is unavailable. Ask the owner to check the catalog.',
  orbit_flat_quantity: 'a flat-rate Orbit quote requires a quantity of one.',
  correction_rows_rejected: 'some added usage rows would be rejected. Fix them and propose the correction again.',
  reviewed_fingerprint_changed: 'the files changed since they were reviewed. Preview them again.',
  undo_blocked: 'some moved-in records were edited or billed since the import, a closed month counts them, or a record that stays still uses them, such as one kept for an erased customer. This step removed nothing. Check the move journal for the records in use and any decision you can make. Keep the records of erased customers and closed months.',
  undo_changed: 'a record of this move changed at the same moment, so this step removed nothing. Read the move journal again and go on from there.',
  import_unfinished: 'a move-in is still landing or being taken back. Check the journal under Move in. Close the month once the move has finished.',
  unsupported_address_country: 'choose a supported billing address country.',
  address_country_required: 'choose a billing address country before entering its state or region.',
  address_region_required: 'enter the billing address state or region.',
  workspace_currency_required: 'choose a workspace currency.',
  invalid_tax_mode: 'choose a tax profile for the selected jurisdiction.',
  purse_invalid_link: 'use a supplier link from the Purse installation configured by your owner.',
  purse_unavailable: 'Purse could not be reached. Try refreshing after checking with the buyer.',
  purse_link_unavailable: 'Purse could not open this supplier link. Check that the link is current and authorized.',
  purse_buyer_mismatch: 'the owner must link this Nectar customer to the configured Purse installation.',
  purse_po_mismatch: 'the Purse order must match the purchase order on the issued invoice.',
  purse_po_price_mismatch: 'the Purse unit price and currency must match the issued invoice.',
  purse_invoice_access_required: 'the buyer must authorize invoice submission on this supplier link.',
  purse_form_unsupported: 'the Purse invoice form could not be matched. Check the order in Purse.',
  purse_invoice_lines_unsupported: 'submission currently supports one invoice line at its purchase order price.',
  purse_invoice_already_exists: 'Purse already lists this invoice number. Check the existing submission with the buyer.',
  purse_submission_link_changed: 'use the original supplier link to refresh this submission.',
  purse_submission_not_found: 'Purse did not return a matching submission.',
  purse_submission_rejected: 'Purse rejected the upload. Check the PO and available quantity with the buyer, then submit again.',
  business_not_configured: 'the owner must enter the business details first.',
  record_is_immutable: 'this record is kept as history and cannot be changed.',
  person_required: 'a person must make this decision; agent credentials can only prepare it.',
  forbidden: 'your role does not allow this.',
  owner_required: 'only the owner can do this.',
  meter_already_billed: 'another subscription of this customer already bills that meter.',
  sandbox_catalog_changed: 'the copied catalog changed during the request. Try again.',
  sandbox_preview_changed: 'the preview changed before the test invoice could be issued. Review it and advance the test clock again.',
  sandbox_event_conflict: 'that event ID already has different details. Use a new ID for a different event.',
  sandbox_event_erased: 'that event ID was erased. Use a new ID for a different event.',
  sandbox_usage_period_closed: 'the test clock has closed that period. Enter usage for an open period.',
  sandbox_usage_no_preview: 'that period is entirely within the trial. Enter usage for a period with a billing preview.',
  sandbox_usage_clock_range: 'choose a usage date in a period that closes within ten years of the customer’s start.',
  sandbox_advance_too_many_previews: 'choose a date within the first 120 billing previews for this sandbox customer.',
  sandbox_usage_amount_too_large: 'the combined charges for that period are too large. Try a smaller usage quantity.',
  sandbox_usage_changed: 'usage changed during the request. Review the recorded events and try again.',
  period_already_invoiced: 'that period is already invoiced. Start the change on the first day after it. For more service before then, add a one-time charge to the subscription, which joins the next invoice; for less, record a credit note.',
  precondition_failed: 'something this rests on is no longer as it was when it was prepared, so nothing was done. Open it again, read what it says now, and prepare it anew if this repeats. Do not go on with a step that depends on it.',
  cutover_overlaps_previous_biller: 'the previous biller already billed that period. Choose a later cutover.',
  cutover_billed_by_previous_biller: 'the previous biller bills that renewal itself, or already has. Choose a later cutover, or confirm that you stopped it there before it could bill.',
  move_unfinished: 'the move is not finished. Check the move journal for its state and any records that need review before cutover.',
  normalized_history_evidence_required: 'Nectar has no record of what these subscriptions were in that month. Choose the month they were read from Stripe, or a later one.',
  cutover_plan_changed: 'what is ready changed since that check. Check again and review it.',
  nothing_ready_to_adopt: 'nothing is ready to start here yet. Check what is held and why.',
  subscription_ends_before_cutover: 'this subscription ends in Stripe before it could start here.',
  file_size: 'a file is larger than 6 MB. Capture fewer months of invoices, and keep each subscription’s latest one.',
  shadow_not_reconciled: 'no shadow period agrees with the previous biller yet. Reconcile, or confirm that you accept the difference.',
  balances_changed: 'the balances changed since this reminder was drafted. Prepare it again.',
  comparison_changed: 'what the two sides hold changed since you read this task, so it stays open. Read it again, then mark it done.',
  notice_event_changed: 'the billing event changed before the email was confirmed.',
  notice_preview_unavailable: 'the saved preview is unavailable. This trial end date already has a preparation.',
  notice_recipient_required: 'Add a billing email to the customer before previewing the notice.',
  notice_sender_disabled: 'Nectar is not selected to send this email.',
  timezone_fixed_after_first_invoice: 'the billing timezone cannot change once an invoice is issued.',
  customer_category_disabled: 'the owner must set a customer category label in Business and tax first.',
  mfa_required: 'confirm it’s you with your second factor on Sign-in security first.',
  mfa_enrollment_required: 'enroll a second factor on Sign-in security first.',
  mfa_step_up_required: 'your last check is more than 15 minutes old. Confirm it’s you on Sign-in security, then try again.',
  mfa_code_invalid: 'that code is not right, or it was already used.',
  mfa_locked: 'too many wrong codes. Wait 15 minutes and try again.',
  mfa_key_missing: 'this installation has no MFA key, so authenticator apps cannot be set up. Use a passkey, or ask the owner to set MFA_KEY.',
  mfa_key_changed: 'this installation’s MFA key cannot open that authenticator secret. Set it up again.',
}
export const explains = (code: string) => Object.hasOwn(ERRORS, code)
export const describeError = (code: string) => explains(code) ? ERRORS[code] : code.replace(/_/g, ' ') + '.'

export const hidden = (name: string, value: unknown) => h`<input type="hidden" name="${name}" value="${value}">`

/** A POST form to the shared action door; returnTo may contain {id} for the created record. */
/** `primary` marks the one decision a screen leads with: its button carries the brand gradient. */
export function form(action: string, returnTo: string, fields: unknown, submit: string, { multipart = false, secondary = false, primary = false, layout = '' } = {}) {
  return h`<form method="post" action="/app/do/${action}"${layout ? h` class="${layout}"` : ''}${multipart ? raw(' enctype="multipart/form-data"') : ''}>${hidden('returnTo', returnTo)}${fields}<button type="submit"${secondary ? raw(' class="secondary"') : primary ? raw(' class="cta"') : ''}>${submit}</button></form>`
}

// Several forms share a page, so every control gets its own id.
let sequence = 0
const uid = (name: string) => `f-${name.replace(/[^\w-]/g, '')}-${(sequence = (sequence + 1) % 1_000_000)}`

export function field(label: string, name: string, { type = 'text', value = '', required = true, hint = '', step = '' }: { type?: string; value?: unknown; required?: boolean; hint?: string; step?: string } = {}) {
  const id = uid(name)
  return h`<div class="field"><label for="${id}">${label}</label><input id="${id}" type="${type}" name="${name}" value="${value}"${step ? h` step="${step}"` : ''}${required ? raw(' required') : ''}${hint ? raw(` aria-describedby="${esc(id)}-hint"`) : ''}>${fieldHint(id, hint)}</div>`
}
const fieldHint = (id: string, hint: string) => hint ? h`<p class="hint" id="${id}-hint">${hint}</p>` : ''

export function area(label: string, name: string, value = '', required = true, rows = 4) {
  const id = uid(name)
  return h`<div class="field"><label for="${id}">${label}</label><textarea id="${id}" name="${name}" rows="${rows}"${required ? raw(' required') : ''}>${value}</textarea></div>`
}

export function select(label: string, name: string, options: { value: string; label: string }[], selected = '', { required = true, blank = '', hint = '' } = {}) {
  const id = uid(name)
  return h`<div class="field"><label for="${id}">${label}</label><select id="${id}" name="${name}"${required ? raw(' required') : ''}${hint ? raw(` aria-describedby="${esc(id)}-hint"`) : ''}>${blank ? h`<option value="">${blank}</option>` : ''}${options.map(option => h`<option value="${option.value}"${option.value === selected ? raw(' selected') : ''}>${option.label}</option>`)}</select>${fieldHint(id, hint)}</div>`
}

export function fileField(label: string, name: string, { required = false, accept = '', hint = '', multiple = false } = {}) {
  const id = uid(name)
  return h`<div class="field"><label for="${id}">${label}</label><input id="${id}" type="file" name="${name}"${multiple ? raw(' multiple') : ''}${accept ? h` accept="${accept}"` : ''}${required ? raw(' required') : ''}${hint ? raw(` aria-describedby="${esc(id)}-hint"`) : ''}>${fieldHint(id, hint)}</div>`
}

export function check(label: string, name: string, { checked = false, value = 'yes' } = {}) {
  return h`<label class="check"><input type="checkbox" name="${name}" value="${value}"${checked ? raw(' checked') : ''}> ${label}</label>`
}

export const checks = (legend: string, name: string, options: { value: string; label: string }[], selected: string[] = []) =>
  h`<fieldset><legend>${legend}</legend>${options.map(option => check(option.label, name, { value: option.value, checked: selected.includes(option.value) }))}</fieldset>`

// On a phone each row stacks as label and value pairs; data-label carries the column heading.
// Columns whose heading ends in '$' are right-aligned numbers (the '$' is not shown).
// `lead` marks a page's main list: its empty state is drawn larger, with an icon.
// `lines` marks invoice lines: on a phone their quantity, unit and amount share one row.
// Empty cells are marked so a phone card leaves out their label; text cells wrap addresses only at "@" or ".".
const isEmpty = (cell: unknown) => cell === '' || cell === null || cell === undefined
export const table = (headers: string[], rows: unknown[][], { empty = 'Nothing here yet.', lead = false, lines = false } = {}) => rows.length
  ? h`<div class="table-wrap${lines ? ' lines' : ''}"><table><thead><tr>${headers.map(header => h`<th scope="col"${header.endsWith('$') ? raw(' class="num"') : ''}>${header.replace(/\$$/, '')}</th>`)}</tr></thead><tbody>${rows.map(row => h`<tr>${row.map((cell, index) => h`<td${headers[index] ? h` data-label="${headers[index].replace(/\$$/, '')}"` : ''}${headers[index]?.endsWith('$') ? raw(' class="num"') : ''}${isEmpty(cell) ? raw(' data-empty') : ''}>${typeof cell === 'string' ? addresses(cell) : cell}</td>`)}</tr>`)}</tbody></table></div>`
  : emptyState(empty, lead)

/** An empty state: its first sentence carries the news, the rest says what to do. */
export function emptyState(text: string, lead = false) {
  const stop = text.indexOf('. ')
  const [first, rest] = stop === -1 ? [text, ''] : [text.slice(0, stop + 1), text.slice(stop + 2)]
  return h`<p class="empty${lead ? ' lead' : ''}">${lead ? h`<span class="empty-art">${icon('proposals')}</span>` : ''}<b>${first}</b>${rest ? ` ${rest}` : ''}</p>`
}

/** A state marker beside a step or an exception: done, still open, needs attention, or a plain item. */
export function marker(kind: 'done' | 'open' | 'alert' | 'plain') {
  return h`<span class="marker marker-${kind}">${icon(kind === 'done' ? 'paid' : kind === 'open' ? 'open' : kind === 'alert' ? 'alert' : 'arrow')}</span>`
}

const TONES: Record<string, 'good' | 'pending' | 'alert'> = {
  issued: 'good', approved: 'good', paid: 'good', active: 'good', live: 'good', done: 'good', exported: 'good', completed: 'good', reconciled: 'good', reviewed: 'good', allowed: 'good', finalised: 'good',
  draft: 'pending', shadow: 'pending', proposed: 'pending', pending: 'pending', open: 'pending', trial: 'pending', trialing: 'pending', 'not reviewed': 'pending', 'partly paid': 'pending', planned: 'pending', 'waiting for approval': 'pending',
  overdue: 'alert', held: 'alert', 'needs review': 'alert', rejected: 'alert', stale: 'alert', 'not reconciled': 'alert', denied: 'alert', blocked: 'alert', ended: 'alert', revoked: 'alert',
}
/** A status chip, toned by its words; the words carry the meaning, the tone only supports them. */
export const tag = (text: unknown) => { const tone = TONES[String(text ?? '').toLowerCase()]; return h`<span class="tag${tone ? ` tone-${tone}` : ''}">${text}</span>` }

export const cents = (value: number | null | undefined,currency='USD') => value === null || value === undefined ? '—' : money(value,currency)

/** Machine facts stay out of the work view, inside a keyboard-operable Details disclosure. */
export const details = (facts: Record<string, unknown>, summary = 'Details') =>
  h`<details class="facts"><summary>${summary}</summary><dl>${Object.entries(facts).map(([key, value]) => h`<dt>${key}</dt><dd><code>${addresses(typeof value === 'string' ? value : JSON.stringify(value, null, 1))}</code></dd>`)}</dl></details>`

/** An instant as people read it, in the business's billing timezone. */
export const when = (ms: number | null | undefined, zone: string) => ms ? formatInstant(ms, zone) : '—'
