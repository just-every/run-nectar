import { managedInstallation } from './modules/operator-auth/dev/index.mjs'
import { devGate, DEV_KEY_PATH } from './modules/operator-auth/dev-gate.mjs'

// Base provides the exchange document without needing operator state. Only
// key-gated dev requests may ask its wrapper for roster-dependent guidance.
export async function publicDevExchange(request, env, branding) {
  if (new URL(request.url).pathname !== DEV_KEY_PATH || !['GET', 'HEAD'].includes(request.method) || managedInstallation(env)) return null
  const gate = devGate({ key: env.RER_DEV_KEY, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true' })
  if (!gate || request.method === 'GET' && env.RER_DEV_IDENTITY !== 'off' && await gate.admits(request)) return null
  return gate.exchange(request, branding)
}
