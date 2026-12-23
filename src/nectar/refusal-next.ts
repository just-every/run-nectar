// What a refused API caller can do next. A refusal keeps its code and status;
// this only names the door, or the person, that can take the step.
import type { Actor } from './actor'
import { CARD_NEXT } from './card-payments'
import type { Row } from './core'
import { CONFIRM_TAX_HOW, OFFER_HOW } from './first-payment'
import { REFUND_CREDIT_BLOCKS } from './refund-credit-blocks'
import { INVOICE_PAGE_HOW } from './saved-card'

const INVOICE_HOW = 'To bill one sale, POST /api/nectar/proposal.create {"kind":"amendment","title":"Onboarding for Birch","payload":{"one_off_invoice":true,"reference":"YOUR-LASTING-REFERENCE","customer":"ID or external_id","lines":[{"description":"Onboarding","amount":"500.00","taxable":true}],"due_date":"2026-08-01"}}. For a new customer send new_customer {"external_id","name","billing_email"} instead of customer. For several dates send every bill at once to bills.propose, each with the service_date it goes out on.'

const NEXT: Record<string, string> = {
  import_unfinished: 'A move-in is still landing or being taken back. Send import.job with detail.job and action resume until its state is completed or undone, then close the month.',
  history_revenue_native_overlap: 'Stripe and Nectar both billed this customer for the same days of one service; detail.invoice is the Stripe one. If Stripe’s stands, a person voids the bill here, or credits it in full once paid. No revenue is shown until then, so none is counted twice.',
  refund_not_found: 'Send the processor’s refund reference exactly as GET /api/nectar/revenue-journal lists it in refunds, with the invoice it lists. A refund appears once the processor confirms it.',
  verified_card_capture_required: 'Nectar did not take this card payment itself, so it cannot send the refund. The company refunds it at the card company. If a person typed the payment in, a person with approval then records the refund on the invoice under “Record a returned payment” (payment.return), with the card company’s refund reference: that credits the invoice and its tax. If the payment’s reference starts with stripe:, Nectar reads the refund itself and credit.issue credits it.',
  refund_credit_month_closed: 'A month closed at the same moment. Send the same request again.',
  refund_required: 'More than one refund of this amount has no credit. Send refund with the reference of the one to credit; detail lists them.',
  processor_refund_not_credited: 'The processor already refunded this invoice, and that refund has no credit yet; detail lists it. Do not send it again. A person with approval credits it with credit.issue or on the invoice page. Request another refund only for more money.',
  refund_credit_amount_mismatch: 'A refund is credited in full. Send detail.amountCents as decimal text.',
  refund_already_credited: 'This refund already has its credit; detail names it. Nothing more is needed.',
  invoice_refund_already_returned: 'This money already went back. Approve its credit with credit.approve, or a recorded return with payment.return.',
  precondition_failed: 'A record this rests on changed before it was saved, so nothing was done. Read the record again. If it still looks right, send the same request once more; otherwise prepare it anew. Do not send a step that depends on it.',
  authentication_required: 'Send Authorization: Bearer with a key the owner issued at /app/access, or use a signed-in session.',
  invalid_credential: 'This key was withdrawn, expired or mistyped. Ask the owner to issue another at /app/access.',
  business_not_configured: 'The owner enters the billing details at /app/settings.',
  tax_review_required: 'The owner declares the tax policy at /app/settings (“Prepare tax policy”), then reviews and confirms it under Policy changes on the same page. Do not assume a tax treatment.',
  mfa_step_up_required: 'Confirm a second factor at /app/security, then repeat this request within 15 minutes.',
  mfa_required: 'Confirm a second factor at /app/security, then repeat this request.',
  mfa_enrollment_required: 'Enroll a second factor at /app/security, then repeat this request.',
  stripe_secret_required: 'The owner sets the installation secret STRIPE_BILLING_SECRET to a key from the company’s own Stripe account: a test-mode key (sk_test_) to rehearse. Nothing was created.',
  stripe_saved_card_required: `This Stripe customer has chosen no default card, so none may be charged. detail.card says saved_not_chosen when a card is saved but the customer did not allow later charges, or none when no card is saved. The customer can allow the saved card, or save one, at /portal under Payment methods; proposal.create with payload {"card_link":true,"customer":"ID"} prepares a link to that page. Or send the customer a page that pays this invoice: ${INVOICE_PAGE_HOW} In test mode the owner can also prepare a card page with checkout.setup.prepare, where the customer can choose a default. Money received another way is recorded by a person with payment.record. Read customers/ID/saved-card before you promise a charge. Nothing was charged.`,
  native_collection_already_claimed: `Nectar asks a saved card for one bill once. GET /api/nectar/invoices/ID shows what the bank answered; nothing new was charged. If the bank refused and may accept later, the invoice page offers “Review one more try” to the owner for a limited time (collection.recovery.prepare). Otherwise let the customer pay this bill on its own page, with any card: ${INVOICE_PAGE_HOW}`,
  card_page_unavailable: 'This customer has no card page: no Stripe customer is linked to them, or real cards are not taken for that account. The owner links the Stripe customer on the page of an unpaid invoice (collection.customer.bind) and turns live payment links on at /app/payment-links/live. Until then, send a page that pays their bill. Nothing was created.',
  portal_host_not_approved: 'No approved address fits the customer pages. The owner approves one under Customer portal at /app/settings; then send this again. Nothing was created.',
  card_link_not_open: 'This card link has ended already: a card is in use, a newer link took its place, or its days are over. Nothing was changed.',
  invoice_pay_page_unavailable: 'No pay page can take this invoice. It must be issued, unpaid and in US dollars, billed to an active customer itself, with no dispute, partial payment or other collection at work. GET /api/nectar/invoices/ID shows its state. Nothing was created.',
  invoice_payment_in_progress: 'The customer is paying this invoice on its pay page now. Read the invoice again in a few minutes, and do not charge it a second time. Nothing was charged.',
  payment_link_invoice_not_public: 'This link pays one customer’s invoice. Send its address to that customer; it does not belong in the public pricing table.',
  payment_link_test_mode_required: 'This installation holds a live Stripe key and live payment links are off. Only the owner can turn them on, at /app/payment-links/live after a fresh second factor. To rehearse without real money, the owner replaces STRIPE_BILLING_SECRET with an sk_test_ key. Nothing was created or charged.',
  payment_link_mode_changed: 'This offer or link was prepared for the other Stripe mode or another account, and never changes with the key. Prepare it again with proposal.create. Nothing was created or charged.',
  payment_link_charges_authorization_required: 'This link charges each invoice automatically. Show the buyer the exact words in automaticCharges from GET /pay-links/ID, and send automatic_charges true only when the buyer agreed. Nothing was created.',
  payment_link_currency_unsupported: 'Payment links are in US dollars. Bill other currencies through subscriptions and invoices.',
  payment_link_price_unsupported: 'Choose an active US dollar price that is flat or per seat, simple and billed monthly or yearly. GET /api/nectar/catalog lists prices.',
  payment_link_interval_mixed: 'One link bills on one rhythm. Prepare one link for the monthly prices and another for the yearly ones.',
  payment_link_yearly_term_required: 'A yearly price needs months in whole years: 12, 24 and so on.',
  payment_link_seats_need_one_seat_price: 'The buyer can choose the number of seats only on a link with one price of kind seat.',
  payment_link_quantity_out_of_range: 'Choose a number of seats within detail.seats.',
  invalid_notice_days: 'notice_days is a whole number of days from 1 to 365, or from 15 to 45 for a term of 12 months or more that renews by itself.',
  annual_notice_must_be_15_to_45_days: 'A term of 12 months or more that renews by itself needs notice_days from 15 to 45.',
  payment_link_quantity_not_offered: 'This link has a fixed quantity. Leave quantity out.',
  payment_link_payment_pending: 'No payment is confirmed yet. The buyer can return to the Stripe page and try the card again. Read the attempt again later; do not start another.',
  new_product_or_prices_required: 'Send one of these: new_product for something not in the catalog, new_price for another price of a product already there, or prices as [{"price":"PRICE_ID","quantity":1}] from GET /api/nectar/catalog.',
  code_in_use: 'That product already exists. Read GET /api/nectar/catalog and use its price, add one with new_price, or choose another code.',
  product_not_found: 'GET /api/nectar/catalog lists products. To sell something new, prepare it with proposal.create and payload.payment_link.',
  single_confirmation_required: 'No other approver exists. The owner repeats the approval with confirm_single true after reading the exact terms.',
  second_approver_required: 'Another owner or finance member approves this. The owner adds one at /app/access. A credit limit set in US dollars is not compared with other currencies: where one is set, a second person decides every credit in them.',
  support_credit_currency_unsupported: 'The support credit limit is in US dollars and is not compared with other currencies. An owner or finance member decides this credit.',
  usd_report_requires_currency_report: 'The company uses more than one currency, and this report adds amounts in one. GET /api/nectar/ageing lists who owes what, each currency by itself, and GET /api/nectar/reports/currency for US dollar totals at recorded daily rates. Never add two currencies.',
  mixed_currency_report_requires_currency_report: 'The company uses more than one currency, and this report adds amounts in one. GET /api/nectar/ageing lists who owes what, each currency by itself, and GET /api/nectar/reports/currency for US dollar totals at recorded daily rates. Never add two currencies.',
  normalized_instrument_unsupported: 'detail.unsupported names each subscription this report cannot count: other_currency or non_usd_currency is a bill in another currency than detail.currency, and nonsimple_fixed_or_seat_price is a seat price in tiers or blocks. Add plan= with the ID of a supported price for the figures of that plan alone. Never add two currencies.',
  daily_rate_required: 'More than one currency needs the sourced daily rate for that date. An owner records it at /app/reports/currency. Never guess a rate.',
  currency_path_not_supported:'Nectar does this step in US dollars only, and recorded nothing. Prepaid credit: bill the amount with an invoice in the customer’s own currency. A card saved during a trial: issue the first invoice and collect it like any other. Australian and New Zealand dollars: take the payment outside Nectar and record it with payment.record.',
  currency_mismatch: 'These records are in different currencies, and Nectar never converts one into the other. Use an invoice, price or payment in the customer’s own currency; GET /api/nectar/catalog lists each price’s currency. Uploaded remittance files take US dollars only: record and allocate other payments with payment.record and payment.allocate.',
  invoice_refund_provider_tax_required: 'Nectar sends card refunds only for invoices without tax. A person refunds this payment in the processor; when Nectar has read that refund, credit.issue with its reference credits it and gives back the tax. Nothing was sent.',
  hierarchy_currency_mismatch: 'A parent and its division share one invoice or payer, so both are billed in the same currency; detail names each. Bill this customer on its own, or link it to a parent account in its currency.',
  write_off_stale: 'The balance, an earlier write-off or the credit limit changed after this was prepared. Read write-offs, then prepare it again.',
  balance_request_stale: 'The balance or the credit limit changed after this was prepared. Read the customer’s balance, then prepare it again.',
  proposal_stale: 'The records changed after this was prepared. A person rejects it, and it is prepared again from current records.',
  one_request_per_proposal: 'Send one proposal for each request in detail.sent. Each has its own approval.',
  invoice_already_settled: 'This invoice has no unpaid balance. To return money, use proposal.create with kind "amendment" and payload.invoice_refund true.',
  invoice_refund_needs_preparation: 'This refund is above the owner’s one-person limit. One person prepares it with invoice.refund.prepare, then a different person approves the proposal.',
  cancellation_credit_needs_person: 'This cancellation would credit service already invoiced. A signed-in owner or finance member starts it from the subscription.',
  cancellation_source_already_adjusted: 'An issued invoice for this service was refunded or credited in part, or its refund, a dispute or a payment is not settled, so ending it now would guess what is still due. Read refunds on invoices/ID. If the company returns the rest, propose that refund first, then propose this again. Otherwise use mode "term_end": service runs to the end of the period already billed, and no later period is billed.',
  cancellation_source_written_off: 'An issued invoice for this service has a write-off that is not fully recovered, so a credit for unused days would give the customer money never paid. Use mode "term_end": the plan ends at the end of the billed period or agreed term, with no credit. Read writeOffs on invoices/ID; once each is fully recovered with writeoff.recover, unused days can be credited.',
  plan_change_source_written_off: 'An invoice for this period has a write-off that is not fully recovered, so a credit for the smaller plan would give the customer money never paid. Prepare the change with mode "period_end": it starts with the next period and gives no credit. Or record the recovery with writeoff.recover first, then prepare it again.',
  correction_source_written_off: 'An invoice this correction would credit has a write-off that is not fully recovered, so the credit would give the customer money never paid. Nothing changed. Once the write-off on it is fully recovered with writeoff.recover, prepare the correction again.',
  write_off_carried_credit: 'A correction on this invoice left credit the customer has not used, so writing it off would leave them money to spend that they never paid. Nothing changed. Use the credit up first: add a charge of detail.billCents with charge.add and taxable false (the tax is already given back), then invoice.manual, invoice.approve and invoice.finalise. The credit comes off that invoice, which then owes nothing. Then write this invoice off. detail.olderCents, when not zero, is earlier credit of the customer’s that comes off first; give it back with balance.goodwill.',
  return_reference_exists:'Money sent back from this payment is already recorded under this reference, so nothing was recorded. Read requests on GET customers/ID/balance. If it is the same transfer, do not record it again. For another transfer, send the bank’s own reference for it.',
  invalid_end_date:'The end date must be after the subscription starts and no later than its current term. A plan that started today can end from tomorrow: send tomorrow as effective_date. One that has not begun yet ends without a bill with mode "immediate".',
  paid_invoice_required: 'This invoice is not paid, so there is no paid copy to send. Read balanceCents and delivery on invoices/ID. A person with approval can resend an open invoice there.',
  invoice_delivery_unavailable: 'Invoice email is off, or this customer is not active. The owner turns invoice email on at /app/billing. Until then a person downloads the PDF from the invoice and shares it.',
  invoice_delivery_held: 'This invoice was voided, credited or written off, or has a dispute or a payment promise, so Nectar does not email it.',
  invoice_never_mailed: 'Nectar never emailed this invoice, so there is nothing to send again. Send its first email with nectar.invoice.send, or turn on email for newly issued invoices at /app/billing.',
  invoice_delivery_resend_unavailable: 'An earlier email of this invoice is still queued or got no clear answer. Read delivery on invoices/ID. Nectar sends no other until that is settled.',
  invoice_delivery_recipient_unchanged: 'This address already took this copy, its mail bounced, or the person told the company to stop writing. In the last case never write to them another way. To send it to someone else at the customer, name them in recipient. If the customer lost it or the bill was corrected, a person with approval sends it to the same address again with Send it again under Invoice email at /app/invoices/ID.',
  invoice_details_unchanged: 'The bill already prints exactly this name and address, so nothing was prepared. If you proposed this before, a person approved it. A person sends the bill again under Invoice email at /app/invoices/ID.',
  invoice_blocked:'This invoice cannot be issued yet; detail names what is missing. A person records it on the customer, then the same request is sent again.',
  reference_in_use: 'This reference already names another sale; detail names it. Read proposals/ID. After a rejection, propose again with the same reference and payload.revises set to the rejected proposal’s ID. For a different sale use a new reference.',
  customer_may_exist: 'A customer here has the same email or name; detail.candidates lists them. If one is the same buyer, send the bill again with customer.id set to its ID. If the buyer really is new, send customer.create true. Ask a person if unsure.',
  signed_total_differs: 'The signed tax amount is more than rounding away from the signed rate on the taxable lines; detail shows both. Nothing was made. First check that the bill is exactly as the tool that holds the agreement gave it. If it is, a person makes this invoice in Nectar. Do not change the amounts yourself.',
  period_already_invoiced: 'The issued bill for this period stays as it is. Start the change on the first day after that period. For more service before then, a person adds the part period with charge.add, naming the subscription, and it joins the next bill; invoice.manual bills it now, which a yearly plan needs. For less, a person gives a credit.',
  other_revision_billed: 'Another revision of this agreement is already billed; detail.already_billed lists each bill. One whose planned is "planned" or "held" is approved and still goes out by itself on its issue_on unless a person stops it. Tell the company so now, with day and amount. A person cancels or moves it at /app/planned-bills; once cancelled it is no longer in the way. For an issued bill a person decides whether to credit it. To bill this one as well, name each listed reference in source.also_billed; that stops none of them.',
  bill_does_not_add_up: 'The lines and the tax do not add up to the total. Send the bill exactly as the tool that holds the agreement gave it.',
  service_date_in_future: 'A draft invoice covers work already done. To bill an agreed amount on a later day, propose it with that service_date in bills.propose; one approval covers it and Nectar issues it then.',
  nothing_planned: 'Nothing here is still planned. GET /api/nectar/planned-bills shows what became of each bill. Reject a plan that waits for approval with proposal.decide; correct an issued bill with credit.issue.',
  proposal_or_plan_required: 'Send proposal for one planned bill, or plan for every bill of the plan not issued yet. GET /api/nectar/planned-bills lists both.',
  issue_on_in_past: 'Send today or a later day in the business time zone.',
  planned_bill_changed: 'The bill was issued, moved or cancelled meanwhile, or its invoice is already prepared. Read GET /api/nectar/planned-bills again.',
  missing_due_date: 'The agreement has no date for this amount. Ask a person when it is payable and add due_date, today or later.',
  bills_required: 'Send bills: a list of 1 to 20, each as the tool that holds the agreement gave it. API.md shows one.',
  customer_or_new_customer_required: 'Send either customer (its ID or external_id, from GET /api/nectar/customers) or new_customer {"external_id","name","billing_email"}.',
  external_id_fixed: 'Only a customer who joined through a payment link, whose external_id still starts with PL-, can be given the company’s own ID, once. This one already has it: use that ID.',
  missing_taxable: 'State taxable true or false for this amount. Ask the company if it has not decided; do not assume.',
  quoted_clause_required: `A change to signed terms quotes them in evidence.clauses. ${INVOICE_HOW}`,
  due_date_before_issue: 'The approved due date is before the issue date. A person issues it with an earlier issue_date, no earlier than its service date.',
  exceeds_returnable_amount: 'detail.returnableCents is what this payment still holds on this invoice after earlier returns and credits.',
  processor_refund_required: 'A payment processor collected this payment. Refund it with invoice.refund.preview and invoice.refund.execute, or in the processor and then credit it with credit.issue.',
  card_refund_reference_required: 'Nectar started a card charge for this invoice, so the card company will report its refund too. Send reference as the card company’s own refund ID (it starts with re_ or pyr_), so the refund counts once. Nothing was recorded.',
  payment_not_allocated: 'GET /api/nectar/payments lists each payment with its invoices. Unallocated money goes back with balance.return.',
  invalid_external_id: 'external_id is 1 to 80 letters, digits, dots, underscores, colons and hyphens, and starts with a letter or digit, such as client-1042. It has no @ or space, so an email address does not fit: put that in billing_email, and use the customer’s number in your own tool here.',
  card_payment_does_not_fit: 'The bill was not prepared, because its card_payment does not fit; detail.why and detail.next say what to do. Correct card_payment or leave it out, and send the bill again.',
  card_payment_needs_bill_due_now: 'A card payment already taken pays a bill due now. Put card_payment on the bill that goes out today. For a later bill, send the payment with card_payments.propose once that bill is issued.',
  card_payments_have_their_own_door: 'Send card payments taken outside Nectar with card_payments.propose, or with the bill as card_payment.',
  proposal_prepared_by_other: 'Only whoever prepared a proposal can withdraw it. A person with approval rejects it at /app/proposals.',
  person_required: 'A signed-in person with approval authority takes this step. Prepared proposals wait at /app/proposals.',
}

