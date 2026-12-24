import { orbitDraft, orbitDrafts } from './orbit-drafts'
import { partialPaymentRows } from './invoice-partial-payments'
import { moveRollbackPlans } from './movein/rollback'
import { taxSourceReport, taxSourceDetail } from './tax-source-report'
import { taxNexusReport } from './tax-nexus'
import { closeTieout } from './close-tieout'
import { sandboxView } from './test-mode'
import { sandboxCustomerView } from './test-clock'
import { jobRuns } from './job-runs'
import { readTransferInstructions } from './transfer-instructions'
import { pendingLinks } from './sso-linking'
import { portalChangeSettings } from './portal-change-policy'
import { readRemittances } from './remittances'
import { processorEvents } from './processor-events'
import { billingNotices } from './billing-notices'
import { dunningReport } from './dunning'
import { retryComparisonReport } from './retry-comparison'
import { retryRecoveryReport } from './retry-report'
import { checkoutOrder } from './checkout-orders'
import { readPaymentLinks } from './payment-links'
import { automaticCollections } from './automatic-collection-records'
import { assuranceCases,assuranceCase } from './assurance'
import { assuranceRuns } from './assurance-schedule'
import { readPaymentReceipt } from './payment-receipts'
import { dailyRates,currencyReport } from './currency-rates'
import { readTrialCollections } from './trial-collection'
import { customerBillingRecord } from './customer-billing-record'
import { refundNoticeSettings } from './prepaid-refund-mail'
import { hierarchyView } from './hierarchies'
import { webhookList,webhookDetail } from './webhooks'
import { writeOffList } from './write-offs'
import { pantrySyncView } from './ledger/pantry-sync'
import { ledgerPostings } from './ledger-postings'
import { periodCloses } from './period-close'
import { promotionsView } from './promotions'
import { balanceView } from './balance'
import { readPrepaidRefunds } from './prepaid-refund-records'
import { readPrepaidTopupAuthorizations, readPrepaidTopupClaims } from './prepaid-topup-records'
import { readNativeCollections } from './payments/collection'
import { chargeableBills } from './payments/listed'
import { prepaidState, prepaidSource } from './prepaid-reports'
import { billingEntities } from './billing-entities'
import { collectionView } from './movein/collection-state'
import { customerHistory } from './movein/history-reports'
import { usageCorrections } from './usage-dispositions'
import { customerUpcoming } from './customer-upcoming'
import { cardAttention } from './card-attention'
import { moneyReceived } from './money-received'
import { moneyTakenBack } from './money-taken-back'
import { customerSavedCard } from './saved-card'
import { revenueJournal } from './revenue-journal'
import { numberRegister } from './number-register'
import { erasureRequests } from './erasure-requests'
import { revenueReport,revenueSource } from './revenue-reports'
import { cadenceReport } from './cadence-actions'
import { retentionReport } from './retention-offers'
import { reportSchedule,reportDelivery } from './report-schedules'
import { receivablesExport } from './receivables-export'
import { setupSourceDownload } from './setup-download'
import { invoiceFile } from './invoice-file'
// Read models served at GET /api/nectar/... Every view checks the actor's
// capability itself and applies the same rules as the pages that render it.
import type { Bindings } from '../auth.server'
import { agentKeys, customRoles, members } from './access'
import { canRead, requireRead, requireCapability, type Actor } from './actor'
import { runDetail, runs } from './billruns'
import { businessView } from './business'
import { certificates } from './certificates'
import { catalog } from './catalog'
import { ageing, notices, tasks } from './collections'
import { NectarError, all, one, type Row } from './core'
import { customers, requireCustomer } from './customers'
import { API_DOORS, match } from './doors'
import { billed } from './bills'
import { plannedBills } from './planned-bill-records'
import { changes, subscriptionList } from './changes'
import { entitlements, explainEntitlement } from './exports'
import { importJobs } from './movein/import'
import { shadowCheck, shadowSubscriptions } from './movein/cutover'
import { policyChanges, policySettings } from './policy-changes'
import { collectionPlan, proposalDetail, proposals } from './proposals'
import { customerLedger, payments } from './receivables'
import { lifecycleHistory, lifecycleIntervals } from './lifecycle-records'
import { subscriptionDetail } from './subscriptions'
import { batches, inspect } from './usage'
import { report, reportInvoice } from './reports'
import { upcoming } from './upcoming'
import { invoiceList } from './invoice-list'
import { invoiceView } from './invoice-expansions'
import { notes, noteMembers } from './notes'
import { notifications } from './notifications'
import { metadataView,metadataFor,withMetadata } from './metadata'
import { metadataObjects } from './metadata-lists'
import { customerNotes } from './note-records'
import { reportLine } from './report-lines'
import { openApiDocument } from './openapi'
import { mfaView } from './mfa'

