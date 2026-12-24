Paddle Billing sells to your customers in its own name. Nectar does not: it helps
you bill in yours. Read this first, because for some companies the right answer is
to stay.

## What changes before anything else

- **You become the seller.** Paddle added sales tax or VAT, reported it and paid it,
  as its own duty. From the first bill here that duty is yours, in every place you
  sell to. Many countries ask for VAT from the first sale to a private person. Ask
  your accountant where you would owe tax, and since when, before you decide.
- **What Nectar does about tax:** it adds one flat rate that you declare, or none. It
  does not find out where you owe tax, register you, file a return or pay anything.
- **Cards, PayPal and wallets stay at Paddle.** Each customer has to give you a new
  way to pay, or pay your bill by bank transfer. Expect to lose some who do not
  answer. Ask Paddle whether it will pass card details on to your card processor.
- **Checkout, licence keys, refunds and chargebacks** that Paddle dealt with are yours
  to arrange. The limits on taking cards are in
  [What Nectar does not do](/docs/limits).
- **Customers will see a new name** on the bill and on their bank statement. Tell them.

**Stay with Paddle** if you sell small amounts to private people in many countries.
What you save in fees is soon less than the tax work. You can still bill a few
business customers here, above all those who pay by bank transfer on an order number,
and leave everyone else where they are. The move below takes only the customers you
capture.

Lemon Squeezy has no import here yet. What this page says about the seller, tax and
cards is true for it too.

> **No real book has been moved from Paddle yet.** Every move so far was of an invented
> company, and none has run against Paddle itself, not even a sandbox account. Rehearse
> on a separate installation first, compare every first bill, and read what is still
> open in [Moving in](/docs/move-in). You can also enter a few customers by hand:
> [Catalog and customers](/docs/catalog-and-customers).

## Capture your Paddle records

Make a Paddle API key that can only read. Ask `https://api.paddle.com` for these lists
and save each one as JSON. Follow `meta.pagination.next` while `has_more` is true, and
merge the pages into one `data` array with `"has_more": false`.

| File | Request |
| --- | --- |
| `subscriptions.json` | `GET /subscriptions?per_page=200&status=active,trialing,past_due,paused,canceled` |
| `customers.json` | `GET /customers?per_page=200&status=active,archived` |
| `addresses.json` | `GET /customers/{customer_id}/addresses`, for every customer, in one file |
| `businesses.json` | `GET /customers/{customer_id}/businesses`, for every customer, in one file |
| `transactions.json` | `GET /transactions?per_page=30` |
| `discounts.json` | `GET /discounts?per_page=200` (needed when a subscription has a discount) |
| `manifest.json` | written by you, with each file's record count |

**To move only some customers**, add `customer_id=ctm_…,ctm_…` to the subscriptions and
transactions requests and `id=ctm_…,ctm_…` to the customers request. Keep the records
of everyone else out of the files.

```json
{
  "source": "paddle",
  "files": {
    "subscriptions": { "count": 24, "has_more": false },
    "customers": { "count": 24, "has_more": false },
    "addresses": { "count": 24, "has_more": false },
    "businesses": { "count": 24, "has_more": false },
    "transactions": { "count": 412, "has_more": false }
  }
}
```

Each merged list has this shape: `{"data": [ … ], "meta": {"pagination": {"has_more": false}}}`.
A file may be up to 6 MB, which is about 1,900 transactions. With more, capture the
recent months with `billed_at[GTE]` and add the last transaction of every subscription
billed before that, such as a yearly one: it proves the price.

## Preview and apply

Set the company up first ([Getting started](/docs/getting-started)), with Paddle's
currency for the customers who move, and declare your tax policy with your
accountant's words. Then open **More → Move in → Move in from Paddle**, or send
`import.preview` as the owner or a finance operator, each file in base64:

```json
{
  "source": "paddle",
  "manifest": { "filename": "manifest.json", "base64": "…" },
  "subscriptions": { "filename": "subscriptions.json", "base64": "…" }
}
```

Add `customers`, `addresses`, `businesses`, `transactions` and `discounts` the same way.
The preview writes nothing. `import.apply` takes the same body with the preview's
`fingerprint`. **Apply this exact move** and **Undo this move** work as described in
[Moving in](/docs/move-in). An agent's credential cannot do either: a person presses them.

What moves:

- **Customers** with a subscription that can be billed here, under their Paddle ID, with
  the business name, email and address Paddle holds. Card buyers often gave Paddle only
  a postcode: the preview names them, so you can ask for an address.
- **Prices** at the amount Paddle charges that customer's country, billed at the start
  of each period.
- **Subscriptions** with seats, start, renewal day, trial, a cancellation already set, and
  a percentage discount until it ends.
- **Transactions** as read-only history. Their numbers and their tax are Paddle's.

What stays at Paddle, each with its reason in the preview: ended and paused
subscriptions, other currencies, one-time purchases, fixed-amount discounts, refunds and
credits, and every customer without a subscription that moves.

A price with tax inside it, as private buyers abroad often pay, is named in the preview.
It comes over, but cannot start here until you agree a price without tax.

Order numbers and payment terms are named in the preview but not filled in. Before the
first bill, open the customer, then **Edit details → Invoice terms**, and enter
**Purchase order number** and **Customer payment terms**.

## Start here, stop there

[Check for account holds](/docs/backup-and-restore#bill-from-another-service)
before cutover. Keep automatic billing and charging paused for any account
under review. Use **Start all here** only if every included account is clear.

1. Press **Check what can start here**, or read `GET /api/nectar/shadow/check`. For each
   subscription it compares Paddle's last bill before tax with what Nectar makes it, and
   says what tax Paddle had added.
2. The owner presses **Start all here** (`subscription.adopt` with the check's `plan`).
   Each one starts at its next renewal, never in a period Paddle has billed.
3. The same day, cancel each of those in Paddle **at the end of its period**:
   `POST /subscriptions/{id}/cancel` with `{"effective_from": "next_billing_period"}`.
   Nectar does not do this for you. Until then both would bill the customer. This needs
   a key that may write.
4. Capture `subscriptions.json` again and send it to `shadow.handover`. It names every
   subscription both would bill, or neither. Repeat until `clear` is true.
5. Collect what is still open at Paddle there. The check lists it.

## Going back

First [reconcile every billed month and any existing credit](/docs/backup-and-restore#bill-from-another-service).
Keep held accounts paused in both services. For a cleared subscription
before its first bill here, take back its cancellation in Paddle
(`PATCH /subscriptions/{id}` with `{"scheduled_change": null}`) and end it here on its
start date. Once Paddle's period has ended the subscription there is closed for good:
the customer has to buy again through a Paddle checkout. Bills and payments made here
stay here. Check the first uncovered day before any new checkout.
