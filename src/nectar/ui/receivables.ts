import { paymentEntryFields } from './payment-entry'
import { remittancesPanel } from './remittances'
import { tooltipLink } from './tooltip'
import { billsWaitingOnMoney } from '../held-credit'
import { heldPayments } from '../held-payments'
import { unmatchedProcessorCash } from '../processor-cash-queue'
// Receivables, the finance lead's working screen: what is owed, overdue and
// collected; every open invoice and the recently settled ones; the decision
// panel for a drafted reminder (recipient and wording, approved by a person);
// then ageing, the other reminders, follow-up tasks and payments received.
import type { Bindings } from '../../auth.server'
import { canRead, can, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { BUCKETS, ageing, notices, tasks } from '../collections'
import { all, type Row } from '../core'
import { customers } from '../customers'
import { nativeReportingCurrency } from '../currency'
import { formatDate, localDate } from '../dates'
import { money as dollars, namedMoney } from '../decimal'
import { ONE_PER_PLAN } from '../planned-bill-sql'
import { BALANCE_SQL } from '../balance-sql'
import { outcome, stageLabel } from './cadences'
import { plannedNote } from './planned-bills'
import { openElsewhereNote } from './open-elsewhere'
import { payments, receivablesDesk } from '../receivables'
import { addresses, area, cents, field, form, h, hidden, page, raw, select, table, tag, who, type Html } from './html'
import { icon, type IconName } from './icons'
import { personName, placeOf } from './shell'

const dayText = (date: string, year = false) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) }).format(new Date(`${date}T00:00:00Z`)).replace(/^(\w+),/, '$1')
const monthText = (month: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long' }).format(new Date(`${month}-01T00:00:00Z`))
const METHODS: Record<string, [string, IconName]> = { bank_transfer: ['Bank transfer', 'bank'], check: ['Check', 'check'], card_external: ['Card', 'card'], other: ['Other', 'receivables'] }
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const pill = (tone: string, glyph: IconName, text: string) => h`<span class="pill pill-${tone}">${icon(glyph)}<span>${text}</span></span>`

type Desk = Awaited<ReturnType<typeof receivablesDesk>> & { waitingOnMoney: Set<string> }

const heldLink = (id: string) => h`<a href="/app/invoices/${id}#held-credit">Review money held</a>`

function ledger(desk: Desk, focus: string | null, jump: string, money: typeof dollars): Html {
  const open = [...desk.open].sort((a, b) => Number(b.customer_id === focus) - Number(a.customer_id === focus) || b.daysOverdue - a.daysOverdue || a.due_date.localeCompare(b.due_date))
  const rows = [...open, ...desk.settled]
  // Where the decision panel sits below the table, the row in focus links down to it.
  const lead = open.find(r => r.customer_id === focus && r.balance_cents > 0 && !desk.waitingOnMoney.has(r.id))?.id
  if (!rows.length) return h`<section class="card ledger-card">${table([], [], { empty: 'No issued invoices yet. Invoices appear here once a bill run is approved and finalized under Billing.', lead: true })}</section>`
  const row = (r: any) => {
    const owed = r.balance_cents > 0
    const status = !owed ? (r.written_off_cents > 0 ? pill('quiet', 'alert', 'Written off') : r.paid_on ? pill('good', 'paid', `Paid ${dayText(r.paid_on)}`) : pill('good', 'paid', 'Credited'))
      : r.daysOverdue > 0 ? pill(r.daysOverdue > 30 ? 'bad' : 'warn', r.daysOverdue > 30 ? 'warn' : 'clock', `${plural(r.daysOverdue, 'day')} overdue`)
      : pill('quiet', 'clock', `Due ${dayText(r.due_date)}`)
    const method = r.method ? METHODS[r.method] : null
    return h`<tr${r.customer_id === focus && owed ? raw(' class="focus"') : ''}>
      <td data-label="Customer"><a href="/app/customers/${r.customer_id}">${r.customer_name}</a><span class="sub">${placeOf(r.address ?? '') || '—'}</span>${r.id === lead ? h`<a class="jump" href="#decide">${jump}</a>` : ''}</td>
      <td data-label="Invoice"><a class="mono" href="/app/invoices/${r.id}">${r.number}</a></td>
      <td data-label="Amount" class="num">${money(owed ? r.balance_cents : r.total_cents, r.currency)}${owed && r.balance_cents !== r.total_cents ? h`<span class="sub">of ${money(r.total_cents, r.currency)}</span>` : ''}</td>
      <td data-label="Method"${method ? '' : raw(' data-empty')}>${method ? h`<span class="chip">${icon(method[1])}${method[0]}</span>` : ''}</td>
      <td data-label="Status">${status}${desk.waitingOnMoney.has(r.id) ? h`<span class="sub">${heldLink(r.id)}</span>` : ''}</td>
      <td data-label="Due">${owed ? dayText(r.due_date) : h`<span class="sub-dash">—</span>`}</td>
      <td class="row-menu">${tooltipLink(`/app/invoices/${r.id}`,`Open invoice ${r.number}`,`invoice-tip-${r.id}`,icon('more'))}</td></tr>`
  }
  return h`<section class="card ledger-card" aria-label="Invoices"><div class="table-wrap ledger"><table><thead><tr><th scope="col">Customer</th><th scope="col">Invoice</th><th scope="col" class="num">Amount</th><th scope="col">Method</th><th scope="col">Status</th><th scope="col">Due</th><th scope="col"><span class="sr">Open</span></th></tr></thead><tbody>${rows.map(row)}</tbody></table></div></section>`
}

const factRows = (facts: [string, unknown][]) => h`<dl class="fact-rows">${facts.map(([term, value]) => h`<div><dt>${term}</dt><dd>${value}</dd></div>`)}</dl>`

async function decision(env: Bindings, actor: Actor, desk: Desk, drafts: any[], chosen: string | null, money: typeof dollars): Promise<{ panel: Html; focus: string | null; shown?: string }> {
  const operator = can(actor, 'receivables'), person = actor.kind === 'member'
  if (chosen === 'none') return { panel: h``, focus: null }
  const notice = drafts.find(n => n.id === chosen) ?? drafts.find(n => !n.held) ?? drafts[0]
  if (notice) {
    const held = notice.held
    if (held) return { focus: null, shown: notice.id,
      panel: h`<aside class="decision"><h2 id="decide">${notice.customer_name}</h2>
        <p>Reminder paused. ${heldLink(held)} before you contact this customer.</p>
        ${operator && person ? form('reminder.discard', '/app/receivables', hidden('notice', notice.id), 'Discard draft', { secondary: true }) : ''}</aside>` }
    const ids: string[] = JSON.parse(notice.invoice_ids)
    const owed = desk.open.filter(r => ids.includes(r.id))
    const oldest = owed.reduce((worst: any, r: any) => !worst || r.daysOverdue > worst.daysOverdue ? r : worst, null)
    const contacts = await all(env, 'SELECT name, email, role FROM nc_contacts WHERE customer_id = ? ORDER BY created_at', notice.customer_id)
    const customer = (await all(env, 'SELECT billing_email, address, currency FROM nc_customers WHERE id = ?', notice.customer_id))[0] ?? {}
    const options = [{ email: customer.billing_email, label: 'Billing email', from: 'on the customer record' }, ...contacts.filter(c => c.email !== customer.billing_email).map(c => ({ email: c.email, label: `${c.name}, ${c.role}`, from: 'billing contact' }))].filter(o => o.email)
    const known = options.some(o => o.email === notice.recipient)
    const choice = (value: string, label: string, sub: unknown, checked: boolean) => h`<label class="choice"><input type="radio" name="recipient" value="${value}"${checked ? raw(' checked') : ''}><span>${label}<span class="sub">${sub}</span></span></label>`
    const decide = operator && person ? h`${form('reminder.approve', '/app/receivables', h`${hidden('notice', notice.id)}
        <fieldset class="choices"><legend>Who should get this reminder?</legend>${options.map(o => choice(o.email, o.label, addresses(`${o.email} (${o.from})`), o.email === notice.recipient))}
          ${choice('other', 'Another address', 'Type it below', !known)}${field('Other address', 'recipient_other', { type: 'email', value: known ? '' : notice.recipient, required: false })}</fieldset>
        <div class="mail"><p class="mail-head">Message to ${notice.customer_name}</p>${field('Subject', 'subject', { value: notice.subject })}${area('Message', 'body', notice.body, true, 9)}</div>`, 'Approve recipient and wording', { layout: 'decide-form', primary: true })}
      ${form('reminder.discard', '/app/receivables', hidden('notice', notice.id), 'Discard draft', { secondary: true, layout: 'discard-form' })}`
      : h`<div class="mail"><p class="mail-head">To ${addresses(notice.recipient)}</p><p><strong>${notice.subject}</strong></p><pre class="message">${notice.body}</pre></div>`
    return {
      focus: notice.customer_id, shown: notice.id,
      panel: h`<aside class="decision" aria-labelledby="decide"><div class="decision-head"><div><h2 id="decide">${notice.customer_name}</h2><p class="sub">${placeOf(customer.address ?? '') || 'Reminder draft'}</p></div>${tooltipLink('/app/receivables?draft=none','Close the panel','close-reminder-panel',icon('close'),'Close panel')}</div>
        <p class="banner">${icon('alert')}<span>Reminder drafted by ${personName(actor, notice.created_by)}: ${money(notice.balance_cents, customer.currency)} ${oldest ? `is ${plural(oldest.daysOverdue, 'day')} past due` : 'past due'}.</span></p>
        ${factRows([['Invoice', owed.map(r => r.number).join(', ') || '—'], ['Amount', money(notice.balance_cents, customer.currency)], ['Due date', oldest ? dayText(oldest.due_date, true) : '—']])}
        ${decide}<p class="hint panel-hint">Nectar exports the approved message for you to send from your own mail; it never sends it. Amounts and due dates stay as invoiced.</p></aside>`,
    }
  }
  const late = desk.open.filter(r => r.daysOverdue > 0 && !desk.waitingOnMoney.has(r.id))
  const held = desk.open.find(r => desk.waitingOnMoney.has(r.id))
  if (!late.length && held) return { focus: null,
    panel: h`<aside class="decision"><h2 id="decide">${held.customer_name}</h2>
      <p>Before asking for payment on ${held.number}, check whether money already received covers it.</p>${heldLink(held.id)}</aside>` }
  if (!late.length) return { focus: null, panel: h`<aside class="decision quiet" aria-labelledby="decide"><span class="empty-art">${icon('paid')}</span><h2 id="decide">Nothing past due</h2><p class="hint">When an invoice passes its due date, its customer appears here with a reminder to draft.</p></aside>` }
  const worst = late.reduce((a, b) => b.daysOverdue > a.daysOverdue ? b : a)
  const theirs = late.filter(r => r.customer_id === worst.customer_id)
  const total = theirs.reduce((sum, r) => sum + r.balance_cents, 0)
  return {
    focus: worst.customer_id,
    panel: h`<aside class="decision" aria-labelledby="decide"><div class="decision-head"><div><h2 id="decide">${worst.customer_name}</h2><p class="sub">${placeOf(worst.address ?? '') || 'Past due'}</p></div>${tooltipLink('/app/receivables?draft=none','Close the panel','close-overdue-panel',icon('close'),'Close panel')}</div>
      <p class="banner">${icon('alert')}<span>${money(total, worst.currency)} is ${plural(worst.daysOverdue, 'day')} past due on ${plural(theirs.length, 'invoice')}.</span></p>
      ${factRows([['Invoice', theirs.map(r => r.number).join(', ')], ['Amount', money(total, worst.currency)], ['Due date', dayText(worst.due_date, true)]])}
      <p class="hint">Nectar drafts the reminder from these balances; you approve the recipient and wording before anything is exported.</p>
      ${operator ? form('reminder.prepare', '/app/receivables', hidden('customer', worst.customer_id), 'Draft reminder', { primary: true }) : ''}</aside>`,
  }
}

export async function receivablesPage(env: Bindings, actor: Actor, url: URL) {
  // Reminder drafts and follow-up tasks show to the roles that handle them (GOV-001).
  const handles = can(actor, 'read') || can(actor, 'receivables')
  const [balances, age, pays, noticeList, todo, people, reported, { timezone }] = await Promise.all([receivablesDesk(env, actor), ageing(env, actor), payments(env, actor), handles ? notices(env, actor) : [], handles ? tasks(env, actor) : [], customers(env, actor), nativeReportingCurrency(env), requireBusiness(env)])
  const operator = can(actor, 'receivables')
  // Each currency keeps its own totals here. Once another currency than the company's is on the page, every amount
  // names its own. Only lockbox remittances still need USD.
  const usd = balances.currency === 'USD', foreign = [...balances.totals, ...balances.open, ...balances.settled].some(row => row.currency !== balances.currency)
  const money = foreign ? namedMoney : dollars
  const perCurrency = (of: 'owedCents' | 'overdueCents' | 'collectedCents') => balances.totals.map((row, index) => h`${index ? raw('<br>') : ''}${money(row[of], row.currency)}`)
  const [waitingBills, transfers, held, mailed] = await Promise.all([billsWaitingOnMoney(env), unmatchedProcessorCash(env, actor), heldPayments(env, actor), handles ? all(env, `SELECT d.invoice_id, d.stage, d.status, d.claimed_at, i.number, i.customer_id, c.name FROM nc_cadence_deliveries d
    JOIN nc_invoices i ON i.id = d.invoice_id JOIN nc_customers c ON c.id = i.customer_id
    WHERE d.claimed_at IS NOT NULL AND ${BALANCE_SQL} > 0 ORDER BY d.claimed_at DESC, d.id LIMIT 100`) : []])
  const desk = { ...balances, waitingOnMoney: new Set(waitingBills.map(row => row.id)) }
  const canRemind = new Set(desk.open.filter(row => row.daysOverdue > 0 && !desk.waitingOnMoney.has(row.id)).map(row => row.customer_id))
  const reminders = noticeList.filter(n => n.status !== 'discarded').map((n): Row => ({
    ...n, held: (JSON.parse(n.invoice_ids) as string[]).find(id => desk.waitingOnMoney.has(id)),
  }))
  const drafts = reminders.filter(n => n.status === 'draft')
  const ready = drafts.filter(n => !n.held)
  const pending = (await all(env, `SELECT COUNT(*) AS n FROM nc_proposals WHERE status = 'pending' AND ${ONE_PER_PLAN}`))[0]?.n ?? 0
  const { panel, focus, shown } = await decision(env, actor, desk, drafts, url.searchParams.get('draft'), money)
  const waiting = [waitingBills.length && `${plural(waitingBills.length, 'invoice')} awaiting review of money held`, ready.length && `${ready.length === 1 ? `${personName(actor, ready[0].created_by)} drafted a reminder to ${ready[0].customer_name}` : `${ready.length} reminder drafts are ready`}`, pending && `${plural(pending, 'proposal')} ${pending === 1 ? 'waits' : 'wait'} for a decision`].filter(Boolean)
  const asks = ready.length + pending
  const strip = h`<section class="assurance" aria-label="Nectar assurance"><img src="/brand/mark.svg" alt="" width="34" height="34"><p><b>Nectar assurance:</b> ${desk.open.length + desk.settled.length ? `every balance below equals its invoice less credits and payments` : 'balances appear here once invoices are issued'}${waiting.length ? `; ${waiting.join(', and ')}.` : '. Nothing is waiting for a decision.'}</p>${asks ? h`<a class="ask-pill" href="${ready.length ? '#decide' : '/app/proposals'}">${asks} ${asks === 1 ? 'change needs' : 'changes need'} your approval</a>` : ''}</section>`
  // A bill that was credited, written off or for nothing is closed, but nobody paid it.
  const unpaid = desk.issued - desk.paid - desk.owed
  const subline = desk.issueMonth ? `Dated in ${monthText(desk.issueMonth)}: ${plural(desk.issued, 'invoice')}, ${desk.paid} paid, ${desk.owed} open${unpaid ? `, ${unpaid} closed without a payment` : ''}` : 'No invoices issued yet'
  const others = reminders.filter(n => n.id !== shown)
  // GOV-001: report and cadence links show only to members who can open them.
  // A report that adds amounts opens only where one currency covers it.
  const toReport = (href: string, content: unknown, opens = !!reported) => opens && canRead(actor, 'reports') ? h`<a href="${href}">${content}</a>` : h`${content}`
  const main = h`<div class="desk-main"><h1>Receivables</h1><p><a href="/app/processor-events">Processor reconciliation</a></p>${actor.kind === 'member' && actor.role === 'owner' ? h`<p><a href="/app/card-charges">Charge saved cards</a></p>` : ''}${handles ? h`<p><a href="/app/cadences">Collections cadences and collection holds</a></p>` : ''}${canRead(actor, 'reports') && reported ? h`<p><a href="/app/reports/ar">Open AR report</a></p>` : ''}<p class="lede">${subline}</p>${strip}
    <dl class="tiles"><div><dt>Owed</dt><dd>${toReport('/app/reports/ar', perCurrency('owedCents'))}</dd></div><div${desk.totals.some(row => row.overdueCents) ? raw(' class="hot"') : ''}><dt>Overdue</dt><dd>${toReport('/app/reports/ar?bucket=overdue', perCurrency('overdueCents'))}</dd></div><div><dt>Collected in ${monthText(desk.month)}</dt><dd>${toReport(`/app/reports/collections?period=${desk.month}`, perCurrency('collectedCents'))}</dd></div></dl>
    ${await plannedNote(env, actor)}${await openElsewhereNote(env, actor)}${ledger(desk, focus, shown ? 'Review the reminder' : operator ? 'Draft a reminder' : 'See what is past due', money)}
    <section class="ask" aria-label="Agents">${icon('sparkle')}<p>Your own agent can draft reminders and proposals here through a <b>prepare</b> credential. A person approves each one.</p>${actor.role === 'owner' ? h`<a href="/app/access#agents">Agent credentials</a>` : ''}</section></div>`
  const rest = h`<div class="desk-rest"><section class="card"><h2>Money not on a bill yet</h2>${table(['Received', 'From', 'Reference', 'Amount', ''], [
        ...held.map(row => [formatDate(row.received_on), row.customer_name, row.reference, cents(row.unallocated_cents, row.currency), h`<a href="/app/customers/${row.customer_id}">Open customer</a>`]),
        ...transfers.map(row => [formatDate(localDate(row.occurred_at, timezone)), row.sender || 'Not supplied', row.reference || 'No reference', cents(row.amount_cents, row.currency), h`<a href="/app/processor-events?customer=${row.customer_id}#${row.id}">Review transfer</a>`]),
      ])}</section><section class="card" aria-labelledby="ageing"><h2 id="ageing">Ageing on ${formatDate(age.asOf)}</h2>
      ${table(['Customer', 'Not yet due$', '1–30 days$', '31–60 days$', '61–90 days$', 'Over 90$', 'Owed$', ''], age.customers.map((c: any) => [h`<a href="/app/customers/${c.customer}">${c.name}</a>`, ...BUCKETS.map(b => toReport(`/app/reports/ar?customer=${c.customer}&bucket=${encodeURIComponent(b)}`, money(c[b], c.currency), [desk.currency, 'USD'].includes(c.currency))), toReport(`/app/reports/ar?customer=${c.customer}`, money(c.total, c.currency), [desk.currency, 'USD'].includes(c.currency)),
        operator && canRemind.has(c.customer) ? form('reminder.prepare', '/app/receivables', hidden('customer', c.customer), 'Draft reminder', { secondary: true }) : '']), { empty: 'Nothing is owed.' })}
      ${age.customers.length ? age.byCurrency.map(({ currency, totals }) => h`<p class="hint">Total owed ${toReport('/app/reports/ar', money(totals.total, currency))}, of which ${toReport('/app/reports/ar?bucket=overdue', money(totals.total - totals.current, currency))} is past due.</p>`) : ''}
      ${age.byCurrency.length > 1 ? h`<p class="hint">Each currency is totalled by itself. Nectar never adds them together.</p>` : ''}</section>
    <section class="card" aria-labelledby="reminders"><h2 id="reminders">Reminders</h2><p class="hint">A reminder drafted here is for you to send from your own mail; Nectar does not send it. ${handles ? h`Your agent, or a schedule under <a href="/app/cadences">Collections cadences</a>, can mail one from Nectar. Look below before you write to a customer.` : ''}</p>
      ${mailed.length ? table(['Mailed by Nectar, still owed', 'Invoice', 'Reminder', 'On', 'Status'], mailed.map(row => [h`<a href="/app/customers/${row.customer_id}">${row.name}</a>`, h`<a href="/app/invoices/${row.invoice_id}">${row.number}</a>`, stageLabel(row.stage), formatDate(localDate(row.claimed_at, timezone)), h`<a href="/app/cadences">${outcome[row.status] || row.status}</a>`])) : ''}
      ${others.length ? others.map((n: any) => h`<article class="notice"><h3>${n.customer_name} — ${cents(n.balance_cents, people.find((c: any) => c.id === n.customer_id)?.currency)} ${tag(n.status === 'draft' ? 'Draft' : n.status === 'approved' ? 'Approved' : 'Exported')}</h3>
        ${n.status === 'draft' ? h`<p><a class="go" href="/app/receivables?draft=${n.id}#decide">Review this draft</a></p>`
        : n.held ? h`<p>Reminder paused. ${heldLink(n.held)}</p>`
        : n.purchase_order_invoice ? h`<p>${can(actor, 'read') ? h`<a href="/app/proposals/${n.proposal_id}">Review purchase order request</a>` : 'Purchase order request'}</p>`
        : h`<p><strong>To:</strong> ${addresses(n.recipient)}<br><strong>Subject:</strong> ${n.subject}</p><pre class="message">${n.body}</pre><p><a class="download" href="/app/notices/${n.id}.txt">Download message</a> <span class="sub">Approved by ${who(actor, n.approved_by)}</span></p>`}</article>`) : h`<p class="empty">No other reminders. Draft one from the ageing table when an invoice is past due.</p>`}</section>
    <section class="card" aria-labelledby="tasks"><h2 id="tasks">Follow-up tasks</h2>
      ${table(['Task', 'Customer', 'Due', 'Status', ''], todo.map((t: any) => [t.bothSides ? h`${t.title}<span class="sub">${t.bothSides.finding}</span><span class="sub">${t.bothSides.next}</span>${t.bothSides.here.map((bill: any) => h` <a href="/app/invoices/${bill.invoice}">${bill.number ?? 'Draft'}</a>`)}${t.outcome ? h`<span class="sub">Closed before with: ${t.outcome}</span>` : ''}` : t.title, h`<a href="/app/customers/${t.customer_id}">${t.customer_name}</a>`, formatDate(t.due_date), tag(t.status === 'open' ? 'Open' : 'Done'), t.status === 'open' && operator && actor.kind === 'member' ? form('task.complete', '/app/receivables', h`${hidden('task', t.id)}${field('Outcome', 'outcome')}`, 'Mark done', { layout: 'row-form', secondary: true }) : t.outcome ?? '']), { empty: 'No follow-up tasks.' })}
      ${operator && people.length ? form('task.create', '/app/receivables', h`${select('Customer', 'customer', people.map((c: any) => ({ value: c.id, label: c.name })), people[0].id)}${field('Task', 'title')}${field('Due', 'due_date', { type: 'date' })}`, 'Add task', { layout: 'columns', secondary: true }) : ''}</section>
    ${usd ? await remittancesPanel(env, actor, url) : ''}<section class="card" aria-labelledby="payments"><h2 id="payments">Payments received</h2><p class="hint">Record money that arrived outside Nectar (bank transfer, check, card taken elsewhere) with its reference, then allocate it on the invoice.</p>
      ${table(['Customer', 'Received', 'Method', 'Reference', 'Amount$', 'Unallocated$'], pays.map((p: any) => [p.customer_name, formatDate(p.received_on), METHODS[p.method]?.[0] ?? p.method, p.reference, cents(p.amount_cents, p.currency), cents(p.unallocated_cents, p.currency)]), { empty: 'No payments recorded.' })}
      ${operator && people.length ? form('payment.record', '/app/receivables', h`${select('Customer', 'customer', people.map((c: any) => ({ value: c.id, label: c.name })), people[0].id)}${people.some((c: any) => c.currency !== desk.currency) ? paymentEntryFields('in the customer’s currency') : usd ? paymentEntryFields() : paymentEntryFields(desk.currency)}`, 'Record payment', { layout: 'columns' }) : ''}</section></div>`
  return page('Receivables', actor, h`<div class="desk${panel.html ? '' : ' alone'}">${main}${panel}${rest}</div>`, { current: '/app/receivables', url })
}
