import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { can, requireCapability } from '../actor'
import type { StagedDebit } from '../usage-debit-review'
import { usageCorrections } from '../usage-dispositions'
import { insist, NectarError, one } from '../core'
import { cents, money as moneyIn, plainMoney } from '../decimal'
import { Input } from '../input'
import type { DuplicateReview } from '../usage-duplicate-review'
import { previewUsageCorrection } from '../usage-replay'
import { check, describeError, field, form, h, hidden, page, select, table } from './html'

function duplicateLabel(review: DuplicateReview, id: string) {
  if (id === 'unrelated') return 'Unrelated to these duplicates'
  const charge = review.charges.find(c => c.id === id)!
  return `Duplicate of ${charge.originalNumber} billed on ${charge.number} (${charge.voids.map(v => v.event).join(', ')})`
}

function duplicateReview(review: DuplicateReview, money: (value: number) => string) {
  const breakdown = (amount: { subtotalCents: number; taxCents: number }) =>
    amount.subtotalCents == null || amount.taxCents == null ? 'Tax split unavailable' :
      `${money(amount.subtotalCents)} + ${money(amount.taxCents)} tax`
  const bill = (id: string, number: string) => h`<a href="/app/invoices/${id}">${number}</a>`
  return h`<h3>Check the duplicate charge</h3>
    <p>An older correction billed a voided event again. Check the records for the whole account, including refunds and relief recorded elsewhere. Neither the reason nor a matching amount proves what a credit covered.</p>
    ${table(['Original bill', 'Billed again on', 'Voided events', 'Duplicate charge', 'Still to credit including tax'], review.charges.map(c => [
      bill(c.original, c.originalNumber),
      h`${bill(c.invoice, c.number)} · ${c.nextInvoice ? 'Next invoice' : 'Separate bill'}`,
      c.voids.map(v => v.event).join(', '), breakdown(c),
      c.outstandingCents === null ? 'Review needed' : h`${money(c.outstandingCents)}
        ${c.outstandingTaxCents != null ? h`<span class="sub">${money(c.outstandingSubtotalCents!)} + ${money(c.outstandingTaxCents)} tax</span>` : ''}`,
    ]))}
    ${review.bills ? h`<p>Compare every issued bill on <a href="/app/customers/${review.customer}#balance">this customer’s account</a>. A paid bill or a zero balance does not settle this review.</p>
      <p>At review, ${money(review.totals.billedCents)} billed less ${money(review.totals.creditedCents)} in numbered notes left <strong>${money(review.totals.netCents)}</strong> before this correction. Check payments, goodwill and write-offs separately.</p>
      <details><summary>All ${review.bills.length} issued bills and linked credits</summary>
        ${table(['Bill', 'Period start', 'Issued total$', 'Tax included$', 'Paid$', 'Balance$'], review.bills.map(b => [
          bill(b.id, b.number), b.periodStart, money(b.totalCents), money(b.taxCents), money(b.paidCents), money(b.balanceCents),
        ]))}
        <p>These notes already have a source. Do not assign them again.</p>
        ${table(['Note', 'Bill', 'Source', 'Total$', 'Tax included$', 'Still carried$'], review.linkedCredits.map(n => [
          h`<a href="/app/invoices/${n.invoice}#credit-${n.id}">${n.number}</a>`, n.invoiceNumber, n.kind,
          money(n.totalCents), n.taxCents == null ? 'Unknown' : money(n.taxCents), money(n.carriedCents),
        ]))}
      </details>` : h`<p>This saved review covered only the original and charging bills. For a pending correction, reject it and review the whole account in a fresh preview.</p>`}
    ${review.credits.length ? table(['Credit note', 'Bill', 'Reason', 'Total', 'Covers'], review.credits.map(c => [
      h`<a href="/app/invoices/${c.invoice}#credit-${c.id}">${c.number}</a>`, bill(c.invoice, c.invoiceNumber), c.reason,
      h`${money(c.totalCents)}<span class="sub">${breakdown(c)}</span>`,
      c.allocations ? h`${c.previousAllocations.map(a => h`<p><a href="/app/usage/replay?subscription=${a.subscription}#correction-${a.correction}">Already allocated</a> · ${breakdown(a)}</p>`)}
        ${c.allocations.map(a => h`<p>${duplicateLabel(review, a.target)} · ${breakdown(a)}</p>`)}
        ${!c.unresolved ? 'Hold for finance. Verify the original subtotal and tax.' : c.unresolved.totalCents ? h`<strong>Review needed</strong> · ${breakdown(c.unresolved)}` : ''}`
        : c.decision ? duplicateLabel(review, c.decision) : 'Review needed',
    ])) : h`<p>No manual notes found.</p>`}
    ${review.otherRelief?.length ? h`<h4>Other relief</h4>
      <p>These entries cannot establish the duplicate’s subtotal and tax. Only confirm an entry if you verified it was unrelated. If it covered any part of the duplicate or you are unsure, hold the correction for finance.</p>
      ${table(['Type', 'Source', 'Reason', 'Amount', 'Review'], review.otherRelief.map(r => [
        h`${r.kind} · ${r.status}<span class="sub">${new Date(r.at).toISOString().slice(0, 10)} UTC</span><code style="overflow-wrap:anywhere">${r.id}</code>`,
        r.invoice ? bill(r.invoice, review.bills.find(b => b.id === r.invoice)?.number ?? 'Bill') : h`<a href="/app/customers/${review.customer}#balance">Account</a>`,
        r.reason, h`${money(r.amountCents)}${r.appliedCents ? h`<span class="sub">${money(r.appliedCents)} ${r.kind === 'write-off' ? 'recovered' : 'applied'}</span>` : ''}`,
        r.decision ? 'Verified unrelated' : 'Review needed',
      ]))}
    ` : ''}
    <p>${review.required ? 'The preview excludes the duplicate while any amount is unresolved. Check each note, including its tax, before preparing a correction.' :
      'The total change includes any remaining duplicate credit. Do not issue it again by hand. If any relief is missing or assigned incorrectly, stop and preview again.'}</p>`
}

