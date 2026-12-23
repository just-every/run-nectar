// How each moved-in customer can pay the first bill from here. Cards stay in
// Stripe, so this asks what the product itself asks when it collects: a card it
// would charge, a page it would open, payment details it would print. It only
// informs. It holds nothing back and is no part of the cutover plan, because a
// way to pay can be added or lost on any day until that bill is paid.
import type { Bindings } from '../../auth.server'
import type { Business } from '../business'
import { all, NectarError, readsTogether, type Row } from '../core'
import { MANUAL_ONLY_CURRENCIES } from '../currency'
import { INVOICE_MAILBOX, invoiceDeliverySettings, invoiceDeliveryTransportAvailable } from '../invoice-delivery'
import { LIVE_LINKS_PATH, liveLinks, providerKey } from '../live-payment-links'
import { NativeStripeError, savedCards, stripeForAccount } from '../payments/stripe'
import { chosenCardState, type SavedCardState } from '../saved-card'
import { ADD_DETAILS_HOW, companyDetails, payPageBill } from '../way-to-pay'
import { chargebeeStripeCustomers } from './chargebee-cards'
import { customerSourceSql, importedBySource } from './sources'

export const PAY_WAYS = ['saved_card', 'pay_page', 'bank_transfer'] as const
export type PayWay = typeof PAY_WAYS[number]
type CardState = Exclude<SavedCardState, 'saved_not_chosen'> | 'not_named' | 'not_linked' | 'test_card' | 'not_connected'

const CARD_WHY: Record<Exclude<CardState, 'chosen'>, string> = {
  not_connected: 'no Stripe account is connected here',
  unknown: 'Stripe did not say whether their card can be charged',
  none: 'the connected Stripe account holds no default card for them',
  not_named: 'Chargebee names no Stripe card for them',
  unusable: 'their card in Stripe has expired or was refused for good',
  chosen_older_words: 'they allowed their card under earlier words that did not authorize a charge',
  test_card: 'their card is a test card and takes no real money',
  not_linked: 'their card in Stripe is not linked to them here',
}

function grouped<T>(rows: T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>()
  for (const row of rows) groups.set(key(row), [...groups.get(key(row)) ?? [], row])
  return groups
}

/** Invoices without a billing entity collect on the installation's own Stripe account, others on their entity's. */
async function cardStates(env: Bindings, people: Row[]) {
  const states = new Map<string, { state: CardState; account?: string; stripeCustomer?: string }>()
  const every = (rows: Row[], state: CardState) => rows.forEach(row => states.set(row.id, { state }))
  if (!people.length) return states
  if (providerKey(env) === 'missing') { every(people, 'not_connected'); return states }
  // Stripe did not answer, or answered for another account or key.
  const orUnknown = async (rows: Row[], read: () => Promise<void>) => {
    try { await read() } catch (error) {
      if (!(error instanceof NativeStripeError || error instanceof NectarError)) throw error
      every(rows, 'unknown')
    }
  }
  await orUnknown(people, async () => {
    const own = await stripeForAccount(env, null), together = readsTogether(env)
    const bindings = await all(env, `SELECT customer_id, account_ref, stripe_customer_ref FROM nc_stripe_customer_bindings b
      WHERE customer_id IN (SELECT value FROM json_each(?)) AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id = b.id)`, JSON.stringify(people.map(row => row.payer)))
    const linked = new Map(bindings.map(row => [`${row.customer_id} ${row.account_ref}`, row.stripe_customer_ref as string]))
    const chargebee = people.some(row => row.source === 'chargebee') ? await chargebeeStripeCustomers(env) : null
    for (const [account, rows] of grouped(people, row => row.entity_account ?? own.account)) await orUnknown(rows, async () => {
      const { stripe } = account === own.account ? own : await stripeForAccount(env, account)
      const refOf = (row: Row): string | null => linked.get(`${row.payer} ${account}`) ?? (row.source === 'stripe' ? row.provider_ref : chargebee?.get(row.provider_ref) ?? null)
      const { cards, complete } = await savedCards(stripe, rows.map(refOf).filter(ref => ref !== null))
      await Promise.all(rows.map(async row => {
        const ref = refOf(row), card = ref && cards.get(ref)
        if (!card) { states.set(row.id, { state: ref ? !cards.has(ref) && !complete ? 'unknown' : 'none' : row.source === 'chargebee' ? 'not_named' : 'none' }); return }
        const { state } = card.livemode ? await chosenCardState(together, account, card) : { state: 'test_card' as const }
        states.set(row.id, linked.has(`${row.payer} ${account}`) || state !== 'chosen' ? { state } : { state: 'not_linked', account, stripeCustomer: card.customerRef })
      }))
    })
  })
  return states
}

