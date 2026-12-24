import { handoverSection } from './handover'
import { creditCorrectionBody, refundCorrectionBody, correctionCurrency, correctionImpactRows, draftCorrectionMessages } from './credit-correction'
import { asideNote, cardPaymentsBody } from './card-payments'
import { contractSetupBody } from './contract-setup'
import { billCorrectionBody } from './bill-to'
import { invoiceCopyBody } from './invoice-copy'
import { cardLinkBody } from './card-link'
import { billChanged, invoiceProposalBody } from './invoice-proposal'
import { besideApproval, billPlanBody } from './planned-bills'
import { offerBody } from './offer'
import { otherLinkApprover } from '../payment-links-approval'
import { pricingSimulationBody } from './pricing-simulation'
import { subscriptionCancelBody, subscriptionChangeBody } from './subscription-proposals'
// Proposals (agent-prepared work awaiting a person), the Stripe move-in kit
// (preview, apply, undo, shadow comparison and cutover) and exports.
import type { Bindings } from '../../auth.server'
import { requireCapability, canRead, can, type Actor } from '../actor'
import { rampCatchUpCases } from '../assurance'
import { runs } from '../billruns'
import { cardsSeen } from '../card-payments'
import { business } from '../business'
import { all, one, type Row } from '../core'
import { clockInstant } from '../clock'
import { formatDate, formatPeriod, today } from '../dates'
import type { Input } from '../input'
import { importJobs, importSourceName, previewImport, type Preview } from '../movein/import'
import { CAPTURE_FIELD } from '../movein/capture'
import { LANDING, movedFrom, shadowCheck, shadowSubscriptions } from '../movein/cutover'
import { CHARGEBEE_CUSTOMERS_FIELD } from '../movein/chargebee-csv'
import { isMoveSource, moveSourceName } from '../movein/sources'
import { stopList } from '../movein/stop-list'
import { paddleFields, paddleIntro } from './paddle-import'
import { stopListSection } from './stop-list'
import { RECURLY_ACCOUNTS_FIELD } from '../movein/recurly-accounts-format'
import { moveReadiness } from './move-readiness'
import { recurlyAccountsPreviewPage, recurlyAccountsUpload } from './recurly-accounts'
import { WAITING_PATH } from '../proposal-lines'
import { proposalDetail, proposals } from '../proposals'
import { cents, check, details, field, fileField, form, h, hidden, page, table, tag, when, who, type Html } from './html'
import { personName } from './shell'

const KIND_LABELS: Record<string, string> = { amendment: 'Contract terms', price_change: 'Price change', usage_correction: 'Usage correction', collection: 'Collections reminder' }
const proposalKind = (kind: string, payload: { invoice_refund?: unknown; invoice_credit?: unknown; ramp_catchup?: unknown; payment_link?: unknown; one_off_invoice?: unknown; bill_plan?: unknown; card_payments?: unknown; invoice_copy?: unknown; invoice_correction?: unknown; subscription_change?: unknown; subscription_cancel?: unknown; card_link?: unknown }) =>
  payload.card_link ? 'Card link for a customer' : payload.subscription_change ? 'Plan or seat change' : payload.subscription_cancel ? 'Cancellation' : payload.invoice_copy ? 'Copy of a paid invoice' : payload.invoice_correction ? 'Correction of a bill’s name or address' : payload.ramp_catchup ? 'Missed-ramp catch-up' : payload.invoice_refund ? 'Invoice refund correction' : payload.invoice_credit ? 'Invoice credit correction' : payload.payment_link ? 'New offer and payment link' : payload.bill_plan ? 'Planned bills' : payload.one_off_invoice ? 'One-off invoice' : payload.card_payments ? 'Card payments taken outside Nectar' : KIND_LABELS[kind]

export async function proposalsPage(env: Bindings, actor: Actor, url: URL) {
  const rows = await proposals(env, actor)
  const ramps = can(actor, 'propose') ? await rampCatchUpCases(env, actor) : []
  const zone = (await business(env))!.timezone
  const waiting = rows.filter(p => p.status === 'pending' && (p.one_off_invoice || p.card_payments)).length
  return page('Proposals', actor, h`<h1>Proposals</h1>${waiting ? h`<p><a href="${WAITING_PATH}">Answer the waiting bills and card payments on one page</a></p>` : ''}<p><a href="/app/orbit-drafts">Orbit subscription drafts</a></p><p class="hint">Work prepared by an agent or a colleague. Nectar recomputes every amount itself; nothing changes until a person approves, and a proposal whose records moved since it was prepared cannot be approved.</p>
    ${ramps.length ? h`<section class="card"><h2>Open missed-ramp cases</h2>${table(['Customer', 'Signed step', ''], ramps.map(c => [
      h`<a href="/app/subscriptions/${c.evidence.subscription}">${c.name}</a>`, formatDate(c.evidence.effectiveDate),
      form('proposal.create', '/app/proposals/{id}', h`${hidden('kind', 'amendment')}${hidden('title', 'Pricing ramp catch-up for ' + c.name)}${hidden('assurance_case', c.id)}${hidden('payload', JSON.stringify({ ramp_catchup: true }))}`, 'Prepare catch-up', { secondary: true }),
    ]))}</section>` : ''}
    <section class="card">${table(['Proposal', 'Kind', 'Prepared by', 'When', 'Status'], rows.map(p => [h`<a href="/app/proposals/${p.id}">${p.title}</a>`, proposalKind(p.kind,p), personName(actor, p.created_by), when(p.created_at, zone), tag(p.status === 'pending' ? 'Pending' : p.status === 'approved' ? 'Approved' : 'Rejected')]), { empty: 'No proposals. An agent with a "prepare" credential posts them to /api/nectar/proposal.create.', lead: true })}</section>`, { current: '/app/proposals', url })
}

