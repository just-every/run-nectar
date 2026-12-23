// The two calls every tool of a company has, so that a stop said to one of them reaches all.
import type { Bindings } from '../../auth.server'
import { defineTool, ToolRefusal, type JsonSchema, type ToolDefinition } from '../../modules/agent-door/index.ts'
import { STOP_CALLS, STOP_SCOPES } from '../company-stops'
import { NectarError } from '../core'
import { readMailStops, takeMailStops } from '../mail-stops'

const standard = () => [{ class: 'standard' as const, facts: { measure: 1 } }]
const answered = async <T>(work: Promise<T>) => {
  try { return { result: await work } } catch (error) {
    if (!(error instanceof NectarError) || error.code !== 'stop_mark_unknown') throw error
    throw new ToolRefusal(error.code, 'since is not a mark from this tool.', { next: 'Leave since out to read from the first stop.' })
  }
}

export const stopTools = (env: Bindings): ToolDefinition[] => [
  defineTool({
    name: 'nectar.stops.read', title: STOP_CALLS.read.title, scope: STOP_SCOPES.read, readOnly: true, untrusted: true, classes: ['standard'], clauses: ['INV-002'],
    description: STOP_CALLS.read.description,
    inputSchema: STOP_CALLS.read.input as ToolDefinition['inputSchema'], outputSchema: STOP_CALLS.read.output as JsonSchema, classify: standard,
    run: args => answered(readMailStops(env, args.since)),
  }),
  defineTool({
    name: 'nectar.stops.take', title: STOP_CALLS.take.title, scope: STOP_SCOPES.take, readOnly: false, untrusted: true, classes: ['standard'], clauses: ['INV-002'],
    description: `${STOP_CALLS.take.description} In Nectar the letters are win-back offers, the end of a trial, usage notices, certificate reminders and collection notices in the company’s own words.`,
    inputSchema: STOP_CALLS.take.input as ToolDefinition['inputSchema'], outputSchema: STOP_CALLS.take.output as JsonSchema, classify: standard,
    summary: args => ({ target: { name: 'No more letters' }, items: [`${(args.stops as unknown[]).length} people who said stop`] }),
    run: (args, ctx) => answered(takeMailStops(env, args.stops as unknown[], args.since, `agent:${ctx.agent.name}`)),
  }),
]
