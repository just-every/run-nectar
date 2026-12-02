Nectar moves your records in from Stripe Billing and compares its own invoices
with Stripe's before you switch. It moves records, not billing: nothing is
billed twice, and card details stay with Stripe.

## Import Chargebee customers

For a billing migration, supply the site and use the dashboard file door.
It accepts the customer, product catalog and subscription downloads together
with an optional owner-reviewed staff roster. [Dashboard file instructions](https://github.com/just-every/run-nectar/blob/main/IMPORTING.md#chargebee-dashboard-files)

For the earlier unscoped customer-only door, open **Customers → Export → Download import-friendly file** with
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

For billing records, the Chargebee API capture door previews the counts for
each file and gives a reason for every skipped row. It keeps subscriptions
in shadow and shows imported invoice and credit-note history in the
customer's own portal. See the [Chargebee shadow import instructions](https://github.com/just-every/run-nectar/blob/main/IMPORTING.md#chargebee-shadow-import).

## Capture your Stripe records

With a restricted, read-only Stripe key, save each list response as JSON. Follow
`has_more` and `starting_after` until each list is complete, and merge the
pages into one `data` array:

| File | Request |
| --- | --- |
| `customers.json` | `GET /v1/customers` |
| `products.json` | `GET /v1/products` |
| `prices.json` | `GET /v1/prices` |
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

## 1. Preview

Open **More → Move in**, choose the files and press **Preview the move**. The
preview lists the new customers, products, prices, meters and subscriptions,
everything refused and why, what to check afterwards, and the capture's
coverage. It writes nothing.

What moves:

- **Customers** keep the Stripe id as their Customer ID.
- **Prices** become price versions: monthly USD prices only. Tiered, yearly,
  one-time and non-USD prices are refused with a reason.
- **Subscriptions** keep their start date, billing day, trial end, end date and
  items. A percent-off coupon becomes an approved discount; other coupons,
  Stripe tax rates and subscription schedules are listed for you to recreate.
- **Invoices** are kept read-only as the previous biller's history.

## 2. Apply

**Apply this exact move** applies only if the files still match the preview you
reviewed. Applying the same move again adds nothing. **Undo this move** removes
a batch nobody has edited or billed on; once its records are used, undo lists
what blocks it.

## 3. Shadow and cutover

Moved-in subscriptions bill nothing. Prepare a bill run for a month Stripe
already billed: the moved-in subscriptions appear as shadow drafts with a
price-by-price comparison against Stripe's invoice. When a period shows
**Reconciled**, the owner presses **Adopt** with a cutover that starts after the
last period Stripe billed; Nectar refuses an earlier one. Then turn off the
subscription's schedule in Stripe yourself.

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
