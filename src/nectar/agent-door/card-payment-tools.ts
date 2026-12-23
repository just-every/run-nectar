// An agent at the door brings card money it was told about: one list, one
// native proposal, one person's yes. The agent never records money itself.
import type { Bindings } from '../../auth.server'
import { defineTool } from '../../modules/agent-door/index.ts'
import type { Actor } from '../actor'
import { MAX_CARD_PAYMENTS, proposeCardPayments } from '../card-payments'
import type { Row } from '../core'
import { BILLING_CURRENCIES } from '../currency-codes'
import { Input } from '../input'
import { quoted } from '../outside-text'
import { CARD_FACTS_NEEDED, cardFacts, cardScope, proposalFenced } from './bill-tools'
import { requireBillingRead } from './billing-access'

const text = (maxLength: number, description: string) => ({ type: 'string', minLength: 1, maxLength, description })

export const cardPaymentTool = (env: Bindings) => defineTool({
  name: 'nectar.card_payments.propose', title: 'Bring card payments taken outside Nectar', scope: cardScope, readOnly: false, untrusted: true, clauses: ['NEC-11'], classes: ['standard'],
  description: `Bring card payments the company took outside Nectar, at a card machine or on another payment page, onto their issued bills. Send the day’s payments in one call, up to ${MAX_CARD_PAYMENTS}: they make one proposal, and a person says yes or no to each. A yes records it on its bill, and a no comes back to you with the reason, if one was given. Nothing is recorded before that, and Nectar never sees the card charge: the record keeps who told you what. Each payment is answered by itself, so one that cannot go in is named with what to do and holds back no other. Call again with the same payments and a new idempotency_key to see what became of them: recorded, waiting, rejected or refused; nothing is counted twice. set_aside means a person left it at “not now”, and same_reference names another bill waiting with the same receipt: both need a question to the company, not a second try. When card money went back to a customer, a person records the return on the bill, and Nectar makes the credit note itself. For a bill that is not issued yet, send card_payment with nectar.bills.propose instead, so that its mail says paid. Never use this for transfers, and never guess an amount, a day or a reference.`,
  inputSchema: { type: 'object', additionalProperties: false, required: ['payments'], properties: {
    payments: { type: 'array', minItems: 1, maxItems: MAX_CARD_PAYMENTS, items: { type: 'object', additionalProperties: false, required: ['bill', 'currency', ...CARD_FACTS_NEEDED],
      properties: { bill: text(100, 'The number on the bill, or its invoice ID.'), currency: { enum: [...BILLING_CURRENCIES], description: 'The currency the card was charged in.' }, ...cardFacts } } },
    replaces: text(100, 'Only after a rejection: the proposal ID given with the rejected payments, to bring them again.'),
  } },
  outputSchema: { type: 'object' },
  async classify(args, ctx, completed) {
    await requireBillingRead(env, ctx, cardScope)
    return completed ? [...completed] : [{ class: 'standard', facts: { measure: (args.payments as unknown[]).length } }]
  },
  summary(args) {
    const payments = args.payments as Row[], currencies = [...new Set(payments.map(line => line.currency))]
    return { target: { name: `${payments.length} card payment${payments.length === 1 ? '' : 's'} taken outside Nectar` },
      ...(currencies.length === 1 ? { amount: { value: Math.round(payments.reduce((sum, line) => sum + Number(line.amount) * 100, 0)) / 100, currency: currencies[0] } } : {}),
      items: ['Prepare these for one approval; nothing is recorded before it', ...payments.map(line => `${quoted(line.bill)}: ${line.currency} ${line.amount} on ${line.received_on}, reference ${quoted(line.reference)}, told by ${quoted(line.told_by)}`)] }
  },
  async run(args, ctx) {
    const reads = await requireBillingRead(env, ctx, cardScope)
    const actor: Actor = { kind: 'agent', id: ctx.agent.id, name: ctx.agent.name, email: '', role: null, sessionId: null, capabilities: new Set([...reads, 'propose' as const]) }
    const { proposal, results } = await proposeCardPayments(proposalFenced(env, ctx), actor, Input.of(args)) as { proposal: string | null; results: Row[] }
    const count = (state: string) => results.filter(row => row.state === state).length, waits = [...new Set([proposal, ...results.map(row => row.state === 'waiting' && row.proposal)].filter(Boolean))].map(id => `${env.AUTH_ORIGIN}/app/proposals/${id}`), waiting = waits.length
    return { result: { results, waiting: count('waiting'), recorded: count('recorded'), rejected: count('rejected'), refused: count('refused'),
      ...(waiting ? { approve_at: waits[0] } : {}), ...(waiting > 1 ? { earlier_lists_at: waits.slice(1) } : {}),
      next: [waiting > 1 ? 'Some of these wait in earlier lists, each with its own link in earlier_lists_at.' : '', waiting ? 'A person who may approve and record payments reads the list at approve_at and answers each payment by itself: yes, no or not now. Give them the link. These bills are not paid in Nectar before that.' : '',
        results.some(row => row.state === 'waiting' && row.credit_cents) ? 'A payment with credit_cents is more than its bill: check it against the receipt, and tell the company that this part stays as the customer’s credit.' : '',
        count('refused') ? 'Tell the company about each refused payment; its next says what to do.' : '', count('rejected') ? 'A person said no to the rejected ones; why is their reason. Where there is none, ask.' : '',
        results.some(row => row.state === 'recorded' && row.next) ? 'Some were already in under another reference; read their next.' : count('recorded') === results.length ? 'Every one of these is recorded. Nothing more is needed.' : ''].filter(Boolean).join(' ') } }
  },
})
