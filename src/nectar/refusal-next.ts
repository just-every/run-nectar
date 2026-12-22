// What a refused API caller can do next. A refusal keeps its code and status;
// this only names the door, or the person, that can take the step.
import type { Actor } from './actor'
import { OFFER_HOW } from './first-payment'

const NEXT: Record<string, string> = {
  authentication_required: 'Send Authorization: Bearer with a key the owner issued at /app/access, or use a signed-in session.',
  invalid_credential: 'This key was withdrawn, expired or mistyped. Ask the owner to issue another at /app/access.',
  business_not_configured: 'The owner enters the billing details at /app/settings.',
  tax_review_required: 'The owner declares the tax policy and reviews it at /app/settings. Do not assume a tax treatment.',
  mfa_step_up_required: 'Confirm a second factor at /app/security, then repeat this request within 15 minutes.',
  mfa_required: 'Confirm a second factor at /app/security, then repeat this request.',
  mfa_enrollment_required: 'Enroll a second factor at /app/security, then repeat this request.',
  stripe_secret_required: 'The owner sets the installation secret STRIPE_BILLING_SECRET to a key from the company’s own Stripe account: a test-mode key (sk_test_) to rehearse. Nothing was created.',
  payment_link_test_mode_required: 'This installation holds a live Stripe key and live payment links are off. Only the owner can turn them on, at /app/payment-links/live after a fresh second factor. To rehearse without real money, the owner replaces STRIPE_BILLING_SECRET with an sk_test_ key. Nothing was created or charged.',
  payment_link_mode_changed: 'This offer or link was prepared for the other Stripe mode or another account, and never changes with the key. Prepare it again with proposal.create. Nothing was created or charged.',
  payment_link_currency_unsupported: 'Payment links are in US dollars. Bill other currencies through subscriptions and invoices.',
  payment_link_price_unsupported: 'Choose an active US dollar price that is flat or per seat, simple and billed monthly. GET /api/nectar/catalog lists prices.',
  payment_link_payment_pending: 'No payment is confirmed yet. The buyer can return to the Stripe page and try the card again. Read the attempt again later; do not start another.',
  new_product_or_prices_required: 'Send either new_product for something not in the catalog, or prices as [{"price":"PRICE_ID","quantity":1}] from GET /api/nectar/catalog.',
  code_in_use: 'That product already exists. Read GET /api/nectar/catalog and use its price, or choose another code.',
  product_not_found: 'GET /api/nectar/catalog lists products. To sell something new, prepare it with proposal.create and payload.payment_link.',
  single_confirmation_required: 'No other approver exists. The owner repeats the approval with confirm_single true after reading the exact terms.',
  second_approver_required: 'Another owner or finance member approves this. The owner adds one at /app/access.',
  proposal_stale: 'The records changed after this was prepared. A person rejects it, and it is prepared again from current records.',
  person_required: 'A signed-in person with approval authority takes this step. Prepared proposals wait at /app/proposals.',
}

const OFFER_ACTIONS = ['product.create', 'price.create', 'payment_link.create']

export function refusalNext(code: string, actor: Actor | null, path: string): string | undefined {
  if (actor?.kind === 'agent' && (code === 'forbidden' || code === 'owner_required')) {
    if (!actor.capabilities.has('propose')) return 'This credential’s scope does not cover this. The owner issues scopes at /app/access.'
    if (OFFER_ACTIONS.includes(path)) return `A prepare credential proposes; the owner approves. ${OFFER_HOW}`
    if (path === 'payment-links') return 'Read proposals/ID for the link an approved proposal created. A signed-in approver sees every link at /app/payment-links.'
    if (path === 'invoice.refund.prepare' || path === 'invoice.refund.execute') return 'Prepare a refund with proposal.create: kind "amendment" and payload.invoice_refund true. A person then prepares and approves it at /app/proposals.'
    return 'A prepare credential reads billing and proposes; a signed-in person does the rest. API.md lists the caller for each action, and proposal.create carries work for approval.'
  }
  if (path === 'proposal.create' && code === 'invalid_kind') return 'Use a kind from detail.kinds. A new offer, a refund, a credit or a contract setup is kind "amendment" with payment_link, invoice_refund, invoice_credit or setup set to true in payload.'
  return Object.hasOwn(NEXT, code) ? NEXT[code] : undefined
}
