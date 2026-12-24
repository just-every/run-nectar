import { billingLinks } from './billing-links'
import { icon, type IconName } from './icons'
import { retrySettings } from './retry-settings'
import { BALANCE_SQL } from '../receivables'
// Home (the first-run checklist and today's work), More, business and tax
// settings, access and credentials, and the audit trail.
import { invoiceBrandingForm, invoiceFieldsForm, paymentDetailsForm } from './invoice-content'
import type { Bindings } from '../../auth.server'
import { agentKeys, customRoles, members, memberSignInStates } from '../access'
import { LATEST_VERSION, VERSIONS } from '../api-versions'
import { canRead, CUSTOM_CAPABILITIES, ROLE_LABELS, ROLE_NAMES, SCOPES, can, type Actor, type Capability } from '../actor'
import { business, taxReady, type Business } from '../business'
import { COUNTRY_OPTIONS, EU_VAT_COUNTRIES, US_STATES, countryName } from '../regions'
import { clockInstant } from '../clock'
import { BILLING_CURRENCIES } from '../currency'
import { formatDate, localDate } from '../dates'
import { billsNotIssued } from '../bills-due'
import { monthName } from './billing'
import { all, one, parseJson } from '../core'
import { money } from '../decimal'
import { pausedCharges } from '../charge-review'
import { billsWaitingOnMoney } from '../held-credit'
import { plannedHeld } from '../planned-bill-records'
import { ONE_PER_PLAN } from '../planned-bill-sql'
import { unsentBills } from '../unsent-bills'
import { canScheduleReceivablesExport } from '../receivables-export'
import { audit } from '../views'
import { MORE, check, checks, details, emptyState, field, form, h, marker, hidden, page, select, table, tag, when } from './html'
import { customerPortalSection } from './customer-portal'
import { policySection } from './policies'
import { personName } from './shell'
import { takenBackWork } from './money-taken-back'
import { notificationSection } from './notifications'
import { DEFAULT_ROLES, memberFactors, mfaPolicy } from '../mfa'
import { providerKey } from '../live-payment-links'
import { dueCardBills } from '../payments/listed'
import { companyDetails, PAYMENT_DETAILS_PATH } from '../way-to-pay'

// GOV-001: a work item or first-run step shows only to a member who can open it.
const opens = (actor: Actor, href: string) => href === '/app/customers' ? canRead(actor, 'customers') : href.startsWith('/app/planned-bills') ? canRead(actor, 'customers') && canRead(actor, 'invoices') : href === '/app/receivables' ? canRead(actor, 'customers') && canRead(actor, 'invoices') && canRead(actor, 'payments') : href.startsWith('/app/subscriptions/') ? canRead(actor, 'subscriptions') : href === '/app/catalog' ? canRead(actor, 'catalog') : can(actor, 'read')

const count = async (env: Bindings, sql: string, ...params: unknown[]) => (await one<{ n: number }>(env, sql, ...params))!.n

