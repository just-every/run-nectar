import type { MailMessage, MailSender } from './modules/operator-auth/index.mjs'
import type { Bindings } from './auth.server'
interface OperatorMailMessage extends MailMessage {
  cc?: string[]
  bcc?: string[]
  attachments?: { filename: string; contentType: string; content: Uint8Array }[]
  /** What the mail is, for the relay. src/nectar/mail-kinds.ts decides it for each customer mail. */
  kind?: 'auth' | 'transactional'
}
export function operatorMail(env: Bindings): { send(message: OperatorMailMessage): Promise<Awaited<ReturnType<MailSender['send']>> & { reason?: 'outside_mail_off'; retryAfterMs?: number; recipientResults?: { recipient: string; status: string }[] }> } | undefined
