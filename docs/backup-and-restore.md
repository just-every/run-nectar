## Downloads

**More → Exports** downloads, for your records or your accountant:

- issued invoices, payments, usage events and subscriptions as CSV,
- the invoices that came over from an earlier biller as CSV,
- customers as CSV, including their current category in `metadata_json`,
- current metadata for six record types as CSV, with an optional exact key and value filter,
- any bill run as one JSON document with every invoice's lines, calculation
  inputs, fingerprint, approval and issue events.

## Bill from another service

Before you leave, stop automatic bills and automatic charges here, then take the files,
so no period is billed twice or missed. Compare the new service's first month with
**Billing → Month → Prepare draft** before you change over. These CSV files carry what
it needs:

- `subscriptions.csv`: plan (`product_name`, `price_name`), price, quantity, currency,
  `discounts_json` and how often each is billed (`billing_interval_count` times
  `billing_interval`). `bill_day` is the day of the month a customer pays; `anchor_day`
  stops at 28. `billed_through` is the first day no bill covers yet, so the new service
  starts there; when it is empty, start at the later of `cutover_start` and `item_from`.
  Skip rows whose `end_date` or `item_to` has passed, and
  trials whose `trial_end` has passed with `none` in `trial_payment`: no card was ever
  given for those.
- `customers.csv`: name, billing email, address, `contacts_json`, `payment_terms_days`,
  `purchase_order`, `language` and tax status. `goodwill_credit` is credit not yet used:
  take it off the next bill. `stripe_customers_json` names the Stripe account and
  customer Nectar charges. `charges_not_billed_json` holds what you added and have not
  billed yet: bill it once by hand. A charge there with `not_on_invoice` was closed with
  that invoice by a version before 0.1.44 without being a line on it.
- `earlier-invoices.csv`: past bills from the service you came from.
- `invoices.csv` and `payments.csv`: what each customer still owes, what was sent back
  (`refunds_json`) and money you hold for them (`unallocated`).

Saved cards stay in your Stripe account. A service that charges through the same account
can use them; with any other, ask Stripe to transfer them first. These files also leave
out subscriptions that a move refused, and mail texts.
Each bill's PDF is on its own page. Customers' sign-ins and links to bills do not move,
and Nectar's own archive below opens only in Nectar.

## Save the whole installation

Stop the app and export its durable data from the folder Nectar runs in.

```sh
rer dev --stop
rer export --output exports/nectar.rer
```

