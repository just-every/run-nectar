import type { MailMessage, MailSender } from './modules/operator-auth/index.mjs'
import type { Bindings } from './auth.server'
interface OperatorMailMessage extends MailMessage {
  cc?: string[]
  bcc?: string[]
  attachments?: { filename: string; contentType: string; content: Uint8Array }[]
}
export function operatorMail(env: Bindings): { send(message: OperatorMailMessage): Promise<Awaited<ReturnType<MailSender['send']>> & { reason?: 'outside_mail_off'; recipientResults?: { recipient: string; status: string }[] }> } | undefined