type View = (env: Bindings, actor: Actor, request: Request, id: string, url: URL) => Promise<unknown>

export async function audit(env: Bindings, actor: Actor) {
  requireCapability(actor, 'export')
  requireCapability(actor, 'read')
  return await all(env, 'SELECT seq, at, actor, action, subject, detail FROM nc_audit ORDER BY seq DESC LIMIT 500')
}

export async function customerView(env: Bindings, actor: Actor, id: string, url?: URL, includeChildren=true): Promise<Row> {
  requireRead(actor, 'customers')
  const customer = await requireCustomer(env, id)
  if(customer.erased_at) return {...customer,retainedImportedInvoices:canRead(actor,'invoices')?await all(env,'SELECT id,number,issue_date,due_date,total_cents,remaining_cents,currency FROM nc_incumbent_invoices WHERE customer_id=? ORDER BY issue_date,id',id):[],contacts:[],subscriptions:[],ledger:await customerLedger(env,actor,id),entitlements:[],incumbentInvoices:[],incumbentHistory:{documents:[],records:[]},charges:[],certificates:[],exemptionClaims:[],certificateReminders:[],notes:[],metadata:{},upcoming:null}
  const invoiceEvidence = canRead(actor, 'invoices')
  const financialEvidence = canRead(actor, 'invoices') && canRead(actor, 'payments')
  const [contacts, subscriptions, ledger, features, incumbent] = await Promise.all([
    all(env, 'SELECT * FROM nc_contacts WHERE customer_id = ? ORDER BY created_at', id),
    all(env, "SELECT s.*, (SELECT state FROM nc_subscription_states o WHERE o.subscription_id=s.id ORDER BY o.seq DESC LIMIT 1) AS state, (SELECT COUNT(*) FROM nc_items i WHERE i.subscription_id = s.id) AS items FROM nc_subscriptions s WHERE s.customer_id = ? ORDER BY s.created_at", id),
    customerLedger(env, actor, id),
    entitlements(env, actor, id),
    invoiceEvidence ? all(env, "SELECT provider_ref, number, status, period_start, period_end, total_cents, paid_cents, remaining_cents FROM nc_incumbent_invoices WHERE document_kind='invoice' AND customer_id = ? ORDER BY period_start DESC", id) : [],
  ])
  const upcoming = canRead(actor, 'subscriptions') && canRead(actor, 'invoices') ? await customerUpcoming(env, actor, id, url?.searchParams.get('preview_period') || null) : null
  const links=includeChildren?await all(env,'SELECT customer_id,billing_mode FROM nc_customer_hierarchies WHERE parent_id=? ORDER BY customer_id',id):[]
  const childAccounts=await Promise.all(links.map(async link=>({relationship:{billingMode:link.billing_mode},record:await customerView(env,actor,link.customer_id,url,false)})))
  return { ...customer,childAccounts,billingRecord:await customerBillingRecord(env,actor,id),upcoming,...await metadataFor(env,'customer',id), notes: await customerNotes(env, id, actor), importedCollectionConfigured:actor.kind==='member'&&actor.role==='owner'&&!!env.STRIPE_BILLING_SECRET, importedCollections:!financialEvidence?[]:actor.kind==='member'&&actor.role==='owner'?(await all(env,'SELECT * FROM nc_imported_collections WHERE customer_id=? ORDER BY prepared_at,id',id)).map(collectionView):await all(env,'SELECT id,invoice_id,number,status,amount_cents,currency,collected_on FROM nc_imported_collections WHERE customer_id=? ORDER BY prepared_at,id',id), incumbentHistory:await customerHistory(env,actor,id), contacts, subscriptions:await withMetadata(env,'subscription',await Promise.all(subscriptions.map(async s=>({...s,state:canRead(actor,'subscriptions')?s.state:null,intervals:lifecycleIntervals(await lifecycleHistory(env,s.id))})))), ledger, entitlements: features, incumbentInvoices: incumbent, charges: invoiceEvidence ? await all(env, 'SELECT * FROM nc_charges WHERE customer_id=? ORDER BY effective_date,id', id) : [], certificatePolicy: await one(env, 'SELECT enabled,revision FROM nc_certificate_policy WHERE singleton=1'), certificates: await certificates(env, actor, id), exemptionClaims: await all(env, 'SELECT state FROM nc_exemption_claims WHERE customer_id=? ORDER BY state', id), certificateReminders: await all(env, 'SELECT state,kind,status,created_at FROM nc_certificate_reminders WHERE customer_id=? ORDER BY created_at DESC', id) }
}

