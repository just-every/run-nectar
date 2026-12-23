import type { Bindings } from '../../auth.server'
import { defineTool, type JsonSchema } from '../../modules/agent-door/index.ts'
import { one } from '../core'
import { SAVED_CARD_STATES, savedCardState } from '../saved-card'
import { requireBillingRead } from './billing-access'
import { noFigure, noFigureSchema } from './no-figure'
import { recordId } from './record-id'

export const cardScope = 'read.customer_card' as const
const text: JsonSchema = { type: 'string' }, label: JsonSchema = { type: ['string', 'null'] }

export const customerCard = (env: Bindings) => defineTool({
  name: 'nectar.customer.card',
  title: 'May this customer’s card be charged',
  description: 'Read this before you promise a customer that their card will be charged. It asks Stripe now. chosen: the customer allowed this card for later invoices; a person still confirms each charge and the bank can decline it. A default set in Stripe itself also reads chosen. chosen_older_words: the customer ticked the box under earlier words that said it does not authorize a charge; Nectar would still charge the card, so promise nothing and ask the owner. saved_not_chosen: a card is saved, but the customer did not allow later charges, so a charge is refused. none: no card is saved. unusable: the chosen card expired or was refused for good. unknown: Stripe did not answer, so promise nothing. next names the step that works, and puts a bill that is already issued and unpaid before any new one. This read charges nothing and gives no permission to charge.',
  scope: cardScope, readOnly: true, classes: ['sensitive'], clauses: ['CUS-001', 'PAY-004'],
  inputSchema: { type: 'object', additionalProperties: false, required: ['customer'], properties: { customer: { ...recordId, description: 'Customer ID from an approved lookup' } } },
  outputSchema: { type: 'object', oneOf: [
    noFigureSchema,
    { type: 'object', additionalProperties: false, required: ['available', 'state', 'brand', 'last4', 'next'],
      properties: { available: { const: true }, state: { enum: [...SAVED_CARD_STATES] }, brand: label, last4: label, next: text } },
  ] },
  classify: () => [{ class: 'sensitive', facts: { kind: 'customer_card', measure: 1 } }],
  async run({ customer }, ctx) {
    await requireBillingRead(env, ctx, cardScope)
    const known = await one(env, 'SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=nc_customers.id)', customer)
    return { result: known ? { available: true, ...await savedCardState(env, customer as string) } : noFigure('not_found') }
  },
})
