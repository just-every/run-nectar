import { erasedSandboxEventId, erasedSandboxEventPrefix, sandboxRedaction } from './test-mode-privacy'
import { personalWords,redactShared,redactSnapshotCsv } from './erasure-snapshots'
import { voidedUsageId } from './erased-voids'
// Inventory actual rows and fence their exact images before privacy writes.
// Only opaque relationships, typed financial facts and dates survive on a
// customer's rows. Free text, arbitrary JSON and file bytes do not.
import type { Bindings } from '../auth.server'
import { all, one, type Row } from './core'
import { stopAddress } from './company-stops'
import type { D1Sql } from '../modules/import-kit/src/d1/index'
import { erasureMutationStatements, type ErasureMutation } from './erasure-sql'

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`
const relation = new Set(['receipt_id','customer_id','subscription_id','invoice_id','payment_id','proposal_id','credit_id','record_id','subject','related_id','term_id','offer_id','contract_id','note_id','correction_id','original_invoice_id'])
const keep = new Set(['purpose','correction_kind','intent_key','billing_key','interval_unit','billing_timing','numbering_mode','capture_kind','account_ref','custody','basis_hash','error_code','occurred_text','number','kind','document_kind','status','origin','language','currency','method','method_kind','billing_mode','invoice_kind','calc_version','version','revision','quantity','limit_micros','used_micros','unit_amount','value','tax_rate','tax_mode','tax_jurisdiction','anchor_day','billing_interval','access','scope','scopes','pricing_model','action','state','approval_mode','mail_status','verified_method','event','created_by_kind','prepared_by_kind','requested_by_kind','source','proposal_kind'])
// The processor refund identifier is retained cash custody under ct batch11 I.
const typedPlanField=(table:string,column:string)=>table==='nc_orbit_drafts'&&column==='deal_key'||['nc_incumbent_invoices','nc_numbering_sources'].includes(table)&&column==='provider'||table==='nc_invoice_partial_payments'&&column==='payment_kind'||table.startsWith('nc_processor_')&&['type','event_type','code','decline_code','source_hash'].includes(column)||table==='nc_plan_changes'&&['mode','policy'].includes(column)||table==='nc_invoice_refunds'&&column==='destination'
const taxDestination = (table: string, column: string) => column === 'tax_destination_state' && ['nc_customers', 'nc_invoices'].includes(table)
// A customer's tax country is a two-letter code shared by many records: cleared on the erased customer, never searched for elsewhere.
const taxCountry = (table: string, column: string) => column === 'tax_country' && table === 'nc_customers'
const financialIdentifier=(table:string,column:string)=>(['nc_remittances','nc_remittance_origins'].includes(table)&&['source_key_hash','payload_hash','confirmation_hash'].includes(column))||(['nc_prepaid_refunds','nc_invoice_refunds'].includes(table)&&column==='refund_ref')||(table.startsWith('nc_processor_')&&['transaction_ref','source_ref','payout_ref','event_ref','object_ref','intent_ref','transfer_ref','stripe_customer_ref','payment_intent_ref','charge_ref','refund_ref'].includes(column))
// The trial fields are nullable enums. Empty strings fail the database checks.
// Their shared labels cannot identify this customer in a peer's records.
const trialField = (table: string, column: string) =>
  table === 'nc_subscriptions' && (column === 'trial_payment' || column === 'trial_outcome')
// Clear these labels on owned rows without redacting matching text elsewhere.
const sharedLabel = (table: string, column: string) =>
  trialField(table, column) ||
  (table === 'nc_orbit_drafts' && ['product_code', 'won_stage'].includes(column)) ||
  (table === 'nc_cadence_enrollments' && column === 'segment') ||
  // A card's make and refusal, and the portal's own settings, are the same words for many customers. Blanking
  // them in somebody else's records would stop that customer's waiting card link or payment on a new card.
  (table === 'nc_card_lifecycle' && ['brand', 'last4', 'unusable_reason'].includes(column)) ||
  (['nc_portal_sessions', 'nc_portal_sign_in_links'].includes(table) && ['origin', 'audience', 'parent_origin', 'policy_revision'].includes(column)) ||
  // A billing month is not identity. A close packet carries the same month.
  (['nc_metric_previews', 'nc_prepaid_topup_claims'].includes(table) && column === 'period')
const reserved = new Set(['nc_billing_links','nc_remittance_source_keys','nc_incumbent_revenue','nc_erased_records','nc_guard','nc_privacy_generation','nc_privacy_context','nc_erasure_requests','nc_erasure_financial','nc_business','nc_members','nc_agent_keys'])
const keyed = (value: unknown, ids: Set<string>): boolean => typeof value === 'string' ? ids.has(value) : Array.isArray(value) ? value.some(v => keyed(v, ids)) : !!value && typeof value === 'object' && Object.values(value).some(v => keyed(v, ids))
const json = (text: unknown) => { try { return JSON.parse(String(text)) } catch { return null } }
// A one-off invoice proposal can describe this customer before it has the customer's ID.
const proposesCustomer = (payload: Row | null, customer: Row) => [customer.external_id, customer.billing_email].some(value => value && [payload?.new_customer?.external_id, payload?.new_customer?.billing_email].includes(value))
// A list of card payments belongs to every customer on it. Erasing one withdraws that line and leaves the others waiting.
const othersToo = (payload: Row | null, customer: Row) => payload?.card_payments === true && Array.isArray(payload.payments) && payload.payments.some((line: Row) => line.customer !== customer.id)
const blankJson = (value: string) => Array.isArray(json(value)) ? '[]' : '{}'
interface Image { table: string; row: Row; key: Row; required: Set<string>; foreignKeys: Set<string>; scoped: boolean }
/** Every image, then the parts of long reports. Those own no record and are read one report at a time, since a few years of them do not fit in memory. */
async function* withReportParts(env: Bindings, images: Image[]): AsyncGenerator<Image> {
  yield* images
  for (const { id } of await all(env, 'SELECT DISTINCT delivery_id AS id FROM nc_report_parts'))
    for (const row of await all(env, 'SELECT * FROM nc_report_parts WHERE delivery_id=? ORDER BY part', id))
      yield { table: 'nc_report_parts', row, key: { delivery_id: row.delivery_id, part: row.part }, required: new Set(), foreignKeys: new Set(), scoped: false }
}
export interface ErasurePlan { linkedUsageVoids:number; generation:number; personalValues:string[]; ownWords:string[]; statements: D1Sql[]; changes: { kind: string; fields: string[]; records: number }[]; ids: string[] }
export async function erasurePlan(env: Bindings, customer: Row, approvedAt: number): Promise<ErasurePlan> {
  const generation = Number((await all(env,'SELECT value FROM nc_privacy_generation WHERE id=1'))[0].value)
  const tables = await all(env, `SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'nc_*' ORDER BY name`)
  const images: Image[] = [], ids = new Set<string>([customer.id,...(await all(env,'SELECT id FROM nc_erasure_requests WHERE customer_id=?',customer.id)).map(r=>r.id)])
  for (const { name } of tables) {
    if (reserved.has(name) || name === 'nc_report_parts') continue
    const columns = await all(env, `PRAGMA table_info(${quote(name)})`)
    const foreignKeys = new Set<string>((await all(env, `PRAGMA foreign_key_list(${quote(name)})`)).map(key => key.from))
    const keys = columns.filter(c => c.pk).sort((a,b) => a.pk-b.pk).map(c => c.name)
    for (const row of await all(env, `SELECT * FROM ${quote(name)}`)) images.push({ table: name, row, key: Object.fromEntries(keys.map(k => [k,row[k]])), required: new Set(columns.filter(c=>c.notnull).map(c=>c.name)), foreignKeys, scoped: name === 'nc_customers' && row.id === customer.id })
  }
  // Discover record relationships to a fixed point, including proposal payloads
  // which name their customer rather than having a foreign-key column.
  for (let changed = true; changed;) {
    changed = false
    for (const image of images) {
      if (image.table === 'nc_audit' || image.table === 'nc_bill_runs' || image.table === 'nc_report_deliveries') continue
      const owns = image.scoped || (image.table==='nc_remittances' && keyed(json(image.row.source_json),new Set([...ids,customer.external_id,customer.provider_ref,customer.billing_email].filter(Boolean)))) || Object.entries(image.row).some(([k,v]) => relation.has(k) && typeof v === 'string' && ids.has(v)) || (image.table === 'nc_proposals' && !othersToo(json(image.row.payload_json),customer) && (keyed(json(image.row.payload_json),ids) || proposesCustomer(json(image.row.payload_json),customer)))
      if (!owns) continue
      if (!image.scoped) { image.scoped = true; changed = true }
      // Local sequence numbers (including usage replays) are not opaque record IDs.
      if (typeof image.row.id === 'string' && image.row.id && !ids.has(image.row.id)) { ids.add(image.row.id); changed = true }
    }
  }
  const memberIds=new Map((await all(env,'SELECT id,email FROM nc_members')).map(r=>[r.email,r.id]))
  // AP references belong to their invoice and may be reused independently by another account.
  const privateText=images.filter(i=>i.scoped && i.table!=='nc_ap_rejections').flatMap(({table,row,key,foreignKeys})=>Object.entries(row).filter(([column,value])=>typeof value==='string' && value.length && !memberIds.has(value) && !/(?:_by|_by_kind)$/.test(column) && column!=='prepared_name' && !(column in key) && !foreignKeys.has(column) && !column.endsWith('_json') && column!=='detail' && !(column.endsWith('_id') && !['external_id','event_id','customer_external_id'].includes(column)) && !keep.has(column) && !financialIdentifier(table,column) && !typedPlanField(table,column) && !sharedLabel(table,column) && !(table==='nc_planned_bills' && row.status==='held') && !taxDestination(table,column) && !taxCountry(table,column) && !/(?:_at|_on|_date|_from|_to|_start|_end)$/.test(column)).map(([column,value])=>({place:`${table}.${column}`,value:value as string})))
  const identity = [customer.name,customer.billing_email,customer.address,customer.external_id,customer.provider_ref,customer.tax_exempt_ref, ...images.filter(i=>i.scoped && i.table==='nc_contacts').flatMap(i=>[i.row.name,i.row.email])].filter(v=>typeof v==='string' && v.length)
  const othersRow = ({ table, row }: { table: string; row: Row }) => !!row.customer_id || table === 'nc_proposals' && !othersToo(json(row.payload_json), customer)
  const personal = personalWords(identity, privateText, images, keep, (await one(env,'SELECT * FROM nc_business')) ?? {}, othersRow)
  // The same words as they stand inside JSON and CSV, where a quote is written differently.
  const written = [...new Set(personal.all.flatMap(v => [v, JSON.stringify(v).slice(1, -1), v.replaceAll('"', '""')]))]
  // A saved report has no column for the customer's own reference, so one that is a plain number finds only amounts there.
  const lineKeys = new Set([...ids, ...(/^\d+$/.test(customer.external_id) ? [] : [customer.external_id])])
  const sandboxEventIds = new Map<string, Map<string, string>>()
  for (const { table, row } of images) {
    if (table !== 'nc_sandbox_usage_events' || row.event_id.startsWith(erasedSandboxEventPrefix) || !personal.elsewhere.some(v => row.event_id.includes(v))) continue
    const events = sandboxEventIds.get(row.customer_id) ?? new Map<string, string>()
    events.set(row.event_id, await erasedSandboxEventId(row.customer_id, row.event_id))
    sandboxEventIds.set(row.customer_id, events)
  }
  const mutations: ErasureMutation[] = [], changes = new Map<string,{kind:string;fields:Set<string>;records:number}>()
  const noEventIds = new Map<string, string>()
  // The mark of a void holds its event's ID, so it takes the anonymous ID of that event and the two stay linked. That ID also
  // says the event is void, because the mark can go when retention ends while an event that was never billed stays.
  const marked = new Set<string>(images.filter(image => image.scoped && image.table === 'nc_usage_voids').map(image => image.row.event_id))
  const usageRecords = new Map<string, string>(images.filter(image => image.scoped && image.table === 'nc_usage_events').map(image => [image.row.event_id, marked.has(image.row.event_id) ? voidedUsageId(image.row.id) : `erased-${image.row.id}`]))
  for await (const image of withReportParts(env, images)) {
    const { table,row,key,required,foreignKeys } = image
    if (table === 'nc_sandbox_catalogs' || table === 'nc_sandbox_previews' || table === 'nc_sandbox_customers' || table === 'nc_sandbox_invoices' || table === 'nc_sandbox_usage_events') {
      const column = table === 'nc_sandbox_catalogs' ? 'catalog_json' : table === 'nc_sandbox_previews' ? 'preview_json' : table === 'nc_sandbox_invoices' ? 'invoice_json' : table === 'nc_sandbox_usage_events' ? 'event_id' : 'label'
      const events = sandboxEventIds.get(row.customer_id) ?? noEventIds
      const redacted = column === 'event_id' ? events.get(row.event_id) ?? row.event_id
        : column === 'label' ? sandboxRedaction(row.label, personal.elsewhere, events, 'label')
        : JSON.stringify(sandboxRedaction(json(row[column]), personal.elsewhere, events))
      if (redacted !== row[column]) {
        mutations.push({ table, row, key, updates: { [column]: redacted } })
        const entry = changes.get(table) ?? { kind: table, fields: new Set<string>(), records: 0 }
        entry.fields.add(column); entry.records++; changes.set(table, entry)
      }
      continue
    }
    // A stop outlives the person's records as a one-way mark. The address and the words beside it go.
    if (table === 'nc_mail_stops') {
      if (row.email && [...identity, ...personal.elsewhere].some(value => stopAddress(value) === row.email)) {
        mutations.push({ table, row, key, updates: { email: null, said_to: '' } })
        const entry = changes.get(table) ?? { kind: table, fields: new Set<string>(['email', 'said_to']), records: 0 }
        entry.records++; changes.set(table, entry)
      }
      continue
    }
    // Customer capabilities, investigations and estimates are operational custody, not retained financial facts.
    if (['nc_pantry_contacts','nc_purse_invoice_submissions','nc_ap_rejections','nc_invoice_automation_preview_entries','nc_usage_alert_mail','nc_usage_alert_crossings','nc_usage_alerts','nc_invoice_schedule_authority','nc_invoice_partial_authority','nc_invoice_partial_returns','nc_move_rollback_plans','nc_transfer_instruction_preparations','nc_billing_notice_authority','nc_billing_notices','nc_trial_ending_notice_authority','nc_trial_ending_notices','nc_native_reconfirmation_authority','nc_native_reconfirmations','nc_subscription_states','nc_dunning_recoveries','nc_dunning_mail_authority','nc_dunning_deliveries','nc_dunning_authority','nc_dunning_series','nc_retry_segments','nc_retry_method_recovery_authorizations','nc_retry_method_recovery_events','nc_retry_method_recoveries','nc_retry_churn','nc_retry_series','nc_retry_attempts','nc_card_expiry_notices','nc_card_expiry_notice_authority','nc_portal_method_actions','nc_portal_method_action_history','nc_automatic_collection_authorizations','nc_payment_link_attempts','nc_hosted_setup_returns','nc_hosted_setup_history','nc_hosted_setups','nc_portal_sessions','nc_portal_sign_in_links','nc_portal_change_requests','nc_assurance_cases','nc_assurance_observations'].includes(table) && image.scoped) {
      mutations.push({ table, row, key, updates: null })
      const entry = changes.get(table) ?? { kind: table, fields: new Set<string>(), records: 0 }
      Object.keys(row).forEach(field => entry.fields.add(field)); entry.records++; changes.set(table, entry)
      continue
    }
    const updates: Row = {}
    const affected = image.scoped || (table==='nc_usage_batches' && images.some(i=>i.scoped && i.table==='nc_usage_events' && i.row.batch_id===row.id)) || (table === 'nc_audit' && ids.has(row.subject))
    for (const [column,value] of Object.entries(row)) {
      if (column in key || value === null) continue
      // The Pantry body contains only that invoice's accounting facts and opaque
      // references. Changing a peer's body would invalidate its idempotency key.
      if (!affected && table === 'nc_pantry_postings' && column === 'body_json') continue
      const shared = !affected && typeof value === 'string' && (column.endsWith('_json') || column === 'detail' || column === 'csv' || column === 'report_json') && (keyed(json(value),ids) || written.some(v=>value.includes(v)))
      if (!affected && !shared) continue
      // The account ties a retained refund to its processor movement, so the two stay one cash refund. The day it counts on stays with the books.
      if (affected && table === 'nc_invoice_refunds' && column === 'proof_json') { const { proof, accountRef, countsOn } = json(String(value)) ?? {}; updates[column] = JSON.stringify({ proof, accountRef, countsOn }); continue }
      // A proposal that still names an erased record can never be decided, so a shared list loses those IDs too.
      const nameless = table === 'nc_proposals' && othersToo(json(row.payload_json), customer) ? (_key: string, held: unknown) => typeof held === 'string' && ids.has(held) ? '' : held : undefined
      if (column.endsWith('_json') || column === 'detail') { updates[column] = affected ? blankJson(String(value)) : JSON.stringify(redactShared(json(value),ids,personal,table,column), nameless); continue }
      if (column === 'csv') { updates[column] = affected ? '' : redactSnapshotCsv(String(value),lineKeys,personal); continue }
      if (!affected || typeof value !== 'string') continue
      // The issued state's tax evidence stays with the retained invoice. Clear the live customer field.
      if (taxDestination(table, column)) { if (table === 'nc_customers') updates[column] = null; continue }
      if (taxCountry(table, column)) { updates[column] = ''; continue }
      if (column === 'token_hash') { updates[column] = null; continue }
      if (trialField(table, column)) { updates[column] = null; continue }
      if (foreignKeys.has(column) || (column.endsWith('_id') && !['external_id','event_id','customer_external_id'].includes(column)) || column === 'id' || (column === 'subject' && table === 'nc_audit') || keep.has(column) || financialIdentifier(table,column) || typedPlanField(table,column) || /(?:_at|_on|_date|_from|_to|_start|_end)$/.test(column)) continue
      if (column === 'external_id' || column === 'event_id' || column === 'reference') updates[column] = (['nc_usage_events', 'nc_usage_voids'].includes(table) ? usageRecords.get(value) : null) ?? `erased-${row.id ?? customer.id}`
      else if (column === 'name' && table === 'nc_customers') updates[column] = 'Erased customer'
      else if (column === 'email' && table === 'nc_contacts') updates[column] = `erased-${row.id}`
      else if (['payment_intent_ref','charge_ref','payment_method_ref','refund_ref'].includes(column) || (['nc_payment_link_attributions','nc_invoice_partial_payments'].includes(table)&&['customer_ref','session_ref'].includes(column))) updates[column]=`erased-${row.id ?? customer.id}`
      else if (column === 'provider_ref' || column === 'provider_schedule_ref' || column === 'stripe_customer_ref') updates[column] = required.has(column) ? `erased-${row.id ?? customer.id}` : null
      else updates[column] = column==='body' && table==='nc_notes' ? '[erased]' : ''
    }
    if(['nc_imported_collections','nc_processor_cash_imported_applications'].includes(table)&&affected&&row.charge_ref)updates.history_payment_id=images.find(image=>image.table==='nc_incumbent_history'&&image.row.kind==='payment'&&image.row.status==='succeeded'&&image.row.provider_ref===row.charge_ref)?.row.id??row.history_payment_id
    if (table==='nc_customers' && row.id===customer.id) { updates.status='archived'; updates.erased_at=approvedAt; updates.revision=crypto.randomUUID(); updates.tax_exempt=0 }
    if (affected) {
      if (['nc_usage_correction_mail','nc_credit_correction_mail','nc_draft_correction_mail','nc_notifications','nc_note_mentions','nc_renewal_notices','nc_card_expiry_notices'].includes(table)) updates.status='suppressed'
      if (table==='nc_cadence_deliveries') updates.status='superseded'
      if (table==='nc_webhook_deliveries') {updates.status='suppressed';updates.claim=null}
      if (table==='nc_transfer_instructions') updates.status='erased'
      if (table==='nc_remittances') updates.status='erased'
      if (table==='nc_notices') updates.status='discarded'
      if (table==='nc_planned_bills'&&row.status!=='issued') updates.status='cancelled'
      if (table==='nc_tasks') updates.status='done'
      if (table==='nc_renewal_terms') {updates.auto_renew=0;updates.token_hash=null;updates.status='ended'}
      if (table==='nc_prepaid_topup_authorizations') updates.status='revoked'
      if (table==='nc_invoice_partial_payments') updates.status='withdrawn'
      if (table==='nc_automatic_collections') updates.status='revoked'
      if (table==='nc_trial_collections') updates.status='revoked'
      if (table==='nc_prepaid_consents') updates.status='revoked'
      if (table==='nc_retention_offers') {updates.token_hash=null;updates.status='expired'}
    }
    if (table==='nc_audit' && affected) {updates.detail='{}'; updates.actor=memberIds.has(row.actor)?`member:${memberIds.get(row.actor)}`:/^(system:|customer:(erasure|renewal|winback))/.test(row.actor)?row.actor:'redacted-actor'}
    const fields=Object.keys(updates).filter(k=>updates[k]!==row[k])
    if (!fields.length) continue
    mutations.push({ table, row, key, updates: Object.fromEntries(fields.map(field => [field, updates[field]])) })
    const entry=changes.get(table)??{kind:table,fields:new Set<string>(),records:0};fields.forEach(f=>entry.fields.add(f));entry.records++;changes.set(table,entry)
  }
  return { linkedUsageVoids:[...marked].filter(event => usageRecords.has(event)).length, generation,personalValues:personal.all, ownWords:personal.elsewhere, statements:erasureMutationStatements(mutations.sort((a,b)=>{const order=['nc_mail_stops','nc_usage_alert_mail','nc_usage_alert_crossings','nc_usage_alerts','nc_billing_notice_authority','nc_billing_notices','nc_trial_ending_notice_authority','nc_trial_ending_notices','nc_native_reconfirmation_authority','nc_native_reconfirmations','nc_dunning_recoveries','nc_dunning_mail_authority','nc_dunning_deliveries','nc_dunning_authority','nc_dunning_series','nc_retry_method_recovery_authorizations','nc_retry_method_recovery_events','nc_retry_method_recoveries','nc_card_expiry_notice_authority','nc_card_expiry_notices','nc_portal_method_actions'];const rank=(table:string)=>{const i=order.indexOf(table);return i<0?order.length:i};return rank(a.table)-rank(b.table)})), changes:[...changes.values()].map(v=>({...v,fields:[...v.fields].sort()})),ids:[...ids] }
}