In Linux containers where PID 1 leaves exited helpers behind, run the
export under the [process reaper](https://github.com/just-every/run-nectar/blob/main/RUN-LOCALLY.md#recover-on-linux-when-the-container-leaves-zombies).
Check for a successful exit and the requested archive before continuing.

The archive holds portable billing records, approval and calculation evidence,
the audit trail, business identity, invoice and portal branding, payment
defaults, the customer category label, customer metadata history and configured Nectar roles. Its manifest
lists excluded tables and columns. Keep the archive private because it contains
customer and financial records. Keep your company Git commit and private
configuration separately. Keep `src/branding.json` or its two nonsecret
setup answers with your company source.

Native sign-in identities and sessions, portal sessions, the local outbox,
private settings, live provider authorizations and webhook destinations are excluded. Plan to sign in
again, reauthorize integrations as needed, and verify the restored team access
before returning to work. Enterprise SSO and SCIM configuration is excluded.
An owner should plan enterprise identity recovery separately. On a different
origin, review the approved portal origins before issuing customer links.

Billing links stay on this installation. The archive can retain signed
settings, policy and audit evidence. Restoring that evidence does not link
staff. Check current authority with the issuer before allowing agent traffic.

Nectar agent credentials retain their verifiers and revocation history.
Credentials with the `prepare` and `usage` scopes remain valid in a restored
copy until revoked. Orbit intake, status access and permission to renew
a preparer stay with the original installation. This includes grants marked
**Until revoked**. After restore, issue [new Orbit credentials](https://github.com/just-every/run-nectar/blob/main/API.md#orbit-subscription-drafts)
for future submissions. Signed-in reviewers can still check restored drafts.
Use the archive to restore the same company. For a different company, start
with an empty checkout and apply its own settings.

## Save a deployed copy before an update

`rer export` saves only the copy on your own computer. For a copy that runs on
Cloudflare, use Cloudflare's own commands from this folder, with the account that
deployed it. The database is named after the environment: `nectar-production-db`
unless you deployed with another `--environment` name. `npx wrangler d1 list` shows it.

1. Note the way back. This prints a bookmark of the present moment:

   ```sh
   npx wrangler d1 time-travel info nectar-production-db
   ```

   `npx wrangler d1 time-travel restore nectar-production-db --bookmark=BOOKMARK`
   takes the same database back to it for as long as Cloudflare keeps its history.
   Everything written since is gone, so bills issued, money recorded and stops said
   after that moment must be entered again. It is a restore point, not a copy to keep.
2. Save a copy. Choose a quiet moment, away from a billing day: Nectar answers
   nothing while the export runs.

   ```sh
   mkdir -p exports
   npx wrangler d1 export nectar-production-db --remote --output exports/DATE.sql
   ```

3. Check that the command ended without an error and that the file has a size you expect.

The file holds every customer, bill and payment. Keep it, and the download link the
command prints, private. Git leaves the `exports` folder out. The file does not hold
the Worker's secrets: keep `MFA_KEY`, `SESSION_SECRET`, `PORTAL_KEY`,
`STRIPE_BILLING_SECRET`, `STRIPE_WEBHOOK_SECRET`, the mail keys and any others you set
where you keep passwords. Without the same `MFA_KEY` every member sets up a second
factor again. Monthly receivables files in your own bucket are not in it either.
Nectar keeps no other files.

### Put that file into an empty database

The file cannot go in as it is: it fills a table before the table that one refers to
exists. Put it in order first, then load it into a new, empty database, never into
one that is in use.

```sh
node scripts/restore-order.mjs exports/DATE.sql exports/DATE-restore.sql
npx wrangler d1 create nectar-restored
npx wrangler d1 execute nectar-restored --remote --file exports/DATE-restore.sql
```

The first command changes no row. It names any row longer than Cloudflare takes in
one statement (100,000 bytes), and such a file does not load. To run on the new
database, stop the Worker's schedules, point its `DB` binding there, keep the same
version and secrets, and compare the open bills with what you expect before you turn
the schedules on. We loaded such a file into an empty database on one computer:
every table, row, index and trigger was the same. The export and the load were not
tried on a deployed copy.

## Restore

Make a fresh clone of the recorded company commit. Install and import
before creating an owner.

```sh
rer install
rer import --input /absolute/path/to/nectar.rer --yes
rer export --output exports/restored.rer
rer run --script ./scripts/compare-archives.mjs /absolute/path/to/nectar.rer exports/restored.rer
rer setup
rer dev
```

Import refuses a damaged archive or a destination with existing data.
Compare exports before setup. Once the owner signs in, visit **More → Access**
and use **Restore sign-in** for intended members. Then confirm a known record
and the member's read and download access in the running app.

Authenticator-app secrets travel only sealed under `MFA_KEY` (in `.dev.vars`
locally, a Worker secret when deployed). Keep that key with the archive; a
restore under another key or none puts members back at enrollment with the
reason shown. Passkeys still depend on the relying-party host they were enrolled for.

If you are moving to a newer version too, restore at the archive's revision
first. Stop the restored app, update the adapted checkout, and run setup with
the same owner and origin to apply pending migrations. Check its data again
before replacing a working installation.

Use the same procedure on another computer, with your adapted source and
private configuration available there.

### Check a monthly report after restore

Migration `0200_report_parts.sql` adds a table and triggers for long reports.
It leaves existing deliveries in place. Keep the whole archive. A delivery
with its lists saved in parts needs the matching `nc_report_parts` rows in
order, including the CSV. With the original recipient’s access restored,
open a long report under **Monthly financial reports**. Compare its totals,
saved sources and CSV with the same snapshot from the backup date. A live
report can differ after issue, correction, erasure or expiry.

Migration `0201_numbering_source_expiry.sql` follows 0200. Restore the
numbering captures with the erasure register and audit. Compare the invoice
and credit series and their next numbers separately. For an expired source,
`source_invoice_id` is empty and `removed_invoice_id` points to the same
document ID in `nc_erased_records`. Check the count against
`numberingSourcesDetached` on the [removal receipt](../UPGRADING.md#resume-blocked-financial-removals-after-0148).
Do not recreate the imported invoice or use the capture to restart a series.

Keep writers and scheduled jobs stopped during a rollback. Before any new
writes, you can return to the matching pre-upgrade checkout and backup in
an empty destination. Earlier code cannot read split deliveries. Never drop
the parts or edit migration history. If billing or privacy records changed,
preserve the latest archive and erasure journal and repair forward. Reconcile
issued numbers, pending corrections and mail outcomes before resuming.
Restoring an older copy can revive erased data or repeat an issue or send.