export async function homePage(env: Bindings, actor: Actor, url: URL) {
  const b = (await business(env))!
  const issued = await count(env, "SELECT COUNT(*) AS n FROM nc_invoices WHERE status = 'issued'") > 0
  // Shown only while it can still help the first bill. It never holds the checklist open: some customers pay in cash.
  const sayHow = !companyDetails(b) && providerKey(env) === 'missing' && !issued
  const priced = await count(env, 'SELECT COUNT(*) AS n FROM nc_prices') > 0, subscribed = await count(env, 'SELECT COUNT(*) AS n FROM nc_subscriptions') > 0
  // A company that has billed without a price or a subscription bills single jobs: those steps are not its own.
  const singleJobs = issued && !priced && !subscribed
  const steps = [
    { done: true, label: 'Enter the business billing details', href: '/app/settings' },
    { done: taxReady(b), label: b.tax_mode === 'undeclared' ? 'Declare the tax policy' : 'Have the owner review the declared tax policy', href: '/app/settings' },
    ...(singleJobs ? [] : [{ done: priced, label: 'Add a product and its price', href: '/app/catalog' }]),
    { done: await count(env, 'SELECT COUNT(*) AS n FROM nc_customers') > 0, label: 'Add a customer, or move in from Stripe', href: '/app/customers' },
    ...(singleJobs ? [] : [{ done: subscribed, label: 'Start a subscription', href: '/app/customers' }]),
    ...(sayHow ? [{ done: false, label: 'Say how customers pay you, unless they pay in cash or already know', href: PAYMENT_DETAILS_PATH }] : []),
    { done: issued, label: 'Prepare, approve and finalize a bill run', href: '/app/billing' },
  ]
  const remaining = can(actor, 'read') ? steps.filter(step => !step.done) : []
  const pending = await count(env, `SELECT COUNT(*) AS n FROM nc_proposals WHERE status = 'pending' AND ${ONE_PER_PLAN}`)
  const held = await plannedHeld(env), unmailed = await unsentBills(env), unsentPlanned = unmailed.filter(bill => bill.planned).length, unsent = unmailed.filter(bill => !bill.planned)
  const waiting = canRead(actor, 'payments') ? await billsWaitingOnMoney(env) : []
  const orbitPending = can(actor, 'approve') ? await count(env, `SELECT COUNT(*) AS n FROM nc_orbit_drafts d
    JOIN nc_customers c ON c.id=d.customer_id WHERE d.subscription_id IS NULL AND c.erased_at IS NULL`) : 0
  const policies = can(actor, 'approve') ? await count(env, "SELECT COUNT(*) AS n FROM nc_policy_changes WHERE status='pending'") : 0
  const asked = actor.role === 'owner' ? await count(env, "SELECT COUNT(*) AS n FROM agent_door_approvals WHERE state='pending' AND json_extract(saved,'$.expires_at')>?", new Date(clockInstant(env)).toISOString()) : 0
  // The evening preview also prepares months that turn out empty: those leave nothing to review.
  // A run that holds only shadow bills, of customers still billed elsewhere, has nothing to approve or finalize.
  const drafts = await count(env, "SELECT COUNT(*) AS n FROM nc_bill_runs r WHERE status = 'draft' AND EXISTS (SELECT 1 FROM nc_invoices WHERE bill_run_id = r.id AND status <> 'shadow')")
  const late = can(actor, 'approve') ? await billsNotIssued(env) : null
  const changes = await count(env, "SELECT COUNT(*) AS n FROM nc_changes WHERE status = 'draft'") + await count(env, "SELECT COUNT(*) AS n FROM nc_amendments WHERE status = 'proposed'")
  const cancellations = await all<{ subscription_id: string }>(env, "SELECT subscription_id FROM nc_interval_cancellations WHERE status = 'pending' ORDER BY prepared_at")
  const overdueGroups=await all<{n:number;total:number;currency:string}>(env,`SELECT COUNT(*) AS n,COALESCE(SUM(${BALANCE_SQL}),0) AS total,i.currency FROM nc_invoices i WHERE i.status='issued' AND i.due_date<? AND ${BALANCE_SQL}>0 GROUP BY i.currency ORDER BY i.currency`,localDate(clockInstant(env),b.timezone))
  const overdue={n:overdueGroups.reduce((sum,row)=>sum+row.n,0),amounts:overdueGroups.map(row=>money(row.total,row.currency)).join(' and ')}
  const chargeable = actor.role === 'owner' ? await dueCardBills(env, waiting.map(bill => bill.id)) : 0
  const paused = actor.role === 'owner' ? await pausedCharges(env) : []
  const tasksOpen = await count(env, "SELECT COUNT(*) AS n FROM nc_tasks WHERE status = 'open'")
  const work = ([
    asked && { icon: 'alert', label: `Your agent asks for ${asked} decision${asked === 1 ? '' : 's'}`, href: '/agents' },
    ...await takenBackWork(env, actor),
    policies && { icon: 'check', label: `${policies} policy change${policies === 1 ? '' : 's'} waiting for confirmation`, href: '/app/settings#policy-changes' },
    pending && { icon: 'proposals', label: `${pending} proposal${pending === 1 ? '' : 's'} waiting for a decision`, href: '/app/proposals' },
    held && { icon: 'alert', label: `${held} approved bill${held === 1 ? '' : 's'} did not go out on ${held === 1 ? 'its' : 'their'} day`, href: '/app/planned-bills' },
    unsentPlanned && { icon: 'alert', label: `${unsentPlanned} planned bill${unsentPlanned === 1 ? ' was' : 's were'} issued, but the email did not go through`, href: '/app/planned-bills?status=issued' },
    unsent.length && { icon: 'alert', label: unsent.length === 1 ? `Bill ${unsent[0].number} was issued, but its email may not have reached the customer` : `${unsent.length} bills were issued, but their email may not have reached the customer. Start with ${unsent[0].number}`, href: `/app/invoices/${unsent[0].id}#invoice-email` },
    waiting.length && { icon: 'alert', label: waiting.length === 1 ? `Money is waiting that may pay bill ${waiting[0].number}. The customer is not asked for it until you decide` : `Money is waiting that may pay ${waiting.length} bills. Their customers are not asked for them until you decide. Start with ${waiting[0].number}`, href: `/app/invoices/${waiting[0].id}#held-credit` },
    paused.length && { icon: 'card', label: paused.length === 1 ? `The automatic charge of bill ${paused[0].number} waits for you` : `The automatic charges of ${paused.length} bills wait for you`, href: paused.length === 1 ? `/app/invoices/${paused[0].id}#automatic-charge` : '/app/card-charges#paused' },
    orbitPending && { icon: 'customers', label: `${orbitPending} Orbit subscription draft${orbitPending === 1 ? '' : 's'} awaiting approval`, href: '/app/orbit-drafts' },
    drafts && { icon: 'billing', label: `${drafts} draft bill run${drafts === 1 ? '' : 's'} to review`, href: '/app/billing' },
    late?.subscriptions ? { icon: 'alert', label: `${late.subscriptions} subscription${late.subscriptions === 1 ? '' : 's'} had a bill due on or before ${formatDate(late.dueThrough)} that has not been issued or drafted. Prepare ${monthName(late.months[0].month)}`, href: `/app/billing?period=${late.months[0].month}#prepare` } : 0,
    changes && { icon: 'clock', label: `${changes} contract exception${changes === 1 ? '' : 's'} or scheduled change${changes === 1 ? '' : 's'} awaiting approval`, href: '/app/customers' },
    cancellations.length && { icon: 'alert', label: `${cancellations.length} cancellation${cancellations.length === 1 ? ' waits' : 's wait'} for approval. Billing goes on until then`, href: `/app/subscriptions/${cancellations[0].subscription_id}` },
    chargeable && { icon: 'card', label: `${chargeable} due invoice${chargeable === 1 ? '' : 's'} to charge to saved cards`, href: '/app/card-charges' },
    overdue.n && { icon: 'receivables', label: `${overdue.n} overdue invoice${overdue.n === 1 ? '' : 's'}, ${overdue.amounts} outstanding`, href: '/app/receivables' },
    tasksOpen && { icon: 'check', label: `${tasksOpen} open follow-up task${tasksOpen === 1 ? '' : 's'}`, href: '/app/receivables' },
  ] satisfies (0 | { icon: IconName; label: string; href: string })[]).filter(item => item !== 0).filter(item => opens(actor, item.href))
  const checklist = remaining.length ? h`<section class="card checklist" aria-labelledby="first-run"><h2 id="first-run">Finish your first billing cycle</h2><ol>${steps.map(step => h`<li class="${step.done ? 'done' : ''}">${marker(step.done ? 'done' : 'open')}${step.done ? h`<span>${step.label}</span><span class="sr"> (done)</span>` : h`<a href="${step.href}">${step.label}</a>`}</li>`)}</ol><p class="hint">Billing single jobs or signed offers, not subscriptions? You need only the billing details, the tax policy and how customers pay you. An agent then prepares each bill, and it waits for you under <a href="/app/proposals">Proposals</a>.</p></section>` : ''
  const today = h`<section class="card" aria-labelledby="today"><h2 id="today">Your work</h2>${work.length ? h`<ul class="work">${work.map(item => h`<li><a href="${item.href}"><span class="work-icon">${icon(item.icon)}</span><span>${item.label}</span>${marker('plain')}</a></li>`)}</ul>` : emptyState('Nothing is waiting for you. New proposals, draft bill runs and overdue invoices appear here.')}</section>`
  return page('Home', actor, checklist ? h`<div class="split home">${checklist}${today}</div>` : today, { current: '/app', heading: h`<h1>${b.legal_name}</h1>`, url })
}

