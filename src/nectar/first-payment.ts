// Where a new installation stands on the way to its first paid invoice, and the
// next step for whoever can take it. Every fact is read from Nectar's own
// records; nothing here calls the processor or shows a key.
import type { Bindings } from '../auth.server'
import { BALANCE_SQL } from './balance-sql'
import { billEmail } from './bill-email'
import { business, savedTaxPolicy } from './business'
import { all, one, type Row } from './core'
import { customerPortalStatus } from './customer-portal'
import { currentLinkMode, LIVE_LINKS_PATH, liveLinksState, providerKey } from './live-payment-links'
import { linkStatus } from './offer-proposals'
import { testPayments } from './payment-mode'
import { BILL_EXISTING_HOW, INVOICE_PAGE_HOW } from './saved-card'
import { ADD_DETAILS_HOW, companyDetails, NO_DETAILS_HOW, PAYMENT_DETAILS_PATH } from './way-to-pay'

export interface NextStep { step: string; who: 'owner' | 'approver' | 'agent' | 'buyer'; where: string; how: string }

export const OFFER_HOW = 'POST /api/nectar/proposal.create with the prepare credential. A monthly plan: {"kind":"amendment","title":"Pro plan","payload":{"payment_link":true,"name":"Pro signup","new_product":{"code":"pro","name":"Pro","kind":"flat","unit_amount":"49.00","taxable":false},"months":1,"auto_renew":true,"notice_days":7,"uplift_percent":"0"}}. That plan is billed after each month. A company that bills each month ahead adds "billing_timing":"advance" inside new_product; the choice belongs to the price and cannot be changed later. notice_days matters only when auto_renew is true. Add "automatic_charges":true to a monthly plan if the company wants every issued invoice charged to the buyer’s saved card without a person: the owner approves that with the offer and each buyer agrees at signup. A single payment: payload {"payment_link":true,"name":"Workshop","kind":"one_time","amount":"50.00","description":"Workshop seat","taxable":false}. These values are examples; ask the company for any it has not decided. A payment link always creates a new customer. ' + BILL_EXISTING_HOW
export const CONFIRM_TAX_HOW = 'Under Policy changes the owner then ticks that they have reviewed it and presses “Confirm single-approver change”. If another owner or finance member exists, that person presses “Approve policy change” instead, and the owner then presses “I have reviewed this tax policy”.'
const SIGNED_HOW = 'To bill what a customer has already signed, call nectar.bills.propose under the grant prepare.bills, once, with every amount of the sale: what is due now as the bill, and each later amount in later with the service_date it goes out on. A person approves once at /app/proposals. That issues what is due now, and Nectar issues each later bill on its day by itself: do not prepare it again on that day, and keep no follow-up task for it. nectar.bills.planned (grant read.planned_bills) says what went out and what is held. First compare the tax in the signed offer with taxPolicy here: a bill whose tax the saved policy does not charge, or charges at another rate, is refused, and only the owner changes the policy. No Stripe key, payment link or separate credential is needed. Without prepare.bills, a prepare credential from /app/access does the same with every bill in one POST /api/nectar/bills.propose.'
const STRIPE_HOW = 'Set the installation secret STRIPE_BILLING_SECRET to a secret key from the company’s own Stripe account, through the private setup answers or rer deploy --set-secret STRIPE_BILLING_SECRET. Never send the key to an agent. A test-mode key (sk_test_) rehearses with test cards and takes no real money. A live key (sk_live_) takes real money through payment links only after the owner turns live links on at /app/payment-links/live. Offers and links keep the mode they were prepared in.'

