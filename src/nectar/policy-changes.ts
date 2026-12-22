// Owner-prepared policy changes: saved exact values, separate confirmation,
// revision guards and an explicit, audited single-owner confirmation path.
import type { Bindings } from '../auth.server'
import { actorLabel, can, requireCapability, requireMember, requireOwner, type Actor } from './actor'
import { all, commit, guard, insist, newId, now, one, parseJson, stmt, type Audit, type Row } from './core'
import type { Input } from './input'
import { requireFreshFactor } from './mfa'

type Kind = 'credit' | 'certificate' | 'tax' | 'lifecycle' | 'feature' | 'usage' | 'portal_change' | 'invoice_delivery'
const TABLES: Record<Exclude<Kind, 'invoice_delivery'>, string> = { credit: 'nc_credit_policy', certificate: 'nc_certificate_policy', tax: 'nc_business', lifecycle: 'nc_lifecycle_policy', feature: 'nc_feature_policy_revision', usage: 'nc_usage_policy', portal_change: 'nc_portal_change_policy' }
const revisionSQL = (kind: Kind) => kind === 'invoice_delivery'
  ? "(SELECT revision FROM nc_billing_notice_settings WHERE kind='invoice_issued')"
  : `COALESCE((SELECT revision FROM ${TABLES[kind]} WHERE singleton=1),0)`
const OTHER_APPROVERS = "SELECT 1 FROM nc_members WHERE status='active' AND role IN ('owner','finance') AND id<>?"

export async function preparePolicyChange(env: Bindings, actor: Actor, kind: Kind, payload: Row, fences: D1PreparedStatement[] = [], expectedRevision?: number) {
  requireOwner(actor)
  const revision = expectedRevision ?? (await one(env, `SELECT ${revisionSQL(kind)} AS revision`))!.revision
  const id = newId()
  await commit(env, [...fences, guard(env, 'policy_changed', `${revisionSQL(kind)}=?`, revision),
    stmt(env, 'INSERT INTO nc_policy_changes (id,kind,payload_json,base_revision,prepared_by_id,prepared_by,prepared_at) VALUES (?,?,?,?,?,?,?)', id, kind, JSON.stringify(payload), revision, actor.id, actorLabel(actor), now())],
  { actor: actorLabel(actor), action: 'policy.prepare', subject: id, detail: { kind, payload, revision } })
  return { request: id, status: 'pending', kind, payload }
}

export async function policySettings(env: Bindings, actor: Actor) {
  requireCapability(actor, 'read')
  const credit = await one(env, 'SELECT two_person_above_cents,support_limit_cents,balance_application,revision FROM nc_credit_policy WHERE singleton=1')
  const usage = await one(env,'SELECT disposition,revision FROM nc_usage_policy WHERE singleton=1')
  const certificate = await one(env, 'SELECT enabled,revision FROM nc_certificate_policy WHERE singleton=1')
  return { usageDisposition:usage?.disposition??'next_invoice',usagePolicyRevision:usage?.revision??0,creditLimitCents: credit?.two_person_above_cents ?? null, supportLimitCents: credit?.support_limit_cents ?? 0, balanceApplication: credit?.balance_application ?? 'manual', creditRevision: credit?.revision ?? 0,
    certificateRemindersEnabled: !!certificate?.enabled, certificateRevision: certificate?.revision ?? 0 }
}

export async function policyChanges(env: Bindings, actor: Actor) {
  requireCapability(actor, 'read')
  const rows = await all(env, "SELECT * FROM nc_policy_changes WHERE kind<>'invoice_delivery' OR ? ORDER BY prepared_at DESC,id DESC LIMIT 200",
    actor.kind === 'member' && can(actor, 'approve') ? 1 : 0)
  const other = await one(env, OTHER_APPROVERS, actor.id)
  const revisions = (await one(env, `SELECT ${revisionSQL('credit')} AS credit,${revisionSQL('certificate')} AS certificate,${revisionSQL('tax')} AS tax,${revisionSQL('lifecycle')} AS lifecycle,${revisionSQL('feature')} AS feature,${revisionSQL('usage')} AS usage,${revisionSQL('portal_change')} AS portal_change,${revisionSQL('invoice_delivery')} AS invoice_delivery`))!
  const result: Row[] = []
  for (const row of rows) result.push({ ...row, payload: parseJson<Row>(row.payload_json, {}), payload_json: undefined,
    stale: row.status === 'pending' && row.base_revision !== revisions[row.kind],
    singleAllowed: actor.kind === 'member' && actor.role === 'owner' && row.prepared_by_id === actor.id && !other })
  return result
}

