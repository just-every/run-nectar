// The customer's own page part for the saved card: putting in a new one, allowing later charges to it, and paying a
// bill their bank refused. The words come from the consent that is saved with it.
import type { Bindings } from '../auth.server'
import type { CustomerBill } from './customer-recovery'
import { customerText } from './locale'
import { customerCards } from './portal-card'
import type { CustomerSession } from './portal-session'
import { h, hidden, raw } from './ui/html'

const pay = (bills: CustomerBill[]) => bills.map(bill => h`<p><label><input type="checkbox" name="pay" value="${bill.value}"> ${bill.text}</label></p>`)
const covers = (rows: { text: string }[] | undefined, lead: string) => rows ? h`<p>${lead}</p><ul>${rows.map(row => h`<li>${row.text}</li>`)}</ul>` : ''

export async function portalCardPage(env: Bindings, session: CustomerSession, link: (path: string) => string, setup?: string) {
  const L = customerText(session.language, session.currency), offers = await customerCards(env, session)
  // Back from Stripe only that card is shown. Once it is settled nothing is asked any more.
  const back = setup ? offers.filter(offer => offer.latest?.id === setup) : [], cards = back.length ? back : offers
  const settled = back.length > 0 && ['complete', 'failed'].includes(back[0].latest!.status)
  return { shown: cards.length > 0, body: h`${cards.map(({ binding, card, agree, bills, latest, pending, wording, hash }) => {
    const payable = bills.filter(bill => bill.state === 'payable'), now = payable.filter(bill => bill.now)
    return h`<section class="card" data-saved-card="${card?.last4 ?? ''}"><h2>${L.t('card.heading')}</h2>
    ${card ? h`<p>${L.t('card.current', { brand: card.brand, last4: card.last4 })}</p>` : ''}
    ${latest?.status === 'complete' ? h`<p role="status">${L.t(latest.agreed ? 'card.agreed' : latest.automatic ? 'card.done.automatic' : 'card.done')}</p>` : settled ? h`<p role="status">${L.t('card.expired')}</p>` : ''}
    ${bills.filter(bill => bill.state !== 'payable').map(bill => h`<p role="status" data-bill="${bill.state}">${L.t(`card.bill.${bill.state}`, { invoice: bill.invoice })}</p>`)}
    ${settled ? now.map(bill => h`<p>${L.t('card.bill.open', { invoice: bill.invoice })}</p>`) : card && now.length ? h`<form method="post" action="${link('/portal/payment-methods/pay')}">${hidden('binding', binding)}${hidden('card', card.id)}${pay(now)}<button>${L.t('card.pay.button')}</button></form>` : ''}
    ${pending ? h`<p role="status">${L.t('card.pending')}</p><form method="post" action="${link('/portal/payment-methods/replaced')}">${hidden('setup', pending)}${pay(payable)}<button>${L.t('card.use')}</button></form>` : ''}
    ${agree && !pending && !settled ? h`<h3>${L.t('card.agree.heading')}</h3><p>${L.t('card.agree.explain', { brand: agree.card.brand, last4: agree.card.last4 })}</p>${covers(agree.wording.covers, L.t('card.covers'))}
    <form method="post" action="${link('/portal/payment-methods/agree')}">${hidden('binding', binding)}${hidden('consent_hash', agree.hash)}
      <p><label><input type="checkbox" name="confirm" required> ${agree.wording.default}</label></p><button>${L.t('card.agree.button')}</button></form>` : ''}
    ${settled ? '' : h`<details${raw(pending || card || agree ? '' : ' open')}><summary>${L.t(pending ? 'card.again' : card ? 'card.replace' : 'card.save')}</summary><p>${L.t('card.explain')}</p>${covers(wording.covers, L.t('card.covers'))}
    <form method="post" action="${link('/portal/payment-methods/replace')}">${hidden('binding', binding)}${hidden('consent_hash', hash)}
      <p><label><input type="checkbox" name="confirm" required> ${wording.save}${wording.default ? ` ${wording.default}` : ''}</label></p>
      ${wording.charges ? h`<p><label><input type="checkbox" name="automatic_charges" required> ${wording.charges.map(words => words.text).join(' ')}</label></p>` : ''}
      <button>${L.t('checkout.continue')}</button></form></details>`}</section>` })}` }
}