export async function firstPayment(env: Bindings) {
  // On a live key a rehearsal does not count: test offers, signups and payments are left out.
  const { mode, on } = await currentLinkMode(env), live = Number(mode === 'live')
  const sameMode = (terms: string) => `COALESCE(json_extract(${terms},'$.livemode'),0)=?1`
  const testCustomer = (id: string) => `(?1=1 AND EXISTS(SELECT 1 FROM nc_payment_link_attributions t JOIN nc_payment_links tl ON tl.id=t.link_id WHERE t.customer_id=${id} AND json_extract(tl.terms_json,'$.livemode') IS NOT 1 AND json_extract(tl.terms_json,'$.invoice.id') IS NULL))`
  const facts = (await one(env, `SELECT
    EXISTS(SELECT 1 FROM oa_first_run WHERE singleton=1) AS owner,
    EXISTS(SELECT 1 FROM nc_business WHERE singleton=1) AS identity,
    EXISTS(SELECT 1 FROM nc_business WHERE singleton=1 AND tax_mode<>'undeclared') AS declared,
    EXISTS(SELECT 1 FROM nc_business WHERE singleton=1 AND tax_mode<>'undeclared' AND tax_reviewed_at IS NOT NULL) AS tax,
    EXISTS(SELECT 1 FROM nc_policy_changes WHERE kind='tax' AND status='pending') AS taxWaiting,
    (SELECT COALESCE(json_extract(payload_json,'$.bill_plan'),id) FROM nc_proposals WHERE status='pending' AND json_extract(payload_json,'$.one_off_invoice')=1 ORDER BY created_at,id LIMIT 1) AS bill,
    (SELECT COUNT(*) FROM nc_planned_bills b JOIN nc_customers c ON c.id=b.customer_id AND c.erased_at IS NULL WHERE b.status='planned') AS planned,
    (SELECT MIN(b.issue_on) FROM nc_planned_bills b JOIN nc_customers c ON c.id=b.customer_id AND c.erased_at IS NULL WHERE b.status='planned') AS nextDay,
    (SELECT COUNT(*) FROM nc_planned_bills b JOIN nc_customers c ON c.id=b.customer_id AND c.erased_at IS NULL WHERE b.status='held') AS held,
    EXISTS(SELECT 1 FROM nc_proposals WHERE status<>'rejected' AND json_extract(payload_json,'$.one_off_invoice')=1) AS billing,
    EXISTS(SELECT 1 FROM nc_invoices i WHERE i.status='issued' AND ${BALANCE_SQL}>0 AND NOT ${testCustomer('i.customer_id')}) AS owed,
    EXISTS(SELECT 1 FROM nc_invoices i WHERE i.status='issued' AND ${BALANCE_SQL}>0 AND NOT ${testCustomer('i.customer_id')}
      AND trim(COALESCE(json_extract(i.calculation_json,'$.inputs.invoiceContent.branding.remitTo'),''))='') AS owedWithoutDetails,
    EXISTS(SELECT 1 FROM nc_agent_keys WHERE revoked_at IS NULL AND instr(' '||scopes||' ',' prepare ')>0) AS prepare,
    (SELECT id FROM nc_proposals WHERE status='pending' AND json_extract(payload_json,'$.payment_link')=1 AND COALESCE(json_extract(impact_json,'$.offer.terms.livemode'),0)=?1 ORDER BY created_at DESC,id LIMIT 1) AS offer,
    EXISTS(SELECT 1 FROM nc_payment_links WHERE approval_status='pending' AND ${sameMode('terms_json')}) AS second,
    EXISTS(SELECT 1 FROM nc_payment_links l WHERE l.approval_status='approved' AND l.status='inactive' AND l.deactivated_at IS NULL AND ${sameMode('l.terms_json')} AND NOT EXISTS(SELECT 1 FROM nc_payment_link_activations a WHERE a.link_id=l.id)) AS unopened,
    EXISTS(SELECT 1 FROM nc_subscriptions s WHERE s.billing_mode='live' AND NOT ${testCustomer('s.customer_id')}) OR EXISTS(SELECT 1 FROM nc_invoices i WHERE i.status='issued' AND NOT ${testCustomer('i.customer_id')}) AS customer,
    EXISTS(SELECT 1 FROM nc_allocations a JOIN nc_invoices i ON i.id=a.invoice_id WHERE i.status='issued' AND (?1=0 OR a.payment_id NOT IN (${testPayments}))) AS paid`, live))!
  let link: string | null = null
  if (facts.identity) for (const row of await all<Row>(env, "SELECT * FROM nc_payment_links WHERE status='active' ORDER BY created_at DESC,id LIMIT 10")) {
    if (await linkStatus(env, row) === 'active') { link = `${env.AUTH_ORIGIN}/pay-links/${row.id}`; break }
  }
  const company = await business(env), saysHow = !!company && !!companyDetails(company)
  const provider = providerKey(env), next: NextStep[] = []
  // Customers on live plans without a Stripe key are billed and pay another way, such as by bank transfer.
  const byBill = provider === 'missing' && facts.customer
  const billed = (facts.billing || byBill) && facts.owed, collecting = billed && !facts.bill
  const step = (needed: unknown, value: NextStep) => { if (needed) next.push(value) }
  const withoutDetails = facts.owedWithoutDetails ? `It was issued without payment details and stays as issued, so if the customer does not know how to pay, the company tells them. ${saysHow ? '' : `For later bills the company can save payment details. ${ADD_DETAILS_HOW} `}` : ''
  step(!facts.owner, { step: 'confirm_owner', who: 'owner', where: '/setup', how: 'Sign in as the owner and finish setup.' })
  step(!facts.identity, { step: 'billing_identity', who: 'owner', where: '/app/settings', how: 'Enter the legal name, address, billing email, timezone, invoice prefix and payment terms. Under “How customers pay you” add the payment details to print on bills, such as the company’s bank account, unless customers pay another way.' })
  step(!facts.declared && !facts.taxWaiting, { step: 'declare_tax', who: 'owner', where: '/app/settings', how: `Under Tax policy enter the treatment, the rate and who advised it, and press “Prepare tax policy”. The company decides its tax treatment; an agent never does. ${CONFIRM_TAX_HOW}` })
  step(!facts.tax && facts.taxWaiting, { step: 'confirm_tax', who: 'owner', where: '/app/settings#policy-changes', how: `A prepared tax policy waits. ${CONFIRM_TAX_HOW}` })
  step(facts.declared && !facts.tax && !facts.taxWaiting, { step: 'review_tax', who: 'owner', where: '/app/settings', how: 'Read the declared tax policy and press “I have reviewed this tax policy”. Offers and invoices need a reviewed policy.' })
  // Approved bills for later days are still to go out, whether or not a first payment has come in.
  const later = facts.planned + facts.held
  // A company that sells by payment link is paid there, unless a bill waits. Any other learns this before its first bill, not after.
  const sellsByLink = provider !== 'missing' && company?.currency === 'USD' && !facts.bill
  step(facts.identity && !saysHow && (later || !facts.paid && !sellsByLink && !collecting), { step: 'add_payment_details', who: 'owner', where: PAYMENT_DETAILS_PATH, how: `${NO_DETAILS_HOW} ${ADD_DETAILS_HOW} ${later ? 'A planned bill prints what is saved on the day it goes out, so add them before then' : 'Do this before the first bill is approved'}: an issued bill does not change. No bill waits for it, so skip it if every customer pays in cash or already knows how to pay.` })
  if (!facts.paid) {
    step(facts.bill, { step: 'approve_bill', who: 'approver', where: `/app/proposals/${facts.bill}`, how: 'Read what is prepared and approve or reject it. Approval issues a bill due now that day. Where it covers a plan, one approval covers every bill, and Nectar issues each later one on its day.' })
  }
  step(facts.held, { step: 'clear_held_bill', who: 'approver', where: '/app/planned-bills?status=held', how: `Approved bills that did not go out on their day: ${facts.held}. That page and nectar.bills.planned say why and who acts. Do not prepare them again.` })
  if (!facts.paid) {
    // A company that bills signed offers can be paid by bank transfer, so nothing here waits for Stripe or a link.
    step(billed, { step: 'collect_first_invoice', who: 'approver', where: '/app/receivables', how: `A bill is issued and unpaid. ${withoutDetails}When a bank transfer arrives, a person records it there, or an agent gives nectar.statement.record the bank’s own export. If the customer paid on the company’s own card machine, an agent brings it with nectar.card_payments.propose and a person approves. To take a card payment online the owner first connects Stripe; US dollar bills only: ${INVOICE_PAGE_HOW}` })
  }
  step(facts.planned && !facts.paid, { step: 'await_planned_bill', who: 'agent', where: 'nectar.bills.planned', how: `Approved bills still planned: ${facts.planned}. The next goes out on ${facts.nextDay}, and Nectar issues each by itself. Nothing is owed on a planned bill, so do not prepare, bill or chase it.` })
  if (!facts.paid && !facts.bill && !later && !billed) {
    step(provider === 'missing' && !byBill, { step: 'connect_stripe', who: 'owner', where: 'installation secrets', how: STRIPE_HOW })
    step(live && !on, { step: 'turn_on_live_links', who: 'owner', where: LIVE_LINKS_PATH, how: 'This installation holds a live Stripe key and live payment links are off, so no link opens. The owner confirms a second factor at /app/security, reads there which Stripe account receives the money, and turns live links on. An agent cannot. An offer prepared on this key is approved after that; an offer or link from test mode stays in test mode and is prepared again. A buyer who already used a test link needs another email address.' })
    if (!link && !byBill) {
      step(!facts.prepare && !facts.offer && !facts.second && !facts.unopened, { step: 'issue_prepare_credential', who: 'owner', where: '/app/access', how: 'Issue a credential with the prepare scope and give its key to the agent. It can read billing and prepare proposals; it cannot approve, publish or charge.' })
      step(!facts.offer && !facts.second && !facts.unopened, { step: 'prepare_offer', who: 'agent', where: '/api/nectar/proposal.create', how: OFFER_HOW })
      step(facts.offer, { step: 'approve_offer', who: 'owner', where: `/app/proposals/${facts.offer}`, how: 'Review the exact offer and approve it, after confirming a second factor at /app/security within the last 15 minutes. Approval publishes the link and charges nobody.' })
      step(facts.second, { step: 'second_approval', who: 'approver', where: '/app/payment-links', how: 'Another owner or finance member approves the pending link; the owner then activates it.' })
      step(facts.unopened, { step: 'activate_link', who: 'owner', where: '/app/payment-links', how: 'The link is approved but closed. Activate it with a second factor confirmed within the last 15 minutes. Do not prepare the offer again.' })
    }
    step(link && !facts.customer, { step: 'share_link', who: 'buyer', where: link!, how: 'Send this address to the buyer. A one-time link takes the payment on Stripe’s page. A subscription link saves a card and takes no payment at signup.' })
    step(facts.customer, { step: 'collect_first_invoice', who: 'approver', where: '/app/billing', how: `${facts.owed ? `A bill is issued and unpaid. Collect that one; do not prepare it again. ${withoutDetails}` : 'Prepare, approve and finalize the bill run for the first billed period, then collect it. '}If the buyer agreed to automatic charges at signup, Nectar charges each issued invoice by itself and nobody collects it. To issue clean invoices without a person too, the owner sets up automatic invoice runs at /app/billing (invoice.automation.prepare, then invoice.automation.decide). Otherwise a saved card can be charged only if the customer allowed that: nectar.customer.card or customers/ID/saved-card says so. If not, an agent prepares a page that pays this invoice, or a person records a payment received elsewhere. ${INVOICE_PAGE_HOW}` })
  }
  return { address: env.AUTH_ORIGIN, ownerConfirmed: !!facts.owner, billingIdentityConfigured: !!facts.identity, taxPolicyReviewed: !!facts.tax, taxPolicy: company && savedTaxPolicy(company), billsSayHowToPay: saysHow, billEmail: await billEmail(env), customerPortal: await customerPortalStatus(env),
    paymentProviderKey: provider, livePaymentLinks: await liveLinksState(env), offerAwaitingApproval: !!facts.offer || !!facts.second, paymentLinkUrl: link, firstPaymentRecorded: !!facts.paid, next,
    billSignedOffer: { step: 'bill_signed_offer', who: 'agent', where: 'nectar.bills.propose', how: `${facts.tax ? '' : 'First the owner takes the steps in next up to the tax policy. '}${facts.identity && !saysHow ? `${NO_DETAILS_HOW} Tell the company that before you prepare one. ${ADD_DETAILS_HOW} It is not required. ` : ''}${SIGNED_HOW}` } satisfies NextStep }
}
