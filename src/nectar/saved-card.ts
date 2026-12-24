// What an agent may promise about a customer's card, read from Stripe now. The
// state reports the customer's own choice. It grants no debit: a person still
// confirms each charge, unless the customer authorized automatic charges at
// signup, and the bank can still decline it.
import type { Bindings } from '../auth.server'
import { requireRead, type Actor } from './actor'
import { BALANCE_SQL } from './balance-sql'
import { assertMethodUsable } from './card-lifecycle'
import { clockInstant } from './clock'
import { all, insist, NectarError, one, type Row } from './core'
import { providerKey } from './live-payment-links'
import { customerText } from './locale'
import { NativeStripeError, savedCard, stripeForAccount, type DefaultCard } from './payments/stripe'
import { customerStandingStates } from './standing-collection'

export const SAVED_CARD_STATES = ['chosen', 'chosen_older_words', 'saved_not_chosen', 'none', 'unusable', 'unknown'] as const
export type SavedCardState = typeof SAVED_CARD_STATES[number]
export interface SavedCard { state: SavedCardState; brand: string | null; last4: string | null; next: string }

/** The page on which an existing customer pays an invoice that was issued to them. */
export const INVOICE_PAGE_HOW = 'POST /api/nectar/proposal.create {"kind":"amendment","title":"Pay page","payload":{"payment_link":true,"invoice":"INVOICE_ID"}}. After the owner approves, proposals/ID gives the address to send. The customer pays there by card, on the invoice they already have.'
const NEW_BILL_HOW = 'first POST /api/nectar/proposal.create {"kind":"amendment","title":"Extra work","payload":{"one_off_invoice":true,"reference":"YOUR-LASTING-REFERENCE","customer":"ID or external_id","lines":[...],"due_date":"YYYY-MM-DD"}}. When a person has approved it, proposals/ID names the invoice.'
/** For advice given without knowing the customer's bills: a second bill for the same thing asks for the money twice. */
export const BILL_EXISTING_HOW = `If an issued bill already asks an existing customer for this money, do not bill it again: prepare that bill’s pay page. To bill an existing customer a one-time amount that no bill asks for yet, ${NEW_BILL_HOW} Then prepare its pay page: ${INVOICE_PAGE_HOW}`
const OPEN_BILL_HOW = `This customer has a bill that is issued and unpaid. Get that bill paid first, and do not bill the same thing again: that asks for the money twice. customers/ID lists its ID, and so does nectar.bills.propose when you send the same bill again. The customer can pay it the way the bill or the company says, and a person records the money. With a Stripe key, a US dollar bill can also be paid by card on its own page: ${INVOICE_PAGE_HOW} Only for something no bill asks for yet, ${NEW_BILL_HOW}`

/** The same page without signing in, for one customer. */
const CARD_LINK_HOW = 'To send them a link to that page, POST /api/nectar/proposal.create {"kind":"amendment","title":"New card","payload":{"card_link":true,"customer":"ID or external_id"}}; after the owner approves, proposals/ID gives the address.'
const STATE: Record<Exclude<SavedCardState, 'chosen_older_words'>, string> = {
  chosen: 'The customer allowed this card for later invoices. A person still prepares and confirms each charge with collection.prepare, and the bank can decline it, so promise to ask for the charge, not the money.',
  saved_not_chosen: 'A card is saved, but the customer did not allow later charges, so Nectar refuses to charge it. Do not promise a charge. The customer can allow them now for a card saved at signup: sign in at /portal with the billing email, then Payment methods. ' + CARD_LINK_HOW,
  none: 'No card is saved. Do not promise a charge.',
  unusable: 'The customer allowed this card, but it has expired or the bank refused it for good. Do not promise a charge. The customer can put another card in its place: sign in at /portal with the billing email, then Payment methods. If they had authorized automatic charges, those go on with the new card, and it also pays an invoice the old one did not. An invoice a person charged is paid only if the customer ticks it there. ' + CARD_LINK_HOW,
  unknown: 'Nectar could not read this customer’s card in Stripe just now, so do not promise a charge. Read it again later.',
}
const AUTOMATIC_HOW = 'The customer authorized automatic charges when signing up. Nectar charges each issued invoice of that subscription to this card by itself, so do not ask for a charge of it. It waits while a person has yet to decide about money held for the customer. When money was kept apart from an invoice, or Stripe Billing took money for the same days, it waits until the owner releases that invoice. The bank can decline, so do not promise the money. For any other invoice a person still prepares and confirms the charge with collection.prepare.'
const PAUSED_HOW = 'The customer authorized automatic charges when signing up, but Nectar charges nothing by itself now: the approval of the payment link no longer stands, or live payment links are off. The subscription’s page says which, and the owner can restore it.'
/** A planned bill already asks for its amount, although nothing is owed on it yet. */
const PLANNED_BILL_HOW = 'This customer has approved bills planned for later days, which Nectar issues by itself: never bill those amounts again. GET /api/nectar/planned-bills?customer=ID lists them. '
/** Without a card to charge, the money comes from the bill the customer already has, or else from a new one. */
const otherWay = (open: boolean, planned: boolean) => `${planned ? PLANNED_BILL_HOW : ''}${open ? OPEN_BILL_HOW : BILL_EXISTING_HOW}`
const answer = (state: keyof typeof STATE, other: string, card: { brand: string; last4: string } | null = null): SavedCard =>
  ({ state, brand: card?.brand ?? null, last4: card?.last4 ?? null, next: state === 'chosen' || state === 'unknown' ? STATE[state] : `${STATE[state]} ${other}` })
