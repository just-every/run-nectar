## Downloads

**More → Exports** downloads, for your records or your accountant:

- issued invoices, payments, usage events and subscriptions as CSV,
- the invoices that came over from an earlier biller as CSV,
- customers as CSV, including their current category in `metadata_json`,
- current metadata for six record types as CSV, with an optional exact key and value filter,
- any bill run as one JSON document with every invoice's lines, calculation
  inputs, fingerprint, approval and issue events.

## Bill from another service

**Stop automatic billing and charging in Nectar before the move.** Keep
them off at the destination too. Have the owner check **Billing →
Automatic clean invoices**. Confirm that the approved policy is off.
This controls issue only. It does not stop approved
[bills with a later day](/docs/bill-runs#bills-with-a-later-day): each still goes out
on its day. Turning it off does not hide the previews you compare with below.
Check planned bills, automatic charges, retries,
top-ups and payments in flight separately. Turning off live payment links
alone leaves other collection paths open. A payment with an uncertain
outcome needs investigation before another attempt.

### Set aside accounts that need review

Keep an account on hold in both services if any of these apply.

- Usage was corrected, voided or erased, or the usage CSV says `unknown`.
  **Never bill erased usage**, even if an old report still shows an amount.
- After another customer was erased, the original month's calculation
  is missing or cannot be reproduced. A replacement draft cannot establish
  the original usage, base charge or tax.
- An import, undo, rollback or handover is unsettled, or the two services
  disagree about the last period billed, the balance or who collects it.
  [Check the move journal](#check-a-move-after-restore) before proceeding.
- A [daily job stopped](/docs/agents-and-access#when-a-daily-run-did-not-finish)
  and the bills, payment attempts or mail outcomes are still uncertain.
- A duplicate charge may have been credited, refunded or otherwise settled.
  Hold even an apparently matching credit until you can trace it.

Leave these accounts out of bulk changes, manual charges, credits and
restarts. Never recreate an erased account to collect usage. If a shared
schedule would include any held account, leave it off. The operator
must enforce these holds. An upgrade, a successful import or a clean
draft cannot lift a hold or reconstruct missing evidence.

### Reconcile each account before moving money

1. Start with the original usage records, service dates, meter and prices.
   Check opening readings as well as those within each period. Match the
   `nectar-usage.csv` fields `effective_status` and `correction_id` to
   the original events and approved voids. A reading with no invoice
   number may still have affected a bill. Neither an export nor an
   unbilled total alone tells you what is owed. The unbilled report
   includes approved next-invoice debits before tax. Its `EXCLUDED`
   rows for erased use have no amount. Earlier erasures can leave
   missing void links. Do not guess from counts or restore a pre-erasure
   copy into service.
2. For **every billed month**, compare the original issued lines and tax
   with numbered credit notes, payments, refunds and credits applied or
   carried forward. Trace pending and approved adjustments to their original
   bills and any separate or next-invoice lines. Check the import journal
   and the previous biller's history too. Do not add monthly unbilled
   previews together. A pending adjustment or late event can appear again.
3. Check read-only previews for **every billed month**. For metered
   invoices, open **Historical usage replay** from the first original
   bill through the latest issue, initially with both event lists empty.
   Cover longer histories in ranges of up to 36 months. A range shows
   only those periods. Check later effects across boundaries.
   If a month is missing, the saved calculation fails to reproduce or the
   original basis is uncertain, stop. Keep erased records out of service.
   Check [unissued debits](/docs/bill-runs#review-an-unissued-debit-for-a-voided-reading)
   on every subscription, including approved drafts and the next invoice.
   Compare held and retired lines with the saved reports. Retiring one never
   settles a charge that already issued.
4. If a voided reading was charged again, [review the duplicate and each
   numbered credit](/docs/bill-runs#check-a-charge-for-usage-already-voided).
   Even a zero change with **Review needed** leaves the question open.
   Check notes across the customer's whole account. Match the available
   subtotal and tax to each duplicate and identify unrelated allowances
   separately. Split a mixed note only with evidence for every part. Choose
   **Preview with reviewed credits**. A partial credit leaves only the
   remainder, including tax. **Never duplicate a credit by hand.** Leave
   unexplained differences and uncertain relief with finance.

Before you use money, give a credit, charge again or remind, [ask the original
processor and then compare both ledgers](/docs/receivables#before-you-use-money-charge-again-or-send-a-reminder).
Keep the evidence and the decision for each account. Only proceed when
finance can account for every difference and the owner has confirmed a
single biller and cutover date. Leave unresolved accounts paused.

### Transfer verified balances and charges once

Use **More → Exports** and the reconciled records for cleared accounts.

- `nectar-subscriptions.csv` gives the plan (`product_name` and `price_name`),
  price, quantity, currency, `discounts_json` and frequency
  (`billing_interval_count` times `billing_interval`).
  `bill_day` is the billing day and `anchor_day` stops at 28. Check
  `billed_through` against issued service dates for the first uncovered
  day. If blank, check the later of `cutover_start` and `item_from`.
  Skip ended rows (`end_date` or `item_to`) and expired trials with `none`
  in `trial_payment`. A `fixed_credit` in `discounts_json` with
  `used_on_invoice` is already on that bill: do not take it off again.
- `nectar-customers.csv` gives contact details, `contacts_json`,
  `payment_terms_days`, `purchase_order`, language, tax status and
  `stripe_customers_json`. Check the last field and `goodwill_credit`
  with a reader who has payment access. Transfer verified unused goodwill
  once. Record the transfer on both sides so it cannot be used twice.
- For an ordinary outstanding item in `charges_not_billed_json`, match
  its ID, date, currency, amount and tax to the agreed charge. Verify that
  no issued line, pending bill, payment or credit covers it.
  `not_on_invoice` names a bill that closed the charge before 0.1.44
  without a line for it. Inspect that bill and later activity too. If the
  charge is still due, enter it once in the new service, record the source
  ID and new bill number, and leave it out of later transfers.
- `planned_bills_json` in the customer file holds the approved bills with a later
  day, each with its day, due date, lines, tax and total. They belong to no
  subscription, so `nectar-subscriptions.csv` does not name them.
- `nectar-earlier-invoices.csv` holds past bills from the previous service.
  Compare `nectar-invoices.csv` and `nectar-payments.csv` with amounts
  still owed, returns (`refunds_json`) and money held for the customer
  (`unallocated`).

### Enter and compare first, stop here last

Do this for cleared accounts only, and start on a day with no bill due in the
next days. Leave held accounts as they are on both sides.

1. **Take the files.** If a bill goes out here before you have finished, take them again.
2. **Enter every bill in the new service,** with a first date in the future, so that it
   sends nothing before step 4. What a customer pays now, and in how many days, can differ
   from what that service last billed.
3. **Compare each one with the bill Nectar would send next:** its day, amount, tax and due
   day. A subscription's page shows it under **Upcoming invoice** for the month you choose,
   and **Billing tools → Planned bills** shows the approved bills with a later day. End
   nothing before they agree with each other and with the reconciled periods and
   balances: an ended subscription has no coming bill to compare with.
4. **Stop them here before the first one is due.** **End the subscription on** its
   `billed_through` day (`subscription.end`) once you have checked that all its
   items agree. For a regular plan that has not begun, use `start_date`.
   If service has begun and `billed_through` is blank, set the account aside.
   Reconcile that unbilled service before choosing the last bill and end date.
   Cancel approved later bills separately. A cancelled bill leaves the files.
5. **Count both sides:** every customer is billed by one service. For the accounts you
   moved, Nectar makes no more bills when every row of a new `nectar-subscriptions.csv` has
   an `end_date` or `item_to` no later than its `billed_through`, or than its `start_date`
   when it had not begun, and **Planned bills** has none still to go.
   Check for pending approvals and any last bill or credit before switching on.

Only then enable billing or charging at the destination. Check the first issued
lines and tax against the preview. Leave Nectar's automation off for transferred
accounts, and keep Nectar running for payments still to come and for the links in
bills already sent.

Saved cards stay in your Stripe account. A service that charges through the same account
can use them. With any other, ask Stripe to transfer them first. These files also leave
out subscriptions that a move refused, and mail texts.
Each bill's PDF is on its own page. Customers' sign-ins and links to bills do not move,
and Nectar's own archive below opens only in Nectar.

### Back to Stripe Billing

Use these steps only for accounts cleared above. A held account stays paused on both sides.

1. [Pause schedules and compare both histories](/docs/move-in#before-switching-from-stripe-billing).
   Check payments, open attempts and prior credits before deciding which issued
   bills remain due. Verify the first uncovered period against `billed_through`.
2. A subscription still running in Stripe: set it not to cancel. Its next bill there must
   not be earlier than `billed_through`.
3. One that has ended there cannot be revived. Make a new one for the same customer with
   the same price, quantity, tax rate and what is left of a coupon. Set
   `billing_cycle_anchor` to `billed_through` and `proration_behavior` to `none`, so
   Stripe charges nothing before that day. Stripe takes no date later than one billing
   period ahead. It refuses an archived price: activate it, and archive it again after.
4. Read every new subscription back and compare customer, amount, tax, coupon and next
   bill with `nectar-subscriptions.csv`, each customer once. Then end the subscriptions here.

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

   Keep the bookmark with the backup. A rewind loses later writes and can
   revive erased data. Never rewind the working database. Rehearse in an
   empty destination with traffic, writers and schedules stopped. After
   Finish or any new writes, [repair forward](#check-a-move-after-restore).
   Never repeat a charge or send to rebuild history.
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
version and secrets, and [reconcile the accounts](#reconcile-each-account-before-moving-money).
Keep schedules off for any account still on hold. In a local trial we
loaded the file into an empty database. Every table, row, index and
trigger was the same. The export and the load were not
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
order, including the CSV. If a report or download redirects to `/setup`,
have the restored owner confirm setup before checking it again. Restore
the original recipient's access and have that person open the report
under **Monthly financial reports**. Compare its totals, saved sources,
exclusions and CSV with the same snapshot from the backup date.
Check all nine reports and one saved source for every contributing entry.
Excluded usage has no amount or source to open. If parts are missing, out of
order or inconsistent, stop and verify a complete matching archive in an
empty destination. Never splice parts from another delivery, edit the
database or rerun the daily jobs to fill a gap. A live report can differ
after issue, correction, erasure or expiry. For a reservation without a
snapshot, [check the run and mail outcome](/docs/agents-and-access#when-a-daily-run-did-not-finish).

Migration `0201_numbering_source_expiry.sql` follows 0200. Restore the
numbering captures with the erasure register and audit. Compare the invoice
and credit series and their next numbers separately. For an expired source,
`source_invoice_id` is empty and `removed_invoice_id` points to the same
document ID in `nc_erased_records`. Check the count against
`numberingSourcesDetached` on the [removal receipt](https://github.com/just-every/run-nectar/blob/main/UPGRADING.md#resume-blocked-financial-removals-after-0148).
Do not recreate the imported invoice or use the capture to restart a series.

### Check a move after restore

Migration `0202_finish_stopped_undo.sql` follows 0201. Keep the database,
move and erasure journals, job IDs and all recorded decisions together.
Open **More → Move in → Move journal**. Match each job ID, state, kept
count, blockers and audit to the backup. Check that erased information
stays gone. Never use a saved confirmation after recovery. Read a fresh
[undo review](/docs/move-in#undo-after-an-erasure) when offered. Leave the
period open while a move is unfinished. An [earlier strict rollback](/docs/move-in#recurly-accounts)
with blockers and no review has no Finish. Escalate just the ID. Do not
retry, erase, replay, change the journal or force close.

Keep writers and scheduled jobs stopped. Only before any new writes or
Finish can you return to the matching pre-upgrade checkout, bindings and
backup in an empty destination. Earlier code cannot read split deliveries
or safely use detached captures or retained decisions. **After Finish or
any new writes, repair forward only.** Preserve the latest stores, journals
and all three migrations. Reconcile issued numbers, pending corrections
and mail outcomes. Apply the [account holds](#set-aside-accounts-that-need-review)
before resuming. Restoring an older copy can revive erased data or repeat
an issue or send.
