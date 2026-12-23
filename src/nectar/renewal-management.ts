import type { Bindings } from '../auth.server'
import { clockInstant } from './clock'
import { commit, guard, newId, now, one, stmt, parseJson, type Row } from './core'
import { today } from './dates'
import { currentSave, declineSaveStatements } from './retention-offers'
import { customerText } from './locale'
import { h, type Html } from './ui/html'

/** A trial taken through a signup link is free to leave: a customer who cancels
 * inside it is served until the trial ends and is never billed. */
export async function trialExit(env: Bindings, term: Row): Promise<string|null> {
  const row=await one(env,`SELECT s.trial_end,b.timezone FROM nc_subscriptions s JOIN nc_business b ON b.singleton=1
    WHERE s.id=? AND s.trial_end IS NOT NULL AND EXISTS(SELECT 1 FROM nc_payment_link_attributions a WHERE a.subscription_id=s.id)`,term.subscription_id)
  return row&&row.trial_end>today(row.timezone,clockInstant(env))?row.trial_end:null
}
export const cancelledText = (L: ReturnType<typeof customerText>, end: { date: string; trial: boolean }) =>
  L.t(end.trial?'renewal.cancelled.trial':'renewal.cancelled.body',{date:L.day(end.date)})

// Both customer doors use the same single confirmation and optional save.
export async function renewalManagement(env: Bindings, term: Row, action: string, L: ReturnType<typeof customerText>, hidden: Html = h``, selected?: Row | null) {
  const offer=selected === undefined ? (await currentSave(env,term))?.offer : selected,save=offer?parseJson<Row>(offer.terms_json,{}):null
  const exit=await trialExit(env,term)
  const saveText=save?(save.kind==='discount'?L.t(save.billing?'renewal.save.discount_periods':'renewal.save.discount',{percent:L.percent(save.percent),months:save.months}):save.kind==='pause'?L.t('renewal.save.pause',{to:L.day(save.to)}):L.t('renewal.save.downgrade',{target:save.targetLabel})):''
  return h`<h1>${L.t('renewal.manage.heading')}</h1><section class="card"><h2>${L.t('renewal.manage.section')}</h2><p>${L.t('renewal.manage.ends',{date:L.day(term.end_date)})} ${term.auto_renew?L.t('renewal.manage.renews'):L.t('renewal.manage.ending')}</p>${exit?h`<p><strong>${L.t('renewal.manage.trial',{date:L.day(exit)})}</strong></p>`:''}<p>${L.t('renewal.manage.uplift',{percent:L.percent(term.uplift_percent)})}</p><form method="post" action="${action}">${hidden}${save?h`<input type="hidden" name="offer" value="${offer!.id}"><p>${L.t('renewal.save.optional',{offer:saveText})} ${save.kind==='downgrade'?L.t('renewal.save.from',{from:L.day(save.from)}):L.t('renewal.save.window',{from:L.day(save.from),to:L.day(save.to)})} ${L.t('renewal.save.usage')}</p>`:''}<label>${L.t('renewal.reason')}<input name="reason" maxlength="500"></label><button type="submit" name="confirm" value="cancel">${L.t('renewal.cancel')}</button>${save?h`<button class="secondary" type="submit" name="confirm" value="save">${L.t('renewal.accept_save')}</button>`:''}</form><p>${L.t('renewal.manage.no_steps')}</p></section>`
}

export async function cancelRenewal(env: Bindings, term: Row, reason: string, guards: D1PreparedStatement[] = [], actor = 'customer:renewal-link') {
  const exit=await trialExit(env,term),date=exit??term.end_date
  await commit(env, [...guards, ...await declineSaveStatements(env,term,reason),
    ...(exit?[guard(env,'stale','EXISTS(SELECT 1 FROM nc_subscriptions WHERE id=? AND trial_end=? AND end_date=?)',term.subscription_id,exit,term.end_date),
      stmt(env,'UPDATE nc_subscriptions SET end_date=?,revision=?,updated_at=? WHERE id=?',exit,newId(),now(),term.subscription_id)]:[]),
    guard(env,'stale',"EXISTS(SELECT 1 FROM nc_renewal_terms WHERE id=? AND token_hash IS ? AND revision=? AND status='active' AND cancelled_at IS NULL)",term.id,term.token_hash,term.revision),
    stmt(env,'UPDATE nc_renewal_terms SET auto_renew=0,cancelled_at=?,end_date=?,token_hash=NULL,revision=? WHERE id=?',now(),date,newId(),term.id)],
    {actor,action:'subscription.renewal.cancel',subject:term.subscription_id,detail:{term:term.id,end:date,...(exit?{trial:true,termEnd:term.end_date}:{}),reason}})
  return {date,trial:!!exit}
}