export const views: Record<string, View> = {
  invoicePartialPayments:(env,actor,_r,_id,url)=>partialPaymentRows(env,actor,url.searchParams.get('customer')??undefined),
  moveRollbacks: (env,actor,_r,id)=>moveRollbackPlans(env,actor,id),
  sandbox: (env,actor) => sandboxView(env,actor),
  sandboxCustomer: (env,actor,_r,id) => sandboxCustomerView(env,actor,id),
  jobRuns: (env,actor) => jobRuns(env,actor),
  ssoLinks: pendingLinks,
  portalChanges: (env,actor) => portalChangeSettings(env,actor),
  processorEvents:(env,actor,_r,_id,url)=>processorEvents(env,actor,url.searchParams.get('customer')??undefined),
  closeTieout: (env,actor,_r,_id,url)=>closeTieout(env,actor,url.searchParams.get('period')??undefined),
  assuranceCases: (env,actor)=>assuranceCases(env,actor),
  assuranceRuns: (env,actor)=>assuranceRuns(env,actor),
  assuranceCase: (env,actor,_r,id)=>assuranceCase(env,actor,id),
  paymentReceipt:(env,actor,_r,id)=>readPaymentReceipt(env,actor,id),
  hierarchies:(env,actor,_r,_id,url)=>hierarchyView(env,actor,url.searchParams.get('parent')??undefined),
  webhooks:(env,actor)=>webhookList(env,actor),
  webhookDelivery:(env,actor,_r,id)=>webhookDetail(env,actor,id),
  currencyRates:(env,actor)=>dailyRates(env,actor),
  currencyReport:(env,actor,_r,_id,url)=>currencyReport(env,actor,url),
  trialCollections:(env,actor,_r,_id,url)=>readTrialCollections(env,actor,url.searchParams.get('subscription')??undefined),
  prepaidRefundNotices:(env,actor)=>refundNoticeSettings(env,actor),
  prepaidRefunds:(env,actor,_r,_id,url)=>readPrepaidRefunds(env,actor,url.searchParams.get('subscription')??undefined),
  prepaidTopupAuthorizations:(env,actor,_r,_id,url)=>readPrepaidTopupAuthorizations(env,actor,url.searchParams.get('subscription')??undefined),
  prepaidTopupClaims:(env,actor,_r,_id,url)=>readPrepaidTopupClaims(env,actor,url.searchParams.get('subscription')??undefined),
  checkoutOrder: (env, actor, _request, id) => checkoutOrder(env, actor, id),
  paymentLinks:(env,actor)=>readPaymentLinks(env,actor),
  billingNotices:(env,actor)=>billingNotices(env,actor),
  dunning:(env,actor)=>dunningReport(env,actor),
  retryComparison:(env,actor)=>retryComparisonReport(env,actor),
  retryRecovery:(env,actor)=>retryRecoveryReport(env,actor),
  automaticCollections:(env,actor,_r,_id,url)=>automaticCollections(env,actor,url.searchParams.get('customer')??undefined),
  transferInstructions:(env,actor,_r,id)=>readTransferInstructions(env,actor,id),
  cardCharges:(env,actor)=>chargeableBills(env,actor),
  nativeCollections:(env,actor,_r,_id,url)=>readNativeCollections(env,actor,url.searchParams.get('customer')??undefined),
  prepaid:(env,actor,_r,id,url)=>prepaidState(env,actor,id,url.searchParams.get('date')??undefined),
  prepaidSource:(env,actor,_r,id)=>{const [subscription,entry]=id.split('/entries/');return prepaidSource(env,actor,subscription,decodeURIComponent(entry))},
  usageCorrections:(env,actor,_r,_id,url)=>usageCorrections(env,actor,url.searchParams.get("subscription")??""),
  billingEntities:(env,actor)=>billingEntities(env,actor),
  numberRegister:(env,actor,_r,_id,url)=>numberRegister(env,actor,url),
  openapi: async env => openApiDocument(env.AUTH_ORIGIN),
  erasures:(env,actor)=>erasureRequests(env,actor),
  revenueJournal:(env,actor,_r,_id,url)=>revenueJournal(env,actor,url),
  revenue:(env,actor,_r,_id,url)=>revenueReport(env,actor,url),
  revenueSource:(env,actor,_r,id,url)=>revenueSource(env,actor,id,url),
  cadences:(env,actor)=>cadenceReport(env,actor),
  retention:(env,actor)=>retentionReport(env,actor),
  reportSchedule:(env,actor)=>reportSchedule(env,actor),
  receivablesExport:(env,actor)=>receivablesExport(env,actor),
  reportDelivery:(env,actor,_r,id)=>reportDelivery(env,actor,id),
  setupSource:(env,actor,_r,id)=>setupSourceDownload(env,actor,id),
  invoiceFile: (env, actor, _r, id) => invoiceFile(env, actor, id),
  notifications: (env,actor) => notifications(env,actor),
  metadata: (env,actor,_r,id) => {const [kind,record]=id.split('/');return metadataView(env,actor,kind,record)},
  metadataObjects: (env,actor,_r,id,url) => metadataObjects(env,actor,id,url),
  notes: (env, actor, _r, id) => { const [kind,record] = id.split('/'); return notes(env,actor,kind,record) },
  noteMembers: (env,actor) => noteMembers(env,actor),
  me: async (_env, actor) => ({ id: actor.id, kind: actor.kind, name: actor.name, email: actor.email, role: actor.role, ...(actor.roleName ? { role_name: actor.roleName } : {}), capabilities: [...actor.capabilities] }),
  business: (env, actor) => businessView(env, actor),
  customers: (env, actor,_r,_id,url) => customers(env, actor,url),
  collectionDiagnosis: async (env, actor, _r, id) => { requireCapability(actor, 'read'); const plan = await collectionPlan(env, { customer: id }); return { customer: id, ...plan.impact, recipient: plan.normalized.recipient } },
  customer: (env, actor, _request, id, url) => customerView(env, actor, id, url),
  catalog: (env, actor,_r,_id,url) => catalog(env, actor,url),
  upcoming: (env, actor, _r, id, url) => upcoming(env,actor,id,url.searchParams.get('period')),
  subscription: (env, actor, request, id) => subscriptionDetail(env, actor, id,new URL(request.url).searchParams.get('include_state')==='true'),
  batches: (env, actor) => batches(env, actor),
  inspect: (env, actor, _request, _id, url) => inspect(env, actor, url.searchParams.get('period') ?? ''),
  runs: (env, actor) => runs(env, actor),
  run: (env, actor, _request, id) => runDetail(env, actor, id),
  invoices: (env, actor, _r, _id, url) => invoiceList(env,actor,url),
  invoice: (env, actor, _request, id, url) => invoiceView(env, actor, id, url),
  ageing: (env, actor) => ageing(env, actor),
  periodCloses: (env, actor, _r, id) => periodCloses(env, actor, id || undefined),
  savedCard: (env, actor, _r, id) => customerSavedCard(env, actor, id),
  cardAttention: (env, actor) => cardAttention(env, actor),
  moneyTakenBack: (env, actor) => moneyTakenBack(env, actor),
  moneyReceived: (env, actor, _r, _id, url) => moneyReceived(env, actor, url.searchParams.get('from') ?? '', url.searchParams.get('to') ?? ''),
  customerBalance: (env, actor, _r, id) => balanceView(env, actor, id),
  promotions: (env, actor) => promotionsView(env, actor),
  writeOffs: (env, actor) => writeOffList(env, actor),
  pantrySync: (env, actor, _r, _id, url) => pantrySyncView(env, actor, url.searchParams.get('invoice') || undefined),
  ledgerPostings: async (env, actor) => ({ postings: await ledgerPostings(env, actor) }),
  remittances: (env, actor) => readRemittances(env, actor),
  changes: (env, actor, _r, _id, url) => changes(env, actor, url),
  billed: (env, actor, _r, _id, url) => billed(env, actor, url),
  plannedBills: (env, actor, _r, _id, url) => plannedBills(env, actor, url),
  subscriptions: (env, actor) => subscriptionList(env, actor),
  payments: (env, actor,_r,_id,url) => payments(env, actor,undefined,url),
  notices: (env, actor) => notices(env, actor),
  tasks: (env, actor) => tasks(env, actor),
  policySettings: (env, actor) => policySettings(env, actor),
  policies: (env, actor) => policyChanges(env, actor),
  orbitDrafts,
  orbitDraft: (env, actor, _request, id) => orbitDraft(env, actor, id),
  proposals: (env, actor) => proposals(env, actor),
  proposal: (env, actor, _request, id) => proposalDetail(env, actor, id),
  entitlement: (env, actor, _request, id, url) => url.searchParams.get('feature') ? explainEntitlement(env, actor, id, url.searchParams.get('feature')!, url.searchParams.get('date') ?? undefined) : entitlements(env, actor, id),
  imports: (env, actor) => importJobs(env, actor),
  shadow: (env, actor) => shadowSubscriptions(env, actor),
  shadowCheck: (env, actor, _r, _id, url) => shadowCheck(env, actor, url.searchParams.get('source')),
  members: (env, actor) => members(env, actor),
  roles: (env, actor) => customRoles(env, actor),
  credentials: (env, actor) => agentKeys(env, actor),
  audit: (env, actor) => audit(env, actor),
  mfa: (env, actor) => mfaView(env, actor),
  report: (env, actor, _r, id, url) => {
    if (id === 'tax-nexus') return taxNexusReport(env, actor)
    if (id === 'tax-sources') return taxSourceReport(env, actor, url)
    return report(env, actor, id, url)
  },
  reportInvoice: (env, actor, _r, id, url) => { const [metric, invoice] = id.split('/'); return metric === 'tax-sources' ? taxSourceDetail(env, actor, invoice, url) : reportInvoice(env, actor, metric, invoice, url) },
  reportLine: (env, actor, _r, id) => { const [invoice, , line] = id.split('/'); return reportLine(env, actor, invoice, line) },
}

export function route(path: string): { name: string; view: View; id: string } {
  const found = match(API_DOORS, path)
  if (!found) throw new NectarError('not_found', 404)
  return { name: found.name, view: views[found.name], id: found.id }
}
