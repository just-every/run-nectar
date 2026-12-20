import { operatorAuth, runtimeBindings, type Bindings } from '../../auth.server.ts'
import { createBusinessSettings } from '../../modules/business-settings/index.ts'
import { CORE_CAPABILITIES, createAgentDoor, operatorAuthPeople, type Trust } from '../../modules/agent-door/index.ts'
import { billingReader, billingScopes, customerBilling } from './customer-billing.ts'
import { setupStatus } from './setup-status.ts'
import { bookReads } from './book-reads.ts'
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
  const billing = customerBilling(env)
  const tools = [setupStatus, billingSummary, billing, ...bookReads(env)]
  let granted: string[] = []
  const response = await createAgentDoor({
    seed: 'nectar', name: 'Nectar', specialist: 'billing-controller', db: env.DB, origin, trust,
    instructions: 'Use only granted billing reads. Verify account association independently before answering customers. Respect holds and no-send choices. Previews never authorize issue, contact, checkout, payment or refund. Stop on uncertain evidence.',
    capabilities: CORE_CAPABILITIES, tools,
    async currentScopes({ person, scopes }) {
      granted = billingReader(person, scopes) ? scopes : scopes.filter(scope => scope !== billing.scope)
      return granted
    },
    notTools: [{ clauses: ['NEC-15'], reason: 'screen' }],
    people: {
      ...native,
      async person(id) { return owner(await native.person(id)) },
      async sponsor(claims) { return owner(await native.sponsor(claims)) },
      async session(request) { return owner(await native.session(request)) },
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