function reviewChoices(review: DuplicateReview, money: (value: number) => string) {
  return h`${review.credits.map(note => {
    if (!note.available?.totalCents) return ''
    const targets = [...note.eligible, 'unrelated']
    const split = !note.decision && note.allocations.length > 0
    return h`<fieldset><legend>${note.number} on ${note.invoiceNumber} · ${money(note.available.subtotalCents)} plus ${money(note.available.taxCents)} tax to classify</legend>
      ${select('Assign the full unallocated amount', 'credit_review', targets.map(id => ({
        value: `${note.id}:${id}`, label: duplicateLabel(review, id),
      })), note.decision ? `${note.id}:${note.decision}` : '', { blank: 'Leave open or split below', required: false })}
      <details${split ? ' open' : ''}><summary>Split ${note.number}</summary>
        <p>Leave the full amount choice blank. Enter both amounts in ${review.currency} for each part, including any unrelated allowance. Enter 0 for zero tax. Leave unused rows blank.</p>
        ${targets.map(id => {
          const part = split && note.allocations.find(a => a.target === id)
          return h`<fieldset><legend>${duplicateLabel(review, id)}</legend>
            ${hidden('part_target', `${note.id}:${id}`)}
            ${field('Before tax', 'part_subtotal', { required: false, value: part ? plainMoney(part.subtotalCents) : '' })}
            ${field('Tax', 'part_tax', { required: false, value: part ? plainMoney(part.taxCents) : '' })}
          </fieldset>`
        })}
      </details></fieldset>`
  })}
  ${review.otherRelief.map(entry => select(`${entry.kind} · ${money(entry.amountCents)} · ${entry.reason} · ${entry.id}`, 'credit_review', [
    { value: `${entry.id}:unrelated`, label: 'Verified unrelated to these duplicates' },
  ], entry.decision ? `${entry.id}:unrelated` : '', { blank: 'Hold for finance', required: false }))}`
}

function reviewInputs(input: Input) {
  const choices = input.list('credit_review')
  const column = (key: string) => input.list(key, { keepEmpty: true })
  const targets = column('part_target'), amounts = column('part_subtotal'), taxes = column('part_tax')
  insist(targets.length === amounts.length && amounts.length === taxes.length, 'invalid_duplicate_credit_review', 409)
  targets.forEach((target, index) => {
    if (amounts[index] || taxes[index]) choices.push(`${target}:${cents(amounts[index], 'duplicate_credit_review')}:${cents(taxes[index], 'duplicate_credit_review')}`)
  })
  return choices
}

