import { runInvoiceDelivery } from './nectar/invoice-delivery-queue'
import { runWaitingMail } from './nectar/waiting-mail'
import { invoiceDeliveryLink, invoiceMailEvent } from './nectar/invoice-delivery-http'
import { agentResponse } from './nectar/agent-door/index.ts'
import { expireReplayCalls } from './modules/agent-door/index.ts'
import { runScheduledJobs } from './nectar/job-runs'
import { processorWebhook } from './nectar/processor-http'
import { escalateProcessorCash } from './nectar/processor-cash-queue'
import { observeSubscriptionStates } from './nectar/subscription-states'
import { retryMethodRecoveryResponse } from './nectar/retry-method-http'
import { cardLifecycleWebhook } from './nectar/card-lifecycle-webhook'
import { samlResponse } from './nectar/saml'
import { scimResponse } from './nectar/scim'
import { expirePaymentLinkAttempts } from './nectar/payment-links-expiry'
import { paymentLinksResponse } from './nectar/payment-links-http'
import { runPaymentRetries } from './nectar/retry-jobs'
import { runAutomaticCollections } from './nectar/automatic-collection-jobs'
import { automaticCollectionResponse } from './nectar/automatic-collection-http'
import { runInvoiceAutomation } from './nectar/invoice-automation'
import { runPlannedBills } from './nectar/planned-bills'
import { deliverPendingPrepaidRefundNotices } from './nectar/prepaid-refund-mail'
import { dispatchWebhooks } from './nectar/webhooks'
import { reportCompanyNumbers } from './nectar/company-numbers'
import { runTrials } from './nectar/trials'
import { runPrepaidSettlement } from './nectar/prepaid-jobs'
import { deliverPendingUsageCorrectionMail } from './nectar/usage-disposition-mail'
import { deliverPendingUsageAlertMail } from './nectar/usage-alert-mail'
import { portalResponse } from './nectar/portal-http'
import { removeExpiredFinancialRecords } from './nectar/erasure-purge'
import { erasurePublic } from './nectar/erasure-public'
import { runCadences } from './nectar/cadence-scheduler'
import { runAssurance } from './nectar/assurance-schedule'
import { runWinbacks } from './nectar/retention-winback'
import { tellMailStops } from './nectar/mail-stops'
import { retentionPublic } from './nectar/retention-public'
import { runRenewals } from './nectar/renewal-jobs'
import { runSignupMail } from './nectar/signup-mail'
import { runDeclinedMail } from './nectar/declined-mail'
import { renewalPublic } from './nectar/renewal-public'
import { deliverPendingCorrectionMail } from './nectar/credit-correction-mail'
import { deliverPendingDraftCorrectionMail } from './nectar/draft-correction-mail'
import { sendScheduledReports } from './nectar/report-mail'
import { runReceivablesExport } from './nectar/receivables-export'
import { withDemo } from './modules/demo/index.mjs'
import { withFirstRun, type FirstRunContent } from '@runeditrun/rer/modules/first-run'
import firstRun from './first-run.json'
import { applyFirstRun } from './nectar/first-run'
import { seedDemo } from './demo'
import start from '@tanstack/react-start/server-entry'
import { Hono } from 'hono'
import { dispatch } from './base/dispatch'
import { staticAssetResponse } from './base/static-assets'
import { deploymentHealth } from './base/deployment-health'
import { lobbyResponse } from './base/lobby'
import { setupStateResponse } from './base/setup-state'
import { authResponse, operatorAuth, runtimeBindings, type Bindings } from './auth.server'
import { authHold } from './nectar/auth-hold'
import { expireIdempotency } from './nectar/idempotency'
import { identity } from './identity'
import { sendCertificateReminders } from './nectar/certificate-reminders'
import { reopenPaidTwice } from './nectar/movein/both-sides'
import { deliverPendingAlerts } from './nectar/notification-mail'
import { deliverNexusAlerts } from './nectar/tax-nexus-mail'
import { nectarResponse } from './nectar/http'

const api = new Hono<{ Bindings: Bindings }>()
api.get('/health', (context) => context.json({ status: 'ok', ...deploymentHealth(context.env) }))

