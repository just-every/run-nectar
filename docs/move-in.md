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

## Members who must agree again: PayPal and a sheet

A PayPal subscription cannot be moved: only the member can give another service
leave to charge them. Nectar does not read PayPal's report or your sheet. Each
member joins through a link instead, and PayPal keeps charging until then.

1. **List who really pays.** Match the sheet with PayPal's activity report.
   What PayPal last charged is the member's price, and the day it charges next
   is their first day here. The sheet alone can be wrong about both.
   Before the first letter, set **Payment terms (days)** to 0 under **Business and
   tax**; it starts at 30, and then every card would be charged a month late.
   Under **Billing**, the owner can turn on **Automatic clean invoices**: each
   bill is then made on the member's own day, and nobody has to remember it.
2. **Prepare one link for each price**, old prices included, with
   `billing_timing: "advance"` and `start_within_days: 31`
   ([request and fields](https://github.com/just-every/run-nectar/blob/main/API.md#prepare-an-offer-and-its-payment-link)).
   The owner approves each one.
3. **Write to each member** with the link for their price and the day PayPal
   charges next: `LINK?renews=2027-01-20`. When that day has passed, the page
   offers the next monthly day by itself. Nothing is charged for days they
   already paid PayPal for. Without `?renews=` the page starts today. Say that
   both boxes on the page are needed: the second one lets you charge the card for
   later bills. Whoever leaves it empty is asked once more on the page they
   finish on, and only there. Say also that they come back from the card page and
   are done when it says **Your subscription is ready**; if it shows **Verify
   checkout and finish**, they press that first.
4. **Cancel the PayPal subscription as soon as the member has joined**, and in
   any case before their first day here (`start_date`). A signup that is still
   open is not a member yet. Cancel in PayPal; Nectar cannot. Leave the others
   alone: they keep paying as before.
5. **Read who joined** and write again to those who did not. A member who joins
   with another address looks like someone new, so compare names too.
6. **Bill and charge as the days come.** Nectar takes no money by itself. A
   bill run drafts only the bills whose day has come. Without automatic clean
   invoices, prepare the month again on each later day; the owner approves and
   finalizes the drafts. Then the owner
   [charges the saved cards](/docs/receivables#charge-saved-cards) from one list.

Before each list, compare it with a new PayPal report. The agent prepares each
of these answers and the owner approves it:

| What happened | What to do |
|---|---|
| PayPal took the month after the member had joined | Cancel PayPal the same day. Credit the whole card bill (`invoice_credit`) before the list is charged: the member pays from the next month. |
| The second box was empty and the finish page is gone | Close the signup before its first day (`subscription_cancel`, `immediate`): no bill is made. An address that already has a record is refused at the end of a signup, so a person first changes the billing email on the old record. Then send the link again. |
| A member says they joined twice | A second signup with the same address is refused and never charged. With another address it stands: close one of the two. |
| The card was declined | Prepare [a pay page for that bill](https://github.com/just-every/run-nectar/blob/main/API.md#take-a-one-time-payment-from-an-existing-customer). It takes one payment and does not replace the saved card. |
| A member wants to go back to PayPal | Close the signup before its first day: no bill is made. If their PayPal subscription is already cancelled, it cannot be started again, and they have to agree to a new one there. |
| A member never answers | Leave PayPal alone. They keep paying there, and ending it would lose them. |

Past payments, joining dates and notes stay in your files. Free members need no
record here.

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
