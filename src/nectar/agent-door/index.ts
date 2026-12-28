import { operatorAuth, runtimeBindings, type Bindings } from '../../auth.server.ts'
import { createBusinessSettings } from '../../modules/business-settings/index.ts'
import { CORE_CAPABILITIES, createAgentDoor, isAgentDoorPath, operatorAuthPeople, type AgentDoorOptions, type Trust } from '../../modules/agent-door/index.ts'
import { currentActor } from '../actor'
import { mfaHold } from '../mfa'
import { billingReader, billingScopes, customerBilling } from './customer-billing.ts'
import { customerCard } from './customer-card.ts'
import { setupStatus } from './setup-status.ts'
import { bookReads } from './book-reads.ts'
import { jobCost, jobScope } from './job-cost.ts'
import { trialOutcomes, trialScope } from './trial-outcomes.ts'
import { trialApprovalSession, withTrialPreflight } from './trial-approvals.ts'
import { retentionMonth, retentionScope } from './retention-month.ts'
import { billingSponsor, permitsBillingRead, recoveryScopes, sponsorCapabilities } from './billing-access.ts'
import { billingSummary } from './billing-summary.ts'
import { booksTools, permitsBooks } from './books.ts'
import { bankTools } from './bank-tools.ts'
import { correctionTool } from './bill-correction-tool.ts'
import { billTool } from './bill-tools.ts'
import { cardPaymentTool } from './card-payment-tools.ts'
import { billsReadTool, openBillsScope } from './bills-read.ts'
import { sendTools } from './send-tools.ts'
import { switchPreviewRead } from './switch-preview.ts'
import { moveCheckTool } from './move-check.ts'
import { stopTools } from './stop-tools.ts'
import { relayStops, STOP_ROUND } from '../company-stops'

/** A grant that opens no tool lists none. Say so, with the published scopes, instead of an empty answer that looks like an empty Nectar. */
async function explainEmptyList(response: Response, tools: AgentDoorOptions['tools']): Promise<Response> {
  const body = await response.clone().json().catch(() => null) as { result?: { tools?: unknown[]; _meta?: Record<string, unknown> } } | null
  if (!Array.isArray(body?.result?.tools) || body.result.tools.length) return response
  body.result._meta = { ...body.result._meta, 'com.runeditrun/notice': {
    message: 'This grant opens no Nectar tool: it names none of the scopes below, or the person behind it may not use them.',
    next: 'Ask the owner, through Business, for the scopes the work needs. Start with setup:read for nectar.setup.status.',
    scopes: [...new Set(tools.map(tool => tool.scope))].sort(),
  } }
  return Response.json(body, response)
}