export async function decidePolicyChange(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'approve')
  const row = await one(env, 'SELECT * FROM nc_policy_changes WHERE id=?', input.text('request', { max: 100 }))
  insist(row, 'policy_request_not_found', 404)
  insist(row.status === 'pending', 'policy_already_decided', 409)
  const decision = input.text('decision', { max: 10 })
  insist(decision === 'approved' || decision === 'rejected', 'invalid_decision')
  const at = now(), by = actorLabel(actor)
  const pending = guard(env, 'policy_already_decided', "EXISTS(SELECT 1 FROM nc_policy_changes WHERE id=? AND status='pending')", row.id)
  if (decision === 'rejected') {
    await commit(env, [pending, stmt(env, "UPDATE nc_policy_changes SET status='rejected',decided_by_id=?,decided_by=?,decided_at=? WHERE id=?", actor.id, by, at, row.id)],
      { actor: by, action: 'policy.reject', subject: row.id, detail: { kind: row.kind } })
    return { request: row.id, status: 'rejected' }
  }
  const single = row.prepared_by_id === actor.id
  if (single) {
    requireOwner(actor)
    insist(!await one(env, OTHER_APPROVERS, actor.id), 'second_approver_required', 409)
    insist(input.flag('confirm_single'), 'single_confirmation_required', 409)
  }
  const mode = single ? 'single-approver' : 'two-person'
  const kind = row.kind as Kind, payload = parseJson<Row>(row.payload_json, {})
  // One person holding every role reads the declaration once: their confirmation can carry the owner's review.
  const reviewed = input.flag('tax_reviewed')
  insist(!reviewed || single && kind === 'tax', 'unexpected_input')
  const review: Audit[] = []
  const statements = [pending,
    guard(env, 'policy_changed', `${revisionSQL(kind)}=?`, row.base_revision),
    guard(env, 'policy_preparer_inactive', "EXISTS(SELECT 1 FROM nc_members WHERE id=? AND status='active' AND role='owner')", row.prepared_by_id),
    guard(env, 'forbidden', "EXISTS(SELECT 1 FROM nc_members WHERE id=? AND status='active' AND role IN ('owner','finance'))", actor.id),
    ...(single ? [guard(env, 'second_approver_required', `NOT EXISTS(${OTHER_APPROVERS})`, actor.id)] : []),
  ]
  if (kind === 'credit') {
    // GOV-007: approving a new support credit limit also asks for a fresh factor.
    const current = await one(env, 'SELECT support_limit_cents FROM nc_credit_policy WHERE singleton=1')
    const support = payload.supportLimitCents ?? current?.support_limit_cents ?? 0
    if (support !== (current?.support_limit_cents ?? 0)) await requireFreshFactor(env, actor)
    statements.push(stmt(env, 'INSERT INTO nc_credit_policy (singleton,two_person_above_cents,support_limit_cents,balance_application,revision,changed_by,changed_at) VALUES (1,?,?,?,1,?,?) ON CONFLICT(singleton) DO UPDATE SET two_person_above_cents=excluded.two_person_above_cents,support_limit_cents=excluded.support_limit_cents,balance_application=excluded.balance_application,revision=revision+1,changed_by=excluded.changed_by,changed_at=excluded.changed_at', payload.twoPersonAboveCents, support, payload.balanceApplication ?? (await one(env, 'SELECT balance_application FROM nc_credit_policy WHERE singleton=1'))?.balance_application ?? 'manual', row.prepared_by, at))
  }
  if (kind === 'certificate') statements.push(stmt(env, 'INSERT INTO nc_certificate_policy (singleton,enabled,revision,changed_by,changed_at) VALUES (1,?,1,?,?) ON CONFLICT(singleton) DO UPDATE SET enabled=excluded.enabled,revision=revision+1,changed_by=excluded.changed_by,changed_at=excluded.changed_at', payload.enabled ? 1 : 0, row.prepared_by, at))
  if (kind === 'lifecycle') statements.push(stmt(env, 'INSERT INTO nc_lifecycle_policy (singleton,credit_unused,reactivation_days,proration_policy,revision,changed_by,changed_at) VALUES (1,?,?,?,1,?,?) ON CONFLICT(singleton) DO UPDATE SET credit_unused=excluded.credit_unused,reactivation_days=excluded.reactivation_days,proration_policy=excluded.proration_policy,revision=revision+1,changed_by=excluded.changed_by,changed_at=excluded.changed_at', payload.creditUnused ? 1 : 0, payload.reactivationDays,payload.prorationPolicy??(await one(env,'SELECT proration_policy FROM nc_lifecycle_policy WHERE singleton=1'))?.proration_policy??null,row.prepared_by, at))
  if (kind === 'feature') {
    await requireFreshFactor(env, actor)
    statements.push(stmt(env, `INSERT INTO nc_feature_policies(product_id,feature,meter_id,quota,quota_policy,grace_days,updated_at,numeric_limit)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(product_id,feature) DO UPDATE SET meter_id=excluded.meter_id,quota=excluded.quota,
      quota_policy=excluded.quota_policy,grace_days=excluded.grace_days,numeric_limit=excluded.numeric_limit,revision=revision+1,updated_at=excluded.updated_at`,
      payload.product,payload.feature,payload.meter,payload.quota,payload.policy,payload.graceDays,at,payload.numericLimit ?? null),
      stmt(env, 'UPDATE nc_feature_policy_revision SET revision=revision+1 WHERE singleton=1'))
  }
  if (kind === 'portal_change') {
    statements.push(
      stmt(env, 'INSERT INTO nc_portal_change_policy(singleton,prices_json,minimum_seats,pause_allowed,revision) VALUES(1,?,?,?,1) ON CONFLICT(singleton) DO UPDATE SET prices_json=excluded.prices_json,minimum_seats=excluded.minimum_seats,pause_allowed=excluded.pause_allowed,revision=revision+1', JSON.stringify(payload.prices), payload.minimumSeats, payload.pauseAllowed ? 1 : 0),
      payload.upgradesAllowed === true
        ? stmt(env, 'INSERT INTO nc_portal_upgrade_authority(singleton,revision) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision', row.base_revision + 1)
        : stmt(env, 'DELETE FROM nc_portal_upgrade_authority WHERE singleton=1'),
    )
  }
  if (kind === 'invoice_delivery') statements.push(stmt(env,
    "UPDATE nc_billing_notice_settings SET sender=?,archive_email=?,revision=revision+1 WHERE kind='invoice_issued'", payload.sender, payload.archiveEmail))
  if (kind === 'usage') statements.push(stmt(env, 'UPDATE nc_usage_policy SET disposition=?,revision=revision+1 WHERE singleton=1', payload.disposition))
  if (kind === 'tax') {
    // A declaration prepared before tax_country named AU GST or a US state's flat rate.
    const country = payload.country ?? (payload.jurisdiction === 'AU' ? 'AU' : 'US')
    const label = payload.label ?? (payload.mode !== 'flat_rate' ? '' : country === 'AU' ? 'GST' : 'Sales tax')
    statements.push(stmt(env, 'UPDATE nc_business SET tax_country=?,tax_jurisdiction=?,tax_mode=?,tax_label=?,tax_rate=?,tax_registration=?,tax_reverse_charge=?,tax_note=?,tax_reviewed_by=?,tax_reviewed_at=?,revision=revision+1,updated_at=? WHERE singleton=1',
      country, payload.jurisdiction, payload.mode, label, payload.rate, payload.registration ?? '', payload.reverseCharge ? 1 : 0, payload.note, reviewed ? by : null, reviewed ? at : null, at))
    if (reviewed) review.push({ actor: by, action: 'tax.review', subject: 'business', detail: { country, jurisdiction: payload.jurisdiction, mode: payload.mode, label, rate: payload.rate, registration: payload.registration ?? '', reverseCharge: !!payload.reverseCharge, request: row.id } })
  }
  statements.push(stmt(env, "UPDATE nc_policy_changes SET status='applied',decided_by_id=?,decided_by=?,decided_at=?,approval_mode=? WHERE id=?", actor.id, by, at, mode, row.id))
  await commit(env, statements, [{ actor: by, action: 'policy.apply', subject: row.id, detail: { kind, payload, preparedBy: row.prepared_by, mode } }, ...review])
  return { request: row.id, status: 'applied', mode }
}
