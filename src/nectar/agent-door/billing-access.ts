import type { Bindings } from '../../auth.server'
import { ToolRefusal, type PeopleAdapter, type Person, type ToolContext } from '../../modules/agent-door/index.ts'
import { memberCapabilities, type Capability, type RecordFamily, type Role } from '../actor'
import { installation, roster, runningBusiness, signedSettings, staff } from './billing-links'
import { one } from '../core'
import { mfaCovers, mfaPolicy } from '../mfa'

// The grant names one projection. Its value never supplies native capabilities.
const families = {
  'read.customer_card': ['customers', 'payments'],
  'read.card_attention': ['customers', 'payments'],
  'read.money_taken_back': ['customers', 'invoices', 'payments'],
  'read.money_received': ['payments'],
  'read.invoice_preview': ['subscriptions', 'invoices'],
  'read.reminder_due': ['customers', 'invoices', 'payments'],
  'read.reminder_plan': ['customers', 'invoices', 'payments'],
  'read.reminder_delivery': ['customers', 'invoices'],
  'read.invoice_delivery': ['customers', 'invoices'],
  'read.planned_bills': ['customers', 'invoices'],
  'read.reminder_recovery': ['customers', 'invoices', 'payments', 'reports'],
  'read.refund_status': ['invoices', 'payments'],
  'read.collection_detail': ['reports', 'payments', 'invoices'],
  'read.revenue_month': ['reports'],
  'read.job_cost': ['customers', 'subscriptions', 'invoices', 'payments', 'reports'],
  'read.trial_outcomes': ['customers', 'subscriptions', 'invoices', 'payments', 'reports'],
  'read.retention_month': ['reports'],
  'read.switch_preview': ['customers', 'subscriptions', 'invoices', 'payments'],
  'read.reports': ['reports', 'payments', 'invoices'],
  'read.open_bills': ['customers', 'invoices', 'payments'],
  'read.bank_matches': ['customers', 'invoices', 'payments'],
  'read.move_check': ['customers', 'subscriptions', 'invoices', 'payments'],
  'record.payments': ['customers', 'invoices', 'payments'],
  'prepare.bills': ['customers', 'invoices'],
  'send.bills': ['customers', 'invoices'],
  'send.reminders': ['customers', 'invoices', 'payments'],
  'read.bills': ['invoices', 'payments'],
  'prepare.card_payments': ['customers', 'invoices', 'payments'],
} satisfies Record<string, RecordFamily[]>
export type BillingScope = keyof typeof families

// Consent to either source (or even both) never opts the reader into the join.
export const recoveryScopes = ['read.reminder_recovery', 'read.reminder_delivery', 'read.collection_detail'] as const

// Keep the operator ID for native attribution. The extra assignment ID travels
// with the admitted person into the door's saved approval.
export type Sponsor = Person & { billingLink?: string }

export async function billingSponsor(env: Bindings, native: PeopleAdapter, key: { sub: string } | { id: string }) {
  const subject = 'sub' in key ? key.sub : undefined
  const link = await one<{ id: string; operator_id: string }>(env, 'sub' in key
    ? 'SELECT id,operator_id FROM nc_billing_links WHERE person_id=?'
    : 'SELECT id,operator_id FROM nc_billing_links WHERE operator_id=?', 'sub' in key ? key.sub : key.id)
  if (!link) {
    const owner = 'sub' in key ? await native.sponsor(key) : await native.person(key.id)
    return owner?.role === 'owner' && await sponsorCapabilities(env, owner, subject) ? owner : null
  }
  const operator = await native.person(link.operator_id)
  if (!operator || operator.role === 'owner') return null
  const sponsor: Sponsor = { ...operator, billingLink: link.id }
  return await sponsorCapabilities(env, sponsor, subject) ? sponsor : null
}