export async function agentResponse(request: Request, bindings: Bindings): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  if (!isAgentDoorPath(pathname) && !/^\/(?:api\/rer\/|rer-business(?:-logo|\.css)$)/.test(pathname)) return null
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
  let staffCall: Pick<Request, 'json'> | undefined
  let open: string[] | undefined
  const options: AgentDoorOptions = {
    seed: 'nectar', name: 'Nectar', specialist: 'billing-controller', db: env.DB, origin, trust,
    instructions: 'On a new installation call nectar.setup.status first: next names the remaining steps to a first paid invoice and who takes each one. An empty tool list means the grant names no Nectar scope: ask the owner for setup:read first. Use only granted billing reads. For what would have happened had the company already left Stripe Billing, call nectar.switch.preview. While it moves, nectar.move.check says what can start here, how each customer will pay the first bill, who has no way to pay it and what a person does next. To bill what a customer signed, call nectar.bills.propose once with every amount of the sale: what is due now as the bill, later amounts in later, each with the service_date it goes out on. A person approves once in Nectar; only that issues a bill due now, and Nectar issues each later bill on its day. Do not propose them again on the day. nectar.bills.planned says what went out and what is held. When a customer asks for another name or address on a bill they already have, prepare it with nectar.bill.correct; never bill it again for that. When the customer paid by card outside Nectar, at a card machine or on another payment page, take the payment first and send it as card_payment with the bill, so the bill goes out as paid; for bills already issued, send the day’s card payments together with nectar.card_payments.propose. A person says yes to both. Never enter card money as a bank line. To mail the customer an issued bill, call nectar.invoice.send; for a reminder of an overdue one, nectar.reminder.send. Nectar then knows what was sent, so never mail either another way as well. Company policy decides whether it goes; where the policy names no customer mail, the first of each kind waits for the owner’s yes. To mark bills paid from a bank statement, give nectar.statement.record the bank’s own export: it records the clear lines and returns the rest as questions for a person. nectar.statement.match shows the same without recording. nectar.bills.read with open true lists who owes what, due or not, and whose money is held. nectar.payment.move corrects a payment on the wrong bill, and puts a customer’s held transfer on that customer’s own open bill; held card money stays with a person. To keep the company’s books in Pantry right, call nectar.books.send, then nectar.books.check for the month, and settle every difference it names. Verify account association independently before answering customers. Before you promise a card charge, call nectar.customer.card. nectar.cards.attention lists whose card was declined or expires soon, and who put in a new one. nectar.money.taken_back lists bills whose payment a lost dispute or a refund in Stripe took back; a person decides those. Respect holds and no-send choices. Previews never authorize issue, contact, checkout, payment or refund. Stop on uncertain evidence.' + ` ${STOP_ROUND('nectar', !!relayStops(env))}`,
    capabilities: CORE_CAPABILITIES, tools: [setupStatus(env), billingSummary(env), billing, customerCard(env), ...bookReads(env), jobCost(env), retentionMonth(env), switchPreviewRead(env), ...booksTools(env), ...bankTools(env), billTool(env), correctionTool(env), cardPaymentTool(env), billsReadTool(env), ...sendTools(env), moveCheckTool(env), ...stopTools(env)],
    async currentScopes({ person, scopes, source, consent }) {
      const held = await sponsorCapabilities(env, person)
      if (!held) return open = []
      return open = scopes.filter(scope => {
        const books = permitsBooks(held, scope)
        if (books !== undefined) return books
        if (scope === retentionScope || scope === trialScope || scope === jobScope) return source === 'business' && !!consent && permitsBillingRead(held, scope, scopes)
        if (person.role !== 'owner' || scope === recoveryScopes[0]) return permitsBillingRead(held, scope, scopes)
        return scope !== billing.scope || billingReader(person, scopes) !== null
      })
    },
    notTools: [{ clauses: ['NEC-15'], reason: 'screen' }],
    people: {
      ...native,
      async person(id) { return billingSponsor(env, native, { id }) },
      async sponsor(claims) {
        const sponsor = await billingSponsor(env, native, claims)
        // The door parses MCP before narrowing scopes. Preserve the request
        // at sponsor resolution and read it only inside trial classification.
        if (pathname === '/mcp' && sponsor && sponsor.role !== 'owner' && !request.bodyUsed) {
          staffCall ??= request.clone()
        }
        return sponsor
      },
      // Staff can enter only an individually assigned trial decision.
      async session(request) {
        const person = await native.session(request)
        if (!person) return null
        if (person.role !== 'owner') return trialApprovalSession(env, request, person, trials.name)
        if (!await sponsorCapabilities(env, person, undefined, true)) return null
        const actor = await currentActor(env, request)
        return actor?.role === 'owner' && !await mfaHold(env, actor) ? person : null
      },
    },
  }
  options.tools.push(withTrialPreflight(env, options, trials, () => staffCall))
  const response = await createAgentDoor(options).handle(request)
  // Customer billing requires all four native scopes in addition to the primary discovery check, and the open view of
  // nectar.bills.read one more than the tool itself.
  if (response?.ok && pathname.startsWith('/.well-known/oauth-protected-resource')) {
    const metadata = await response.json<{ scopes_supported: string[] }>()
    metadata.scopes_supported = [...new Set([...metadata.scopes_supported, ...billingScopes, openBillsScope])].sort()
    return Response.json(metadata, response)
  }
  if (pathname !== '/mcp' || !response) return response
  if (response.ok && open && !options.tools.some(tool => open!.includes(tool.scope))) return explainEmptyList(response, options.tools)
  const challenge = response.headers.get('www-authenticate')
  for (const required of [billingScopes, recoveryScopes]) {
    const primary = `scope="${required[0]}"`
    if (response.status === 403 && challenge?.includes(primary)) {
      response.headers.set('www-authenticate', challenge.replace(primary, `scope="${required.join(' ')}"`))
    }
  }
  return response
}
