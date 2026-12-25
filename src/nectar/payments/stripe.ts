// Fixed Stripe origin and a closed set of installation-held credentials. Route
// records contain account identifiers, never names of secret bindings.
import type { Bindings } from '../../auth.server'
import { canonical, insist, NectarError, type Row } from '../core'
import { localDate } from '../dates'
import { billingCurrency } from '../currency'

type StripeBindings = Bindings & { STRIPE_SECONDARY_SECRET_KEY?: string }
export class NativeStripeError extends Error {
  /** `turnedAway`: Stripe answered 429, so it did not work on this request at all.
   * `refused`: the status with which Stripe declined the request, so nothing was made. Every other failure leaves the outcome open. */
  constructor(readonly intentRef: string | null = null, readonly turnedAway = false, readonly refused: number | null = null) { super('native_collection_provider_unavailable') }
}
// A timeout, a request still running under the same key and a rate limit say nothing about the outcome.
const refusal = (status: number) => status >= 400 && status < 500 && ![408, 409, 429].includes(status)
export type StripeClient = (path: string, body?: URLSearchParams, key?: string) => Promise<Row>
const ref = (value: unknown): string => typeof value === 'string' ? value : value && typeof value === 'object' && typeof (value as Row).id === 'string' ? (value as Row).id : ''
export function providerReference(value: unknown): string {
  const text = ref(value)
  insist(/^[A-Za-z0-9_-]{1,255}$/.test(text) && !/^(sk|rk)_(live|test)_/i.test(text), 'invalid_processor_reference', 409)
  return text
}
function client(secret: string): StripeClient {
  const ask = async (path: string, body?: URLSearchParams, key?: string) => {
    let response: Response
    try {
      response = await fetch(`https://api.stripe.com/v1${path}`, { method: body ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(20000),
        headers: { authorization: `Bearer ${secret}`, 'Stripe-Version': '2025-03-31.basil',
          ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, ...(body ? { body } : {}) })
    } catch { throw new NativeStripeError() }
    let result: unknown
    try { result = await response.json() } catch { throw new NativeStripeError() }
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new NativeStripeError()
    if (!response.ok) {
      const { error } = result as Row, candidate = ref(error?.payment_intent)
      throw new NativeStripeError(/^[A-Za-z0-9_-]{1,255}$/.test(candidate) ? candidate : null, response.status === 429, error && refusal(response.status) ? response.status : null)
    }
    return result as Row
  }
  // A long list of charges can pass Stripe's request limit. A read is asked again; a payment request never is.
  return async (path, body, key) => {
    for (let wait = 400; ; wait *= 2) {
      try { return await ask(path, body, key) }
      catch (error) { if (body || wait > 1600 || !(error instanceof NativeStripeError && error.turnedAway)) throw error }
      await new Promise(done => setTimeout(done, wait))
    }
  }
}
export async function stripeForAccount(env: StripeBindings, expectedAccount: string | null) {
  const secrets = [env.STRIPE_BILLING_SECRET, env.STRIPE_SECONDARY_SECRET_KEY]
  insist(typeof secrets[0] === 'string' && secrets[0].trim(), 'stripe_secret_required', 409)
  const configured = expectedAccount ? secrets.filter((secret): secret is string => typeof secret === 'string' && !!secret.trim()) : [secrets[0]!]
  const accounts = await Promise.all(configured.map(async secret => {
    const stripe = client(secret), account = await stripe('/account')
    insist(account.object === 'account', 'stripe_account_evidence_invalid', 409)
    return { stripe, account: providerReference(account.id) }
  }))
  const matches = accounts.filter(account => expectedAccount === null || account.account === expectedAccount)
  insist(matches.length === 1, 'stripe_frozen_account_mismatch', 409)
  const selected=matches[0]
  const stripe:StripeClient=async(path,body,key)=>{
    if(path==='/payment_intents' && body && body.get('payment_method_data[type]')!=='customer_balance') {
      const {assertMethodUsable}=await import('../card-lifecycle')
      await assertMethodUsable(env,selected.account,providerReference(body.get('customer')),providerReference(body.get('payment_method')))
    }
    return selected.stripe(path,body,key)
  }
  return {...selected,stripe}
}
/** Refuses, and says whether the customer saved a card without choosing it or saved none. */
async function noChosenCard(stripe: StripeClient, customerRef: string): Promise<never> {
  const saved = await stripe(`/payment_methods?${new URLSearchParams({ customer: customerRef, type: 'card', limit: '1' })}`)
  insist(saved.object === 'list' && Array.isArray(saved.data), 'stripe_payment_method_evidence_invalid', 409)
  throw new NectarError('stripe_saved_card_required', 409, { card: saved.data.length ? 'saved_not_chosen' : 'none' })
}
/** The default payment method of `customer`, if it is a card of theirs that can be charged by its reference. */
function defaultCard(customer: Row, method: Row) {
  return method.object === 'payment_method' && method.id === ref(customer.invoice_settings.default_payment_method) && method.type === 'card' && ref(method.customer) === customer.id
    && method.livemode === customer.livemode && method.card && /^\d{4}$/.test(method.card.last4) && typeof method.card.brand === 'string'
    && Number.isSafeInteger(method.card.exp_month) && Number.isSafeInteger(method.card.exp_year)
    ? { customerRef: customer.id as string, paymentMethodRef: method.id as string, livemode: customer.livemode as boolean,
      card: { brand: method.card.brand as string, last4: method.card.last4 as string, expMonth: method.card.exp_month as number, expYear: method.card.exp_year as number } } : null
}
export type DefaultCard = NonNullable<ReturnType<typeof defaultCard>>
export async function savedCard(stripe: StripeClient, customerRef: string): Promise<DefaultCard> {
  const customer = await stripe(`/customers/${encodeURIComponent(customerRef)}`)
  insist(customer.object === 'customer' && customer.id === customerRef && customer.deleted !== true && typeof customer.livemode === 'boolean', 'stripe_customer_evidence_invalid', 409)
  // Saving a card at signup authorizes no charge; only a default the customer chose can be reviewed.
  if (!customer.invoice_settings?.default_payment_method) await noChosenCard(stripe, customerRef)
  const methodRef = providerReference(customer.invoice_settings.default_payment_method)
  return defaultCard(customer, await stripe(`/payment_methods/${encodeURIComponent(methodRef)}`)) ?? await noChosenCard(stripe, customerRef)
}
const CUSTOMER_PAGES = 50
/** The same card for a whole book, from Stripe's customer list, 100 at a time instead of three requests each. A customer
 * without one maps to null; one missing from the map is not in this account, or was not reached when `complete` is false. */
export async function savedCards(stripe: StripeClient, customerRefs: Iterable<string>) {
  const wanted = new Set(customerRefs), cards = new Map<string, DefaultCard | null>()
  for (let page = 0, cursor = ''; page < CUSTOMER_PAGES && cards.size < wanted.size; page++) {
    const result = await stripe(`/customers?${new URLSearchParams({ limit: '100', 'expand[]': 'data.invoice_settings.default_payment_method', ...(cursor ? { starting_after: cursor } : {}) })}`)
    insist(result.object === 'list' && Array.isArray(result.data) && typeof result.has_more === 'boolean', 'stripe_customer_evidence_invalid', 409)
    for (const customer of result.data as Row[]) if (wanted.has(customer.id)) {
      const method = customer.invoice_settings?.default_payment_method
      insist(customer.object === 'customer' && typeof customer.livemode === 'boolean' && (!method || typeof method === 'object'), 'stripe_customer_evidence_invalid', 409)
      cards.set(customer.id, method ? defaultCard(customer, method) : null)
    }
    if (!result.has_more) return { cards, complete: true }
    cursor = providerReference(result.data.at(-1))
  }
  return { cards, complete: cards.size === wanted.size }
}
export interface PaymentIdentity { accountRef: string; customerRef: string; paymentMethodRef: string; livemode: boolean; invoiceId: string; requestId: string; key: string; amountCents: number; currency?: string }
export function verifyIntent(intent: Row, identity: PaymentIdentity) {
  insist(intent.object === 'payment_intent' && ref(intent.customer) === identity.customerRef && (ref(intent.payment_method) === identity.paymentMethodRef || intent.status === 'requires_payment_method' && !ref(intent.payment_method) && ref(intent.last_payment_error?.payment_method) === identity.paymentMethodRef)
    && intent.currency === billingCurrency(identity.currency).toLowerCase() && intent.amount === identity.amountCents && intent.livemode === identity.livemode
    && intent.metadata?.nectar_native_collection_key === identity.key && intent.metadata?.nectar_native_invoice === identity.invoiceId
    && intent.metadata?.nectar_native_collection_request === identity.requestId, 'stripe_native_intent_mismatch', 409)
  return providerReference(intent.id)
}
export async function readIntent(stripe: StripeClient, identity: PaymentIdentity, intentRef: string | null, claimedAt: number, now: number) {
  insist(Number.isFinite(claimedAt) && Number.isFinite(now), 'stripe_native_claim_time_required', 409)
  const query = `metadata['nectar_native_collection_key']:'${identity.key}' AND metadata['nectar_native_collection_request']:'${identity.requestId}'`
  // Search is eventually consistent. Independently list the frozen customer's
  // creation window; neither a search miss nor a list miss permits a new POST.
  const history = async () => {
    const listed: Row[] = []
    let cursor = ''
    for (let page = 0; ; page++) {
      insist(page < 20, 'stripe_native_intent_history_incomplete', 409)
      const params = new URLSearchParams({ customer: identity.customerRef, 'created[gte]': String(Math.floor(claimedAt / 1000) - 300), 'created[lte]': String(Math.floor(now / 1000) + 300), limit: '100', ...(cursor ? { starting_after: cursor } : {}) })
      const result = await stripe(`/payment_intents?${params}`)
      insist(result.object === 'list' && Array.isArray(result.data) && typeof result.has_more === 'boolean', 'stripe_native_intent_history_incomplete', 409)
      listed.push(...result.data)
      if (!result.has_more) return listed
      const last = result.data.at(-1)
      insist(last && ref(last.id) !== cursor, 'stripe_native_intent_history_incomplete', 409)
      cursor = providerReference(last.id)
    }
  }
  const [searched, direct, listed] = await Promise.all([
    stripe(`/payment_intents/search?${new URLSearchParams({ query, limit: '100' })}`),
    intentRef ? stripe(`/payment_intents/${encodeURIComponent(intentRef)}`) : Promise.resolve(null),
    history(),
  ])
  insist(searched.object === 'search_result' && searched.has_more === false && Array.isArray(searched.data), 'stripe_native_intent_unconfirmed', 409)
  const candidates = [...searched.data, ...listed].filter(intent => intent.metadata?.nectar_native_collection_key === identity.key && intent.metadata?.nectar_native_collection_request === identity.requestId)
  if (direct) candidates.push(direct)
  const found = new Map<string, Row>()
  for (const intent of candidates) {
    const id = verifyIntent(intent, identity)
    if (found.has(id)) insist(canonical(found.get(id)) === canonical(intent), 'stripe_native_intent_unconfirmed', 409)
    found.set(id, intent)
  }
  insist(found.size === 1, 'stripe_native_intent_unconfirmed', 409)
  return [...found.values()][0]
}

/** A second confirmation of one payment whose answer was lost may still be on its way for this long. Until then the refusal
 * Stripe shows may be the one before it, so it proves nothing about this one. */
export const CONFIRMING_MS = 600_000

/** Definitive refusal requires a current, identity-matched intent and complete
 * charge evidence proving that no succeeded payment exists. Error text is never saved. */
export async function refusedPayment(stripe: StripeClient, intent: Row, identity: PaymentIdentity) {
  const paymentIntentRef = verifyIntent(intent, identity)
  if (intent.status !== 'requires_payment_method' || !intent.last_payment_error || intent.amount_received !== 0) return null
  const code = intent.last_payment_error.code, decline = intent.last_payment_error.decline_code
  insist(typeof code === 'string' && /^[a-z_]{1,100}$/.test(code), 'stripe_native_refusal_unconfirmed', 409)
  const history = await stripe(`/charges?${new URLSearchParams({ payment_intent: paymentIntentRef, limit: '100' })}`)
  insist(history.object === 'list' && history.has_more === false && Array.isArray(history.data), 'stripe_native_charge_history_incomplete', 409)
  insist(history.data.every((charge: Row) => charge.object === 'charge' && ref(charge.payment_intent) === paymentIntentRef && ref(charge.customer) === identity.customerRef
    && charge.status !== 'succeeded' && charge.paid !== true && charge.captured !== true), 'stripe_native_refusal_unconfirmed', 409)
  const providerDeclineCode=typeof decline==='string' && /^[a-z_]{1,100}$/.test(decline)?decline:null
  // Stripe documents authentication_not_handled as an authentication refusal.
  // Keep its original code in the proof while the governed state stays canonical.
  const declineCode=providerDeclineCode==='authentication_not_handled'?'authentication_required':providerDeclineCode
  const status = ['authentication_required','authentication_not_handled'].includes(code) || declineCode === 'authentication_required' ? 'customer_action_required' : 'declined'
  return { status, retryProhibited:history.data.some((charge:Row)=>charge.outcome?.advice_code==='do_not_try_again'), declineCode, providerDeclineCode, errorCode: status === 'customer_action_required' ? 'authentication_required' : code, paymentIntentRef,
    proof: 'requires-payment-method-with-error-and-no-succeeded-charge', providerStatus: intent.status }
}

/** `returned` accepts a payment that was refunded or disputed after its capture: the money was taken and must be
 * recorded, and the refund or dispute is its own later fact. */
export async function capturedPayment(stripe: StripeClient, intent: Row, identity: PaymentIdentity, timezone: string, { returned = false } = {}) {
  const intentRef = verifyIntent(intent, identity)
  insist(intent.status === 'succeeded' && intent.amount_received === identity.amountCents, 'stripe_native_payment_unconfirmed', 409)
  const result = await stripe(`/charges?${new URLSearchParams({ payment_intent: intentRef, limit: '100' })}`)
  insist(result.object === 'list' && result.has_more === false && Array.isArray(result.data), 'stripe_native_charge_history_incomplete', 409)
  const captured = (result.data as Row[]).filter(charge => charge.status === 'succeeded' && charge.paid === true && charge.captured === true)
  insist(captured.length === 1, 'stripe_native_captured_charge_required', 409)
  const charge = captured[0]
  insist(charge.object === 'charge' && ref(charge.customer) === identity.customerRef && ref(charge.payment_intent) === intentRef
    && ref(charge.payment_method) === identity.paymentMethodRef && ref(intent.latest_charge) === charge.id && charge.currency === billingCurrency(identity.currency).toLowerCase()
    && charge.amount === identity.amountCents && charge.amount_captured === identity.amountCents
    && (returned ? Number.isSafeInteger(charge.amount_refunded) && charge.amount_refunded >= 0 && charge.amount_refunded <= charge.amount
      : charge.amount_refunded === 0 && charge.refunded === false && charge.disputed === false)
    && charge.livemode === identity.livemode && Number.isSafeInteger(charge.created) && charge.created > 0 && charge.created <= 253402300799,
  'stripe_native_charge_mismatch', 409)
  return { accountRef: identity.accountRef, customerRef: identity.customerRef, paymentMethodRef: identity.paymentMethodRef,
    paymentIntentRef: intentRef, chargeRef: providerReference(charge.id), amountCents: identity.amountCents, currency: billingCurrency(identity.currency).toLowerCase(),
    capturedAt: charge.created * 1000 as number, receivedOn: localDate(charge.created * 1000, timezone), livemode: identity.livemode,
    proof: 'succeeded-payment-intent-and-captured-charge' as const }
}
export function providerUnavailable(error: unknown): never {
  if (error instanceof NativeStripeError) throw new NectarError('native_collection_provider_unavailable', 502)
  throw error
}

export async function confirmExistingCardIntent(stripe: StripeClient, identity: PaymentIdentity, intentRef: string, key: string) {
  return stripe(`/payment_intents/${encodeURIComponent(providerReference(intentRef))}/confirm`,
    new URLSearchParams({payment_method:identity.paymentMethodRef,off_session:'true',error_on_requires_action:'true'}),key)
}
