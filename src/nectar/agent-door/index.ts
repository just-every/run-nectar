import { operatorAuth, runtimeBindings, type Bindings } from '../../auth.server.ts'
import { createBusinessSettings } from '../../modules/business-settings/index.ts'
import { CORE_CAPABILITIES, createAgentDoor, operatorAuthPeople, type AgentDoorOptions, type Trust } from '../../modules/agent-door/index.ts'
import { headerName } from '../../modules/agent-door/wire.ts'
import { currentActor } from '../actor'
import { mfaHold } from '../mfa'
import { billingReader, billingScopes, customerBilling } from './customer-billing.ts'
import { setupStatus } from './setup-status.ts'
import { bookReads } from './book-reads.ts'
import { trialOutcomes, trialScope } from './trial-outcomes.ts'
import { renewalDispute, renewalScope } from './renewal-dispute.ts'
import { billingApprovalSession, withBillingPreflight } from './trial-approvals.ts'
import { retentionMonth, retentionScope } from './retention-month.ts'
import { billingSponsor, permitsBillingRead, recoveryScopes, sponsorCapabilities } from './billing-access.ts'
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
  const trials = trialOutcomes(env)
  const dispute = renewalDispute(env)
  // The door validates requestState but doesn't pass it to classifiers.
  // Observe only the bytes it pulls, so cancellation on a size refusal
  // never waits on a second, unread branch of a cloned request.
  const name = headerName(request.headers.get('mcp-name'))
  let signedCall: (() => { requestState?: unknown }) | undefined
  if (pathname === '/mcp' && request.method === 'POST' && request.body && (!name || name === trials.name || name === dispute.name)) {
    const reader = request.body.getReader()
    const chunks: Uint8Array[] = []
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const chunk = await reader.read()
        if (chunk.done) return controller.close()
        chunks.push(chunk.value)
        controller.enqueue(chunk.value)
      },
      cancel: reason => reader.cancel(reason),
    }, { highWaterMark: 0 })
    request = new Request(request, { body })
    signedCall = () => {
      const decoder = new TextDecoder()
      return JSON.parse(chunks.map(bytes => decoder.decode(bytes, { stream: true })).join('') + decoder.decode()).params
    }
  }
  const options: AgentDoorOptions = {
    seed: 'nectar', name: 'Nectar', specialist: 'billing-controller', db: env.DB, origin, trust,
    instructions: 'Use only granted billing reads. Verify account association independently before answering customers. Respect holds and no-send choices. Previews never authorize issue, contact, checkout, payment or refund. Stop on uncertain evidence.',
    capabilities: CORE_CAPABILITIES, tools: [setupStatus, billingSummary(env), billing, ...bookReads(env), retentionMonth(env)],
    async currentScopes({ person, scopes, source, consent }) {
      const held = await sponsorCapabilities(env, person)
      if (!held) return []
      return scopes.filter(scope => {
        if (scope === retentionScope || scope === trialScope || scope === renewalScope) return source === 'business' && !!consent && permitsBillingRead(held, scope, scopes)
        if (person.role !== 'owner' || scope === recoveryScopes[0]) return permitsBillingRead(held, scope, scopes)
        return scope !== billing.scope || billingReader(person, scopes) !== null
      })
    },
    notTools: [{ clauses: ['NEC-15'], reason: 'screen' }],
    people: {
      ...native,
      async person(id) { return billingSponsor(env, native, { id }) },
      async sponsor(claims) { return billingSponsor(env, native, claims) },
      // Staff can enter only an individually assigned trial or renewal read decision.
      async session(request) {
        const person = await native.session(request)
        if (!person) return null
        if (person.role !== 'owner') return billingApprovalSession(env, request, person, trials.name, dispute.name)
        if (!await sponsorCapabilities(env, person, undefined, true)) return null
        const actor = await currentActor(env, request)
        return actor?.role === 'owner' && !await mfaHold(env, actor) ? person : null
      },
    },
  }
  for (const tool of [trials, dispute]) options.tools.push(withBillingPreflight(env, options, tool, signedCall))
  const response = await createAgentDoor(options).handle(request)
  // Customer billing requires all four native scopes in addition to the primary discovery check.
  if (response?.ok && pathname.startsWith('/.well-known/oauth-protected-resource')) {
    const metadata = await response.json<{ scopes_supported: string[] }>()
    metadata.scopes_supported = [...new Set([...metadata.scopes_supported, ...billingScopes])].sort()
    return Response.json(metadata, response)
  }
  if (pathname !== '/mcp' || !response) return response
  const challenge = response.headers.get('www-authenticate')
  for (const required of [billingScopes, recoveryScopes]) {
    const primary = `scope="${required[0]}"`
    if (response.status === 403 && challenge?.includes(primary)) {
      response.headers.set('www-authenticate', challenge.replace(primary, `scope="${required.join(' ')}"`))
    }
  }
  return response
}