export async function morePage(env: Bindings, actor: Actor, url: URL) {
  return page('More', actor, h`<h1>More</h1><ul class="more">
    ${MORE.filter(item => item.show(actor)).map(item => h`<li><a href="${item.href}">${item.label}</a><p>${item.about}</p></li>`)}
    ${canScheduleReceivablesExport(actor) ? h`<li><a href="/app/receivables-export">Scheduled receivables export</a><p>Publish monthly snapshots to the installation’s S3-compatible bucket.</p></li>` : ''}
  </ul>${await notificationSection(env,actor)}`, { current: '/app/more', url })
}

const ZONES = ['UTC', ...Intl.supportedValuesOf('timeZone')]
const TAX_PROFILES = [{ value: 'no_tax', label: 'No tax applies' }, { value: 'flat_rate', label: 'US sales tax (one rate you declare)' }, { value: 'gst', label: 'GST (one rate you declare)' }, { value: 'vat', label: 'VAT (one rate you declare)' }]
const taxProfile = (b: Business) => b.tax_mode !== 'flat_rate' ? b.tax_mode : b.tax_label === 'VAT' ? 'vat' : b.tax_label === 'GST' || b.tax_jurisdiction === 'AU' ? 'gst' : 'flat_rate'
const taxPlace = (b: Business) => b.tax_country === 'US' || (!b.tax_country && b.tax_jurisdiction !== 'AU') ? `United States · ${b.tax_jurisdiction}` : countryName(b.tax_country || b.tax_jurisdiction)

