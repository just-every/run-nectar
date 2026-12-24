# Moving in from a previous biller

Coming from Paddle, where Paddle is the seller and pays the sales tax: read
[Coming from Paddle](docs/from-paddle.md). It names the files to capture, what
stays behind, and when to stay.

Before cutover or a move back, [check for held accounts](docs/backup-and-restore.md#bill-from-another-service).
Keep automatic billing and charging paused for them in both services. A
shadow match does not settle missing usage evidence, uncertain credits or
an unfinished import. Use a bulk start only if all included accounts are clear.

## Chargebee customers

Use Chargebee’s [Customers import-friendly CSV export](docs/move-in.md#import-chargebee-customers).
Owners and finance operators can also POST `import.preview` with
`{"source":"chargebee","chargebee_customers":{"filename":"customers.csv","base64":"..."}}`,
then POST `import.apply` with the same fields and the reviewed `fingerprint`.
Use the ordinary `imports` and `import.job` doors for the journal and undo.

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
| `prices.json` | `GET /v1/prices?active=true` and `GET /v1/prices?active=false`: customers go on paying archived prices, which Stripe leaves out of its list. A plan you deleted is in neither: add the `price` object of each subscription item that names it |
| `coupons.json` (needed when any subscription has a discount) | `GET /v1/coupons?expand[]=data.applies_to`. A coupon you deleted is not listed: it is read from the subscription |
| `subscriptions.json` | `GET /v1/subscriptions?status=all&expand[]=data.discounts.source.coupon` (items are included) |
| `invoices.json` (optional, needed for shadow comparison) | `GET /v1/invoices` |
| `credit_notes.json` (optional, needed for captured credit-note continuation) | `GET /v1/credit_notes` |
| `meters.json` (needed for metered prices) | `GET /v1/billing/meters` |
| `manifest.json` | written by you: `{"source": "stripe", "captured_at": "…", "files": {"customers": {"count": N, "has_more": false}, …}}` |

Every file in the manifest must contain exactly the declared number of
records and `has_more: false`; otherwise Nectar refuses the capture as
incomplete. `tests/fixtures/stripe/` holds an invented example in this shape, and
`tests/fixtures/stripe-company.mjs` writes a whole invented company with 220
customers.

Each file may be up to 6 MB; Nectar names the file that is larger. A year of
invoices for a few hundred customers is more than that, so a larger book moves in
[parts](#a-book-larger-than-one-capture). To bring less history instead, capture
recent months and add the `latest_invoice` of every subscription whose last bill
is older, such as a yearly one: that invoice proves its price and shows when it renews.

### A book larger than one capture

Cut the book by customer. Each part is a capture of its own, with its own
manifest and counts: every product, price, coupon and meter, and one group of
customers with all of their subscriptions, invoices, credit notes, payments,
refunds and disputes. Preview and apply the parts one after another. A later part
finds the catalogue already here and adds only its customers.

Keep a part to about 250 invoices and 2 MB, so it fits the memory and CPU of one
Cloudflare request. While applying a reviewed move, use the returned
`next` to continue until the state is `completed`. For an undo or rollback,
[read the journal](#undo-after-an-erasure) before each step. Never follow a
Finish instruction automatically.

A licensed price is sold by the seat when some subscription has a quantity other
than one, and that subscription may be in another part. Name those prices in
every part's manifest, or a later part is refused with `source_id_content_conflict`:

```json
{
  "source": "stripe",
  "captured_at": "2026-11-03T14:00:00Z",
  "seat_prices": ["price_team_monthly"],
  "files": { "customers": { "count": 100, "has_more": false } }
}
```

`seat_prices` is optional. It must be a list of ids that are in `prices.json`;
subscriptions in the part itself still count as before. `splitCapture` in
`scripts/stripe-move/parts.mjs` cuts a capture this way and finds the seat prices.
Undo the parts in the reverse order: the first one owns the catalogue.

> **No real book has been moved yet.** Every move so far was of an invented company.
> Rehearse on a separate installation first. [Move in](docs/move-in.md) says what is
> still open, and has the one command that captures, rehearses and compares a whole
> book.

## How records map

- **Customers** keep the Stripe id as their customer id, so usage files can name them. `tax_exempt` `exempt` or `reverse` becomes an exemption referencing it. A customer already in Nectar under that id is kept, and its history attaches to it.
- **Products** keep the Stripe id as their code. **Billing meters** become meters named by their `event_name`.
- **Currency**: everything moves in the currency the business is set up with (USD, CAD, EUR, GBP, AUD or NZD). Prices, coupons, invoices, payments and credit notes in another one are refused with a reason and stay in Stripe; nothing is converted.
- **Tax-inclusive amounts** are not separated. A subscription of a taxed customer whose price or tax rate is inclusive, and an invoice whose tax is inclusive, stay in Stripe, because Nectar adds tax on top.
- **Prices** become price versions in creation order. Per-unit prices with a day, week, month or year interval: licensed prices are billed at the start of their period and metered ones after it, as in Stripe. Licensed prices become flat (seat when any subscription uses a quantity other than one, when the manifest names the price in `seat_prices`, or when `metadata.nectar_kind` says so), metered prices become per-unit prices on their meter. `unit_amount_decimal` cents keep up to four decimal places of a cent. Tiered and one-time prices are refused with a reason.
- **Subscriptions** keep their start date, billing day (from `billing_cycle_anchor`, in the business's timezone; days 29–31 keep their date and fall on the last day of a shorter month), trial end, end date, collection method and up to six items with quantities. A percent-off or amount-off coupon becomes an approved contract discount until the renewal at which Stripe stops it. A customer's own discount applies when the subscription has none. Without `coupons.json` a discount named only by its coupon id cannot be read, and that subscription is refused rather than moved at full price. A trial records whether Stripe holds a payment method; without one it ends unpaid. Stripe tax rates and subscription schedules are listed to recreate in Nectar. `incomplete`, `incomplete_expired`, `paused` and paused-collection subscriptions are refused, as are items with different intervals.
- **Balances, metadata and custom invoice fields** are not carried. The preview names each customer and value under `attention`: credit to grant with `balance.prepare`, a debt to collect, and what the business wrote on the customer, such as a purchase order number or a request not to be mailed.
- **Customers Stripe does not tax** are named when the business declares a rate. Preview and apply with `untaxed_reference`, the reason in your words, to import them as exempt under it. A person confirms that tax position.
- **Invoices** (except drafts) are kept read-only as the previous biller's history, line by line with each line's price and period, and discounts as one line.
- **Credit notes** retain issued/void source numbers, references and amounts as read-only history. Include the credit note's invoice and matching customer in the capture. They appear in the number register, without changing invoice balances or shadow comparisons. Credit tax breakdowns are not retained; the register leaves those fields empty.

## Preview, apply, undo

1. **Preview** (More → Move in) shows what would be created, what is refused and why, what to check afterwards, and the capture's coverage. Nothing is written.
2. **Apply** re-reads the same files and applies only if the result still matches the reviewed preview's fingerprint. While it answers `applying`, send the `next` it names until it answers `completed`. Applying the same preview again adds nothing. Each batch is checked against the current session's role in the same database transaction that writes it.
3. **Undo** removes a batch whose records nobody has edited or built on. Once a moved-in record is part of a bill run, has usage, payments or edits, undo lists the blockers and refuses. A document selected for numbering continuation also blocks undo, including when only its credit-note series has been selected.

### Undo after an erasure

Erasing a moved-in customer keeps the records the law or an open bill needs, and
those records can still use the prices, products and meters of the move. Undo then
refuses with `undo_blocked` before it removes anything, and the move stays complete.
A later move, or a record made here that uses a moved-in one, blocks it the same way.
A move whose erased customer shares nothing with the kept records can still be undone.

Before undo, check **More → Move in → Move journal** and the move's
`blockers` in `GET /api/nectar/imports`. Each blocker names a record and a reason
to stop. `cause: "erasure"` identifies a link to records kept after erasure.
The check can stop at edits or later use before looking for other references.
A note and a rename can hide a third customer's usage control from this list.
Never use the count as an inventory or treat an unlisted record as safe to remove.
Keep a blocked completed move intact. If undo is available, start with the latest move.

An undo that stops because records are now in use stays `undoing`. When the
journal offers `finish`, review the counts to remove (`remove`) and the records
to keep with their reasons (`keep`). Then press **Finish this undo**, or send
`import.job` with `job` set to the move ID, `action: "finish"`, that `fingerprint`
and `confirm: true`. Read the journal again after each step. The undo ends at `undone`.

- Only what you read is done. On `undo_changed`, nothing was removed in that step.
  Read the journal again before confirming a new review.
- The person who applied the move finishes it. The owner can also finish a Recurly customer move.
- Kept records become ordinary records here, and `kept` counts them. This cannot be
  reversed, and a finished undo does not remove them later.
- Nothing erased comes back. Files that still name an erased customer are refused with
  `erased_import_source`.
- `finish` is not offered for a complete move. Keep that move.
- Never return to an older Worker after using Finish. An older Worker can refuse
  erasure of a kept customer or access to the original files.

### Rollback of a partial Recurly move

Migration `0202_finish_stopped_undo.sql` adds storage for undo decisions.
Apply it after `0200_report_parts.sql` and `0201_numbering_source_expiry.sql`
as part of [the 0.1.49 upgrade](UPGRADING.md#moving-from-0148-to-0149).
Frozen reports, numbering captures and existing job policies stay intact.
Only new Recurly jobs start with support for retaining conflicts during rollback.

- For `rolling_back` **with a review**, the original operator or owner checks
  `finish.keep` and `finish.remove`, then confirms **Finish this rollback**
  with the same API fields as above. Each decision covers up to 250 customers to keep.
  Check the journal for further reviews (`more`) and progress to `rolled_back`.
- For an **older strict** `rolling_back` job with blockers and **no review**,
  there is no Finish option. Preserve the database, move and erasure journals
  and job ID.
  Escalate with just the ID to the maintainer for shared import-kit support.
  Do not retry, reimport, request erasure, edit its state
  or bypass month close. The month stays open until the job is resolved.

## Shadow, then cutover

`GET /api/nectar/shadow/check` rates the last period Stripe billed for every
moved-in subscription, compares it with Stripe's own invoice, and answers `ready`,
`held` with its reasons, or `ending`, with the totals that arrived, the invoices and
disputes that stay open in Stripe, and a `plan`. The owner starts everything that is
ready with `subscription.adopt` and that `plan`; a changed plan starts nothing. Each
one starts at its next renewal, never in a period Stripe billed. Set the same
subscriptions to cancel at period end in Stripe yourself, then send a fresh
`subscriptions` list to `shadow.handover`: it names every subscription both sides
would bill, or neither. Neither read changes anything.

`/app/import/switch` replays a whole past period, the last full month in the files
unless `from` and `to` say otherwise, and shows every Stripe bill beside what Nectar
would have billed. An agent reads the same with `nectar.switch.preview`.

A bill run for a month Stripe billed still shows the shadow drafts with a
price-by-price comparison; they cannot be approved. A subscription can also be
adopted on its own with `subscription` and `cutover_start`. Card details stay with
Stripe. See [Move in](docs/move-in.md#the-change-over) for the whole order.

A book imported before intervals were carried billed fixed prices after the period.
Undo that import and move in again before adopting anything from it.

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

Capture the following Product Catalog 2.0 list responses from one Chargebee
site. Follow each response's `next_offset` until the last page. Combine each
endpoint's results into one JSON object with a `list` array of the original
wrapped records. Omit `next_offset` from the merged files.

| File | Request |
| --- | --- |
| `customers.json` | `GET /api/v2/customers` |
| `item_prices.json` | `GET /api/v2/item_prices` |
| `subscriptions.json` | `GET /api/v2/subscriptions` |
| `invoices.json` | `GET /api/v2/invoices`, including each invoice's `line_items` |
| `coupons.json` (needed when any subscription has a coupon) | `GET /api/v2/coupons` |

Add `manifest.json` with the actual count of rows in each file. For example:

```json
{
  "source": "chargebee",
  "site": "your-site-name",
  "files": {
    "customers": { "count": 1, "has_more": false },
    "item_prices": { "count": 2, "has_more": false },
    "subscriptions": { "count": 1, "has_more": false },
    "invoices": { "count": 1, "has_more": false }
  }
}
```

Use the site name from `your-site-name.chargebee.com` in lowercase and keep
it the same on subsequent captures. Nectar scopes imported IDs and invoice
references to that site. An invoice retains its original displayed number.

Open **More → Move in → Move in from Chargebee**. Upload the files, review
the coverage, rejected records and fields kept only in the original files,
then select **Apply this exact move**. A large book lands in several steps: press
**Continue this move** in the journal until its state says Completed.
For the JSON API, send `source: "chargebee"` with both `import.preview` and
`import.apply`. Use the reviewed fingerprint for apply. Applying it again
returns the same job. The owner can download the original files from the
journal, and the batch can be undone while its records are untouched. A
capture that changes a previously imported source record requires a separate
review. Undo the earlier batch first if its records are still untouched.

What moves, and what stays in Chargebee with a reason beside it:

- **Prices**: flat-fee and per-unit plan and add-on prices in whole cents, every
  so many days, weeks, months or years, billed at the start of the period as
  Chargebee does. Tiered, volume, metered and one-time prices stay. A price a
  customer agreed that differs from the list price (`unit_price`) becomes one
  further version of that item price.
- **Currency**: USD, CAD, EUR, GBP, AUD and NZD. Each customer is billed in the
  currency of its running subscriptions. Nothing is converted.
- **Subscriptions**: active, in trial, not renewing, cancelled and future ones,
  with their billing day, including the 29th to 31st. Paused ones stay. An item
  whose period differs from the subscription's keeps that subscription there.
- **Coupons and discounts**: a percentage or an amount off the whole invoice,
  for good or until a date, and a percentage off one item. One Nectar cannot
  keep exactly keeps the subscription in Chargebee, so nobody loses a discount.
- **Other people who get a customer's bills**: a contact that is switched on and
  gets the bills in Chargebee gets a copy of each bill here (`billing_cc`). Such
  a contact cannot sign in to the customer's page. The check names each address.
- **Left behind and named first under Check after the move**: credits, refundable
  credits and overpayments with their amount, unbilled charges, scheduled
  changes, contract terms, purchase order numbers, days to pay, and your own
  custom fields and metadata with their value, because an agreed price often
  stands only there.

Customer and subscription external IDs use `chargebee:<site>:<source-id>`.

Under **Billing**, prepare a bill run for the month in which the last period
started. Open the **Shadow drafts** section and select a draft to compare each
price line, discount, tax and invoice total. Choose a month covered by one
captured tax-exclusive invoice whose recurring lines all bill the same full
period of one subscription. One-time charges on that invoice are named and left
out. Nectar accepts both a line ending when the next period starts and an
inclusive end one second before it. Chargebee
continues to bill and collect until the owner starts a subscription here.

### The change-over from Chargebee

1. `GET /api/nectar/shadow/check` (add `?source=chargebee` when Stripe
   subscriptions wait here too), or **Check what can start here from Chargebee**,
   rates the last whole term Chargebee billed for every subscription, compares it
   with Chargebee's invoice and answers `ready`, `held` with its reasons, or
   `ending`. It gives the first invoice of each one here, the totals per currency
   and month, the invoices still to be paid in Chargebee, and a `plan`. It writes
   nothing. An agent's own credential cannot read this check: a signed-in person
   opens it and hands on what it says. To compare the bills itself, the agent reads
   `GET /api/nectar/subscriptions/ID/upcoming?period=YYYY-MM` for the month of each
   renewal; that also works before anything has started here.
2. Check [account holds](docs/backup-and-restore.md#bill-from-another-service)
   before the owner uses `subscription.adopt` with that `plan`. Each cleared
   subscription starts at its next renewal, never in a term Chargebee billed.
   If the shadow comparison flags a change such as seats added during
   the term, resolve the difference and compare the first bill. Only then consider an individual start with
   `subscription`, `cutover_start` and `acknowledge_unreconciled`. Never
   use that flag to bypass an unresolved account hold.
3. The same day, cancel each started subscription in Chargebee **at the end of its
   term**, so Chargebee sends no renewal. Nectar does not do this for you. The
   customer keeps the term already paid for.
4. Capture `subscriptions.json` again and give it to **Check who bills whom** on the
   Move in page, or send it to `shadow.handover`. It names every subscription both
   would bill, or neither. Repeat until `clear` is true.
5. Verify unused credits against the numbered notes, approved and pending
   adjustments and earlier transfers. Use `balance.prepare` once for each
   confirmed balance before the next bill and clear it in Chargebee.
   Check whether the credit was applied automatically on issue. Apply it
   only if it remains available and due. Record purchase order numbers
   and payment terms on the customer.
6. Leave open Chargebee invoices to be paid there. Saved cards and bank mandates
   stay with Chargebee and its payment gateway, and Nectar charges none of them by
   itself: tell the customers who used to be charged that they now pay each
   invoice here, by its payment link (US dollars only) or by a transfer. Save your
   bank details under **How customers pay you** in **Business and tax** before you
   approve the first one: a bill keeps the details it was approved with.

To go back, [reconcile the account](docs/backup-and-restore.md#bill-from-another-service)
before resuming in Chargebee. For a cleared subscription before its first
bill here, coordinate withdrawing the cancellation in Chargebee with ending
the subscription here on its cutover date. Use **Undo this move** only for
an untouched import.
