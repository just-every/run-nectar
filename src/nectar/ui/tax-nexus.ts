import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { US_STATES } from '../business'
import { formatDate } from '../dates'
import { plainMoney } from '../decimal'
import { taxNexusReport } from '../tax-nexus'
import { cents, check, field, form, h, hidden, page, select, table, tag } from './html'

const path = '/app/reports/tax-nexus'
type Rule = Awaited<ReturnType<typeof taxNexusReport>>['rules'][number]
const statuses = { registered: 'Registered', registration_due: 'Registration due', approaching: 'Approaching threshold', below_threshold: 'Below threshold' }
const delivery = { pending: 'Queued', sending: 'Delivery unconfirmed', accepted: 'Accepted by mail provider', suppressed: 'Suppressed', failed: 'Failed', rejected: 'Rejected', uncertain: 'Delivery unconfirmed' }
const progress = (value: string | number, threshold: string | number | null) => threshold === null ? value : `${value} of ${threshold}`

type Entity = Awaited<ReturnType<typeof taxNexusReport>>['entities'][number]

function ruleForm(entities: Entity[], rule?: Rule) {
  return form('tax.nexus.configure', rule ? `${path}#${rule.id}` : path, h`
    ${rule ? h`${hidden('entity', rule.billing_entity_id)}${hidden('state', rule.state)}${hidden('starts_on', rule.starts_on)}${hidden('ends_on', rule.ends_on)}${hidden('revision', rule.revision)}` : h`
      ${entities.length ? select('Billing entity', 'entity', entities.map(entity => ({ value: entity.id, label: entity.legal_name })), '', { required: false, blank: 'Default billing business' }) : ''}
      ${select('Destination state', 'state', US_STATES.map(value => ({ value, label: value })), '', { blank: 'Select a state' })}
      ${field('First day', 'starts_on', { type: 'date' })}${field('Last day', 'ends_on', { type: 'date' })}`}
    ${field('Sales threshold (USD)', 'sales_threshold', { type: 'number', step: '0.01', required: false, value: rule?.sales_threshold_cents ? plainMoney(rule.sales_threshold_cents) : '' })}
    ${field('Transaction threshold', 'transaction_threshold', { type: 'number', step: '1', required: false, value: rule?.transaction_threshold ?? '' })}
    ${check('Registered in this state for this period', 'registered', { checked: rule?.registered })}`, rule ? 'Save changes' : 'Add measurement period',
  { layout: 'columns', secondary: !!rule })
}

export async function taxNexusPage(env: Bindings, actor: Actor, url: URL) {
  const { rules, alerts, entities } = await taxNexusReport(env, actor)
  const owner = actor.kind === 'member' && actor.role === 'owner'
  const entityNames = new Map(entities.map(entity => [entity.id, entity.legal_name]))
  return page('Economic nexus', actor, h`
    <p class="crumbs"><a href="/app/reports/tax">Invoice tax</a> · <a href="/app/reports/tax-sources">Declared tax sources</a></p>
    <h1>Economic nexus</h1>
    <p class="lede">Monitor confirmed US destinations using issued Nectar invoices and owner-entered thresholds and registrations.</p>
    <p>Sales use USD invoice subtotals before tax. Each issued invoice with a confirmed destination counts as one transaction, including non-USD invoices. Dates are inclusive. Each rule covers one billing entity. Credits, refunds and voids leave the original issuance totals intact.</p>
    ${rules.length ? rules.map(rule => {
      const warnings = alerts.filter(alert => alert.rule_id === rule.id)
      return h`<section class="card" id="${rule.id}">
        <h2>${rule.state} · ${formatDate(rule.starts_on)} through ${formatDate(rule.ends_on)}</h2>
        <p>${rule.billing_entity_id ? entityNames.get(rule.billing_entity_id) : 'Default billing business'}</p>
        <dl class="figures">
          <div><dt>Status</dt><dd>${tag(statuses[rule.status])}</dd></div>
          <div><dt>USD sales before tax</dt><dd>${progress(cents(rule.sales_cents), rule.sales_threshold_cents === null ? null : cents(rule.sales_threshold_cents))}</dd></div>
          <div><dt>Transactions</dt><dd>${progress(rule.transactions, rule.transaction_threshold)}</dd></div>
        </dl>
        ${rule.non_usd_transactions ? h`<p>${rule.non_usd_transactions} of these transactions used another currency and contribute only to the transaction count.</p>` : ''}
        ${warnings.length ? h`<h3>Warnings</h3>${table(['Threshold', 'USD sales before tax$', 'Transactions$', 'Owner email'], warnings.map(alert => [
          `${alert.milestone}%`, progress(cents(alert.sales_cents), alert.sales_threshold_cents === null ? null : cents(alert.sales_threshold_cents)),
          progress(alert.transactions, alert.transaction_threshold), delivery[alert.delivery_status],
        ]))}` : ''}
        ${owner ? h`<details><summary>Edit thresholds and registration</summary>${ruleForm(entities, rule)}</details>` : ''}
      </section>`
    }) : h`<section class="card"><p>No measurement periods configured.</p></section>`}
    ${owner ? h`<section class="card"><h2>Add a measurement period</h2><p>Set either threshold or both. Nectar warns at 80% and 100% when either threshold reaches that level.</p>${ruleForm(entities)}</section>` : ''}`,
  { current: path, url })
}
