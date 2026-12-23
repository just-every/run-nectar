import type { Bindings } from '../../auth.server'
import { ToolRefusal, type JsonSchema } from '../../modules/agent-door/index.ts'
import { NectarError } from '../core'
import { SWITCH_SCHEMA, switchPreview } from '../movein/switch-preview'
import { bookRead } from './book-reads'
import { noFigureSchema } from './no-figure'

const closed = (properties: Record<string, JsonSchema>, optional: Record<string, JsonSchema> = {}) => ({
  type: 'object' as const, properties: { ...properties, ...optional }, required: Object.keys(properties), additionalProperties: false,
})
const text = { type: 'string' }, maybe = { type: ['string', 'null'] }, instant = { type: 'string', format: 'date-time' }, day = { type: 'string', format: 'date' }
const better = { enum: ['old', 'new', 'same', null] }

export const switchPreviewRead = (env: Bindings) => bookRead<{ from?: string; to?: string }>(env, 'read.switch_preview', {
  name: 'nectar.switch.preview', title: 'What would have happened if we had already switched', clauses: ['NEC-16'],
  description: 'Before a company leaves Stripe Billing: its own past Stripe bills, run through Nectar’s calendar, prices and tax, beside what Stripe billed. Without dates it takes the last full calendar month the brought-in files cover, which can be earlier than last month: say which. from and to are days in the company’s timezone, to exclusive, at most 366 apart. old is Stripe, new is Nectar. better is null unless the records show it. Pass on headline, where old did better, not_compared and url together. It bills, books and mails nothing.',
  inputSchema: { type: 'object', additionalProperties: false, properties: { from: day, to: day } },
  outputSchema: { type: 'object', oneOf: [noFigureSchema, closed({
    schema: { const: SWITCH_SCHEMA }, basis: { enum: ['replay', 'side_by_side'] }, period: closed({ from: instant, to: instant }), ran_at: instant, cases: { type: 'integer', minimum: 0 }, headline: text,
    measures: { type: 'array', maxItems: 8, items: closed({ label: text, old: maybe, new: maybe, better }) },
    examples: { type: 'array', maxItems: 12, items: closed({ at: instant, title: text, old: maybe, new: maybe, better }, { note: text, url: text }) },
    not_compared: { type: 'array', maxItems: 6, items: text }, url: text,
  })] },
}, async (args, actor, ctx) => {
  try { return (await switchPreview(env, actor, ctx.origin, args)).answer }
  catch (error) {
    if (error instanceof NectarError && error.code === 'invalid_period') throw new ToolRefusal('invalid_arguments', 'Give both from and to, or neither.', { next: 'Use days as YYYY-MM-DD, with from before to and at most 366 days between them.' })
    throw error
  }
})