/** `bills` holds subscriptions that start or started here, each with its customer and its first invoice, if it has one. */
export async function howCustomersPay(env: Bindings, business: Business, bills: Row[]) {
  const byCustomer = grouped(bills, bill => bill.customerId), due = new Map<string, Row>()
  for (const [id, rows] of byCustomer) {
    const [first] = rows.filter(row => row.firstInvoice?.totalCents > 0).sort((a, b) => a.firstInvoice.due.localeCompare(b.firstInvoice.due))
    if (first) due.set(id, first)
  }
  const [people, live, settings] = await Promise.all([
    // A consolidated bill goes to the parent. A parent that pays a division's own bill pays it by card, never on a page.
    all(env, `SELECT c.id, NOT EXISTS(SELECT 1 FROM nc_subscriptions s WHERE s.customer_id = c.id AND s.provider_collection IS NOT CASE s.created_by WHEN '${importedBySource('chargebee')}' THEN '' ELSE 'send_invoice' END) AS by_invoice, b.billing_email, b.currency, b.billing_entity_id, e.processor_account_ref AS entity_account, h.billing_mode AS parent_mode,
        p.id AS payer, p.name AS payer_name, p.provider_ref, CASE WHEN p.origin = 'import' THEN ${customerSourceSql('p.provider_ref')} END AS source
      FROM json_each(?) j JOIN nc_customers c ON c.id = j.value LEFT JOIN nc_customer_hierarchies h ON h.customer_id = c.id
      JOIN nc_customers b ON b.id = CASE WHEN h.billing_mode = 'consolidated' THEN h.parent_id ELSE c.id END
      JOIN nc_customers p ON p.id = COALESCE(h.parent_id, c.id) LEFT JOIN nc_billing_entities e ON e.id = b.billing_entity_id`, JSON.stringify([...due.keys()])),
    liveLinks(env), invoiceDeliverySettings(env),
  ])
  const details = !!companyDetails(business), dollars = business.currency === 'USD', cards = await cardStates(env, people), key = providerKey(env)
  const emailed = settings.sender === 'nectar' && invoiceDeliveryTransportAvailable(env)
  const ways = new Map<string, PayWay[]>(), noWay: Row[] = [], cardsToLink: Row[] = []
  for (const person of people) {
    const { customer, firstInvoice } = due.get(person.id)!, card = cards.get(person.id)!
    const reached = INVOICE_MAILBOX.test(person.billing_email ?? ''), collectible = firstInvoice.totalCents >= 50, manual = MANUAL_ONLY_CURRENCIES.includes(person.currency)
    const page = payPageBill(person.currency, business.currency, person.billing_entity_id) && person.parent_mode !== 'separate' && collectible
    const mine: PayWay[] = [...card.state === 'chosen' && !manual && collectible ? ['saved_card' as const] : [],
      ...page && live && reached ? ['pay_page' as const] : [], ...details && reached ? ['bank_transfer' as const] : []]
    ways.set(person.id, mine)
    const link = card.state === 'not_linked' && !manual
    // Divisions share their parent's card, so it is linked once, on the parent.
    if (link && !cardsToLink.some(row => row.customerId === person.payer && row.account_ref === card.account)) cardsToLink.push({ customer: person.payer_name, customerId: person.payer, account_ref: card.account, stripe_customer_ref: card.stripeCustomer, paysByInvoice: !!person.by_invoice })
    if (mine.length) continue
    const why = [manual ? `Nectar charges no card in ${person.currency}` : card.state === 'chosen' ? 'the bill is too small for a card' : CARD_WHY[card.state],
      ...reached ? [...page ? ['live pay pages are off'] : [], 'the company has saved no payment details to print on its bills'] : ['they have no valid billing email, so neither a pay page address nor payment details reach them']]
    const other = [...reached ? [] : ['add their billing email'],
      ...details || page && live ? [] : [`the owner adds the company’s payment details${page ? ' or turns on live pay pages' : ''}`]].join(', and ')
    const text = (words: string) => `${words[0].toUpperCase()}${words.slice(1)}.`
    noWay.push({ customer, customerId: person.id, due: firstInvoice.due, currency: person.currency, totalCents: firstInvoice.totalCents, why: text(why.join('; ')), do: text(link ? `the owner links their Stripe card here. Or ${other}` : other) })
  }
  const byDue = (a: Row, b: Row) => a.due.localeCompare(b.due) || a.customerId.localeCompare(b.customerId)
  const count = (way: PayWay) => [...ways.values()].filter(list => list.includes(way)).length, unread = [...cards.values()].filter(card => card.state === 'unknown').length
  const noEmail = people.filter(person => !INVOICE_MAILBOX.test(person.billing_email ?? '')).length
  return {
    /** Null when nothing is due at first, such as a trial that ends without a card. */
    payBy: (customer: string) => ways.get(customer) ?? null,
    report: {
      customers: byCustomer.size, nothingDue: byCustomer.size - due.size, withAWay: due.size - noWay.length, withoutAWay: noWay.length,
      savedCard: { customers: count('saved_card'), how: key === 'missing' ? 'No Stripe account is connected here. The owner saves the live secret key of the company’s own Stripe account as the installation secret STRIPE_BILLING_SECRET, never through an agent. Each customer is then linked to their Stripe customer.'
        : key === 'test_mode' ? 'The connected Stripe key is a test key. Test cards take no real money, so none counts here.'
        : `The owner reads the list of bills at /app/card-charges and charges the ticked ones together, or charges one on the bill’s own page. Nectar charges no card of a customer who moved in by itself, and the bank can still decline.${unread ? ` Stripe did not answer for ${unread} customer(s), so their card is not counted. Check again.` : ''}` },
      payPage: { customers: count('pay_page'), how: !dollars ? 'Pay pages take US dollar bills of a US dollar company only.' : live ? 'After a bill is issued, an agent prepares its page, the owner approves it and the company sends its address to the customer. US dollar bills only.'
        : `Live pay pages are off. The owner turns them on at ${LIVE_LINKS_PATH}, with a live Stripe key.` },
      bankTransfer: { customers: count('bank_transfer'), how: details ? 'Every bill prints the payment details the company saved. Nectar does not check that account. When the money arrives a person records it, or an agent records the bank’s own statement.' : `The company has saved no payment details, so its bills do not say how to pay. ${ADD_DETAILS_HOW}` },
      invoiceEmail: { on: emailed, withoutAddress: noEmail, how: emailed ? 'Nectar emails each issued bill to the customer’s billing email.' : 'Nectar does not email bills yet: a person downloads each one and sends it. The owner turns invoice email on under Billing.' },
      cardsToLink: { customers: cardsToLink.length, how: cardsToLink.length ? 'These customers have a default card in the company’s Stripe account that Nectar may not charge yet. The owner reads the list on the Move in page and links them together, or sends it to collection.customers.bind. A long list takes several goes. Linking charges nothing. A customer with paysByInvoice true pays by invoice today, so an old card there is not ticked: link it only if they agreed to pay by card.' : null, list: cardsToLink },
      noWay: noWay.sort(byDue),
    },
  }
}
