Nectar is an invoicing engine. These are its limits.

## Money and sending

- It never holds a customer's full card or bank account number. The company's
  own payment details are text the owner types to print on bills; Nectar does
  not check that the account exists. Collection goes through your
  own Stripe account, and only after you set it up. Record payments
  that arrive elsewhere.
- Automatic collection prepared for one invoice runs in Stripe test mode only.
  Automatic charges a buyer authorized at signup also run on live links. They
  cover US dollar invoices of that subscription and one card: the one saved at
  signup, or the one the customer replaced it with in the portal. Signing up is
  the only way to give this authorization. It is proven only against a
  simulated Stripe.
- It emails an invoice or a reminder only after you set up mail and turn that
  sending on. Otherwise reminders download for you to send from your own mail.
- It is not a merchant of record.

## Tax

- You declare one policy: no tax, or one flat rate on taxable lines, as sales tax
  for one US state or as VAT or GST for one country. Nectar applies it; it does
  not determine where you owe tax, and it does not file returns.

## Billing shapes

- One business. Each customer bills in one currency: USD, CAD, EUR, GBP, AUD or
  NZD. Nectar never adds or converts two currencies in one record, and a parent
  account and its divisions share one currency.
- A company that uses one currency gets every money report in it. With several,
  **Receivables** and its ageing show who owes what in each currency by itself.
  AR, recurring, unbilled, credit-balance and revenue reports are refused,
  because Nectar never adds two currencies; the others convert with the daily USD
  rates you record.
- Prepaid credit, a card saved during a trial, payment links, partial and
  scheduled payments, automatic collection and bank transfer instructions work in
  US dollars only. The owner charges a saved card for a bill in any currency
  Nectar bills in.
- Nectar sends a card refund only for an invoice without tax. Refund a taxed one
  in the processor, then credit it in Nectar.
- Sending to the books needs a Pantry with the sales ledger. A record in another
  currency goes only with a recorded or published rate, or the amount the bank
  moved. Goodwill credit, prepaid purchases and a few other records are never
  sent ([the list](/docs/agents-and-access#what-the-books-do-not-get)). The older
  one-invoice Pantry link takes US dollar invoices only.
- Bad-debt and month-close journals carry no currency code. Your ledger reads
  them in its home currency, so keep it in your company's currency. A journal in
  another currency is not sent: it stays pending for you to enter by hand.
- A new monthly price is billed after each period ends, on billing days 1–28.
  It is billed ahead when it says **In advance — before service**
  (`billing_timing: "advance"`), as fixed and seat prices moved in from Stripe do.
  A plan of the 29th, 30th or 31st keeps its own day when it also has a **Full billing
  anchor date** (`billing_anchor_date`).
- [Bills approved for a later day](/docs/bill-runs#bills-with-a-later-day) go out
  for the approved total or not at all. If the company's tax changes first, a
  person cancels the bill and approves a new one. One plan holds up to 20 bills
  in one currency.

## Moving in

- Chargebee and Stripe Billing move-in include catalog, subscriptions and past
  invoices. Recurly and Maxio move-in is pending.
- [Paddle move-in](/docs/from-paddle) covers customers, prices, subscriptions and past
  transactions in your company's currency. Paddle is the seller and pays the tax there;
  here you are. Lemon Squeezy has no import.
- Repeating invoices in Xero or a spreadsheet are
  [entered, not imported](/docs/move-in#monthly-bills-from-xero-or-a-spreadsheet).
- A Stripe move is in your company's own currency. Records in another currency,
  and prices or past invoices that already include tax, stay in Stripe. A
  Chargebee move keeps each customer's own currency; tiered, metered and
  tax-inclusive terms stay in Chargebee. Nectar can collect an open imported
  invoice only in US dollars.
- Stripe subscription schedules are recorded, not carried out.
