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

- One business. Each customer bills in one currency: USD, CAD, EUR, GBP, AUD or
  NZD. Nectar never adds or converts two currencies in one record, and a parent
  account and its divisions share one currency.
- Prepaid credit, a card saved during a trial, payment links, partial and
  scheduled payments, automatic collection and bank transfer instructions work in
  US dollars only. AUD and NZD have no card collection.
- Nectar sends a card refund only for an invoice without tax. Refund a taxed one
  in the processor, then credit it in Nectar.
- Monthly periods only, billed after each period ends; billing days 1–28.
- No graduated or volume tiers, minimum commitments or prepaid wallets.
- No revenue recognition.

## Moving in

- Chargebee move-in covers the customer CSV. Stripe Billing includes catalog,
  subscriptions and billing history. Recurly and Maxio move-in is pending.
- Stripe subscription schedules are recorded, not carried out.
