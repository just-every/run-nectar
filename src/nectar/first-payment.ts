// Where a new installation stands on the way to its first paid invoice, and the
// next step for whoever can take it. Every fact is read from Nectar's own
// records; nothing here calls the processor or shows a key.
import type { Bindings } from '../auth.server'
import { all, one, type Row } from './core'
import { linkStatus } from './offer-proposals'

export type ProviderKey = 'missing' | 'test_mode' | 'live_mode' | 'unrecognized'
export interface NextStep { step: string; who: 'owner' | 'approver' | 'agent' | 'buyer'; where: string; how: string }

export function providerKey(env: Bindings): ProviderKey {
  const key = env.STRIPE_BILLING_SECRET?.trim()
  return !key ? 'missing' : /^(sk|rk)_test_/.test(key) ? 'test_mode' : /^(sk|rk)_live_/.test(key) ? 'live_mode' : 'unrecognized'
}

export const OFFER_HOW = 'POST /api/nectar/proposal.create with the prepare credential. A monthly plan: {"kind":"amendment","title":"Pro plan","payload":{"payment_link":true,"name":"Pro signup","new_product":{"code":"pro","name":"Pro","kind":"flat","unit_amount":"49.00","taxable":false},"months":1,"auto_renew":true,"notice_days":7,"uplift_percent":"0"}}. A single payment: payload {"payment_link":true,"name":"Workshop","kind":"one_time","amount":"50.00","description":"Workshop seat","taxable":false}. These values are examples; ask the company for any it has not decided.'
const STRIPE_HOW = 'Set the installation secret STRIPE_BILLING_SECRET to a test-mode secret key (sk_test_) from the company’s own Stripe account, through the private setup answers or rer deploy --set-secret STRIPE_BILLING_SECRET. Never send the key to an agent. Payment links refuse a live key in this release, so they take no real money.'

export async function firstPayment(env: Bindings) {
  const facts = (await one(env, `SELECT
    EXISTS(SELECT 1 FROM oa_first_run WHERE singleton=1) AS owner,
    EXISTS(SELECT 1 FROM nc_business WHERE singleton=1) AS identity,
    EXISTS(SELECT 1 FROM nc_business WHERE singleton=1 AND tax_mode<>'undeclared') AS declared,
    EXISTS(SELECT 1 FROM nc_business WHERE singleton=1 AND tax_mode<>'undeclared' AND tax_reviewed_at IS NOT NULL) AS tax,
    EXISTS(SELECT 1 FROM nc_agent_keys WHERE revoked_at IS NULL AND instr(' '||scopes||' ',' prepare ')>0) AS prepare,
    (SELECT id FROM nc_proposals WHERE status='pending' AND json_extract(payload_json,'$.payment_link')=1 ORDER BY created_at DESC,id LIMIT 1) AS offer,
    EXISTS(SELECT 1 FROM nc_payment_links WHERE approval_status='pending') AS second,
    EXISTS(SELECT 1 FROM nc_payment_links l WHERE l.approval_status='approved' AND l.status='inactive' AND l.deactivated_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_payment_link_activations a WHERE a.link_id=l.id)) AS unopened,
    EXISTS(SELECT 1 FROM nc_subscriptions WHERE billing_mode='live') OR EXISTS(SELECT 1 FROM nc_invoices WHERE status='issued') AS customer,
    EXISTS(SELECT 1 FROM nc_allocations a JOIN nc_invoices i ON i.id=a.invoice_id WHERE i.status='issued') AS paid`))!
  let link: string | null = null
  if (facts.identity) for (const row of await all<Row>(env, "SELECT * FROM nc_payment_links WHERE status='active' ORDER BY created_at DESC,id LIMIT 10")) {
    if (await linkStatus(env, row) === 'active') { link = `${env.AUTH_ORIGIN}/pay-links/${row.id}`; break }
  }
  const provider = providerKey(env), next: NextStep[] = []
  const step = (needed: unknown, value: NextStep) => { if (needed) next.push(value) }
  step(!facts.owner, { step: 'confirm_owner', who: 'owner', where: '/setup', how: 'Sign in as the owner and finish setup.' })
  step(!facts.identity, { step: 'billing_identity', who: 'owner', where: '/app/settings', how: 'Enter the legal name, address, billing email, timezone, invoice prefix and payment terms.' })
  step(facts.identity && !facts.declared || !facts.identity, { step: 'declare_tax', who: 'owner', where: '/app/settings', how: 'Declare the tax policy and its basis. The company decides its tax treatment.' })
  step(!facts.tax, { step: 'review_tax', who: 'owner', where: '/app/settings', how: 'Review the declared tax policy. Offers and invoices need a reviewed policy.' })
  if (!facts.paid) {
    step(provider === 'missing' || provider === 'live_mode', { step: 'connect_stripe', who: 'owner', where: 'installation secrets', how: STRIPE_HOW })
    if (!link) {
      step(!facts.prepare && !facts.offer && !facts.second && !facts.unopened, { step: 'issue_prepare_credential', who: 'owner', where: '/app/access', how: 'Issue a credential with the prepare scope and give its key to the agent. It can read billing and prepare proposals; it cannot approve, publish or charge.' })
      step(!facts.offer && !facts.second && !facts.unopened, { step: 'prepare_offer', who: 'agent', where: '/api/nectar/proposal.create', how: OFFER_HOW })
      step(facts.offer, { step: 'approve_offer', who: 'owner', where: `/app/proposals/${facts.offer}`, how: 'Review the exact offer and approve it, after confirming a second factor at /app/security within the last 15 minutes. Approval publishes the link and charges nobody.' })
      step(facts.second, { step: 'second_approval', who: 'approver', where: '/app/payment-links', how: 'Another owner or finance member approves the pending link; the owner then activates it.' })
      step(facts.unopened, { step: 'activate_link', who: 'owner', where: '/app/payment-links', how: 'The link is approved but closed. Activate it with a second factor confirmed within the last 15 minutes. Do not prepare the offer again.' })
    }
    step(link && !facts.customer, { step: 'share_link', who: 'buyer', where: link!, how: 'Send this address to the buyer. A one-time link takes the payment on Stripe’s page. A subscription link saves a card and takes no payment.' })
    step(facts.customer, { step: 'collect_first_invoice', who: 'approver', where: '/app/billing', how: 'Prepare, approve and finalize the bill run for the first billed period, then collect the invoice from its page with the saved card, or record a payment received elsewhere.' })
  }
  return { ownerConfirmed: !!facts.owner, billingIdentityConfigured: !!facts.identity, taxPolicyReviewed: !!facts.tax,
    paymentProviderKey: provider, offerAwaitingApproval: !!facts.offer || !!facts.second, paymentLinkUrl: link, firstPaymentRecorded: !!facts.paid, next }
}