/** Stripe holds the same default either way, so a charge would go through. Only the agent can hold back. */
const olderChoice = (words: string, other: string, card: { brand: string; last4: string }): SavedCard => ({ state: 'chosen_older_words', brand: card.brand, last4: card.last4,
  next: `The customer chose this card while the box read: “${words}” Nectar would still make a charge that a person confirms. Promise no charge and ask for none until the owner has decided whether that choice covers it. To be paid now, send a pay page. ${other}` })

/** The oldest bill that still asks for money. Its page is where a person connects and charges a saved card. */
const openBill = async (env: Bindings, customer: string) => (await one<{ id: string }>(env, `SELECT i.id FROM nc_invoices i WHERE i.customer_id=? AND i.status='issued' AND ${BALANCE_SQL}>0
  AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=i.id) ORDER BY i.due_date,i.id LIMIT 1`, customer))?.id ?? null
const collectAt = (env: Bindings, bill: string | null) => bill ? `${env.AUTH_ORIGIN}/app/invoices/${bill}#collection` : 'the page of the customer’s next issued bill'
/** Nectar has no Stripe customer for this account, so it cannot say whether a card is saved there. */
const notConnected = (env: Bindings, bill: string | null) => `Nectar is not connected to this customer in Stripe, so it knows no saved card. Do not promise a charge. If the company already has the customer in Stripe with a card they agreed may be charged, nobody should charge it in Stripe itself: Nectar would still ask for the money. The owner opens ${collectAt(env, bill)}, enters the Stripe account and the customer’s cus_ ID once under Collect this invoice, then reviews and confirms the charge there. Give the owner that ID and link. Read this again afterwards. Otherwise:`
const plannedBill = async (env: Bindings, customer: string) => !!await one(env, "SELECT 1 FROM nc_planned_bills WHERE customer_id=? AND status IN ('planned','held') LIMIT 1", customer)

/** The words beside the box when this card was last chosen through Nectar, if they are not today’s.
 * A default set in Stripe itself has no record here. */
async function olderWords(env: Bindings, account: string, customer: string, method: string): Promise<string | null> {
  const row = await one(env, `SELECT words,language,label FROM (
    SELECT json_extract(a.consent_json,'$.default') AS words,a.language,'paymentLink.default' AS label,json_extract(a.consent_json,'$.acceptedAt') AS at
      FROM nc_payment_link_attributions t JOIN nc_payment_link_attempts a ON a.id=t.id
      WHERE t.account_ref=?1 AND t.customer_ref=?2 AND json_extract(t.method_json,'$.methodRef')=?3 AND a.default_choice=1
    UNION ALL SELECT json_extract(h.consent_json,'$.default'),json_extract(h.consent_json,'$.language'),'checkout.default',h.accepted_at
      FROM nc_hosted_setup_history h WHERE h.account_ref=?1 AND h.customer_ref=?2 AND json_extract(h.method_json,'$.methodRef')=?3 AND h.default_choice=1 AND h.status IN ('updating','complete')
    UNION ALL SELECT json_extract(l.detail,'$.wording.text'),json_extract(l.detail,'$.wording.language'),'methods.confirm.default',h.accepted_at
      FROM nc_portal_method_action_history h JOIN nc_audit l ON l.action='portal.method.claim' AND l.subject=h.id
      WHERE h.account_ref=?1 AND h.customer_ref=?2 AND h.method_ref=?3 AND h.operation='default' AND h.status IN ('uncertain','complete')
  ) WHERE words IS NOT NULL ORDER BY at DESC LIMIT 1`, account, customer, method)
  return row && row.words !== customerText(row.language).t(row.label) ? row.words : null
}

