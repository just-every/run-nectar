Nectar is an invoicing engine. These are outside its first release.

## Money and sending

- It never collects a payment, holds card details or retries a payment. Record
  payments that arrived elsewhere.
- It never sends an invoice or a reminder. Reminders download for you to send
  from your own mail.
- It is not a merchant of record.

## Tax

- You declare one US state's policy: no sales tax, or one flat rate on taxable
  lines. Nectar applies it; it does not determine where you owe tax, and it
  does not file returns.

## Billing shapes

- US dollars only, one business.
- A new monthly plan is billed after each period ends, on billing days 1–28.
  Prices with an interval, including those moved in from Stripe, are billed ahead.
- No graduated or volume tiers, minimum commitments or prepaid wallets.
- No revenue recognition.

## Moving in

- Chargebee move-in covers the customer CSV. Stripe Billing includes catalog,
  subscriptions and billing history. Recurly and Maxio move-in is pending.
- Stripe subscription schedules are recorded, not carried out.
