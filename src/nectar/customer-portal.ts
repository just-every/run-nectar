// Whether customers can sign in at this installation's own address to see their bills and replace a card.
import type { Bindings } from '../auth.server'
import { one, parseJson } from './core'

export const PORTAL_SETTINGS_PATH = '/app/settings#customer-portal'
export const PORTAL_TURN_ON = `Under Customer portal at ${PORTAL_SETTINGS_PATH} the owner presses “Turn on the customer portal”. That needs a security check at /app/security within the last 15 minutes.`

/** Sign-in links are signed with this key. A hosted installation can run without it, and then no customer page opens. */
export const portalKeyMissing = (env: Bindings) => (env.PORTAL_KEY?.length ?? 0) < 32
export const PORTAL_KEY_MISSING = 'This installation has no PORTAL_KEY, so no customer can sign in. Whoever hosts Nectar adds a random secret of at least 32 characters under that name.'

export async function customerPortal(env: Bindings) {
  const saved = await one(env, 'SELECT hosts_json,parents_json,brand_name,brand_color FROM nc_portal_policy WHERE singleton=1')
  const hosts = parseJson<string[]>(saved?.hosts_json, []), others = hosts.filter(host => host !== env.AUTH_ORIGIN)
  return { on: hosts.length > others.length, address: `${env.AUTH_ORIGIN}/portal`, others, parents: parseJson<string[]>(saved?.parents_json, []), brandName: String(saved?.brand_name ?? ''), brandColor: String(saved?.brand_color ?? '#245c46') }
}

/** What an agent may tell a customer about it. */
export async function customerPortalStatus(env: Bindings) {
  const { on, address } = await customerPortal(env)
  return { on, address, how: portalKeyMissing(env) ? `${PORTAL_KEY_MISSING}${on ? '' : ` ${PORTAL_TURN_ON}`}` : on
    ? 'Customers sign in there with their billing email. They see their bills and, under Payment methods, replace the card that automatic charges use.'
    : `Customers cannot sign in yet, so a customer cannot replace a card. ${PORTAL_TURN_ON}` }
}
