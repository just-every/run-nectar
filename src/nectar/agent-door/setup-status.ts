import type { Bindings } from '../../auth.server'
import { defineTool } from '../../modules/agent-door/index.ts'
import { firstPayment } from '../first-payment'

const text = { type: 'string' }
const step = { type: 'object', additionalProperties: false, required: ['step', 'who', 'where', 'how'],
  properties: { step: text, who: { enum: ['owner', 'approver', 'agent', 'buyer'] }, where: text, how: text } }

export const setupStatus = (env: Bindings) => defineTool({
  name: 'nectar.setup.status',
  title: 'Nectar setup status',
  description: 'Read which setup steps are complete and what remains before the first paid invoice. next lists the remaining steps in order: who takes each one, where, and how. billSignedOffer says how to bill a customer who has already signed, which needs no payment link. billsSayHowToPay is false while the company has saved no payment details to print on its bills; only the owner adds them, and no bill waits for them. billEmail says whether Nectar emails each bill to the customer when it is issued; while it is off, turnOn says how the owner turns it on. Every where that starts with / is a page under address. paymentLinkUrl is a link a buyer can open now. paymentProviderKey reports only whether a Stripe key is saved and its mode. livePaymentLinks says whether links take real money: on, the Stripe account that receives it, and what is missing; only the owner turns it on. firstPaymentRecorded means a payment is applied to an issued invoice; on a live key test payments do not count.',
  scope: 'setup:read',
  readOnly: true,
  classes: ['standard'],
  clauses: ['NEC-01'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      address: text,
      billEmail: { type: 'object', additionalProperties: false, required: ['on', 'turnOn'], properties: { on: { type: 'boolean' }, turnOn: { anyOf: [step, { type: 'null' }] } } },
      ownerConfirmed: { type: 'boolean' },
      billingIdentityConfigured: { type: 'boolean' },
      taxPolicyReviewed: { type: 'boolean' },
      billsSayHowToPay: { type: 'boolean' },
      paymentProviderKey: { enum: ['missing', 'test_mode', 'live_mode', 'unrecognized'] },
      livePaymentLinks: { type: 'object', additionalProperties: false, required: ['on', 'account', 'missing'], properties: {
        on: { type: 'boolean' }, account: { anyOf: [text, { type: 'null' }] }, missing: { type: 'array', items: step } } },
      offerAwaitingApproval: { type: 'boolean' },
      paymentLinkUrl: { anyOf: [text, { type: 'null' }] },
      firstPaymentRecorded: { type: 'boolean' },
      next: { type: 'array', items: step },
      billSignedOffer: step,
    },
    required: ['address', 'billEmail', 'billSignedOffer', 'ownerConfirmed', 'billingIdentityConfigured', 'taxPolicyReviewed', 'billsSayHowToPay', 'paymentProviderKey', 'livePaymentLinks', 'offerAwaitingApproval', 'paymentLinkUrl', 'firstPaymentRecorded', 'next'],
    additionalProperties: false,
  },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  run: async () => ({ result: await firstPayment(env) }),
})
