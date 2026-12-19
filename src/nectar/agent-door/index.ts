import { operatorAuth, runtimeBindings, type Bindings } from '../../auth.server.ts'
import { createBusinessSettings } from '../../modules/business-settings/index.ts'
import { CORE_CAPABILITIES, createAgentDoor, operatorAuthPeople, type Trust } from '../../modules/agent-door/index.ts'
import { setupStatus } from './setup-status.ts'
import { billingSummary } from './billing-summary.ts'

export async function agentResponse(request: Request, bindings: Bindings): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  if (!/^\/(?:mcp$|agents(?:\/|$)|api\/rer\/|\.well-known\/oauth-protected-resource(?:\/|$)|rer-business(?:-logo|\.css)$)/.test(pathname)) return null
  const env = runtimeBindings(bindings)
  const origin = env.AUTH_ORIGIN
  const ownerEmail = env.OWNER_EMAIL
  const { RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: installationId, RER_OWNER_CLAIM_PUBLIC_KEYS: keys } = env
  const trust: Trust | null = issuer && installationId && keys
    ? { issuer, installationId, appOrigin: origin, publicKeys: JSON.parse(keys) }
    : null
  const settings = createBusinessSettings({
    db: env.DB, business: { settings: 1, values: ['display_name'] },
    trust: trust && { v: 1, issuer: trust.issuer, subject: trust.installationId, audience: origin, email: ownerEmail, keys: trust.publicKeys },
  })
  const businessResponse = await settings.handle(request)
  if (businessResponse) return businessResponse

  // Business reads are delegated by the installation owner. Native staff and
  // service credentials keep their existing routes and permissions.
  const native = operatorAuthPeople({ db: env.DB, session: request => operatorAuth(env).getSession(request) })
  const owner = async (person: Awaited<ReturnType<typeof native.person>>) =>
    person?.active && person.role === 'owner'
      && !await env.DB.prepare('SELECT 1 FROM nc_scim_users WHERE operator_id=?').bind(person.id).first() ? person : null
  return createAgentDoor({
    seed: 'nectar', name: 'Nectar', specialist: 'billing-controller', db: env.DB, origin, trust,
    capabilities: CORE_CAPABILITIES, tools: [setupStatus, billingSummary],
    notTools: [{ clauses: ['NEC-15'], reason: 'screen' }],
    people: {
      ...native,
      async person(id) { return owner(await native.person(id)) },
      async sponsor(claims) { return owner(await native.sponsor(claims)) },
      async session(request) { return owner(await native.session(request)) },
    },
  }).handle(request)
}
