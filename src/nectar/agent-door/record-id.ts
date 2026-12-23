import type { JsonSchema } from '../../modules/agent-door/index.ts'

// A record made here has a UUID. One moved in from an earlier biller has 32
// lowercase hex digits, derived from its old ID so that a repeated import finds it.
export const RECORD_ID = '^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{32})$'

/** The ID of a record that may have been moved in: a customer or a subscription. */
export const recordId = { type: 'string', pattern: RECORD_ID } satisfies JsonSchema
