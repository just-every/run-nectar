Finance and the owner can open **Scheduled receivables export** from
**More**, **Accounts receivable**, or **Monthly financial reports**. The schedule is off
by default. Pick a day from 1 to 28 in the business billing timezone. The
daily job starts the export on or after that local day, with the previous
month as its period label. Aging uses the date on which Nectar reads the
current ledger. Each snapshot includes issued invoices from all dates and
all billing entities in the installation.

## Configure the bucket

Set the optional private Worker binding `NECTAR_RECEIVABLES_S3` to a JSON
object. For a local installation, add it to the mode-0600 `.dev.vars` file
and restart the Worker. For an existing deployed installation, use the
declared optional secret with
`rer deploy --set-secret NECTAR_RECEIVABLES_S3 --env-file /private/mode-0600.env`.
For a self-hosted Worker, pass the same binding through the runtime's private
configuration. Keep these settings with the installation's private recovery
material.

| Field | Value |
| --- | --- |
| `endpoint` | HTTPS origin of the S3 API, reachable by the Worker. A local Worker can also use loopback HTTP. |
| `bucket` | Existing private bucket that accepts path-style S3 requests. |
| `prefix` | Prefix dedicated to one Nectar installation, such as `finance/nectar-production`. Use letters, digits, underscores and hyphens in each slash-separated segment. |
| `region` | The bucket's SigV4 region. |
| `accessKeyId`, `secretAccessKey` | Credentials for this bucket and prefix. |
| `sessionToken` | Optional session token for temporary credentials. |

The bucket must support conditional `PutObject` with `If-None-Match: *` and
`HeadObject` with user metadata. Grant `s3:PutObject` and `s3:GetObject`
for this prefix. The export path is
`<prefix>/nectar-receivables/v1/YYYY-MM.json`. Keep each month's key reserved
for Nectar and manage custody and retention of published copies in the bucket.

The page shows each period's current outcome, attempt count, aging date and
object key. After an error, Nectar can retry on the next daily tick in the same
local month while the schedule is enabled. A retry can confirm an earlier
upload whose response was lost using the existing object's run ID and aging
date metadata. A conflicting object is reported as a failure. Once an upload
is attempted, retries for that period stay tied to the same destination.
Subsequent periods use the current configuration. Disabling the schedule stops
new attempts. An in-flight request may still finish. If a Worker stops before it
records the outcome, the next daily tick can identify that run as interrupted
even after the period's retry window closes. Publication is then unconfirmed.

## JSON schema, version 1

The object has top-level fields `schema_version` (integer `1`), `run_id`
(UUID string), `period` (YYYY-MM), `as_of` (YYYY-MM-DD), `captured_at`
(Unix milliseconds) and `timezone` (IANA billing timezone). Each table is
an array, including when empty. Amount fields are integers in the invoice
currency's minor unit. Fields ending in `_at` are Unix milliseconds. All
IDs, invoice numbers, dates, and currency codes are strings. A null
`billing_entity_id` identifies the installation's default business.

| Array | Fields |
| --- | --- |
| `invoices` | `id`, `number`, `customer_id`, `billing_entity_id`, `issue_date`, `due_date`, `currency`, `total_cents` (includes tax), `tax_cents` |
| `credits` | `id`, `invoice_id`, `amount_cents`, `applied_cents`, `issued_at` |
| `allocations` | `id`, `invoice_id`, `payment_id`, `amount_cents`, `allocated_at` |
| `write_offs` | `id`, `invoice_id`, `amount_cents`, `approved_at` |
| `write_off_recoveries` | `id`, `invoice_id`, `write_off_id`, `allocation_id`, `amount_cents`, `recorded_at` |
| `carried_credit_applications` | `id`, `invoice_id`, `credit_id`, `amount_cents`, `applied_at` |
| `goodwill_credit_applications` | `id`, `invoice_id`, `grant_id`, `amount_cents`, `created_at` |
| `allocation_reversals` | `id`, `invoice_id`, `allocation_id`, `amount_cents`, `occurred_at` |

Join on `invoice_id = invoices.id`. Start with `total_cents`. Subtract
applied credits, allocations, executed write-offs, and both kinds of credit
application. Add back write-off recoveries and allocation reversals. A
write-off recovery carries its own allocation, so both rows contribute.
Keep positive balances. Age each from `due_date` to `as_of` in calendar
days: current (zero or less), 1–30, 31–60, 61–90, and over 90. Sum within
each currency, and group on `billing_entity_id` for entity-level aging. For a
USD-only company, compare the native invoice contributions
with **Accounts receivable** on the snapshot's aging date. The in-app report
can also include moved-in history. Use the invoice IDs to open the original
records at `/app/invoices/<id>`.

Load the JSON into a BI tool or warehouse using the schema above. For
installation recovery, use the separate [backup and restore](/docs/backup-and-restore)
workflow with a `.rer` archive. Nectar has no importer for these S3 snapshots.
Snapshots contain typed native financial facts and stable IDs. Customer
names and contacts, invoice descriptions, payment evidence, approval notes
and imported source documents stay in Nectar.