const impactRows = (periods: any[], currency?: string) => table(['Period', 'Before$', 'After$', 'Difference$'], periods.map((p: any) => [formatPeriod(p.period.start, p.period.end), cents(p.before.subtotalCents, currency), cents(p.after.subtotalCents, currency), cents(p.after.subtotalCents - p.before.subtotalCents, currency)]))

function rampCatchUpBody(impact: { case: string; subscription: string; effectiveStep: string; expectedCents: number; netBilledCents: number; pendingCents: number; amountCents: number; currency: string; taxable: boolean }) {
  const money = (amount: number) => cents(amount, impact.currency)
  return h`<h2>One-time charge preview</h2><p><a href="/app/subscriptions/${impact.subscription}">Subscription</a> · Signed step from ${formatDate(impact.effectiveStep)}</p>
    <dl class="figures"><div><dt>Expected from signed terms</dt><dd>${money(impact.expectedCents)}</dd></div>
    <div><dt>Net billed for affected service</dt><dd>${money(impact.netBilledCents)}</dd></div>
    ${impact.pendingCents ? h`<div><dt>Already staged</dt><dd>${money(impact.pendingCents)}</dd></div>` : ''}
    <div><dt>Catch-up charge${impact.taxable ? ' before applicable tax' : ''}</dt><dd>${money(impact.amountCents)}</dd></div></dl>
    <p>Approval stages this charge for the next eligible subscription invoice and queues the customer explanation below. The invoice goes through its usual review.</p>
    <p class="sub">Assurance case ${impact.case}</p>`
}

