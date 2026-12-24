// An automatic charge that waits for the owner, why it waits, and the one press that lets it go for the amount named.
import type { Actor } from '../actor'
import type { AutomaticCharge } from '../charge-review'
import type { Row } from '../core'
import { cents, check, form, h, hidden, type Html } from './html'

const LIMITS: Record<AutomaticCharge['authority'], string> = {
  one_day: 'The customer authorized it for the day of issue only. If you do not release it that day, collect the bill yourself.',
  signup: 'The customer authorized it at signup. Fourteen days after issue Nectar leaves the bill to you.',
  retry: 'It is one more try of a refused payment, within the limits the customer accepted.',
  trial: 'It was approved for the day the trial ends only.',
  topup: 'It pays for an automatic credit purchase the customer authorized.',
}
/** Why a person looks before any charge of this bill. */
export const chargeWarnings = ({ compared, keptApart }: { compared: boolean; keptApart: boolean }) => h`${compared ? h`<p>Stripe Billing took money for these days too. <a href="/app/receivables#tasks">Compare both sides</a> first. Closing that task collects nothing.</p>` : ''}
  ${keptApart ? h`<p>Money of this customer was <a href="#recv">kept apart from this bill</a>. Check that it was not meant for it.</p>` : ''}`

export function automaticChargeSection(i: Row, actor: Actor): Html | string {
  const charge = i.automaticCharge as AutomaticCharge | null, money = (amount: number) => cents(amount, i.currency)
  if (!charge?.evidence) return ''
  if (charge.released) return h`<section class="card" id="automatic-charge"><h2>Automatic charge released</h2><p>Nectar may take ${money(charge.amountCents)} for this bill, once. ${LIMITS[charge.authority]} If the amount changes or something new turns up, it waits for you again.</p></section>`
  return h`<section class="card" id="automatic-charge"><h2>Automatic charge paused</h2>
    <p><strong>Nothing is taken for this bill by itself.</strong> The charge was authorized before this was known:</p>
    ${chargeWarnings(charge)}<p>${LIMITS[charge.authority]}</p>
    ${i.heldMoney?.undecided ? h`<p><a href="#held-credit">Decide about the money held</a> first.</p>`
      : actor.role === 'owner' ? form('automatic.charge.release', `/app/invoices/${i.id}`, h`${hidden('invoice', i.id)}${hidden('evidence', charge.evidence)}${hidden('amount_cents', charge.amountCents)}${check(`I checked both histories. ${money(charge.amountCents)} is still owed and may be taken.`, 'confirm')}`, `Release this charge: ${money(charge.amountCents)}`, { primary: true })
        : h`<p>The owner can release it.</p>`}</section>`
}

/** What an automatic charge does with the rest when a part of the money held is used on the bill. */
export function restOfCharge(charge: AutomaticCharge | null, left: number, money: (amount: number) => string) {
  if (!charge || left < 50) return ''
  if (charge.authority !== 'signup') return ` The automatic charge covers exactly ${money(charge.amountCents)}, so it no longer runs. Collect the rest yourself.`
  return charge.evidence ? ' Nectar takes it only once the owner releases that amount.' : ` The card authorized at signup is then charged ${money(left)}.`
}