// The same words answer the refused write, the wrong kind and a terms change without a quote.
const SALE_ACTIONS = ['customer.create', 'charge.add', 'invoice.manual', 'invoice.approve', 'invoice.finalise']
const OFFER_ACTIONS = ['product.create', 'price.create', 'payment_link.create']

const CHANGE_POLICY_HOW = `Only the owner changes the policy, at /app/settings under Tax policy: enter the treatment, the rate and who advised it, and press “Prepare tax policy”. ${CONFIRM_TAX_HOW} Bills already issued stay as they are. Every bill prepared later uses the new policy, recurring plans with taxable lines too. A bill that waits for approval was worked out under the old one: a person rejects it and it is prepared again.`

/** A signed tax the saved policy does not fit: what is wrong, who decides it, where, and what that changes. */
function taxMisfitNext({ why, signed, saved_policy: saved }: Row): string | undefined {
  const agreed = `${signed.label || 'tax'} at ${signed.rate}%`, own = saved?.charges_tax ? `${saved.name} at ${saved.rate}%` : 'no tax'
  const offer = 'If the policy is right, the offer was signed with the wrong tax: a person corrects that with the customer in the tool that holds it. Do not change the bill’s amounts, leave its tax out or send tax_on_top.'
  if (why === 'policy_charges_no_tax' || why === 'policy_has_another_rate') return `The customer signed ${agreed}. The company’s saved tax policy in Nectar charges ${own}, so nothing was made. Tell the owner this and ask which is right. If the offer is right: ${CHANGE_POLICY_HOW} Then send the same bill again. ${offer}`
  if (why === 'policy_has_no_tax_to_add') return `tax_on_top asks Nectar to add the company’s tax, but its saved tax policy charges no tax, so nothing was made. Ask the owner whether the company charges tax. If it does: ${CHANGE_POLICY_HOW} Then send the same bill again. If it does not, send the bill without tax_on_top.`
  if (why === 'customer_is_exempt') return `The customer signed ${agreed}, but the customer’s record in Nectar says tax exempt, so nothing was made. A person checks the record under /app/customers and corrects it if it is wrong; then send the same bill again. If the customer really is exempt, a person corrects the offer in the tool that holds it. Do not change the bill’s amounts.`
  if (why === 'reverse_charge_applies') return `The customer signed ${agreed}, but the company’s saved policy uses the EU reverse charge for this customer, so nothing was made. The owner decides which is right: the customer’s country and VAT number are on its record under /app/customers, the policy at /app/settings. Do not change the bill’s amounts.`
  if (why === 'offer_states_no_tax') return `The signed offer states no tax, but the lines are marked taxable and the company’s saved policy charges ${own}. Nothing was made. Ask the company. If its tax goes on top of the signed amount, send tax_on_top true. If this sale is not taxed, send the lines with taxable false. Do not decide this yourself.`
  return undefined
}