export async function proposalPage(env: Bindings, actor: Actor, id: string, url: URL) {
  const p = await proposalDetail(env, actor, id)
  const { timezone: zone, currency: own } = (await business(env))!
  const decider = p.status === 'pending' && actor.kind === 'member' && can(actor, 'approve')
  const evidence = p.evidence as any, impact = p.impact as any, payload = p.payload as any
  const currency = correctionCurrency(payload, payload.subscription), unit = currency === 'USD' ? '$' : `${currency} `
  // A saved price impact holds amounts without their currency, so it is read from each subscription.
  const priceCurrencies = new Map(p.kind === 'price_change' ? (await all(env, 'SELECT s.id, c.currency FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id WHERE s.id IN (SELECT value FROM json_each(?))', JSON.stringify(impact.map((s: Row) => s.subscription)))).map(row => [row.id, row.currency as string]) : [])
  const priceCurrency = priceCurrencies.values().next().value, priceUnit = priceCurrency && priceCurrency !== 'USD' ? `${priceCurrency} ` : '$'
  const body = payload.card_link ? cardLinkBody(p, actor.kind === 'member' && can(actor, 'approve'), at => when(at, zone)) : payload.subscription_change ? subscriptionChangeBody(p) : payload.subscription_cancel ? subscriptionCancelBody(p, zone) : payload.invoice_copy ? invoiceCopyBody(p) : payload.invoice_correction ? billCorrectionBody(p) : payload.ramp_catchup === true ? rampCatchUpBody(impact.rampCatchUp) : payload.invoice_refund ? refundCorrectionBody(p) : payload.payment_link ? offerBody(p) : payload.one_off_invoice ? h`${p.setAside ? h`<p>${asideNote(actor, zone)(p.setAside)}</p>` : ''}${payload.bill_plan ? billPlanBody(p, today(zone, clockInstant(env)), own) : invoiceProposalBody(p, own)}` : payload.card_payments ? cardPaymentsBody(p, own, decider, asideNote(actor, zone)) : payload.setup ? contractSetupBody(p,actor) : payload.invoice_credit ? creditCorrectionBody(p) : p.kind === 'amendment' ? h`<p>Proposed: ${payload.kind === 'discount_percent' ? `${payload.value}% discount` : payload.kind === 'fixed_credit' ? `${unit}${payload.value} one-time credit` : `contract price ${unit}${payload.value}`} from ${formatDate(payload.effective_from)}${payload.effective_to ? ` until ${formatDate(payload.effective_to)}` : ''} on <a href="/app/subscriptions/${payload.subscription}">the subscription</a>.</p>
      <h3>Quoted clauses</h3><ul class="quotes">${(evidence.clauses ?? []).map((c: any) => h`<li><blockquote>${c.quote}</blockquote>${c.reference ? h`<span class="sub">${c.reference}</span>` : ''}</li>`)}</ul>
      ${evidence.ambiguities?.length ? h`<h3>Flagged ambiguities</h3><ul class="flags">${evidence.ambiguities.map((a: string) => h`<li>${a}</li>`)}</ul>` : ''}
      <h3>Effect on invoices (computed by Nectar)</h3>${correctionImpactRows(impact, currency)}`
    : p.kind === 'price_change' && payload.simulation ? pricingSimulationBody(impact, priceCurrency)
    : p.kind === 'price_change' ? h`<p>${payload.target_price ? 'Move to the selected catalogue price' : `New ${payload.kind} price ${priceUnit}${payload.unit_amount}`}${payload.timing === 'renewal' ? 'at each subscription’s first renewal on or after' : 'from'} ${formatDate(payload.effective_date)} for ${impact.length} subscription(s). Unselected subscriptions retain their existing prices.</p>
      ${impact.map((s: any) => h`<h3><a href="/app/subscriptions/${s.subscription}">${s.customer} — ${s.subscriptionLabel ?? s.subscription}</a> (× ${s.quantity})</h3><p>Effective ${formatDate(s.effective_date ?? payload.effective_date)}</p>${impactRows(s.periods, priceCurrencies.get(s.subscription))}`)}`
    : p.kind === 'usage_correction' ? h`<h3>Corrections</h3>${table(['Action', 'Event', 'Quantity$', 'Occurred', 'Reason'], impact.rows.map((r: any) => [r.action === 'void' ? 'Void' : 'Add', r.event, r.quantity, r.occurredAt, r.reason]))}
      ${impact.invoices.length ? h`<h3>Effect on invoices (computed by Nectar)</h3>${impact.invoices.map((s: any) => h`<h4>${s.customer}</h4>${correctionImpactRows([s], correctionCurrency(payload, s.subscription))}`)}` : ''}
      <h3>Sources</h3><ul>${(evidence.sources ?? []).map((s: string) => h`<li>${s}</li>`)}</ul>${payload.run ? h`<p class="hint">Approving re-prepares the draft bill run; its invoices still need their own approval.</p>` : ''}`
    : h`<p>Overdue: ${cents(impact.balanceCents, impact.currency)} across${impact.overdue.length} invoice(s).</p>
      <h3>Payment cause review</h3>${(impact.diagnoses ?? []).map(collectionCause)}
      <h3>${payload.invoice ? 'Purchase order request for review' : 'Exact reminder for review'}</h3><p>To: ${payload.recipient}</p><p><strong>${payload.subject}</strong></p><pre class="message">${payload.body}</pre><p>Approval creates a downloadable reminder for a person to send. No customer message or payment is sent automatically.</p>${p.status === 'approved' && p.result?.notice ? p.stale ? h`<p>The approved request is unavailable because its source records changed.</p>` : h`<p><a class="download" href="/app/notices/${p.result.notice}.txt">Download approved reminder</a></p>` : ''}`
  const offerPending = !!payload.payment_link && p.status === 'pending'
  const secondLinkApprover = offerPending && impact.offer.terms.kind === 'subscription' ? !!await one(env, otherLinkApprover, actor.id) : null
  const decide = !decider ? '' : (p.stale || payload.setup && impact.unresolvedAmbiguities?.length) ? h`<p class="flash error" role="alert">${p.stale?`${p.changes?billChanged(p):'The records changed after this was prepared.'} Reject it and ask for a new proposal.`:'Resolve the setup ambiguities in a new proposal before approval.'}</p>${form('proposal.decide', `/app/proposals/${p.id}`, h`${hidden('proposal', p.id)}${hidden('decision', 'rejected')}`, 'Reject', { secondary: true })}`
    : h`${p.needsRefundPreparation ? h`<p>A person must prepare this exact refund and customer explanation before approval.</p>${form('invoice.refund.prepare',`/app/proposals/${p.id}`,h`${hidden('proposal',p.id)}`,'Prepare governed refund request')}` : p.needsCreditPreparation ? h`<p>A human must prepare this exact above-limit credit before a different approver decides it.</p>${form('proposal.credit.prepare',`/app/proposals/${p.id}`,h`${hidden('proposal',p.id)}`,'Prepare governed credit request')}` : p.needsPreparation ? h`<p class="hint">This older price proposal has no saved preparer identity. Reject it and prepare a new proposal.</p>` : offerPending && actor.role !== 'owner' ? h`<p class="hint">The owner approves a new offer.</p>` : p.needsOtherApprover ? h`<p class="hint">Another approver must approve this ${payload.invoice_refund?'refund':payload.invoice_credit?'credit':payload.setup?'setup':'price change'}. You prepared it.</p>` : payload.card_payments ? h`<p>Answer each payment above, or refuse the whole list here.</p>` : form('proposal.decide', `/app/proposals/${p.id}`, h`${hidden('proposal', p.id)}${hidden('decision', 'approved')}${cardsSeen(p) ? hidden('cards_seen', cardsSeen(p)) : ''}${p.kind === 'collection' ? h`${hidden('recipient', payload.recipient)}${hidden('subject', payload.subject)}${hidden('body', payload.body)}` : ''}${offerPending ? h`<p class="hint">Approval needs a second factor <a href="/app/security?returnTo=/app/proposals/${p.id}">confirmed within 15 minutes</a> and charges nobody.</p>${secondLinkApprover ? h`<p class="hint">Another owner or finance approver then approves the link on Payment links, and the owner activates it.</p>` : secondLinkApprover === false ? check('I am the only owner or finance approver, and I approve these exact terms.', 'confirm_single') : ''}` : ''}${field('Note (optional)', 'note', { required: false })}`, payload.ramp_catchup === true ? 'Approve catch-up and queue email' : payload.bill_plan ? (p.bills.length > 1 ? `Approve all ${p.bills.length} bills` : 'Approve this bill for its day') : payload.one_off_invoice ? payload.card_payment ? 'Approve, issue and record the card payment' : 'Approve and issue invoice' : payload.invoice_copy ? 'Approve and send' : payload.invoice_correction ? 'Approve and correct the bill' : payload.card_link ? 'Approve and make the link' : p.kind === 'collection' ? 'Approve recipient and wording' : 'Approve', { primary: true })}
       ${form('proposal.decide', `/app/proposals/${p.id}`, h`${hidden('proposal', p.id)}${hidden('decision', 'rejected')}${field('Why not (optional)', 'note', { required: false })}`, payload.card_payments ? 'Reject the whole list' : 'Reject',{ secondary: true })}`
  return page(p.title, actor, h`<p class="crumbs"><a href="/app/proposals">Proposals</a></p><div class="title-row"><h1>${p.title}</h1>${tag(p.status === 'pending' ? (p.stale ? 'Stale' : 'Pending') : p.status === 'approved' ? 'Approved' : 'Rejected')}</div>
    <p class="sub">${proposalKind(p.kind,payload)} · prepared by ${who(actor, p.created_by)} · ${when(p.created_at, zone)}${p.decided_by ? h` · decided by ${who(actor, p.decided_by)}` : ''}</p>
    <section class="card">${body}</section>${payload.one_off_invoice ? await besideApproval(env, actor, p) : ''}${draftCorrectionMessages(p)}${actor.kind==='member'&&can(actor,'approve')&&['claimed','uncertain'].includes(p.refundRequest?.status)?h`<section class="card" aria-labelledby="refund-check"><h2 id="refund-check">Refund not confirmed</h2><p>The processor's answer was lost. Checking reads the existing refund and never sends another.</p>${form('invoice.refund.reconcile',`/app/proposals/${p.id}`,hidden('refund',p.refundRequest.id),'Check existing refund',{secondary:true})}</section>`:''}${decide ? h`<section class="card" aria-labelledby="decide"><h2 id="decide">Decide</h2>${decide}</section>` : ''}
    ${details({ Proposal: p.id, Payload: payload, Basis: p.basis, Result: p.result ?? '—', 'Decision note': p.decision_note ?? '—' })}`, { current: '/app/proposals', url })
}

function collectionCause(diagnosis: Row) {
  const titles: Record<string, string> = { expired_card: 'Expired card', missing_po: 'Missing purchase order', unknown: 'Cause unknown' }
  const explanation = diagnosis.cause === 'missing_po' ? `Accounts payable rejected this invoice for a missing purchase order. The recorded contact is ${diagnosis.apRecipient}.`
    : diagnosis.cause === 'expired_card' ? `A definitive payment refusal and a matching observation identify the expired card ending ${diagnosis.card.last4}.`
    : 'The retained evidence does not establish a cause. Ask the customer to review the outstanding invoice.'
  const labels: Record<string, string> = { invoice: 'Issued invoice', payment_failure: 'Invoice-linked payment failure', payment_method: 'Saved payment method observation' }
  return h`<article><h4>Invoice ${diagnosis.number}: ${titles[diagnosis.cause]}</h4><p>${explanation}</p>
    <ul>${diagnosis.citations.map((citation: Row) => h`<li><a href="${citation.source}">${citation.kind === 'ap_rejection' ? `AP rejection ${citation.reference}` : labels[citation.kind]}</a></li>`)}</ul></article>`
}

const untaxedField = () => field('Why customers Stripe does not tax are not taxed (optional)', 'untaxed_reference', { required: false, hint: 'Imports them as exempt under these words, up to 120 characters, for example: no duty to collect tax where this customer is.' })
const uploadFields = () => h`${fileField('Manifest (manifest.json)', 'manifest', { required: true, accept: '.json', hint: 'Lists each captured file with its object count and has_more: false.' })}
  ${fileField('Customers (GET /v1/customers)', 'customers', { required: true, accept: '.json' })}${fileField('Products (GET /v1/products)', 'products', { required: true, accept: '.json' })}
  ${fileField('Prices (GET /v1/prices)', 'prices', { required: true, accept: '.json' })}${fileField('Coupons (GET /v1/coupons?expand[]=data.applies_to), when any subscription has a discount', 'coupons', { accept: '.json' })}${fileField('Subscriptions (GET /v1/subscriptions?status=all&expand[]=data.discounts)', 'subscriptions', { required: true, accept: '.json' })}
  ${fileField('Invoices (GET /v1/invoices), for shadow comparison', 'invoices', { accept: '.json' })}${fileField('Credit notes (GET /v1/credit_notes), optional numbered history', 'credit_notes', { accept: '.json' })}${fileField('Billing meters (GET /v1/billing/meters), for metered prices', 'meters', { accept: '.json' })}${fileField('Payments (GET /v1/charges), read-only history', 'payments', { accept: '.json' })}${fileField('Refunds (GET /v1/refunds), read-only history', 'refunds', { accept: '.json' })}${fileField('Disputes (GET /v1/disputes), read-only history', 'disputes', { accept: '.json' })}${fileField('Subscription events (GET /v1/events), read-only history', 'subscription_events', { accept: '.json' })}${untaxedField()}`

const chargebeeFields = () => h`${fileField('Manifest (manifest.json)', 'manifest', { required: true, accept: '.json', hint: 'Include source: chargebee, the Chargebee site name, and each file’s count and has_more: false.' })}
  ${fileField('Customers (GET /api/v2/customers)', 'customers', { required: true, accept: '.json' })}${fileField('Item prices (GET /api/v2/item_prices)', 'item_prices', { required: true, accept: '.json' })}
  ${fileField('Subscriptions (GET /api/v2/subscriptions)', 'subscriptions', { required: true, accept: '.json' })}${fileField('Invoices (GET /api/v2/invoices)', 'invoices', { required: true, accept: '.json' })}
  ${fileField('Coupons (GET /api/v2/coupons), when any subscription has a coupon', 'coupons', { accept: '.json' })}`

export async function importPage(env: Bindings, actor: Actor, url: URL) {
  const [jobs, shadow, toStop, moved] = await Promise.all([importJobs(env, actor), shadowSubscriptions(env, actor, 'cutover'), stopList(env, actor), movedFrom(env).then(rows => rows.map(row => row.source))])
  const owner = actor.role === 'owner'
  const landing = jobs.some(job => LANDING.includes(job.state)), checking = !landing && url.searchParams.has('check')
  const zone = (await business(env))!.timezone
  const asked = url.searchParams.get('source'), source = isMoveSource(asked) ? asked : checking && moved.length ? moved[0] : 'stripe', chargebee = source === 'chargebee', paddle = source === 'paddle'
  const ready = checking && moved.includes(source) ? await shadowCheck(env, actor, source) : null
  // The check compares the last bill of each without a bill run, and says above why it holds one.
  const agrees = new Set(ready?.ready.map(row => row.subscription)), held = new Set(ready?.held.map(row => row.subscription))
  const compared = (sub: any) => agrees.has(sub.id) || sub.reconciled ? tag('Reconciled') : held.has(sub.id) ? tag('Held') : sub.compared ? tag('Not reconciled') : 'Not compared yet'
  const others = ([['stripe', '/app/import', 'Stripe Billing'], ['chargebee', '/app/import?source=chargebee', 'Chargebee'], ['paddle', '/app/import?source=paddle', 'Paddle']] as const).filter(([name]) => name !== source)
  const jobAction = (job: string, action: string, label: string) =>
    form('import.job', '/app/import', h`${hidden('job', job)}${hidden('action', action)}`, label, { secondary: true })
  return page('Move in', actor, h`<h1>Move in from ${source === 'stripe' ? 'Stripe Billing' : moveSourceName(source)}</h1>
    <p>${others.map(([, href, name]) => h`<a href="${href}">Move in from ${name}</a> · `)}<a href="/app/import/investigations">Review move-in investigations</a></p>
    <section class="card" aria-labelledby="upload"><h2 id="upload">1. Preview</h2><p class="hint">${chargebee
      ? 'Upload complete Chargebee Product Catalog 2.0 lists from one site. Merge paginated results into one list per file. Flat-fee and per-unit subscriptions arrive in shadow for comparison, each in its customer’s own currency and billing period.'
      : paddle ? paddleIntro() : h`Upload the Stripe API list responses you captured (expanded with <code>data.items</code> and <code>data.discounts</code> where present).`} The preview writes nothing.</p>
      ${source !== 'stripe' ? '' : h`<form method="post" action="/app/import/preview" enctype="multipart/form-data">${hidden('source', 'stripe')}${fileField('All the files of one capture', CAPTURE_FIELD, { required: true, accept: '.json', multiple: true, hint: 'Choose every .json file in the folder together, under the names in the guide. A book in parts goes one folder at a time, in order.' })}${untaxedField()}<button type="submit">Preview these files</button></form>
      <h3>Or file by file</h3>`}
      <form method="post" action="/app/import/preview" enctype="multipart/form-data" class="columns">${hidden('source', source)}${chargebee ? chargebeeFields() : paddle ? paddleFields() : uploadFields()}<button type="submit">Preview the move</button></form></section>
    <section class="card" aria-labelledby="chargebee-upload"><h2 id="chargebee-upload">Chargebee customers</h2>
      <form method="post" action="/app/import/preview" enctype="multipart/form-data">${hidden('source', 'chargebee')}${fileField('Chargebee customer CSV', CHARGEBEE_CUSTOMERS_FIELD, { required: true, accept: '.csv', hint: 'Extract the customer CSV from Chargebee’s Download import-friendly file export.' })}<button type="submit">Preview Chargebee customers</button></form></section>
    ${recurlyAccountsUpload()}
    <section class="card" aria-labelledby="jobs"><h2 id="jobs">Move journal</h2>
      ${jobs.length ? h`<p>Keep billing and collection paused in both services for unsettled accounts. A new draft cannot prove the original usage, charges or tax. Review the move and erasure journals with finance before resuming.</p>` : ''}
      ${table(['Recorded', 'Source', 'State', 'Records$', 'Originals', 'Action'], jobs.map(j => {
      let action: Html | '' = ''
      if (j.finish) {
        const { remove, keep, fingerprint } = j.finish, going = Object.entries(remove), takingBack = j.state === 'rolling_back' ? 'rollback' : 'undo'
        action = h`<div><p class="sub">This ${takingBack} stopped. Review the ${keep.length} ${keep.length === 1 ? 'record' : 'records'} to keep in this step and what remains to remove. Get a fresh review after any change or interruption.</p>
          ${'more' in j.finish && j.finish.more ? h`<p>This step keeps only the listed records. Another ${j.finish.more} need review after this step.</p>` : ''}
          <details><summary>What stays, and why</summary><ul>${keep.map(record => h`<li>${record.kind.replace('_', ' ')} <code>${record.target}</code>: ${record.reason}</li>`)}</ul></details>
          ${j.canManage ? form('import.job', '/app/import', h`${hidden('job', j.id)}${hidden('action', 'finish')}${hidden('fingerprint', fingerprint)}<p class="hint">${going.length ? `Still to remove: ${going.map(([kind, n]) => `${n} ${kind.replace('_', ' ')}${n === 1 ? '' : 's'}`).join(', ')}.` : 'Nothing is left to remove.'} What stays keeps its place in the books. This cannot be reversed. After Finish, do not switch back to an older Worker.</p>${check('I have read what stays', 'confirm')}`, `Finish this ${takingBack}`, { secondary: true }) : h`<p class="sub">The person who moved it in${j.kit === 'recurly' ? ' or the owner' : ''} can finish it.</p>`}</div>`
      } else if (['completed', 'undoing', 'rolling_back'].includes(j.state) && j.blockers.length) {
        const closed = j.blockers.filter(blocker => blocker.kind === 'period_close').length, erased = j.blockers.filter(blocker => blocker.cause === 'erasure').length, changed = j.blockers.length - closed - erased
        action = h`<div><p><strong>Blocked.</strong> These counts give reasons to stop. The check can end early and miss other dependencies, including usage controls.</p>
          ${changed ? h`<p>At least ${changed} ${changed === 1 ? 'record was' : 'records were'} edited, billed or used since import.</p>` : ''}
          ${erased ? h`<p>At least ${erased} ${erased === 1 ? 'record is' : 'records are'} still used by what is kept for an erased customer.</p>` : ''}
          ${closed ? h`<p>Closed months counting invoices from this move: <strong data-blocker="period_close">≥ ${closed}</strong>.</p>` : ''}
          ${j.state === 'rolling_back' ? h`<p>This earlier strict rollback has no Finish option. Month close is blocked. Leave the month open. Preserve the database, move and erasure journals and move ID <code>${j.id}</code>. Give only the ID to the maintainer for shared import-kit support. Do not retry, reimport, erase records, edit the journal or force a close.</p>`
            : j.state === 'completed' ? h`<p>Keep this completed move intact. Undo is blocked and there is no Finish option.</p>` : ''}</div>`
      } else if (j.canManage && j.state === 'completed') {
        action = form('import.job', '/app/import', h`${hidden('job', j.id)}${hidden('action', 'undo')}`, 'Undo this move', { secondary: true })
      } else if (j.canManage && j.kit === 'recurly' && ['queued', 'applying', 'failed'].includes(j.state)) {
        action = h`${jobAction(j.id, 'resume', 'Resume this move')}${jobAction(j.id, 'rollback', 'Roll back this move')}`
      } else if (j.canManage && ['queued', 'applying', 'failed', 'undoing', 'rolling_back'].includes(j.state)) {
        action = form('import.job', '/app/import', h`${hidden('job', j.id)}${hidden('action', 'resume')}`, 'Continue this move', { secondary: true })
      }
      return [when(j.appliedAt, zone), j.source === 'chargebee' ? 'Chargebee' : j.source, j.kept ? h`${tag(j.state)}<p class="sub">${j.kept} record(s) kept</p>` : tag(j.state === 'completed' ? 'Completed' : j.state), j.processed === undefined || j.state === 'completed' ? j.effects : `${j.processed} of ${j.effects}`, h`${j.source === 'Chargebee' && j.originalFiles.length ? h`<p>Move ID <code>${j.id}</code></p>` : ''}${j.originalFiles.map(file => file.available ? h`<p><a href="/app/import/${j.id}/originals/${file.id}">Download ${file.name}</a></p>` : h`<p>${file.name}: withdrawn</p>`)}`, action]
    }), { empty: 'Nothing moved in yet.' })}</section>
    <section class="card" aria-labelledby="shadow"><h2 id="shadow">3. Shadow and cutover</h2><p class="hint">Moved-in subscriptions bill nothing. Prepare a bill run for a month the source already billed and compare. The owner starts them here, each from a renewal the source has not billed. Keep unresolved usage, credits and moves on hold in both services. Use Start all only when finance has cleared every account in the list.</p>
      ${source === 'stripe' || moved.includes('stripe') ? h`<p><strong>Before switching from Stripe, pause automatic billing, charges and retries on both sides.</strong> A follow-up task does not stop them. Check when paused schedules resume. Compare both histories for the same dates, including payments, pending attempts, refunds, disputes and credits. Leave uncertain accounts paused.</p>` : ''}
      ${stopListSection(toStop)}
      ${moved.includes('stripe') ? h`<p><a href="/app/import/switch">See last month as if you had already switched</a></p>` : ''}
      ${ready ? moveReadiness(ready, owner) : ''}
      ${jobs.some(job => job.state === 'rolling_back') ? h`<p>Check the rollback in the move journal above. Wait until it ends before using those customers or closing a month.</p>` : jobs.some(job => job.state === 'undoing') ? h`<p>Check the undo in the move journal above. Review any records that must stay. Wait for the undo to end before cutover.</p>` : landing ? h`<p>The move above is not finished. Press <strong>Continue this move</strong> until its state says Completed. Then check what can start here.</p>` : moved.filter(name => !(ready && name === source)).map(name => h`<p><a class="button" href="/app/import?source=${name}&check=yes#shadow">Check what can start here, and how it gets paid${moved.length > 1 ? `: ${moveSourceName(name)}` : ''}</a></p>`)}
      ${table(['Customer', 'Source', 'Last period billed', 'Earliest cutover', 'Shadow comparison', ''], shadow.map((s: any) => [s.customer_name, moveSourceName(s.source), s.lastBilledPeriodStart ? formatDate(s.lastBilledPeriodStart) : '—', s.earliestCutover ? formatDate(s.earliestCutover) : `Ends in ${moveSourceName(s.source)} on ${formatDate(s.endDate)}`, compared(s),
        owner && s.earliestCutover && !jobs.some(job => job.kit === s.source && LANDING.includes(job.state)) ? form('subscription.adopt', '/app/import', h`${hidden('subscription', s.id)}${field('Cutover period start', 'cutover_start', s.afterTheirBill ? { type: 'date', hint: `${moveSourceName(s.source)} bills this customer for the period from ${formatDate(s.earliestCutover)}. Once it has, enter the renewal after that, ${formatDate(s.afterTheirBill)}. An earlier date would bill the customer twice.` } : { type: 'date', value: s.earliestCutover })}${!s.reconciled ? check('Adopt even though no shadow period agrees', 'acknowledge_unreconciled') : s.afterTheirBill ? check(`${moveSourceName(s.source)} is stopped and does not bill this renewal`, 'acknowledge_unreconciled') : ''}`, 'Adopt', { layout: 'row-form' }) : '']), { empty: 'No subscriptions in shadow.' })}</section>
    ${await handoverSection(env, actor)}`, { current: '/app/import', url })
}

export async function previewPage(env: Bindings, actor: Actor, input: Input, url: URL) {
  if (input.has(RECURLY_ACCOUNTS_FIELD)) return recurlyAccountsPreviewPage(env, actor, input, url)
  let preview: Preview
  let source: string
  try {
    source = importSourceName(input)
    preview = await previewImport(env, actor, input)
  } catch (error: any) {
    const detail = error?.detail ? JSON.stringify(error.detail) : ''
    return page('Move in', actor, h`<h1>Move in</h1><p class="flash error" role="alert">That did not work: ${String(error?.code ?? error?.message ?? 'error').replace(/_/g, ' ')}. ${detail}</p><p><a class="button" href="/app/import">Back</a></p>`, { current: '/app/import', url, status: error?.status ?? 400 })
  }
  const back = source === 'stripe' ? '/app/import' : `/app/import?source=${source}`
  return page('Move-in preview', actor, h`<h1>Move-in preview</h1>${source === 'stripe' ? '' : h`<p>${moveSourceName(source)}</p>`}
    <section class="card summary"><dl class="figures">${Object.entries(preview.create).map(([kind, n]) => h`<div><dt>New ${kind.replaceAll('_',' ')}s</dt><dd>${n}</dd></div>`)}<div><dt>Rejected</dt><dd>${preview.rejected.length}</dd></div></dl></section>
    <section class="card"><h2>Capture coverage</h2>${preview.chargebee
      ? table(['File', 'Rows read$'], preview.coverage.map(c => [c.file, c.found]))
      : table(['File', 'Manifest count$', 'Found$', 'Complete'], preview.coverage.map(c => [c.file, c.manifest ?? '—', c.found, tag(c.complete ? 'Reconciled' : 'Not reconciled')]))}</section>
    ${preview.chargebee?.customersToCreate.length ? h`<section class="card"><h2>Customers to create</h2>${table(['Record', 'Customer ID', 'Name', 'Billing email', 'Billing address', 'Currency', 'Exemption reference'], preview.chargebee.customersToCreate.map(customer => [customer.location, customer.externalId, customer.name, customer.billingEmail || '—', customer.address || '—', customer.currency, customer.taxExemptRef || '—']))}</section>` : ''}
    ${preview.chargebee?.originalOnly.length ? h`<section class="card"><h2>Fields kept only in the original CSV</h2>${table(['Source column', 'Rows$'], preview.chargebee.originalOnly.map(field => [field.field, field.rows]))}</section>` : ''}
    ${preview.mapped?.length ? h`<section class="card"><h2>Records to move</h2>${table(['Source record', 'Nectar records', 'Result'], preview.mapped.map(row => [row.location, row.targets.join(', '), row.existing ? 'Already imported' : 'Create']))}</section>` : ''}
    ${preview.rejected.length ? h`<section class="card"><h2>Not moved</h2>${table(['Record', 'Reason'], preview.rejected.map(r => [r.location, r.reason]))}</section>` : ''}
    ${preview.attention.length ? h`<section class="card"><h2>Check after the move</h2>${table(['Record', 'Note'], preview.attention.map(r => [r.location, r.reason]))}</section>` : ''}
    <section class="card"><h2>Before you apply</h2><ul>${preview.gaps.map(g => h`<li>${g}</li>`)}</ul>
      <form method="post" action="/app/do/import.apply">${hidden('returnTo', back)}${hidden('source', source)}${hidden('fingerprint', preview.fingerprint)}${input.has('untaxed_reference') ? hidden('untaxed_reference', input.text('untaxed_reference', { max: 120, optional: true })) : ''}${Object.entries(preview.carry).map(([name, value]) => hidden(name, value))}<button type="submit">Apply this exact move</button></form>
      ${details({ Fingerprint: preview.fingerprint, Counts: preview.counts })}</section>`, { current: '/app/import', url })
}

export async function exportsPage(env: Bindings, actor: Actor, url: URL) {
  // GOV-001: exporting covers only what the role can read; bill runs need full read.
  requireCapability(actor, 'export')
  const list = can(actor, 'read') ? (await runs(env, actor)).filter((r: any) => r.status === 'finalised' || r.status === 'draft') : []
  return page('Exports', actor, h`<h1>Exports</h1>${canRead(actor, 'invoices') ? h`<p><a href="/app/exports/number-register.csv">Invoice and credit-note number register with gap report (CSV)</a></p>` : ''}<p><a href="/app/metadata">Browse, filter and export object metadata</a></p>
    <section class="card"><h2>Records</h2><ul class="downloads">${canRead(actor, 'customers') ? h`<li><a class="download" href="/app/exports/customers.csv">Customers and notes (CSV)</a> — billing details, currency, tax and invoice terms, contacts, the Stripe customer whose card is charged, credit left, approved bills with a later day, append-only notes and retained source history.</li>` : ''}${canRead(actor, 'invoices') ? h`<li><a class="download" href="/app/exports/invoices.csv">Issued invoices (CSV)</a> — totals, credits, payments and balance, with each invoice's calculation fingerprint.</li><li><a class="download" href="/app/exports/earlier-invoices.csv">Invoices of your earlier biller (CSV)</a> — the invoices that came over with a move, with their lines and what was paid.</li>` : ''}${canRead(actor, 'payments') && canRead(actor, 'invoices') ? h`<li><a class="download" href="/app/exports/payments.csv">Payments (CSV)</a> — every payment recorded here, the invoices it paid, refunds and what is left of it. A payment to an earlier biller is in that biller's records, not in this file.</li>` : ''}${can(actor, 'read') ? h`<li><a class="download" href="/app/exports/usage.csv">Usage events (CSV)</a> — every event, its status and the invoice that billed it.</li>` : ''}${canRead(actor, 'subscriptions') ? h`<li><a class="download" href="/app/exports/subscriptions.csv">Subscriptions (CSV)</a> — plans, amounts with their currency and billing period, discounts, quantities, dates and cutovers.</li>` : ''}</ul></section>
    ${can(actor, 'read') ? h`<section class="card"><h2>Bill runs</h2>${table(['Month', 'Status', ''], list.map((r: any) => [r.period, tag(r.status === 'finalised' ? 'Finalized' : 'Draft'), h`<a class="download" href="/app/billing/${r.id}.json">Bill run with calculation evidence (JSON)</a>`]), { empty: 'No bill runs yet.' })}</section>` : ''}
    <section class="card"><h2>Complete restore package</h2><p>The whole installation — every record, approval, calculation and the audit trail — exports as one archive from the computer that runs Nectar:</p><pre class="message">rer export --output nectar.rer</pre><p class="hint">Restore it into a fresh installation with <code>rer import --input nectar.rer --yes</code>. Sign-in accounts are not part of the archive; the owner signs in again.</p></section>`, { current: '/app/exports', url })
}