/** What Nectar makes of the default card Stripe holds: the same rules for one customer and for a whole book. */
export async function chosenCardState(env: Bindings, account: string, { customerRef, paymentMethodRef, card }: DefaultCard): Promise<{ state: 'chosen' | 'unusable'; words?: undefined } | { state: 'chosen_older_words'; words: string }> {
  const today = new Date(clockInstant(env)), expired = card.expYear * 12 + card.expMonth < today.getUTCFullYear() * 12 + today.getUTCMonth() + 1
  if (expired) return { state: 'unusable' }
  try { await assertMethodUsable(env, account, customerRef, paymentMethodRef) } catch (error) {
    if (error instanceof NectarError && error.code === 'payment_method_unusable') return { state: 'unusable' }
    throw error
  }
  const words = await olderWords(env, account, customerRef, paymentMethodRef)
  return words ? { state: 'chosen_older_words', words } : { state: 'chosen' }
}

/** A parent account pays its divisions' invoices, so the parent's card is the one that counts. */
const payerBindings = `SELECT b.* FROM nc_stripe_customer_bindings b JOIN nc_customers c ON c.id=b.customer_id
  WHERE b.customer_id=COALESCE((SELECT parent_id FROM nc_customer_hierarchies WHERE customer_id=?1),?1) AND c.erased_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (b.id,c.id)) ORDER BY b.created_at,b.id`

export async function savedCardState(env: Bindings, customer: string): Promise<SavedCard> {
  const [bindings, open, planned] = await Promise.all([all(env, payerBindings, customer), openBill(env, customer), plannedBill(env, customer)])
  const other = otherWay(!!open, planned)
  if (!bindings.length) return providerKey(env) === 'missing' ? answer('none', other) : { state: 'none', brand: null, last4: null, next: `${notConnected(env, open)} ${other}` }
  // More than one Stripe account: which one collects depends on the invoice, so no single answer is true.
  if (bindings.length > 1) return answer('unknown', other)
  const binding: Row = bindings[0]!
  try {
    const { stripe } = await stripeForAccount(env, binding.account_ref)
    const chosen = await savedCard(stripe, binding.stripe_customer_ref), { state, words } = await chosenCardState(env, binding.account_ref, chosen)
    const standing = state === 'unusable' ? [] : (await customerStandingStates(env, binding.customer_id)).filter(row => row.status !== 'stopped' && row.card.methodRef === chosen.paymentMethodRef)
    if (standing.length) return { ...answer('chosen', other, chosen.card), next: standing.some(row => row.status === 'active') ? AUTOMATIC_HOW : `${PAUSED_HOW} ${STATE.chosen}` }
    if (state === 'chosen_older_words') return olderChoice(words, other, chosen.card)
    const said = answer(state, other, chosen.card)
    return state === 'chosen' && open ? { ...said, next: `${said.next} The owner does both at ${collectAt(env, open)}. For several bills at once: ${env.AUTH_ORIGIN}/app/card-charges.` } : said
  } catch (error) {
    if (error instanceof NectarError && error.code === 'stripe_saved_card_required') return answer((error.detail as { card: 'saved_not_chosen' | 'none' }).card, other)
    // Stripe did not answer, or answered for another account or key.
    if (error instanceof NativeStripeError || error instanceof NectarError) return answer('unknown', other)
    throw error
  }
}

export async function customerSavedCard(env: Bindings, actor: Actor, customer: string) {
  requireRead(actor, 'customers'); requireRead(actor, 'payments')
  insist(await one(env, `SELECT 1 FROM nc_customers WHERE id=? AND erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=nc_customers.id)`, customer), 'customer_not_found', 404)
  return { customer, ...await savedCardState(env, customer) }
}
