import { operatorAuth, runtimeBindings, type Bindings } from '../../auth.server.ts'
import { createBusinessSettings } from '../../modules/business-settings/index.ts'
import { CORE_CAPABILITIES, createAgentDoor, operatorAuthPeople, type Trust } from '../../modules/agent-door/index.ts'
import { currentActor } from '../actor'
import { mfaHold } from '../mfa'
import { billingReader, billingScopes, customerBilling } from './customer-billing.ts'
import { setupStatus } from './setup-status.ts'
import { bookReads } from './book-reads.ts'
import { billingSponsor, permitsBillingRead, sponsorCapabilities } from './billing-access.ts'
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

  const native = operatorAuthPeople({ db: env.DB, session: request => operatorAuth(env).getSession(request) })
  const billing = customerBilling(env)
  const tools = [setupStatus, billingSummary(env), billing, ...bookReads(env)]
  let granted: string[] = []
  const response = await createAgentDoor({
    seed: 'nectar', name: 'Nectar', specialist: 'billing-controller', db: env.DB, origin, trust,
    instructions: 'Use only granted billing reads. Verify account association independently before answering customers. Respect holds and no-send choices. Previews never authorize issue, contact, checkout, payment or refund. Stop on uncertain evidence.',
    capabilities: CORE_CAPABILITIES, tools,
    async currentScopes({ person, scopes }) {
      const held = await sponsorCapabilities(env, person)
      if (!held) return []
      if (person.role === 'owner') {
        granted = billingReader(person, scopes) ? scopes : scopes.filter(scope => scope !== billing.scope)
      } else {
        granted = scopes.filter(scope => permitsBillingRead(held, scope))
      }
      return granted
    },
    notTools: [{ clauses: ['NEC-15'], reason: 'screen' }],
    people: {
      ...native,
      async person(id) { return billingSponsor(env, native, { id }) },
      async sponsor(claims) { return billingSponsor(env, native, claims) },
      // Sponsorship never opens the owner's policy, audit or decision screens.
      async session(request) {
        const person = await native.session(request)
        if (person?.role !== 'owner' || !await sponsorCapabilities(env, person)) return null
        const actor = await currentActor(env, request)
        return actor?.role === 'owner' && !await mfaHold(env, actor) ? person : null
      },
    },
  }).handle(request)
  // The shared door advertises one scope per tool and lists all policy-enabled
  // tools. Project this request's authenticated scope intersection for Nectar.
  if (response?.ok && pathname.startsWith('/.well-known/oauth-protected-resource')) {
    const metadata = await response.json<{ scopes_supported: string[] }>()
    metadata.scopes_supported = [...new Set([...metadata.scopes_supported, ...billingScopes])].sort()
    return Response.json(metadata, response)
  }
  if (pathname !== '/mcp' || !response) return response
  const challenge = response.headers.get('www-authenticate')
  if (response.status === 403 && challenge?.includes(`scope="${billing.scope}"`)) {
    response.headers.set('www-authenticate', challenge.replace(`scope="${billing.scope}"`, `scope="${billingScopes.join(' ')}"`))
  }
  if (response.status === 200) {
    const rpc = await response.clone().json<{ result?: { tools?: { name: string }[] } }>()
    if (rpc.result?.tools) {
      rpc.result.tools = rpc.result.tools.filter(listed => tools.some(tool => tool.name === listed.name && granted.includes(tool.scope)))
      return Response.json(rpc, response)
    }
  }
  return response
}
