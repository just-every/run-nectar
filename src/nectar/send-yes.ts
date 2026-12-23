// What lets an agent's mail go, kept with mail that waits for the relay's sending limit, so it is asked again before it goes.
import type { Bindings } from '../auth.server'
import { one } from './core'

/** `words`: the owner's yes to these exact words. `kind`: the owner's lasting yes to this kind of mail. `rule`: the company's own rule, or a setting. */
export type SendYes = 'words' | 'kind' | 'rule'

/** Whether the owner's lasting yes to the mail of this tool still stands. */
export const lastingYesStands = async (env: Bindings, tool: 'nectar.invoice.send' | 'nectar.reminder.send') =>
  !!await one(env, 'SELECT 1 FROM agent_door_standing_approvals WHERE surface=? AND revoked_at IS NULL', tool)