export async function settingsPage(env: Bindings, actor: Actor, url: URL) {
  const b = await business(env)
  const owner = actor.role === 'owner'
  const zones = b && !ZONES.includes(b.timezone) ? [...ZONES, b.timezone] : ZONES
  const identity = owner
    ? form('business.configure', '/app/settings', h`${b ? hidden('revision', b.revision) : ''}
      ${field('Legal name', 'legal_name', { value: b?.legal_name ?? '' })}
      ${field('Billing address', 'address', { value: b?.address ?? '', required: false })}
      ${select('Billing address country', 'address_country', COUNTRY_OPTIONS, b?.address_country, { blank: 'Use the full billing address', required: !!b?.address_country })}
      ${field('Billing address state or region', 'address_region', { value: b?.address_region ?? '', required: false, hint: 'The state code in Australia or the United States (QLD, CA). Elsewhere optional, in your own words (County Cork).' })}
      ${select('Workspace currency', 'currency', BILLING_CURRENCIES.map(value => ({ value, label: value })), b?.currency, { blank: 'Choose a currency', hint: 'The default for new customers and prices. Existing records keep their currency.' })}
      ${field('Billing email (shown on invoices)', 'billing_email', { type: 'email', value: b?.billing_email ?? '', required: false })}
      ${select('Billing timezone', 'timezone', zones.map(zone => ({ value: zone, label: zone })), b?.timezone, { blank: 'Choose a timezone', hint: 'Billing periods start and end at midnight in this timezone. It cannot change once an invoice is issued.' })}
      ${field('Invoice number prefix', 'invoice_prefix', { value: b?.invoice_prefix ?? 'INV', hint: 'Letters, digits and dashes. Manage continuation and digit width in the number register.' })}
      ${field('Payment terms (days)', 'payment_terms_days', { type: 'number', value: b?.payment_terms_days ?? 30 })}
      ${hidden('customer_category_edit', 'yes')}${field('Customer category label', 'customer_category_label', { value: b?.customer_category_label ?? '', required: false, hint: 'Leave blank to hide the category. A label adds an optional field when creating a customer and a column in the customer list.' })}
      ${paymentDetailsForm(b?.invoice_branding_json)}
      ${hidden('invoice_fields_edit','yes')}${invoiceFieldsForm(parseJson(b?.invoice_fields_json, {}))}
      ${invoiceBrandingForm(b?.invoice_branding_json)}`, b ? 'Save business details' : 'Save and continue', { layout: 'columns', multipart: true })
    : h`<p>Only the owner changes the business details.</p>`
  const tax = b ? h`<section class="card" aria-labelledby="tax"><div class="card-head"><h2 id="tax">Tax policy</h2>${b.tax_mode !== 'undeclared' ? tag(taxReady(b) ? 'Reviewed' : 'Not reviewed') : ''}</div>
    <p class="declared">Declared: ${b.tax_mode === 'undeclared' ? tag('Not declared') : h`<strong>${b.tax_mode === 'no_tax' ? 'No tax applies' : `${TAX_PROFILES.find(option => option.value === taxProfile(b))!.label.replace(/ \(.*/, '')} ${b.tax_rate}%`} · ${taxPlace(b)}</strong>`}</p>
    ${b.tax_registration ? h`<p>Registration number on invoices: ${b.tax_registration}</p>` : ''}
    ${b.tax_reverse_charge ? h`<p>EU reverse charge: invoices to a business customer in another EU member state with a VAT number carry no VAT and say the customer accounts for it.</p>` : ''}
    ${b.tax_note ? h`<p class="hint">${b.tax_note}</p>` : ''}
    <p class="hint">Nectar adds the one rate you declare to taxable, tax-exclusive lines, and the owner reviews the policy before issuing invoices or after a change. An owner who is the only approver prepares it here, then reviews and confirms it in one step under Policy changes. Nectar does not determine which tax applies, validate VAT numbers or file returns: have your accountant confirm the declaration.</p>
    ${owner ? h`${form('tax.declare', '/app/settings', h`${select('Tax country', 'tax_country', COUNTRY_OPTIONS, b.tax_country, { blank: 'Choose a country' })}
      ${select('US state (United States only)', 'tax_jurisdiction', US_STATES.map(value => ({ value, label: value })), b.tax_country === 'US' ? b.tax_jurisdiction : '', { blank: 'Not in the United States', required: false })}
      ${select('Tax profile', 'tax_mode', TAX_PROFILES, b.tax_mode === 'undeclared' ? '' : taxProfile(b), { blank: 'Choose a profile' })}
      ${field('Rate (%) for a taxable profile', 'tax_rate', { value: b.tax_mode === 'flat_rate' ? b.tax_rate : '', required: false })}
      ${field('Your VAT or GST registration number', 'tax_registration', { value: b.tax_registration, required: false, hint: 'Shown on every invoice. Required for EU reverse charge.' })}
      ${check(`Reverse-charge VAT to business customers in another EU member state (${EU_VAT_COUNTRIES.length} member states) who give a VAT number`, 'tax_reverse_charge', { checked: !!b.tax_reverse_charge })}
      ${field('Basis for this declaration', 'tax_note', { value: b.tax_note, hint: 'For example: who advised it and when.' })}`, 'Prepare tax policy', { layout: 'columns' })}
      ${b.tax_mode !== 'undeclared' && !taxReady(b) ? form('tax.review', '/app/settings', hidden('revision', b.revision), 'I have reviewed this tax policy') : ''}` : ''}
    ${b.tax_reviewed_at ? details({ 'Reviewed by': personName(actor, b.tax_reviewed_by), 'Reviewed at': when(b.tax_reviewed_at, b.timezone) }) : ''}</section>` : ''
  const identityCard = h`<section class="card" aria-labelledby="identity"><h2 id="identity">Billing identity</h2><p><a href="/app/numbering">Invoice series and number register</a></p>${identity}</section>`
  return page('Business and tax', actor, h`<h1>Business and tax</h1>${actor.kind==='member'&&can(actor,'credentials')?h`<p><a href="/app/settings/test-mode">Test mode</a></p>`:''}<p><a href="/app/settings/portal-changes">Portal change requests</a></p>${owner?h`<p><a href="/app/settings/dunning">Dunning sequences</a></p>`:''}${['owner','finance'].includes(actor.role??'')?h`<p><a href="/app/payment-links">Payment links</a></p>`:''}<p><a href="/app/more#notifications">Manage your email notifications</a></p>${tax ? h`<div class="split settings">${identityCard}${tax}</div>` : identityCard}${await policySection(env, actor)}${b ? await customerPortalSection(env, actor) : ''}${await retrySettings(env,actor)}`, { current: '/app/settings', url, showNav: !!b })
}

