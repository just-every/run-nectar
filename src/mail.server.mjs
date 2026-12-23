import { createMailSender } from './modules/mail/index.mjs'

const mailOff = { send: async () => ({ status: 'rejected', provider: 'none', providerMessageId: null, code: 'mail_off' }) }

/** The relay's own short refusal code, and whether the owner has yet to turn on mail to customers. Its other text can hold credentials or personal data and is never kept. */
async function relayReason(response) {
 let timer
 const late = new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000) })
 const body = await Promise.race([response.json().catch(() => null), late])
 clearTimeout(timer)
 const code = [body?.code, body?.error?.code, body?.error].find(value => typeof value === 'string' && /^[a-z][a-z0-9_.-]{0,62}$/i.test(value))
 return { code: code ? code.toLowerCase().replace(/[.-]/g, '_') : `http_${response.status}`,
  ...(body?.reason === 'outside_mail_off' ? { reason: 'outside_mail_off' } : {}), ...putOff(response) }
}

/** How long the relay asks to wait at its sending limit: at least a minute, at most two days. */
function putOff(response) {
 const value = response.status === 429 && response.headers.get('retry-after')
 if (!value) return {}
 const wait = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
 return Number.isFinite(wait) ? { retryAfterMs: Math.min(Math.max(wait, 60_000), 2 * 86400_000) } : {}
}

/** One relay submission. A message refused before any request is a refusal, never an unknown send. */
async function sendRelay(env, message) {
 let requested = false, refusal
 try {
  const result = await createMailSender({ provider: 'rer', mode: 'production', apiKey: env.MAIL_API_KEY, relayUrl: env.MAIL_RELAY_URL }, {
   fetch: async (url, init) => {
    requested = true
    const response = await fetch(url, init)
    if (response.status < 400) return response
    refusal = await relayReason(response)
    return new Response(null, { status: response.status })
   },
  }).send(message)
  return refusal ? { ...result, ...refusal } : result
 } catch (error) {
  if (requested || error?.name !== 'MailValidationError') throw error
  return { status: 'rejected', provider: 'rer', providerMessageId: null, code: error.code }
 }
}

export function operatorMail(env) {
 if (env.MAIL_PROVIDER === 'none') return mailOff
 // Demos and local development send nothing: Base's development provider
 // validates each message and suppresses it, and auth accepts that there.
 if (env.RER_DEMO === '1' || (env.MAIL_PROVIDER === 'development' && env.AUTH_LOCAL === 'true')) return createMailSender({ provider: 'development', mode: 'development' })
 if (!env.MAIL_PROVIDER || env.MAIL_PROVIDER === 'development') return undefined
 if (env.MAIL_PROVIDER === 'rer') return { send: message => sendRelay(env, message) }
 // Construct only on a send: first-owner setup never depends on mail credentials.
 return { send: message => createMailSender({ provider: env.MAIL_PROVIDER, mode: 'production', apiKey: env.MAIL_API_KEY, ...(env.MAIL_PROVIDER === 'cloudflare' ? { accountId: env.MAIL_ACCOUNT_ID } : {}) }).send(message) }
}