// Start documents keep their own cache policy and add no-transform, so no proxy
// rewrites the HTML React hydrates (Cloudflare's email address obfuscation
// honours it; src/base/hydration/README.md).
function noTransform(response: Response): Response {
  const headers = new Headers(response.headers), policy = headers.get('cache-control')
  headers.set('cache-control', policy ? `${policy}, no-transform` : 'no-transform')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

const { content } = firstRun as { content?: FirstRunContent }

export default withDemo(withFirstRun({
  async scheduled(controller, env) {
    await runScheduledJobs(runtimeBindings(env), controller, [
      { name: 'subscription-states-before', run: () => observeSubscriptionStates(runtimeBindings(env)) },
      { name: 'webhooks', run: () => dispatchWebhooks(runtimeBindings(env)) },
      { name: 'company-numbers', run: () => reportCompanyNumbers(runtimeBindings(env)) },
      { name: 'usage-alert-mail', run: () => deliverPendingUsageAlertMail(runtimeBindings(env)) },
      { name: 'payment-link-expiry', run: () => expirePaymentLinkAttempts(runtimeBindings(env)) },
      { name: 'signup-mail', run: () => runSignupMail(runtimeBindings(env)) },
      { name: 'automatic-collections', run: () => runAutomaticCollections(runtimeBindings(env)) },
      { name: 'payment-retries', run: () => runPaymentRetries(runtimeBindings(env)) },
      { name: 'invoice-automation', run: () => runInvoiceAutomation(runtimeBindings(env),controller.scheduledTime) },
      { name: 'planned-bills', run: () => runPlannedBills(runtimeBindings(env)) },
      { name: 'invoice-delivery', run: () => runInvoiceDelivery(runtimeBindings(env)) },
      { name: 'mail-stops', run: () => tellMailStops(runtimeBindings(env)) },
      { name: 'waiting-mail', run: () => runWaitingMail(runtimeBindings(env)) },
      { name: 'declined-mail', run: () => runDeclinedMail(runtimeBindings(env)) },
      { name: 'tax-nexus-alerts', run: () => deliverNexusAlerts(runtimeBindings(env)) },
      { name: 'subscription-states-after-invoices', run: () => observeSubscriptionStates(runtimeBindings(env)) },
      ...(controller.cron === '* * * * *' ? [] : [
        { name: 'agent-call-cleanup', run: () => expireReplayCalls({ options: { db: runtimeBindings(env).DB }, now: Date.now }) },
        { name: 'idempotency-expiry', run: () => expireIdempotency(runtimeBindings(env)) },
        { name: 'financial-retention', run: () => removeExpiredFinancialRecords(runtimeBindings(env)) },
        { name: 'paid-on-both-sides', run: () => reopenPaidTwice(runtimeBindings(env)) },
        { name: 'processor-cash-escalation', run: () => escalateProcessorCash(runtimeBindings(env),controller.scheduledTime) },
        { name: 'prepaid-settlement', run: () => runPrepaidSettlement(runtimeBindings(env)) },
        { name: 'cadences', run: () => runCadences(runtimeBindings(env),controller.scheduledTime) },
        { name: 'trials', run: () => runTrials(runtimeBindings(env),controller.scheduledTime) },
        { name: 'renewals', run: () => runRenewals(runtimeBindings(env),controller.scheduledTime) },
        { name: 'winbacks', run: () => runWinbacks(runtimeBindings(env),controller.scheduledTime) },
        { name: 'certificate-reminders', run: () => sendCertificateReminders(env, controller.scheduledTime) },
        { name: 'alerts', run: () => deliverPendingAlerts(runtimeBindings(env)) },
        { name: 'receivables-export', run: () => runReceivablesExport(runtimeBindings(env),controller.scheduledTime) },
        { name: 'correction-mail', run: () => deliverPendingCorrectionMail(runtimeBindings(env)) },
        { name: 'usage-correction-mail', run: () => deliverPendingUsageCorrectionMail(runtimeBindings(env)) },
        { name: 'draft-correction-mail', run: () => deliverPendingDraftCorrectionMail(runtimeBindings(env)) },
        { name: 'prepaid-refund-notices', run: () => deliverPendingPrepaidRefundNotices(runtimeBindings(env)) },
        { name: 'assurance', run: () => runAssurance(runtimeBindings(env),controller.scheduledTime) },
        { name: 'subscription-states-final', run: () => observeSubscriptionStates(runtimeBindings(env)) },
        // Last: it reads the whole month's book, and a run that passes the Worker's limits in it has done everything else.
        { name: 'scheduled-reports', run: () => sendScheduledReports(runtimeBindings(env),controller.scheduledTime) },
      ]),
    ])
  },
  async fetch(request, env, execution) {
    const invoiceMail = await invoiceMailEvent(request, runtimeBindings(env)) ?? await invoiceDeliveryLink(request, runtimeBindings(env))
    if (invoiceMail) return invoiceMail
    const paymentEvent=await processorWebhook(request,runtimeBindings(env))
    if(paymentEvent)return paymentEvent
    const cardEvent=await cardLifecycleWebhook(request,runtimeBindings(env))
    if(cardEvent)return cardEvent
    const enterprise = await samlResponse(request, runtimeBindings(env)) ?? await scimResponse(request, runtimeBindings(env))
    if (enterprise) return enterprise
    const asset = await staticAssetResponse(request, env)
    if (asset) return asset
    const paymentLink=await paymentLinksResponse(request,runtimeBindings(env))
    if(paymentLink)return paymentLink
    const recovery=await retryMethodRecoveryResponse(request,runtimeBindings(env))
    if(recovery)return recovery
    const automatic=await automaticCollectionResponse(request,runtimeBindings(env))
    if(automatic)return automatic
    const portal = await portalResponse(request, runtimeBindings(env), execution)
    if (portal) return portal
    const agent = await agentResponse(request, env)
    if (agent) return agent
    const auth = await authHold(request, runtimeBindings(env)) ?? await authResponse(request, env)
    if (auth) return auth
    const erasure=await erasurePublic(request,runtimeBindings(env))
    if(erasure)return erasure
    const returned=await retentionPublic(request,runtimeBindings(env))
    if(returned)return returned
    const renewal=await renewalPublic(request,runtimeBindings(env))
    if(renewal)return renewal
    const nectar = await nectarResponse(request, env)
    if (nectar) return nectar
    // The installed variant: the Lobby at / and the public claim state it reads.
    // Local dev serves the saved origin's data at its own port (RER_DEV_ORIGIN).
    const state = await setupStateResponse(request, runtimeBindings(env))
    if (state) return state
    const lobbyBindings = runtimeBindings(env)
    const lobby = await lobbyResponse(request, lobbyBindings, identity, undefined, request => operatorAuth(lobbyBindings).getSession(request))
    if (lobby) return lobby
    return dispatch(request, () => api.fetch(request, env, execution), async () => noTransform(await start.fetch(request)))
  },
} satisfies ExportedHandler<Bindings>, { content, apply: applyFirstRun }), { seed: seedDemo })
