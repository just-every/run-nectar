import type { Bindings } from '../../auth.server'
import { defineTool } from '../../modules/agent-door/index.ts'
import { BILL_EMAIL_STATES } from '../bill-email'
import { firstPayment } from '../first-payment'
import { subscriptionBills } from '../subscription-bills'

const text = { type: 'string' }
const step = { type: 'object', additionalProperties: false, required: ['step', 'who', 'where', 'how'],
  properties: { step: text, who: { enum: ['owner', 'approver', 'agent', 'buyer'] }, where: text, how: text } }
const integer = { type: 'integer' }
const notIssued = { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['dueThrough', 'subscriptions', 'inDraft', 'months'], properties: { dueThrough: text, subscriptions: integer, inDraft: integer,
  months: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['month', 'subscriptions'], properties: { month: text, subscriptions: integer } } } } }] }

export const setupStatus = (env: Bindings) => defineTool({
  name: 'nectar.setup.status',
  title: 'Nectar setup status',
  description:'Read which setup steps are complete and what remains before the first paid invoice. next lists the remaining steps in order: who takes each one, where, and how. billSignedOffer says how to bill a customer who has already signed, which needs no payment link. taxPolicy is the policy the owner saved: whether it charges tax, its name and rate in percent, or null before one is declared. Compare it with an offer that was signed with tax before you bill it. billsSayHowToPay is false while the company has saved no payment details to print on its bills; only the owner adds them, and no bill waits for them. billEmail says whether an issued bill goes out by email: automatic, Nectar mails each at issue; on_request, nectar.invoice.send mails one; off, the owner turned it off; or no_mail_service. how says who changes that and names each button. subscriptionBills says whether a customer who joined through a link is billed by itself or waits for a person, and how the owner changes that once. Its notIssued is worth a look every day: how many subscriptions had a bill due by dueThrough that nobody issued or drafted, the months to prepare for them at /app/billing, oldest first, and how many more wait in a draft (inDraft). A person prepares and approves them; tell one. customerPortal says whether customers can sign in to see their bills and replace a card, at which address, and how the owner turns it on. Every path that starts with / is a page under address. paymentLinkUrl is a link a buyer can open now. paymentProviderKey reports only whether a Stripe key is saved and its mode; unrecognized means the saved value is no Stripe secret or restricted key. livePaymentLinks says whether links take real money: on, the Stripe account that receives it, and what is missing; only the owner turns it on. firstPaymentRecorded means a payment is applied to an issued invoice; on a live key test payments do not count.',
  scope: 'setup:read',
  readOnly: true,
  classes: ['standard'],
  clauses: ['NEC-01'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      address: text,
      ownerConfirmed: { type: 'boolean' },
      billingIdentityConfigured: { type: 'boolean' },
      taxPolicyReviewed: { type: 'boolean' },
      taxPolicy: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['charges_tax', 'name', 'rate', 'country', 'state'],
        properties: { charges_tax: { type: 'boolean' }, name: { type: ['string', 'null'] }, rate: { type: ['string', 'null'] }, country: text, state: { type: ['string', 'null'] } } }] },
      billsSayHowToPay: { type: 'boolean' },
      billEmail: { type: 'object', additionalProperties: false, required: ['state', 'how'], properties: { state: { enum: [...BILL_EMAIL_STATES] }, how: text } },
      customerPortal: { type: 'object', additionalProperties: false, required: ['on', 'address', 'how'], properties: { on: { type: 'boolean' }, address: text, how: text } },
      paymentProviderKey: { enum: ['missing', 'test_mode', 'live_mode', 'unrecognized'] },
      livePaymentLinks: { type: 'object', additionalProperties: false, required: ['on', 'account', 'missing'], properties: {
        on: { type: 'boolean' }, account: { anyOf: [text, { type: 'null' }] }, missing: { type: 'array', items: step } } },
      offerAwaitingApproval: { type: 'boolean' },
      paymentLinkUrl: { anyOf: [text, { type: 'null' }] },
      firstPaymentRecorded: { type: 'boolean' },
      next: { type: 'array', items: step },
      billSignedOffer: step,
      subscriptionBills: { type: 'object', additionalProperties: false, required: ['automatic', 'hour', 'how', 'notIssued'],
        properties: { automatic: { type: 'boolean' }, hour: { type: ['integer', 'null'] }, how: text, notIssued } },
    },
    required: ['address', 'billSignedOffer', 'subscriptionBills', 'ownerConfirmed', 'billingIdentityConfigured', 'taxPolicyReviewed', 'taxPolicy', 'billsSayHowToPay', 'billEmail', 'customerPortal', 'paymentProviderKey', 'livePaymentLinks', 'offerAwaitingApproval', 'paymentLinkUrl', 'firstPaymentRecorded', 'next'],
    additionalProperties: false,
  },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run() {
    const [status, bills] = await Promise.all([firstPayment(env), subscriptionBills(env)])
    return { result: { ...status, subscriptionBills: bills } }
  },
})