export function refusalNext(code: string, actor: Actor | null, path: string, detail?: unknown): string | undefined {
  if (code === 'signed_total_differs' && detail) { const next = taxMisfitNext(detail as Row); if (next) return next }
  if (actor?.kind === 'agent' && (code === 'forbidden' || code === 'owner_required')) {
    if (!actor.capabilities.has('propose')) return 'This credential’s scope does not cover this. The owner issues scopes at /app/access.'
    if (OFFER_ACTIONS.includes(path)) return `A prepare credential proposes; the owner approves. ${OFFER_HOW}`
    if (SALE_ACTIONS.includes(path)) return `A prepare credential proposes; one person approves. ${INVOICE_HOW}`
    if (path === 'payment-links') return 'Read proposals/ID for the link an approved proposal created. A signed-in approver sees every link at /app/payment-links.'
    if (path === 'invoice.refund.prepare' || path === 'invoice.refund.execute') return 'Prepare a refund with proposal.create: kind "amendment" and payload.invoice_refund true. Within the owner’s one-person limit one approval at /app/proposals sends it; above it one person prepares it there and a different person approves.'
    if (path === 'invoice.delivery.prepare' || path === 'invoice.delivery.approve') return 'Prepare a copy of a paid invoice with proposal.create: kind "amendment" and payload.invoice_copy true. One approval at /app/proposals sends it. A signed-in person resends an open invoice.'
    if (path === 'invoice.correct') return 'Prepare it with proposal.create: kind "amendment" and payload {"invoice_correction":true,"invoice","name","address","reason"}. One approval at /app/proposals corrects the name and address on the bill; its amount, tax and number stay.'
    if (path === 'change.prepare') return 'Prepare a plan or seat change with proposal.create: kind "amendment" and payload.subscription_change true. One approval at /app/proposals applies it.'
    if (path === 'subscription.cancel') return 'Prepare a cancellation with proposal.create: kind "amendment" and payload.subscription_cancel true. One approval at /app/proposals ends the subscription.'
    if (path === 'credit.issue' || path === 'credit.prepare') return 'A signed-in person with approval issues credits. For a refund the processor made, GET /api/nectar/revenue-journal lists it in refunds with the exact request for that person. For a credit on an unpaid invoice, use proposal.create: kind "amendment" and payload.invoice_credit true.'
    if (path === 'payment.record' || path === 'payment.allocate') return 'A person says what money arrived. For card payments taken outside Nectar, send the day’s list with card_payments.propose: one approval at /app/proposals records each on its bill. For transfers, use nectar.statement.record at the agent door with the bank’s own export.'
    if (path === 'payment.return') return 'A signed-in person with approval records money already sent back; Nectar sends none. Give them POST /api/nectar/payment.return with payment and invoice (GET /api/nectar/payments lists both), amount, returned_on, reference (the bank’s or card company’s own refund reference) and reason, or the Record a returned payment form at /app/invoices/ID. If refunds in GET /api/nectar/revenue-journal already lists this refund, use the credit request it shows instead.'
    return 'A prepare credential reads billing and proposes; a signed-in person does the rest. API.md lists the caller for each action, and proposal.create carries work for approval.'
  }
  if (['credit.issue', 'credit.prepare', 'credit.approve'].includes(path) && code in REFUND_CREDIT_BLOCKS) return REFUND_CREDIT_BLOCKS[code as keyof typeof REFUND_CREDIT_BLOCKS]
  if ((path === 'credit.issue' || path === 'credit.prepare') && code === 'exceeds_balance') return 'The credit is more than the invoice still owes. For a refund the processor already made, send the whole refund’s amount, or its reference as refund; detail.refundsNotCredited lists any that Nectar has confirmed. For a wire or check sent back, or a refund of a card payment a person recorded, a person uses payment.return.'
  if (path === 'balance.return' && code === 'exceeds_balance') return 'To record money sent back from a payment already applied to an invoice (a wire or check, or a card payment a person recorded), a person uses payment.return with payment, invoice, amount, returned_on, reference and reason.'
  if (path === 'payment.record' && code === 'payment_reference_exists') return 'Nectar keeps one payment for each customer and reference, so nothing was recorded. detail names the earlier payment if your role reads payments; detail.repeat true means the amount, currency and day match it, so it is the same money and is not recorded again. For different money, send the reference followed by the date received, such as ACME 2026-11-05.'
  if (path === 'payment.return' && code === 'reference_in_use') return 'This payment already has a return under this reference with other terms, or the reference names another payment’s refund. Use the bank’s or card company’s own reference for each return.'
  if ((path === 'proposal.create' || path === 'change.prepare') && code === 'invalid_effective_date') return 'Send a date after the item started and before its service ends. When subscriptions/ID shows a renewal that is automatic and not cancelled, the renewal day and later dates work too. A subscription that ends takes no change from its end date.'
  if (path === 'proposal.create' && code === 'invalid_kind') return 'Use a kind from detail.kinds. A one-off invoice, a new offer, a refund, a credit, a copy of a paid invoice, a corrected name or address on a bill, a plan or seat change, a cancellation, a customer’s page for a new card or a contract setup is kind "amendment" with one_off_invoice, payment_link, invoice_refund, invoice_credit, invoice_copy, invoice_correction, subscription_change, subscription_cancel, card_link or setup set to true in payload.'
  if (path === 'proposal.create' && code === 'external_id_in_use') return 'That customer already exists. Send its external_id as payload.customer instead of new_customer.'
  if (path === 'proposal.create' && code === 'invalid_payload') return `payload is a JSON object. ${INVOICE_HOW}`
  if (path === 'card_payments.propose' && Object.hasOwn(CARD_NEXT, code)) return CARD_NEXT[code]
  if (path === 'bills.propose' && code === 'due_date_before_service_date') return 'service_date is the day the bill goes out. Send a due_date on or after it.'
  if (path === 'bills.propose' && code === 'reference_in_use') return 'This amount is already billed or waiting; detail names it. Do not bill it under another reference. If the agreed facts changed, a person credits or rejects the first one, or cancels it if it is planned. After a rejection or a cancellation, add replaces with that proposal’s ID to the bill.'
  return Object.hasOwn(NEXT, code) ? NEXT[code] : undefined
}
