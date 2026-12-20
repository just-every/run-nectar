import type { Bindings } from '../auth.server'
import { operatorMail } from '../mail.server.mjs'
import { NectarError, commit, guard, one, stmt, type Audit } from './core'
import { esc } from './ui/html'
import { cadenceBasis } from './cadence-basis'
import { cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'
import { clockInstant } from './clock'

export async function sendCadenceDelivery(env: Bindings, id: string, instant=clockInstant(env)) {
  const seq=await cadenceSourceSequence(env)
  const row=await one(env,'SELECT * FROM nc_cadence_deliveries WHERE id=?',id)
  if(!row||row.status!=='pending')return
  const basis=await cadenceBasis(env,row.invoice_id,row.stage,instant)
  if(basis.reason||basis.basisKey!==row.basis_key)return
  return claimCadenceMail(env, basis, {
    delivery: id, approvedBy: row.approved_by, statements: [cadenceSourceGuard(env, seq)], events: [],
  })
}

type Claim = {
  delivery: string; approvedBy: string; statements: D1PreparedStatement[]; events: Audit[]
  delegation?: { operation: string; agent: string; sponsor: string; approvers: string[] }
}

/** Claim once, then make one provider call. An interrupted claim or uncertain
 * result never retries automatically, even after the provider's dedupe expires. */
export async function claimCadenceMail(env: Bindings, basis: Awaited<ReturnType<typeof cadenceBasis>>, claim: Claim) {
  if (basis.reason) return
  const { delivery: id, approvedBy, delegation } = claim
  const { invoice: { id: invoice }, stage, basisKey, recipient, subject, body } = basis
  const approval = basis.policy.require_human ? 'human' : 'policy'
  const actor = delegation ? `agent:${delegation.agent}` : 'system:cadences'
  const detail = { invoice, stage, deliveryId: `cadence-${id}`, delegation }
  try {
    await commit(env, [...claim.statements,
      guard(env, 'cadence_already_claimed', `EXISTS(SELECT 1 FROM nc_cadence_deliveries
        WHERE id=? AND invoice_id=? AND stage=? AND status='pending' AND claimed_at IS NULL
        AND basis_key=? AND recipient=? AND subject=? AND body=? AND collectible_cents=?
        AND policy_revision=? AND approval_mode=? AND approved_at IS NOT NULL AND approved_by=?)`,
        id, invoice, stage, basisKey, recipient, subject, body, basis.invoice.collectibleCents,
        basis.policy.revision, approval, approvedBy),
      stmt(env,"UPDATE nc_cadence_deliveries SET status='sending',claimed_at=?,mail_provider=? WHERE id=?",
        clockInstant(env),env.RER_DEMO==='1'?'development':env.MAIL_PROVIDER??null,id)],
      [...claim.events, { actor, action: 'cadence.mail.claim', subject: id, detail: { ...detail, basis: basisKey, approval, approvedBy } }])
  } catch (error) {
    if (error instanceof NectarError && ['cadence_source_changed','cadence_already_claimed','precondition_failed'].includes(error.code)) return
    throw error
  }
  let status='failed',provider:string|null=null
  try {
    const mail=operatorMail(env)
    if(mail&&env.MAIL_FROM) {
      status='uncertain'
      const result=await mail.send({deliveryId:detail.deliveryId,from:env.MAIL_FROM,to:[recipient],subject,
        text:body,html:`<pre style="white-space:pre-wrap;font:16px/1.5 sans-serif">${esc(body)}</pre>`,headers:{'Auto-Submitted':'auto-generated'}})
      status=result.status==='development'?'suppressed':result.status
      provider=result.providerMessageId??null
    }
  }catch { /* A send may have reached the provider. Preserve the uncertainty. */ }
  await commit(env,[guard(env,'cadence_outcome_changed',"EXISTS(SELECT 1 FROM nc_cadence_deliveries WHERE id=? AND status='sending')",id),
    stmt(env,'UPDATE nc_cadence_deliveries SET status=?,provider_ref=?,finished_at=? WHERE id=?',status,provider,clockInstant(env),id)],
    { actor, action: 'cadence.mail.outcome', subject: id, detail: { ...detail, status, provider } })
  return {delivery:id,status,provider}
}
