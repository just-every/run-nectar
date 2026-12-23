Nectar moves your records in from Stripe Billing and compares its own invoices
with Stripe's before you switch. It moves records, not billing: nothing is
billed twice, and card details stay with Stripe.

> **Imports of real books are on hold.** Use invented data only. The hold can be
> lifted when each of these is true, on an installation of the release you will run:
>
> - the revenue-history limits in [UPGRADING.md](https://github.com/just-every/run-nectar/blob/main/UPGRADING.md) are closed, or Finance has
>   reconciled the full history, packets and ledger independently;
> - one whole capture from a Stripe test account, not an invented file, has gone
>   through preview, apply, the check, undo and apply again;
> - in that account, one full billing month here equals Stripe's own upcoming
>   invoices, customer by customer, with tax;
> - the apply requests and a bill run for the largest book you expect finish within
>   your Cloudflare plan's CPU and D1 query limits;
> - the owner has decided how each customer pays the first invoice here, because
>   cards stay in Stripe.

## Import Chargebee customers

In Chargebee, open **Customers → Export → Download import-friendly file** with
no filters applied. Extract the customer CSV with the `customer[id]` header
from the ZIP. In Nectar, go to **More → Move in → Chargebee customers** and upload
the CSV. Each upload accepts up to 2,000 customer rows and 2 MB. For a larger
export, split it into CSVs with the same header and keep repeated IDs together.
Review the new customer records, skipped rows and fields kept only in the
original CSV, then choose **Apply this exact move**.

Nectar creates customers with a `chargebee:` prefix on their Customer IDs and
shows any colons inside the original ID as `%3A`.
It imports their names, billing emails and addresses, supported currencies, and
exemptions with a reference. Repeat uploads keep existing customers, including
any edits made in Nectar. The owner can download the retained CSV from the move
journal. If an apply stops midway, the operator who started it can continue
from the journal. Keep the catalog, subscriptions, invoice history, and payment
methods in Chargebee while you arrange their cutover. [Chargebee export guide](https://www.chargebee.com/docs/billing/2.0/data-operations/bulk-operations#export-data)

For a customer custom field such as a warehouse route, set the customer
category label in **Business and tax**, then use the **Move ID** in the
journal. From the running local checkout, preview the retained values with
`python3 scripts/chargebee-categories.py ORIGIN MOVE_ID 'customer[cf_route]'`,
substituting the loopback origin, move ID and exact custom-field header.
Review the proposed IDs and values before repeating with the displayed
`--apply DIGEST`.

For a Chargebee capture, follow the [Chargebee shadow import instructions](https://github.com/just-every/run-nectar/blob/main/IMPORTING.md#chargebee-shadow-import).

## Capture your Stripe records

With a restricted, read-only Stripe key, save each list response as JSON. Follow
`has_more` and `starting_after` until each list is complete, and merge the
pages into one `data` array:

| File | Request |
| --- | --- |
| `customers.json` | `GET /v1/customers` |
| `products.json` | `GET /v1/products` |
| `prices.json` | `GET /v1/prices` |
| `coupons.json` | `GET /v1/coupons?expand[]=data.applies_to` (needed when any subscription has a discount) |
| `subscriptions.json` | `GET /v1/subscriptions?status=all&expand[]=data.discounts` |
| `invoices.json` | `GET /v1/invoices` (needed for the shadow comparison) |
| `meters.json` | `GET /v1/billing/meters` (needed for metered prices) |
| `manifest.json` | written by you, with each file's record count |

```json
{
  "source": "stripe",
  "captured_at": "2026-10-01T09:00:00Z",
  "files": {
    "customers": { "count": 2, "has_more": false },
    "products": { "count": 3, "has_more": false }
  }
}
```

Each file must hold exactly the count the manifest declares, with `has_more`
false; otherwise Nectar refuses the capture as incomplete.

Each file may be up to 6 MB; Nectar names the file that is larger. A year of
invoices for a few hundred customers is more than that. Capture recent months,
and add the `latest_invoice` of every subscription whose last bill is older, such
as a yearly one: that invoice proves its price and shows when it renews.

## 1. Preview

Open **More → Move in**, choose the files and press **Preview the move**. The
preview lists the new customers, products, prices, meters and subscriptions,
everything refused and why, what to check afterwards, and the capture's
coverage. It writes nothing.

What moves:

- **Customers** keep the Stripe id as their Customer ID.
- **Prices** become price versions with their Stripe interval: daily, weekly,
  monthly or yearly, and every so many. Fixed and seat prices are billed ahead,
  metered ones after the period, as in Stripe. Tiered and one-time prices are
  refused with a reason.
- **One currency**: the move is in the currency your company is set up with, USD,
  CAD, EUR, GBP, AUD or NZD, so set it before you preview. Prices, coupons,
  invoices and credit notes in another currency stay in Stripe, each with a reason.
- **Prices that already include tax** stay in Stripe when the customer is taxed,
  because Nectar adds tax on top. So do past invoices whose amounts include tax.
- **Subscriptions** keep their start date, renewal date (also the 29th to 31st),
  trial end, end date and items. A coupon, percent or fixed amount, becomes an
  approved discount until the date it ends in Stripe. A trial without a payment
  method ends unpaid. Paused subscriptions, and ones whose discount cannot be
  read, are refused with a reason; schedules are listed for you to recreate.
- **What Nectar cannot hold is named, customer by customer**: a credit or debt on
  the customer's balance, metadata, and custom invoice fields such as a purchase
  order number or a request not to be mailed. Read these before you go on.
- **Untaxed customers**: when you declare a sales tax rate, say why the customers
  Stripe does not tax are not taxed (`untaxed_reference`). They are imported as
  exempt under your words. This is a tax position: have a person confirm it.
- **Invoices** are kept read-only as the previous biller's history.

## 2. Apply

**Apply this exact move** applies only if the files still match the preview you
reviewed. A large move takes several requests: while the answer says
`applying`, repeat the request in its `next`. Applying the same move again adds nothing. **Undo this move** removes
a batch nobody has edited or billed on; once its records are used, undo lists
what blocks it.

## 3. Shadow and cutover

Moved-in subscriptions bill nothing. Press **Check what can start here**, or read
`GET /api/nectar/shadow/check`. For every subscription Nectar rates the last
period Stripe billed, compares it with Stripe's own invoice and answers:

- **Ready**: the amounts agree, with the date Nectar starts, which is the renewal
  date, and the first invoice here;
- **Held**: why it cannot start yet, such as a different tax rate, a price that
  does not agree, or a schedule still to come;
- **Ending in Stripe**: it stops there before it could start here.

It also totals what arrived, and lists the open invoices and disputes that stay in
Stripe. Finish those there. Compare the totals with Stripe's.

### The change-over

1. The owner presses **Start all here** (`subscription.adopt` with the check's
   `plan`). If anything changed since the check, nothing starts. A single
   subscription can still be adopted on its own, with a cutover date. If Stripe
   has billed it again since the capture, give its next renewal that Stripe has
   not billed, compare the prices yourself and send `acknowledge_unreconciled`.
2. The same day, in Stripe, set each subscription that was started to cancel at the
   end of its period, before the date shown. Nectar does not do this for you.
   Until then both would bill it.
3. Capture `subscriptions.json` again and send it to `shadow.handover`. It names
   every subscription both would bill, or neither. Repeat until `clear` is true.
4. Grant each customer's Stripe credit here with `balance.prepare`, for a person
   to approve, and clear it in Stripe the same day.
5. After each renewal date passes, prepare the bill run. Compare the first month's
   total with the `firstInvoices` of the check.

Undo works until the first subscription is started or billed on. After that, set
the Stripe subscriptions not to cancel, and end the ones here on their cutover date.

## Monthly bills from Xero or a spreadsheet

Nectar does not import repeating invoices. Enter what you bill now and leave the
old bills where they are. The hold on imports above does not cover this: you
enter the customers and plans yourself, or an agent does it through the
[API](https://github.com/just-every/run-nectar/blob/main/API.md). Try it first on a
separate copy with the same entries.

1. **List what is billed now.** For each repeating invoice take the customer,
   lines, quantities, prices, whether they include tax, the next date and the end
   date. In Xero, `GET /RepeatingInvoices` returns all of these. Leave out
   the ended ones, and ask about a customer whose last bill was voided.
2. **Enter each customer** with the ID you use for them. Nectar needs one billing
   email per customer. Name a second reader as a contact.
3. **Enter each price you charge.** Choose **In advance — before service**
   (`billing_timing: "advance"`) when the bill comes before the month; the usual
   setting bills after it. Nectar adds tax on top, so enter a price that includes
   tax without it, with up to six decimals: 99.00 with 15% GST is 86.087 a seat.
   Compare the whole bill, not the price. A second price of the same product
   waits for approval; two agreed prices can also be two products with one name.
4. **Start each plan** on the first day the old service has not billed. Through
   the API, send quantities as text, such as `"12"`.
5. **Confirm the tax policy.** The owner does this in **Business and tax**. A credit
   you still owe a customer goes in with `balance.prepare`. It comes off the next
   bill by itself only if `balance_application` is `automatic`; otherwise a person applies it.
6. **Compare before anything is sent.** On that first day prepare the bill run and
   put each draft total, with tax, beside the repeating invoice it replaces.
   Nectar cannot draft a month in advance before its first day.
7. **Stop the repeating invoices** in the old service once the drafts agree, and
   only then approve and issue here. Otherwise customers get both.
8. **Finish the old bills where they are.** Bank money for them arrives beside money
   for the new ones, often for the same amount. When a bank line names an old
   number or month, Nectar asks. Record that payment in the old service.

To go back, download customers, subscriptions, invoices and payments from
**More → Exports**, and start the repeating invoices again from the first day
Nectar has not billed. In the subscriptions file take the rows without an end
date in `item_to`, or with one still ahead. Bill the charges in
`charges_not_billed_json` once by hand. Carry over every balance in the invoices
file and every `customer_credit` row in the payments file. Purchase order numbers,
the payment wording and the tax rate and number are not in these files. The bill
run JSON on the same page has them as each bill used them.

## Recurly accounts

In Recurly, open **Analytics → Exports → Accounts**. Choose version 9 and
the account status and date range for the customers you want to move, generate the export,
and download it. Unzip it and keep the Accounts CSV. In Nectar, open
**More → Move in → Recurly accounts** as the owner or a finance operator.
Upload the UTF-8 CSV (up to 6 MB and 10,000 data rows), preview the row results,
then choose the same file again and select **Apply this exact move**. In
**Moves applied**, the importing operator or owner can resume a move in
progress or roll back its untouched records. After completion they can undo
an untouched move. Large moves can take several resume requests.
See [Recurly’s export instructions](https://docs.recurly.com/recurly-subscriptions/docs/export-overview)
and [Accounts CSV columns](https://docs.recurly.com/recurly-subscriptions/docs/accounts-export).

Nectar uses the Recurly account code as `recurly:<account_code>`. It previews
the customer name, primary account email and combined address for each
accepted row. It lists omitted columns from the uploaded CSV, including any
custom columns, additional emails and payment method references. Recurly's
tax exemption flag is reported for review. Verify the certificate and record
its reference in Nectar before billing an exempt customer.

Rows with a closure date or a parent payer require manual review in Recurly.
For accounts with a parent in older exports, use version 9 to confirm who pays.
Rows with the same account code and matching mapped values collapse.
Conflicting rows and IDs already used by another Nectar customer appear in
the preview. The journal keeps the CSV digest and mapped customer data.
Keep the original CSV in your own records. Subscriptions, catalog, invoices,
account history and payment details stay in Recurly.
