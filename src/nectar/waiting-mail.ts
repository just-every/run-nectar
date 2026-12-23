// Mail the Business relay put off at its sending limit. Each kind waits in its own record; this sends what is due, every
// minute. Bills wait in their own queue, in invoice-delivery-queue.ts.
import type { Bindings } from '../auth.server'
import { runWaitingReminders } from './agent-reminders'
import { runWaitingNotices } from './billing-notices'
import { runWaitingCadences } from './cadence-mail'
import { runWaitingCorrections } from './draft-correction-mail'
import { runWaitingRefundNotices } from './prepaid-refund-mail'
import { runWaitingRenewals } from './renewal-jobs'

export const runWaitingMail = (env: Bindings) => Promise.all([runWaitingReminders(env), runWaitingNotices(env), runWaitingCadences(env),
  runWaitingCorrections(env), runWaitingRefundNotices(env), runWaitingRenewals(env)])
