# Moving in from a previous biller

## Chargebee dashboard files

Download **Download import-friendly file** from the unfiltered Customers and
Subscriptions pages and from **Settings → Import & Export Data → Export data →
Product Catalog**. Use the same Product Catalog 2.0 site for all three. The
business timezone in Nectar must match the site timezone. The site name is
the part before `.chargebee.com`. [Chargebee export formats](https://www.chargebee.com/docs/billing/2.0/data-operations/bulk-operations#export-data)

Open **Move in → Move in from Chargebee → Chargebee dashboard files**, or POST
the following JSON to `/api/nectar/import.preview` in an owner or finance
operator session. Each base64 value encodes the exact downloaded bytes.
Extracted CSV files use the same file object. For an extracted catalog, use
`items` and `item_prices` in place of `catalog`. A single CSV or ZIP can also
go under `dashboard`. Submit related customers, catalog and subscriptions
together so the preview can check the price, quantity, currency and owner of
each subscription.

```json
{
  "source": "chargebee",
  "site": "cedar",
  "timezone": "America/New_York",
  "customers": { "filename": "customers.zip", "base64": "..." },
  "catalog": { "filename": "catalog.zip", "base64": "..." },
  "subscriptions": { "filename": "subscriptions.zip", "base64": "..." },
  "staff": { "filename": "team.csv", "base64": "..." }
}
```

The receipt reconciles every CSV including extra sheets. Inspect `rejected`
and `attention` before posting the same body and its `fingerprint` to
`/api/nectar/import.apply`. Resume an applying job with `import.job`. The
journal retains the checked CSV members and the digest of each uploaded file.
The intake accepts 2,000 rows per CSV and 6 MB of expanded data per preview.
Monthly USD flat-fee and per-unit subscriptions retain their service dates,
quantities and collection setting in shadow. Chargebee continues billing
through the move. For invoice, credit-note and payment history, include the
corresponding API-list JSON files under `invoices`, `credit_notes` and
`transactions` alongside the dashboard files. Include a `manifest` file as
described below, listing only the accompanying API-list files with their
complete counts and the same site. The preview checks these records against
the uploaded customers, subscriptions and prices in the same job. Display-oriented report CSVs without an import-friendly mapping appear
on the receipt with a reason.

### Staff roster

Chargebee documents staff under **Settings → Team Members**. Its documented
billing downloads cover customers, subscriptions and catalog. For staff, the
owner or their agent supplies a CSV of site-wide team members from that page.
The `staff` field is optional and requires an owner session with the ordinary
access-management MFA check. The following is a Nectar roster format.
[Chargebee team members](https://www.chargebee.com/docs/billing/2.0/site-configuration/account_settings)

```csv
Email,Name,Role,Status
lee@example.test,Lee,Finance Executive,Active
```

Finance Executive maps to Accountant, Customer Support to Support, and Sales
Manager to Sales. The preview shows the destination role. For a different
reviewed role, add the optional `Nectar Role` column with one of `accountant`,
`collections`, `sales`, `support`, `developer` or `finance`. Use only a
site-wide access assignment the owner intends to grant. Entity-limited
access and ownership transfers require separate decisions. Pending, inactive,
unmapped and conflicting identities receive row-specific reasons. An admitted
member is active and can use ordinary Nectar sign-in. The move sends no
invitation or sign-in message and imports no passwords or sessions.

### Customer identity across files

Use the same `site` for every dashboard submission and API capture. A scoped
`chargebee_customers` CSV also uses the billing customer identity. Equal source
IDs from different sites stay separate. Changed billing facts require review.
Earlier customer-only uploads without a site still support replay and undo.
When an unscoped ID overlaps a billing capture, the receipt identifies the
ambiguity. If the earlier job is untouched, undo it and resubmit its CSV
with the verified site. Nectar never selects a site from a matching email.
[Customer-only CSV guide](docs/move-in.md#import-chargebee-customers)

### Carry over a Chargebee customer category

Set **Customer category label** in **Business and tax**. Preview the customer
CSV, review **Fields kept only in the original CSV**, apply the customer move
and copy its **Move ID** from the journal. Choose the exact custom-field
header whose values belong in the named category. The local owner can run
this command from the running installation checkout with Python 3.

```sh
python3 scripts/chargebee-categories.py "$ORIGIN" "$MOVE_ID" 'customer[cf_route]'
```

Use the loopback origin printed by `rer dev`. The command reads the retained
original, matches its source IDs to moved-in customers and lists each proposed
ID and value. To accept those rows, repeat the command with the displayed
`--apply DIGEST`. Each write preserves the other metadata and checks its
revision. After an interruption, preview again and review the remaining rows.
Blank cells and matching values are skipped. A conflicting category or duplicate
ID with competing values needs individual review on the customer record.

The command handles a completed CSV move where every distinct customer ID was
imported in that job. Reconcile skipped or rejected accounts separately. Each
applied category is a customer edit, so the move journal blocks undo from then
on. The owner can still use the original CSV to reconcile the result.

## Stripe Billing

The Stripe Billing adapter reads Stripe Billing records the owner captures
from the Stripe API and brings them in through Base's import kit: a preview
that writes nothing, an apply bound to the exact preview, a journal with the
original files retained, and undo. It moves records, not billing: moved-in
subscriptions are compared with Stripe in shadow and bill nothing until the
owner adopts each one.

[Chargebee capture instructions](#chargebee-shadow-import) are below.

## What to capture from Stripe

With a restricted, read-only Stripe key, save each list response as JSON
(follow `has_more`/`starting_after` until the list is complete, and merge the
pages into one `data` array):

| File | Request |
| --- | --- |
| `customers.json` | `GET /v1/customers` |
| `products.json` | `GET /v1/products` |
| `prices.json` | `GET /v1/prices` |
| `subscriptions.json` | `GET /v1/subscriptions?status=all&expand[]=data.discounts` (items are included) |
| `invoices.json` (optional, needed for shadow comparison) | `GET /v1/invoices` |
| `credit_notes.json` (optional, needed for captured credit-note continuation) | `GET /v1/credit_notes` |
| `meters.json` (needed for metered prices) | `GET /v1/billing/meters` |
| `manifest.json` | written by you: `{"source": "stripe", "captured_at": "…", "files": {"customers": {"count": N, "has_more": false}, …}}` |

Every file in the manifest must contain exactly the declared number of
records and `has_more: false`; otherwise Nectar refuses the capture as
incomplete. `tests/fixtures/stripe/` holds an invented example in this shape.

## How records map

- **Customers** keep the Stripe id as their customer id, so usage files can name them. `tax_exempt` `exempt` or `reverse` becomes an exemption referencing it. A customer already in Nectar under that id is kept, and its history attaches to it.
- **Products** keep the Stripe id as their code. **Billing meters** become meters named by their `event_name`.
- **Prices** become price versions in creation order. Monthly USD per-unit prices only: licensed prices become flat (seat when any subscription uses a quantity other than one, or when `metadata.nectar_kind` says so), metered prices become per-unit prices on their meter. `unit_amount_decimal` cents keep up to four decimal places of a cent. Tiered, non-monthly, one-time and non-USD prices are refused with a reason.
- **Subscriptions** keep their start date, billing day (from `billing_cycle_anchor`, in the business's timezone; days 29–31 are refused), trial end, end date, collection method and up to six items with quantities. A percent-off coupon becomes an approved contract discount over its dates; other coupons, Stripe tax rates and subscription schedules are listed to recreate in Nectar. `incomplete`, `incomplete_expired` and `paused` subscriptions are refused.
- **Invoices** (except drafts) are kept read-only as the previous biller's history, line by line with each line's price and period, and discounts as one line.
- **Credit notes** retain issued/void USD source numbers, references and amounts as read-only history. Include the credit note's invoice and matching customer in the capture. They appear in the number register, without changing invoice balances or shadow comparisons. Credit tax breakdowns are not retained; the register leaves those fields empty.

## Preview, apply, undo

1. **Preview** (More → Move in) shows what would be created, what is refused and why, what to check afterwards, and the capture's coverage. Nothing is written.
2. **Apply** re-reads the same files and applies only if the result still matches the reviewed preview's fingerprint. Applying the same preview again adds nothing. Each batch is checked against the current session's role in the same database transaction that writes it.
3. **Undo** removes a batch whose records nobody has edited or built on. Once a moved-in record is part of a bill run, has usage, payments or edits, undo lists the blockers and refuses. A document selected for numbering continuation also blocks undo, including when only its credit-note series has been selected.

## Shadow, then cutover

Prepare a bill run for a month Stripe already billed. Moved-in subscriptions
appear as shadow drafts with a price-by-price comparison against Stripe's
invoice lines for the same period; they cannot be approved. When a period
agrees, the owner adopts the subscription under Move in, choosing a cutover
that starts a period after the last one Stripe billed; Nectar refuses any
earlier cutover and never drafts a period before it. Then turn off the
subscription's schedule in Stripe yourself. Card details stay with Stripe;
Nectar collects nothing.

## Captured numbering (MOVE-011, partial)

The owner opens **Number register** at `/app/numbering` and chooses the
document kind (invoice or credit note) and scope (business or customer).
Continuing a retained source preserves its exact prefix and minimum suffix
width, including multipart credit numbers such as `C9E0C52C-0036-CN-01`.
The ordinary governed credit door then uses the next number. An unused new
series starts at 1. Customer sequences take precedence for that customer;
invoice and credit-note sequences remain independent. A collision or refused
approval consumes no number.

The accountant can export the combined imported/native register and internal
gap ranges as CSV. A capture is not live verification of Stripe's numbering
settings. Live configuration, multiple-entity routing and the complete real
Stripe sandbox acceptance remain open under MOVE-011.

## Chargebee shadow import

Save the [Chargebee Product Catalog 2.0 API v2 bulk list responses](https://apidocs.chargebee.com/docs/api/list-ops)
from one site. Follow each response's `next_offset` until the last page.
Save one JSON file per endpoint containing its original wrapped objects in a
`list` array. Leave out the consumed `next_offset`. Include deleted records
where the endpoint supports `include_deleted` if you need them on the receipt.
The dashboard file door above accepts the import-friendly CSV and ZIP formats
for customers, catalog and subscriptions.

| File | Chargebee request | Nectar destination |
| --- | --- | --- |
| `customers.json` | `GET /api/v2/customers` | Billing customers |
| `item_prices.json` | `GET /api/v2/item_prices` | Price versions |
| `subscriptions.json` | `GET /api/v2/subscriptions` | Shadow subscriptions and their items |
| `invoices.json` | `GET /api/v2/invoices`, with all `line_items` | Read-only numbered invoice history |
| `items.json` (optional) | `GET /api/v2/items` | Catalog products, including archived items |
| `credit_notes.json` (optional) | `GET /api/v2/credit_notes` | Read-only numbered credit history |
| `transactions.json` (optional) | `GET /api/v2/transactions` | Read-only payment and refund evidence |
| `coupons.json` (optional) | `GET /api/v2/coupons` | Receipt for manual discount and redemption mapping |
| `unbilled_charges.json` (optional) | `GET /api/v2/unbilled_charges` | Receipt for reconciliation at cutover |
| `usages.json` (optional) | `GET /api/v2/usages` | Receipt for manual meter mapping |

Supply `manifest.json` with the original row count for each supplied file,
including repeated rows. When known, give the Chargebee site's IANA timezone
and configure the same timezone in Nectar. Use the site name from
`your-site-name.chargebee.com` in lowercase and keep it stable across captures.

```json
{
  "source": "chargebee",
  "site": "your-site-name",
  "timezone": "America/New_York",
  "files": {
    "customers": { "count": 1, "has_more": false },
    "item_prices": { "count": 2, "has_more": false },
    "subscriptions": { "count": 1, "has_more": false },
    "invoices": { "count": 1, "has_more": false }
  }
}
```

Open **More → Move in → Move in from Chargebee** and select the files. Preview
lists per-file input, carried and not-carried counts, with a reason and row
for each skipped record. Identical copies count once. Conflicting copies
must be resolved in the source capture before it can be applied. Fields that
only survive in the retained originals are listed by record. File links in
metadata stay in the originals and are never fetched.

An agent in an authorized owner or finance operator session can POST to
`/api/nectar/import.preview` with `source: "chargebee"` and each file as
`{"filename":"customers.json","base64":"…"}` under its base name, such as
`customers` or `manifest`. Preview writes nothing. Save its `receipt`,
`rejected` and `attention` alongside your rehearsal record. POST the same
fields and the reviewed `fingerprint` to `/api/nectar/import.apply`. If apply
returns an applying job, POST `{"job":"…","action":"resume"}` to
`/api/nectar/import.job` until completed. Applying the exact reviewed files
again returns the same job. The operator journal supports continuation or undo
while the records are untouched. The owner can download the original files.

Chargebee customer and subscription external IDs use
`chargebee:<site>:<source-id>`. Invoices and credit notes keep their displayed
numbers. Customers see their own captured invoice and credit-note summaries
in an authorized portal session. The import creates no portal session or
operator identity, queues no mail, and leaves Chargebee in charge of billing.
The owner can supply a staff roster through the dashboard file door. Stored payment methods remain with Chargebee.

Include `items.json` to identify metered products and carry their catalog
names and archive status. Nectar supports monthly USD flat-fee and per-unit plan and add-on prices in
integer cents, with billing anchors from day 1 through 28. Archived products
and retired prices are retained with their lifecycle status. Annual and
metered prices, paused subscriptions and contract price overrides appear
with reasons in the receipt. Credit notes retain the numbered document
and totals, including the sum of Chargebee's tax components and the available
credit. Allocation details and credit lines stay in the original. The preview
flags split or partly allocated invoice payments, consolidated invoices across
customers, and recurring terms Nectar cannot reproduce, including free units
and finite billing cycles.
Payments and refunds are evidence and do not post to Nectar's native ledger.

Under **Billing**, prepare a bill run for a completed service month. Open
the **Shadow drafts** section and select a draft to compare each price line,
tax and invoice total. Choose a month covered by one captured tax-exclusive
invoice containing full-period, undiscounted recurring lines for one
subscription. A full period runs between midnights in the Nectar business
timezone. Nectar accepts both a line ending at the next midnight and an
inclusive end one second before it. Chargebee
continues to handle billing and collection while the imported subscriptions
stay in shadow.
