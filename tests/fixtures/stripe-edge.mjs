// Puts the invented company behind api.stripe.com for one command, so a move can
// be rehearsed without a Stripe account:
//   STRIPE_RESTRICTED_KEY=rk_test_invented node --import ./tests/fixtures/stripe-edge.mjs scripts/stripe-move.mjs
// STRIPE_EDGE holds options as JSON: those of stripeCompany() and stripeAccount().
// Every other address is reached as usual.
import { stripeAccount } from './stripe-account.mjs'
import { stripeCompany } from './stripe-company.mjs'

const options = { customers: 55, key: 'rk_test_invented', ...JSON.parse(process.env.STRIPE_EDGE ?? '{}') }
const account = stripeAccount(stripeCompany(options), options), real = globalThis.fetch
globalThis.fetch = (input, init) => {
  const request = new Request(input, init)
  return new URL(request.url).hostname === 'api.stripe.com' ? account.answer(request) : real(input, init)
}
