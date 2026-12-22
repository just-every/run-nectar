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

- One business. Customers bill in USD, CAD, EUR, GBP, AUD or NZD. A company that
  uses one currency gets every money report in it. With several, AR, recurring,
  unbilled, credit-balance and revenue reports are refused, because Nectar never
  adds two currencies; the others convert with the daily USD rates you record.
- Goodwill balances, recorded balance returns, write-offs, mid-period plan
  changes, historical usage corrections and customer hierarchies work in US
  dollars only.
- Pantry takes US dollar invoices only: its records hold no currency.
- Bad-debt and month-close journals carry no currency code. Your ledger reads
  them in its home currency, so connect a ledger kept in the currency you bill in.
- A new monthly plan is billed after each period ends, on billing days 1–28.
  Prices with an interval, including those moved in from Stripe, are billed ahead.
- No graduated or volume tiers, minimum commitments or prepaid wallets.
- No revenue recognition.

## Moving in

- Chargebee move-in covers the customer CSV. Stripe Billing includes catalog,
  subscriptions and billing history. Recurly and Maxio move-in is pending.
- A Stripe move is in your company's own currency. Records in another currency,
  and prices or past invoices that already include tax, stay in Stripe. Chargebee
  subscription and history captures are in US dollars. Nectar can collect an open
  imported invoice only in US dollars.
- Stripe subscription schedules are recorded, not carried out.
