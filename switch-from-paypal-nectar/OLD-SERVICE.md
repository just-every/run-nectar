# The old service: what was read, what was assumed

The company, its members and all amounts are invented. Addresses are at
example.com. PayPal, Stripe, mail and bank were stand-ins at the network edge.

## Read

PayPal's published OpenAPI files on GitHub, for subscriptions (v1) and
transaction reporting (v1):

- No call lists all subscriptions of a business. One can be read only by its id.
- Statuses: APPROVAL_PENDING, APPROVED, ACTIVE, SUSPENDED, CANCELLED, EXPIRED.
- `billing_info.next_billing_time` and `failed_payments_count` exist per
  subscription. Cancelling needs a reason of 1 to 128 characters.
- Only a suspended subscription can be activated, so a cancelled one cannot be
  started again.
- Transaction search: at most 31 days a call, three years back, up to three
  hours late. Transaction ids have 17 characters.

## Seen only as search results, the pages themselves were refused

- https://developer.paypal.com/docs/reports/online-reports/activity-download/
  (activity report as CSV, TAB, IIF or QIF)
- https://developer.paypal.com/reports/reference/changed-fields
  ("Subscription Number: Removed. This value now appears in the Reference Txn ID
  column")
- https://www.paypal-community.com/t5/PayPal-Basics/Paypal-Subscriptions-Subscriber-Details-Export/td-p/1508609
  (a business with over 700 subscribers finds no export of them)
- https://baremetrics.com/blog/how-to-migrate-customer-data-from-paypal-to-stripe-everything-you-need-to-know

## Assumed

- The exact headings of the activity CSV and the type "Subscription Payment".
- Fees: PayPal 3.49% + $0.49, Stripe 2.9% + $0.30 a payment.
- PayPal charges in the early morning, 2 am in Portland.
- Stripe pays out two to three days after a charge.

## The company's own files

- `members-sheet.csv`: 277 rows. 260 are marked active: 246 of them pay, 6 are
  free, 4 are suspended after three failed payments, 4 cancelled long ago. 14
  people left, one of them still pays. 3 people are in it twice. 5 prices are
  wrong, 4 addresses missing, 3 mistyped. One paying member is not in it at all.
- `paypal-activity-…csv`: every payment since 1 December, no subscriber list. It
  is the only place that shows who really pays, how much and on which day.