const confirmReview = (review: DuplicateReview | undefined, basis: string) => review
  ? check('I verified the full account, all allocations and tax, and the amount still to credit. No other relief for these duplicates is missing.', 'review_basis', { value: basis }) : ''

function stagedDebit(debit: StagedDebit, actor: Actor, money: (value: number) => string, back: string) {
  return h`<section class="card"><h2>${debit.retiredAt === null ? 'Unissued debit on hold' : 'Unissued debit retired'}</h2>
    <p><a href="#correction-${debit.correction}">This correction</a> added a voided reading again on
      <a href="/app/invoices/${debit.original}">${debit.originalNumber}</a>.
      ${debit.target ? h`<a href="/app/invoices/${debit.target}">Separate correcting draft</a>` : 'Next invoice'}
      · ${money(debit.subtotalCents)} plus ${money(debit.taxCents)} tax · ${money(debit.totalCents)} total.</p>
    <p>Earlier voids ${debit.voids.map(v => h`<a href="#correction-${v.correction}">${v.event}</a> `)}</p>
    ${debit.retiredAt !== null ? h`<p>The decision is in the audit trail. Prepare affected bill runs again and review the new totals. Saved reports retain their original figures.</p>`
      : !debit.reviewBasis ? h`<p>The duplicate cannot be isolated safely. Keep this debit on hold and have finance reconcile the original, later corrections and tax. Do not issue it or add a credit.</p>`
      : h`<p>Check the original, the void and the saved customer message. Retiring the debit permanently excludes it from billing and discards its separate draft, if any. It issues no invoice or credit and sends no message.</p>
        ${actor.kind === 'member' && can(actor, 'approve') ? form('usage.correction.retire', back, h`${hidden('adjustment', debit.id)}
          ${check('I verified the entire debit and tax came from the voided reading.', 'review_basis', { value: debit.reviewBasis })}`, 'Retire unissued debit') : ''}`}
  </section>`
}