const CAPABILITY_LABELS: Partial<Record<Capability, string>> = {
  'read.customers': 'Read customers', 'read.catalog': 'Read catalog', 'read.subscriptions': 'Read subscriptions', 'read.invoices': 'Read invoices', 'read.payments': 'Read payments',
  'read.reports': 'Read reports', export: 'Export (downloads of what the role can read)', notes: 'Add notes', receivables: 'Record and allocate payments, reminders and follow-up tasks',
  draft: 'Prepare plan changes, amendments and order setups for approval', 'credits.limited': 'Credits up to the support limit', propose: 'Propose credits from billing answers for approval',
}
const capabilityChoices = () => CUSTOM_CAPABILITIES.map(value => ({ value, label: CAPABILITY_LABELS[value] ?? value }))

export async function accessPage(env: Bindings, actor: Actor, url: URL, issued?: { id: string; name: string; key: string }) {
  // A developer manages credentials here; people, roles and sign-in rules stay with the owner (GOV-001).
  const owner = actor.role === 'owner'
  const keys = await agentKeys(env, actor)
  const zone = (await business(env))!.timezone
  const scopes = [{ value: 'off', label: 'Not required' }, { value: 'roles', label: 'Required for the chosen roles' }, { value: 'all', label: 'Required for everyone (installation-wide)' }]
  const ownerSections = async () => {
    const people = await members(env, actor), roles = await customRoles(env, actor)
    const signInStates = await memberSignInStates(env, actor)
    const policy = await mfaPolicy(env), factors = await memberFactors(env)
    const grantable = (['finance', 'accountant', 'collections', 'sales', 'support', 'developer'] as const).map(role => ({ value: role, label: ROLE_LABELS[role] }))
    return h`<section class="card" aria-labelledby="people"><h2 id="people">People</h2>
    ${table(['Name', 'Email', 'Role', 'Status', 'Second factor', ''], people.map(m => {
      const canEnd = m.role !== 'owner' && m.status === 'active'
      const signIn = signInStates.get(m.id)
      const restore = signIn === 'missing' || signIn === 'pending'
      const status = signIn === 'enterprise' ? 'Enterprise sign-in needed' : signIn === 'missing' ? 'Sign-in needed' : signIn === 'pending' ? 'Invitation pending' : canEnd || m.role === 'owner' ? 'Active' : 'Ended'
      return [m.name, m.email, m.custom_role ?? ROLE_NAMES[m.role], tag(status),
        factors.get(m.id) ? h`${factors.get(m.id)} enrolled ${form('mfa.reset', '/app/access', hidden('member', m.id), 'Reset factor', { secondary: true })}` : 'None',
        canEnd ? h`${restore ? form('access.give', '/app/access', h`${hidden('email', m.email)}${hidden('name', m.name)}${hidden('role', m.role)}${m.custom_role_id ? hidden('custom_role', m.custom_role_id) : ''}`, signIn === 'pending' ? 'Resend invitation' : 'Restore sign-in', { secondary: true }) : ''}
        ${form('access.end', '/app/access', hidden('member', m.id), 'End access', { secondary: true })}` : '']
    }))}
    <p><a href="/app/sso">Enterprise sign-in and provisioning</a></p><h3>Give someone access</h3><p class="hint">Choose Accountant for someone who needs to read and download billing records. After the invitation, ask them to sign in with their own email.</p>${form('access.give', '/app/access', h`${field('Name', 'name')}${field('Email', 'email', { type: 'email' })}${select('Role', 'role', [...grantable, ...(roles.length ? [{ value: 'custom', label: 'Custom role (choose it below)' }] : [])], '', { blank: 'Choose a role' })}${roles.length ? select('Custom role', 'custom_role', roles.map(r => ({ value: r.id, label: r.name })), '', { required: false, blank: '—' }) : ''}`, 'Invite', { layout: 'columns' })}</section>
    ${await billingLinks(env, actor)}
    <section class="card" aria-labelledby="roles"><h2 id="roles">Custom roles</h2><p class="hint">A custom role holds only the capabilities ticked here. A change applies to every member in the role from their next request, without signing them out. Custom roles never change settings, access, credentials or approvals.</p>
    ${roles.map(r => h`<article><h3>${r.name}</h3>${form('role.update', '/app/access#roles', h`${hidden('role', r.id)}${hidden('revision', r.revision)}${checks('Capabilities', 'capabilities', capabilityChoices(), r.capabilities)}`, `Save ${r.name}`, { secondary: true })}</article>`)}
    <h3>Define a custom role</h3>${form('role.define', '/app/access#roles', h`${field('Role name', 'name', { hint: 'For example: "Billing analyst".' })}${checks('Capabilities', 'capabilities', capabilityChoices(), [])}`, 'Define role', { layout: 'columns' })}</section>
    <section class="card" aria-labelledby="mfa"><h2 id="mfa">Multi-factor sign-in</h2><p class="hint">A required member enrolls an authenticator app or a passkey and presents it in every session before any page, form, API call or download opens; credits above the support limit, access and credential changes and the move-in cutover ask again after 15 minutes. Resetting a member’s factor signs them out everywhere.</p>
    ${form('mfa.policy', '/app/access', h`${select('Requirement', 'scope', scopes, policy.scope)}${checks('Roles that must use it', 'roles', (['owner', 'finance', 'accountant', 'collections', 'sales', 'support', 'developer', 'custom'] as const).map(role => ({ value: role, label: ROLE_NAMES[role] })), policy.scope === 'roles' ? policy.roles : DEFAULT_ROLES)}`, 'Save requirement', { layout: 'columns' })}</section>`
  }
  return page('Access', actor, h`<h1>Access</h1>
    ${issued ? h`<section class="card key" aria-labelledby="new-key"><h2 id="new-key">Credential for ${issued.name}</h2><p>Credential ID <code>${issued.id}</code></p><p>Copy it now; Nectar keeps only its fingerprint and cannot show it again.</p><p><code class="secret">${issued.key}</code></p><p class="hint">Send it as <code>Authorization: Bearer …</code> to <code>/api/nectar/</code>.</p></section>` : ''}
    ${owner ? await ownerSections() : ''}
    <section class="card" aria-labelledby="agents"><h2 id="agents">Agent credentials</h2><p class="hint">A credential lets your own agent read and prepare proposals, lets a metering pipeline submit usage, or lets an Orbit workflow submit subscription drafts. Financial approval stays with a signed-in member.</p>
    ${table(['Name', 'Scopes', 'Issued by', 'API version', 'Last used', 'Status', ''], keys.map(k => [
      k.scopes === 'orbit_status' ? h`${k.name}<span class="sub">Credential ID ${k.id}</span>` : k.name, k.scopes,
      k.issuer_ended && !k.revoked_at ? h`${k.created_by}<span class="sub">Their access has ended. Revoke this if they may still hold it.</span>` : k.created_by,
      (k.revoked_at || k.requires_reissue) ? k.api_version : form('credential.version', '/app/access', h`${hidden('key', k.id)}${versionSelect(k.api_version)}`, 'Pin version', { secondary: true }),
      when(k.last_used_at, zone),
      k.revoked_at ? tag('Revoked') : k.requires_reissue ? tag(k.renewable_preparer ? 'Expired' : 'Needs reissue')
        : k.until_revoked ? tag('Until revoked')
        : k.expires_at ? h`${tag('Active')}<span class="sub">Expires ${when(k.expires_at, zone)}</span>` : tag('Active'),
      k.revoked_at ? '' : h`${form('credential.revoke', '/app/access', hidden('key', k.id), 'Revoke', { secondary: true })}
        ${owner && k.renewable_preparer ? h`<details><summary>Renew for same preparer</summary>
          <form method="post" action="/app/access/orbit-renew">
            ${hidden('key', k.id)}${hidden('api_version', k.api_version)}
            <p>Preparer ID ${k.renewable_preparer}. Renewal disables the old credential immediately and keeps access to this preparer’s draft IDs. For a different preparer, issue a new credential below.</p>
            ${orbitDuration()}${check('I verified this is the same preparer', 'confirm', { value: k.renewable_preparer })}
            <button type="submit">Replace credential</button>
          </form></details>` : ''}`,
    ]), { empty: 'No credentials issued.' })}
    <h3>Issue a credential</h3><form method="post" action="/app/access/credential" class="columns">${field('Name', 'name', { hint: 'For example: "Finance agent" or "Metering pipeline".' })}${checks('Scopes', 'scopes', Object.keys(SCOPES).filter(scope => owner || !['orbit','orbit_status','checkout'].includes(scope)).map(scope => ({ value: scope, label: scopeLabels[scope as keyof typeof SCOPES] })), ['prepare'])}${owner ? orbitDuration() : ''}${versionSelect(LATEST_VERSION, 'Responses use this dated shape unless a request sends a Nectar-Version header.')}<button type="submit">Issue credential</button></form></section>`, { current: '/app/access', url })
}

