import type { Bindings } from '../auth.server'
import { clockInstant } from './clock'
import { fingerprint, insist, parseJson, type Row } from './core'
import type { Input } from './input'
import { customerText, languageInput, type CustomerText } from './locale'
import { currentLinkTerms, paymentLinkCheckoutDates, type LinkTerms } from './payment-links'

function promotionText(terms: LinkTerms, L: CustomerText) {
  const p = terms.promotion
  if (!p) return null
  const products = parseJson<string[]>(p.products_json, [])
  return L.t('paymentLink.promotion', {
    code: p.code, value: p.kind === 'percent' ? L.percent(p.value) + '%' : L.amount(p.value),
    duration: L.t('paymentLink.promotion.' + p.duration, { months: p.months }),
    products: terms.items.filter(item => !products.length || products.includes(item.product)).map(item => item.description).join(', '),
  })
}

// The browser, JSON receiver and retained confirmation use the same disclosure.
// A new activation changes the revision even when the approved prices are identical.
export async function paymentLinkOffer(env: Bindings, link: Row, language: string) {
  const terms = await currentLinkTerms(env, link), L = customerText(languageInput(language))
  const { start, trialEnd, termEnd } = paymentLinkCheckoutDates(terms, clockInstant(env))
  const oneTime = terms.kind === 'one_time', renewal = terms.renewal
  const wording = {
    version: 2, link: link.id as string, revision: link.revision as string, basis: link.basis_hash as string,
    name: link.name as string, merchant: terms.merchant, language: L.tag, kind: terms.kind, currency: terms.currency,
    start, trialEnd, termEnd, renewal, renewalText: renewal ? L.t(renewal.auto_renew ? 'paymentLink.renews' : 'paymentLink.ends', {
      months: renewal.months, percent: L.percent(renewal.uplift_percent), days: renewal.notice_days,
    }) : null,
    description: terms.oneTime?.description ?? null,
    items: terms.items.map(item => ({
      price: item.price, quantity: item.quantity, unitAmount: item.unitAmount, timing: item.timing,
      line: `${item.description} · ${item.quantity} × ${L.amount(item.unitAmount)} · ${L.t(item.timing === 'advance' ? 'paymentLink.advance' : 'paymentLink.arrears')}`,
    })),
    subtotalCents: terms.subtotalCents, taxCents: terms.taxCents, monthlyTotal: terms.totalCents,
    dueTodayCents: oneTime ? terms.totalCents : 0, debitAuthority: terms.debitAuthority,
    taxPolicy: L.t('paymentLink.taxPolicy', { jurisdiction: terms.tax.jurisdiction, rate: L.percent(terms.tax.rate) }),
    promotion: promotionText(terms, L),
    terms: L.t(oneTime ? 'paymentLink.oneTime.terms' : 'paymentLink.terms'),
    save: L.t(oneTime ? 'paymentLink.oneTime.pay' : 'paymentLink.save'),
    default: oneTime ? null : L.t('paymentLink.default'),
    noDebit: L.t(oneTime ? 'paymentLink.oneTime.noRecurring' : 'paymentLink.noDebit'),
    marketing: {
      question: L.t('paymentLink.marketing'), unanswered: L.t('paymentLink.unanswered'),
      optIn: L.t('paymentLink.optIn'), refuse: L.t('paymentLink.refuse'),
    },
  }
  return { terms, start, trialEnd, termEnd, language: L.tag, wording, hash: await fingerprint(wording) }
}

export type CheckoutWording = Awaited<ReturnType<typeof paymentLinkOffer>>['wording']

export function checkoutChoices(input: Input, form: boolean) {
  if (form) {
    for (const field of ['confirm', 'make_default', 'marketing']) {
      insist(input.list(field, { keepEmpty: true }).length <= 1, 'ambiguous_payment_link_choice')
    }
  }
  insist(input.flag('confirm'), 'payment_link_confirmation_required')
  const marketing = form ? input.text('marketing', { optional: true, max: 10 }) : input.json('marketing')
  insist(marketing === undefined || marketing === '' || marketing === 'opt_in' || marketing === 'refuse',
    'invalid_payment_link_choice')
  return { defaultChoice: input.flag('make_default'), marketingChoice: marketing || 'unknown' }
}