export async function usageReplayPage(env: Bindings, actor: Actor, url: URL, input?: Input) {
  requireCapability(actor, 'read')
  const subscription = input?.text('subscription', { optional: true }) || url.searchParams.get('subscription') || ''
  const from = input?.text('from_period', { optional: true }) || url.searchParams.get('period') || ''
  const through = input?.text('through_period', { optional: true }) || from
  const voidText = input?.text('void_ids', { optional: true, max: 1500000 }) || ''
  const addText = input?.text('add_ids', { optional: true, max: 1500000 }) || ''
  let choices: string[] = []
  let result: Awaited<ReturnType<typeof previewUsageCorrection>> | undefined, error = '', status = 200, longRange = false
  if (input) {
    try {
      choices = reviewInputs(input)
      result = await previewUsageCorrection(env, actor, Input.of({ subscription, from_period: from, through_period: through, credit_review: choices, void_event_ids: voidText.split(/\s+/).filter(Boolean), add_event_ids: addText.split(/\s+/).filter(Boolean) }))
    } catch (failure) {
      if (!(failure instanceof NectarError) || failure.status >= 500) throw failure
      error = describeError(failure.code); status = failure.status
      longRange = failure.code === 'correction_range_too_large'
    }
  }
  const corrections=subscription?await usageCorrections(env,actor,subscription):[]
  const debits: StagedDebit[] = corrections.flatMap(c => c.stagedDebits)
  const held = debits.some(d => d.retiredAt === null)
  const currency=(await one(env,'SELECT c.currency FROM nc_customers c JOIN nc_subscriptions s ON s.customer_id=c.id WHERE s.id=?',subscription))?.currency??'USD',money=(value:number)=>moneyIn(value,currency)
  const policy=(await one(env,'SELECT disposition,revision FROM nc_usage_policy WHERE singleton=1'))!
  const back=`/app/usage/replay?subscription=${encodeURIComponent(subscription)}&period=${encodeURIComponent(from)}`
  const selection = h`${hidden('subscription',subscription)}${hidden('from_period',from)}${hidden('through_period',through)}${hidden('void_ids',voidText)}${hidden('add_ids',addText)}`
  const reviewedSelection = h`${selection}${choices.map(choice => hidden('credit_review', choice))}`
  return page('Historical usage replay', actor, h`<p class="crumbs"><a href="/app/subscriptions/${subscription}">Subscription</a> · <a href="/app/usage">Usage</a></p><h1>Historical usage replay</h1>
    <p>Compare a proposed usage correction with saved issued invoices. Original prices, metric versions, tax and service windows stay fixed.</p>
    ${debits.map(debit => stagedDebit(debit, actor, money, back))}
    <section class="card"><h2>Correction policy</h2><p>Current policy: <strong>${policy.disposition.replaceAll('_',' ')}</strong> (revision ${policy.revision}). Negative differences issue numbered credit notes; excess over the unpaid original is carried credit, never a cash refund or a negative invoice. Positive differences bill next period or on a separate correcting invoice.</p>
      ${actor.kind==='member'&&actor.role==='owner'?form('usage.correction.policy','/app/settings#policy-changes',select('Disposition','disposition',[{value:'next_invoice',label:'Next invoice'},{value:'correcting_invoice',label:'Correcting invoice'},{value:'credit_note',label:'Credit note / correcting debit'}],policy.disposition),'Prepare policy change',{secondary:true}):''}</section>
    <section class="card"><h2>Choose the issued range</h2><form method="post" action="/app/usage/replay">${hidden('subscription', subscription)}
      ${field('First period (YYYY-MM)', 'from_period', { value: from })}${field('Last period (inclusive)', 'through_period', { value: through })}
      <label>Event IDs to void (separated by whitespace)<textarea name="void_ids" rows="4">${voidText}</textarea></label>
      <label>Recorded late event IDs to include (separated by whitespace)<textarea name="add_ids" rows="4">${addText}</textarea></label><button type="submit">Preview correction</button></form>
      <p class="hint">Up to 10,000 event IDs per list and 36 issued periods. Ingest additions through the ordinary usage door first. Leave both lists empty to check the current basis and any outstanding duplicate charges.</p></section>
    ${error ? h`<section class="card" role="alert"><h2>Preview unavailable</h2><p>${error}</p></section>` : ''}
    ${result ? h`<section class="card"><h2>Unresolved correction preview</h2><p>${result.warning}</p>
      ${table(['Invoice', 'Before correction', 'Replayed total', 'Tax change', 'Total change'], result.periods.map(p => [h`<a href="${p.source}">${p.number}</a>`, money(p.before.totalCents), money(p.after.totalCents), money(p.deltaTaxCents), money(p.deltaTotalCents)]))}
      <p>Total change across this range: ${money(result.delta.totalCents)}.</p>
      ${result.periods.map(p => h`<details><summary>${p.number} calculation and event evidence</summary><p>Period ${p.period.start} to ${p.period.end}; rating ${p.version}; original fingerprint <code style="overflow-wrap:anywhere">${p.originalFingerprint}</code>.</p><h3>Replayed charges</h3>${table(['Charge', 'Amount'], p.after.lines.map(l => [l.description, money(l.amountCents)]))}<p>Event IDs: <code style="overflow-wrap:anywhere">${p.eventIds.join(', ') || 'None'}</code></p><p>Replay fingerprint: <code style="overflow-wrap:anywhere">${p.fingerprint}</code></p></details>`)}</section>
      ${result.review ? h`<section class="card">${duplicateReview(result.review, money)}
        ${result.review.credits.some(c => c.available?.totalCents) || result.review.otherRelief.length ? h`<form method="post" action="/app/usage/replay">${selection}${reviewChoices(result.review, money)}<button type="submit">Preview with reviewed credits</button></form>` : ''}
      </section>` : ''}
      ${!held&&can(actor,'propose')&&!result.review?.required&&(voidText||addText)?h`<section class="card"><h2>Prepare this correction</h2><p>Preparation records a proposal only and blocks new invoice issue until it is approved or rejected. Include every issued period from the first affected month through the latest issued month.</p>
        ${form('usage.correction.prepare',back,h`${reviewedSelection}${field('Reason','reason')}<label>Customer explanation (sent exactly as written in the customer’s language)<textarea name="explanation" rows="4" required></textarea></label>`,'Prepare governed correction')}</section>`:''}` : ''}
    ${longRange&&!held&&can(actor,'propose')?h`<section class="card"><h2>Prepare complete financial replay</h2><p>Financial preparation includes all issued downstream periods, even beyond the read-only preview’s 36-period bound. Review the saved before/after proposal before approving anything.</p>${form('usage.correction.prepare',back,h`${reviewedSelection}${field('Reason','reason')}<label>Customer explanation<textarea name="explanation" rows="4" required></textarea></label>`,'Prepare complete correction')}</section>`:''}
    ${corrections.map(c=>h`<section class="card" id="correction-${c.id}"><h2>Correction ${c.status}</h2><p>Policy ${c.plan.disposition.replaceAll('_',' ')} · ${c.plan.reason}</p><p>Subtotal change ${money(c.plan.delta.subtotalCents)} · tax change ${money(c.plan.delta.taxCents)} · total change ${money(c.plan.delta.totalCents)}.</p>
      ${c.plan.review ? duplicateReview(c.plan.review, money) : ''}
      <p>Carried credit created: ${money(c.plan.carriedCents)}. Original invoices remain unchanged.</p>
      ${table(['Original invoice','Period','Subtotal change','Tax change','Total change','Credit applied to original','Carried credit'],c.plan.periods.map((p:any)=>[h`<a href="/app/invoices/${p.invoice}">${p.number}</a>`,`${p.period.start} to ${p.period.end}`,money(p.subtotalCents),money(p.taxCents),money(p.totalCents),money(p.appliedCents),money(p.carriedCents)]))}
      ${c.documents.length?table(['Financial document','State','Face amount'],c.documents.map((d:any)=>[h`<a href="/app/invoices/${d.invoice}#recv">${d.number||'Unissued correcting invoice'}</a>`,d.status,money(d.amountCents)])):''}
      <details><summary>Frozen customer explanation and source evidence</summary><p>${c.plan.message.recipient}</p><pre class="message">${c.mail?.body??c.plan.message.body}</pre>${c.plan.message.approverNote?h`<h3>For the approver, not in the mail</h3><pre class="message">${c.plan.message.approverNote}</pre>`:''}<p>Basis <code style="overflow-wrap:anywhere">${c.basis}</code></p>
        ${c.plan.periods.map((p:any)=>h`<h3>${p.number}</h3><p>Replay fingerprint <code style="overflow-wrap:anywhere">${p.fingerprint}</code></p><p>Original event IDs: <code style="overflow-wrap:anywhere">${p.eventIds.join(', ')}</code></p>${table(['Revenue month','Before','After','Delta'],p.revenue.map((r:any)=>[r.period,money(r.beforeCents),money(r.afterCents),money(r.deltaCents)]))}`)}</details>
      ${c.voidedAdditions ? h`<p role="alert">Already voided: ${c.voidedAdditions.join(', ')}. Reject this request and preview again without those readings.</p>` : ''}
      ${c.status==='pending'&&!held&&!c.voidedAdditions&&actor.kind==='member'&&can(actor,'approve')?h`<p>${c.plan.needsSecondApprover?'This credit exceeds the threshold. Another active owner or finance approver must approve the human-prepared correction. An agent-prepared correction first needs human credit authorization.':'A human approver must confirm the exact source-bound correction.'}</p>
        ${c.plan.needsSecondApprover&&c.needsCreditAuthorization&&!c.authorized_by_id?form('usage.correction.authorize',back,h`${hidden('correction',c.id)}${confirmReview(c.plan.review,c.basis)}`,'Prepare credit authorization',{secondary:true}):''}
        ${form('usage.correction.decide',back,h`${hidden('correction',c.id)}${hidden('decision','approved')}${confirmReview(c.plan.review,c.basis)}${c.plan.prepaid&&actor.role==='owner'?check('I am the sole active owner/finance approver and explicitly confirm this prepaid correction.','confirm_single'):''}`,'Approve correction and reserve message')}` : ''}
      ${c.status==='pending'&&actor.kind==='member'&&can(actor,'approve')?h`${form('usage.correction.decide',back,h`${hidden('correction',c.id)}${hidden('decision','rejected')}`,'Reject correction',{secondary:true})}`:''}
      ${c.mail?h`<p>Customer message: ${c.mail.status}. Provider acceptance does not confirm mailbox delivery; uncertain sends are not retried.</p>`:''}
    </section>`) }
`, { current: '/app/usage', url, status })
}