export async function sponsorCapabilities(env: Bindings, person: Sponsor, subject?: string, nativeSession = false) {
  if (!person.active) return null
  if (person.role === 'owner') {
    const owner = await one(env, `SELECT 1 FROM oa_operators o
      WHERE o.id=? AND o.status='active' AND o.role='owner' AND o.email=?
      AND NOT EXISTS(SELECT 1 FROM nc_scim_users WHERE operator_id=o.id)
      AND (? OR EXISTS(SELECT 1 FROM bs_settings s WHERE ${signedSettings}
        AND json_extract(s.document,'$.email')=lower(o.email)
        AND ${subject === undefined ? runningBusiness : 's.owner_id=?'}))`,
      person.id, person.email, Number(nativeSession), ...installation(env), ...(subject === undefined ? [] : [subject]))
    return owner ? memberCapabilities('owner', null) : null
  }

  // Signed policy may reference a sponsor before policy installation or after
  // Stop. Admission, scope narrowing and execution require a running match.
  if (!person.billingLink) return null
  const member = await one<{ role: Role; custom: string | null }>(env, `SELECT n.role,n.custom
    FROM nc_billing_links l JOIN (${roster}) p ON p.person=l.person_id
      AND p.business=l.business AND p.invite=l.invite
    JOIN (${staff}) n ON n.operator=l.operator_id AND n.version=l.operator_version
      AND n.member=l.member_id AND n.email=p.email
    WHERE l.id=? AND n.operator=? AND n.email=? AND ${subject !== undefined ? 'p.person=?' :
      'p.running'}`,
    ...installation(env), person.billingLink, person.id, person.email, ...(subject === undefined ? [] : [subject]))
  if (!member) return null
  const capabilities = memberCapabilities(member.role, member.custom)
  // A signed grant provides neither a provider session nor a native MFA check.
  if (mfaCovers(await mfaPolicy(env), { role: member.role, capabilities })) return null
  return capabilities
}

export function permitsBillingRead(held: Set<Capability>, scope: string, scopes: readonly string[]) {
  if (!Object.hasOwn(families, scope)) return false
  if (scope === recoveryScopes[0] && !recoveryScopes.every(required => scopes.includes(required))) return false
  // Recording is native receivables work. A read role never gains it.
  if (scope === 'record.payments' && !held.has('receivables')) return false
  // Preparing a bill is native record keeping, as it is for a signed-in person. Approving it stays a person's act.
  if (scope === 'prepare.bills' && !held.has('records')) return false
  // Mailing a customer takes the person who may do it in Nectar: approval for a bill, receivables for a reminder.
  if (scope === 'send.bills' && !held.has('approve') || scope === 'send.reminders' && !held.has('receivables')) return false
  // Bringing word of card money is receivables work too, though it records nothing before a person's yes.
  if (scope === 'prepare.card_payments' && !held.has('receivables')) return false
  if (held.has('read')) return true
  // The Move in page and what stands beside it show the whole book, so they need full read here as they do on the page.
  if (scope === 'read.move_check' || scope === 'read.switch_preview') return false
  // Both cadenceReport and tasks require full read or receivables.
  if (['read.reminder_delivery', 'read.reminder_due', 'read.reminder_recovery'].includes(scope) && !held.has('receivables')) return false
  return families[scope as BillingScope].every(family => held.has(`read.${family}`))
}

export async function requireBillingRead(env: Bindings, ctx: ToolContext, scope: BillingScope) {
  const held = await sponsorCapabilities(env, ctx.person)
  if (!ctx.scopes.includes(scope) || !held || !permitsBillingRead(held, scope, ctx.scopes)) throw new ToolRefusal('forbidden', 'The sponsor lacks the current permissions for this billing read.')
  if (ctx.approvers.length) {
    if (scope === 'read.trial_outcomes' && ctx.approvers.some(approver => approver.id === ctx.person.id) && !held.has('approve')) {
      throw new ToolRefusal('sponsor_unavailable', 'The sponsor no longer has approval authority.')
    }
    // Approval execution re-resolves by native ID. A new assignment to that
    // operator must never inherit an earlier hold or its replay permission.
    const person: Sponsor = ctx.person
    const original = await one(env, `SELECT 1 FROM agent_door_audit a
      JOIN agent_door_approvals h ON h.id=json_extract(a.row,'$.approval.id')
      WHERE a.id=? AND json_extract(h.saved,'$.principal.person.id')=?
        AND json_extract(h.saved,'$.principal.person.billingLink') IS ?
        AND json_extract(h.saved,'$.principal.consent') IS ?`,
      ctx.operationId, person.id, person.billingLink ?? null, ctx.consent ?? null)
    if (!original) throw new ToolRefusal('sponsor_unavailable', 'This approval belongs to a different billing assignment or consent.', { next: 'Request a fresh decision under the current assignment.' })
  }
  return new Set(families[scope].map(family => `read.${family}` as const))
}