const orbitDuration = () => select('Orbit intake and status duration (orbit_status only)', 'orbit_duration', [
  { value: 'timed', label: '30 days from issuance' },
  { value: 'until_revoked', label: 'Until revoked' },
], 'timed')

const scopeLabels = {
  prepare: 'prepare — read records and propose work for approval',
  usage: 'usage — submit usage events',
  checkout: 'checkout — record consented attribution and read completed one-time orders (choose this scope on its own)',
  orbit: 'orbit — receive Orbit subscription drafts (choose this scope on its own)',
  orbit_status: 'orbit_status — submit Orbit drafts and check the status of those drafts (choose this scope on its own)',
}

const versionSelect = (selected: string, hint = '') => select('API version', 'api_version', VERSIONS.map(version => ({ value: version, label: version === LATEST_VERSION ? `${version} (latest)` : version })), selected, { hint })

// An audit entry's detail reads as fact rows: one per field, named in words ("legalName" reads "Legal name").
const words = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase().replace(/^./, first => first.toUpperCase())
const auditFacts = (subject: string, detail: unknown) => ({
  Record: subject,
  ...(detail && typeof detail === 'object' && !Array.isArray(detail) ? Object.fromEntries(Object.entries(detail).map(([key, value]) => [words(key), value ?? '—'])) : { Detail: detail }),
})

export async function auditPage(env: Bindings, actor: Actor, url: URL) {
  const rows = await audit(env, actor)
  const zone = (await business(env))!.timezone
  return page('Audit trail', actor, h`<h1>Audit trail</h1><p class="hint">Every change, approval and issue, newest first. The trail cannot be edited.</p>
    ${table(['When', 'Who', 'What', 'Details'], rows.map(r => [when(r.at, zone), personName(actor, r.actor), r.action.replace('.', ' '), details(auditFacts(r.subject, parseJson(r.detail, r.detail)))]))}`, { current: '/app/audit', url })
}

export const canExport = (actor: Actor) => can(actor, 'export')
export { check }
