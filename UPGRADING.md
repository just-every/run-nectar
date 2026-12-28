# Upgrade an adapted Nectar checkout

Keep a company branch and record the Nectar tag or commit it was based on.
Put reusable company files in a directory such as `examples/your-company/`
and use Settings or the native API for installation values. Those values live
in the database. Git preserves the recipe and any source changes. A `.rer`
archive preserves portable data of a copy on your own computer. For a deployed copy,
[save its database](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update)
before every update.

## Several versions at once

Go straight from the version you run to the newest one. Do not install the versions between. Two filled synthetic companies went from 0.1.30 and from 0.1.36 to 0.1.43 this way, on a local store: every record, balance, key, sign-in, link, schedule and waiting request was kept, and the month after brought the same bills, reminders and mails as the old version, each once. For a start older than 0.1.30, read the older sections below too.

Read this page as it is in the new release while the old one still runs:

```sh
git fetch upstream tag NEW_TAG
git show NEW_TAG:UPGRADING.md
```

### Tell the owner first

The agent does the steps below. These are for the owner, and most can be answered before the update:

- **When.** On one computer Nectar is closed for a few minutes. Hosted, the new version takes over at the end of the deployment.
- **Waiting requests.** Answer or reject them before the update. A request made on 0.1.36 or earlier keeps its short deadline.
- **How long a request may wait.** A policy saved before 0.1.37 keeps its own wait, often one day. Only the owner can set `P30D`.
- **What the agent may do.** An update gives no agent a new permission. The table names the new ones.
- **What sends or charges.** Nothing new is turned on. An older rule for customer sends (`external`) in the policy counts as the owner's yes, or no, to the new mail tools of 0.1.42.
- **Bills already mailed.** A private bill link that had ended after 30 days opens again on 0.1.43 while the bill is owed, and for 90 days after. A corrected or bounced address keeps it closed.
- **Going back.** Check the table before promising a rollback. From 0.1.49, Finish or any new writes require [forward repair](#recovery-after-the-switch). If you return to a version without planned bills, **those bills are not issued and nothing says so.** Read [Go back](#go-back-over-several-versions) before you say yes.

### Steps, in this order

1. Take every row of the table that is newer than your version. Do what it says under **Before the switch**.
2. Stop the app and back up. `rer export` leaves out sign-ins and private settings, so on one computer also copy `.wrangler/state` and `.dev.vars` to a private place. Hosted, follow the backup words in the section of your next version.
3. [Rehearse on a copy](#rehearse-on-a-copy), then merge the new tag and run `rer install` and `rer build`.
4. Switch once, on the same stores. Both commands apply every missing migration in order:
   - on one computer run `rer setup` with the same owner and address. It keeps the owner and the data, and sets `MAIL_PROVIDER` in `.dev.vars` back to `development`, which sends no mail. If you had changed that setting, set it again before `rer dev`;
   - hosted, commit and run `rer deploy` from the checkout that holds the deployment record. Nectar does not offer `--version-only`.
5. List the agent's tools again. Do what the table says under **After the switch**.
6. Compare with the old version: number of customers and bills, what each customer owes, the next bill dates, one bill link, one agent key, and that a bill or sign-in mail still goes out.

| Version | Before the switch | After the switch | Before you go back below it |
| --- | --- | --- | --- |
| [0.1.31](#moving-from-0130-to-0131) | | Closes made on 0.1.30 or earlier stay unchecked | No revenue reads, erasure approvals or closes there |
| [0.1.32](#moving-from-0131-to-0132) | | | Reject open offers, settle refunds of one-time links |
| [0.1.33](#moving-from-0132-to-0133) | Your own calls send request flags as exactly `true` or `false` | | Decide plan, seat and cancellation proposals, settle refunds |
| [0.1.34](#moving-from-0133-to-0134) | | Live payment links stay off until the owner turns them on | Live links off, wait until `unfinishedCheckouts` is 0. Decide one-off bill proposals and payment returns |
| [0.1.35](#moving-from-0134-to-0135) | The signed policy and the paired Business name the same installation, or Nectar counts as stopped | New: `read.invoice_delivery` | Issue the credits for refunds made in Stripe, let queued bills send, remove the new permission |
| [0.1.36](#moving-from-0135-to-0136) | If live links are on: off, and wait until `unfinishedCheckouts` is 0 | Turn them on and activate each link again | Live links off, wait until `unfinishedCheckouts` is 0, settle refunds and returns |
| [0.1.37](#moving-from-0136-to-0137) | | The owner checks the wait in the policy | Nobody answers a newer request there |
| [0.1.38](#moving-from-0137-to-0138) | | Undo an older import in which nothing has started, and import it again before anything in it starts. Prepare waiting write-offs again. New: `books:send`, `books:check`, `books:entries` | Settle write-offs, credits, plan changes and books sends, reject paid copies, undo an import not started. No **Sync invoice and payments** there |
| [0.1.39](#moving-from-0138-to-0139) | | New: `read.bank_matches`, `record.payments` | Settle bills from `bills.propose`. Do not type a recorded bank transfer again |
| [0.1.40](#moving-from-0139-to-0140) | | The owner decides what cards chosen under the older words allow. New: `read.customer_card` | Deactivate every link that pays one bill, paid ones too |
| [0.1.41](#moving-from-0140-to-0141) | | New: `prepare.bills`, `read.planned_bills` | Cancel each planned bill you need in the meantime, and bill it there under a new reference |
| [0.1.42](#moving-from-0141-to-0142) | The owner reads the policy's rule on `external`. Update Nectar before Platter with GST or VAT | New: `send.bills`, `send.reminders`, `prepare.card_payments`, `read.bills`, `read.open_bills` | Turn off mail to customers, unless it was already on in your old version |
| [0.1.43](#moving-from-0142-to-0143) | Hosted: keep `PORTAL_KEY`, or add one | Prepare offers that still wait again. New: `read.switch_preview`, `read.move_check` | Close signup links with automatic charges, a choice of people or a yearly price, and wait until no charge is in progress |
| [0.1.44](#moving-from-0143-to-0144) | Decide contract changes that wait | Look once at bills already made, as the changelog says. Prepare approved drafts that hold an added charge again. New: `stops:read`, `stops:write` | Issue approved bills, bill waiting added charges on their own, close links with a choice of the first day, charge again what says Stripe was too busy, decide plan changes, let webhooks finish, turn off reminders and receipts in your own words |
| [0.1.45](#moving-from-0144-to-0145) | | Go once through **Look once, after the update** in [the changelog](CHANGELOG.md) | Decide bought credit whose purchase is not paid. Do not repeat there a call that made a key, a secret or a link |
| [0.1.46](#moving-from-0145-to-0146) | | New: `read.card_attention` | Decide proposals for a card link and end the open links. Record or drop returns that wait for a second person. Check each charge that is not confirmed |
| [0.1.47](#moving-from-0146-to-0147) | | Decide the old lost disputes and Stripe refunds that Home now lists. Limits count 24 hours. New: `read.money_taken_back` | Decide the open items on Home. Issue no credit note there for a refund whose bill was opened again |
| [0.1.48](#moving-from-0147-to-0148) | Pause removals and check earlier receipts and settings | Reconcile any loss before resuming | Keep writes and jobs off. Earlier versions can remove settings when records expire |
| [0.1.49](#moving-from-0148-to-0149) | Stop jobs and writes. Save both journals. Check receipts, settings, approvals and next numbers | Apply 0200, 0201, 0202 before starting the Worker. Review removals, reports, credits and moves before resuming | After Finish or any new writes, keep the latest stores and repair forward |
| [0.1.50](#moving-from-0149-to-0150) | Pause both billers. Note every automatic charge and retry still to come | Apply 0203. **Before jobs run,** send Stripe's events for moved plans again and decide about money held. New: `read.money_received` | Read only, with jobs and writes off. 0.1.49 charges bills that wait for the owner here |
| [0.1.51](#moving-from-0150-to-0151) | Answer waiting requests and let running charges settle | Compare bills whose card retry was refused or declined without a clear reason with Stripe | Read an error or a refusal after a send or a charge as possibly done |
| [0.1.52](#moving-from-0151-to-0152) | Resolve holds, pause agents and billing, drain calls | List tools again. Only the owner grants `read.job_cost` | Resolve holds, withdraw the grant, pause and drain. Keep current stores |

**New** names permissions that an agent gets only when the owner gives them.

### Go back over several versions

For updates through 0.1.48, go straight back to the version you came from. For an update that includes 0200, 0201 or 0202, **stop here** and follow [Recovery after the switch](#recovery-after-the-switch). 0.1.51 and 0.1.52 bring no migration. From 0.1.49 to 0.1.50 only 0203 is new: see [Go back to 0.1.49](#go-back-to-0149). The steps below apply only through 0.1.48. "Restore only signed v0.1.N" in a section below is for an update from that one version. This was tried from 0.1.43 to 0.1.30 and to 0.1.36 on the same local stores, after a few days of new bills, a moved payment, a credit, a write-off and a new key. Two months of billing followed with nothing billed or mailed twice. Only the three planned bills were missing.

1. Do the last column of the table, from the newest row to the first one above your old version. Tell the owner which planned bills stop.
2. Stop the app and back up again. Do not put the older backup back: it lacks everything that happened since.
3. Take the old source, keep the new migrations beside it and commit. The database already holds them, and `rer deploy` refuses a build that lacks one (`changed-or-uncertain-migration-history`):

   ```sh
   git switch -c back-to-old OLD_COMPANY_COMMIT
   git checkout NEW_COMPANY_COMMIT -- migrations/core
   git commit -m "Keep the applied migrations"
   ```

4. Run `rer install` and `rer build`, then `rer setup` or `rer deploy` as in the update. `rer deploy --put-back` refuses when an update brought a migration, and every jump across 0.1.34, 0.1.38, 0.1.39, 0.1.41, 0.1.42, 0.1.44 or 0.1.46 does.
5. Private bill links older than 30 days are closed again below 0.1.42. New permissions do nothing there.

Steps 3 and 4 also hold for going back one version when that update brought a migration.

The hosted commands were checked against rer's own rules, without a real Cloudflare account. The limits that each section names still hold.

## Moving from 0.1.51 to 0.1.52

There is no migration, new binding, schedule or price change. For an earlier
starting point, read [Several versions at once](#several-versions-at-once)
and all intervening steps, including the checks for moved plans in 0.1.50
and uncertain replies in 0.1.51.

1. Have the owner resolve waiting approvals. Pause agents, writes and billing
   jobs. Drain in-flight requests and reconcile uncertain actions at their source.
   [Back up privately](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update),
   including the database, objects and both journals.
2. Switch the complete Worker on the current stores with the new edition lock.
   List the tools again. The owner decides which Business agents may have
   `read.job_cost`. The sponsor needs read access to customers, subscriptions,
   invoices, payments and reports. Existing grants gain nothing.
3. [Check a completed day](docs/agents-and-access.md#check-job-costs-and-earnings).
   Compare job counts, cost dates, refunds, fees and unused credit with their
   sources. Keep missing figures unknown. For `unissued_usage`, check bills
   awaiting issue. For `uncovered_usage`, reconcile the part beyond credit.
   For `time_weighted_meter`, supply reconciled outside earnings and credit.
   A time-weighted price for a funded customer in the period leaves earnings,
   after fees, remainder and unused credit unknown even after issue. An
   earlier price alone affects only unused credit. Check corrected days again.
   Never issue a bill or change a price just to complete the report.

**Return to 0.1.51.** Resolve holds, withdraw `read.job_cost`, pause agents,
writes and billing jobs, and drain requests. Run the complete signed v0.1.51
Worker with its own lock on the same current stores. It has no job cost tool.
Keep work paused while you reconcile bills, payments, outstanding actions
and credit balances. Preserve the audit trail, erasures and both journals.
Never rewind data or replay calls, approvals, billing or messages. The
local rehearsal switched both ways with fictional records and pending usage.

## Moving from 0.1.50 to 0.1.51

There is no migration, setting or new permission.

1. Have the owner answer every waiting request. Let running calls and card
   charges settle.
2. [Save the database and objects](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update)
   and both journals privately. Then switch the whole Worker on the same stores.
3. List the agent's tools again. With `uncertain: true`, `execution_failed` or
   `approval_uncertain` a mail or a charge may have gone. Do not repeat it, also
   not with a new key: look at the record and at the mail service or Stripe, and
   tell the owner.
4. Look once at bills whose card retry was refused or declined without a clear
   reason. Compare them with Stripe before you ask for the money again: an older
   version could miss a payment that Stripe finished late.

To go back, run 0.1.50 on the same stores. Read an error or a refusal there after
a send or a charge as possibly done, and check before you repeat it. Going back
was not rehearsed.

## Moving from 0.1.49 to 0.1.50

### Switch once to 0.1.50

1. Confirm Stop is adopted. Let running calls settle. **Pause both billers:**
   traffic, bill runs, automatic charges, retries, reminders, sends, queues and
   the minute and daily schedules. Look at approved bills with a later day and at
   requests to Stripe that have no answer, one by one.
2. [Save the database and objects](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update),
   Worker, bindings, migration history, erasure journal and move journal privately.
   Note the next invoice and credit numbers, open approvals, balances, and every
   automatic charge and retry that is still to come. **Those stay authorized and
   go on after the switch.**
3. Rehearse on a copy with the pinned tools and frozen install. The only new
   migration is `0203_card_charge_currencies.sql`. Apply it once, before the
   whole 0.1.50 Worker starts. It lets a card charge be in Australian or New
   Zealand dollars. No other table changes. Compare numbers, card charges,
   retries, payments, refunds, credits, both journals, saved reports and audit.
   Check database integrity and foreign keys.

### Before the minute schedule runs again

The schedule tries agreed charges and retries within minutes. Do this first:

1. **Send Stripe's events again** if a plan moved here from Stripe Billing.
   0.1.49 heard of payments that Stripe Billing took itself and kept no record
   of them, so 0.1.50 cannot know them. Let Stripe's webhook for payments reach the
   new Worker while both schedules stay off. In the Stripe Dashboard send the payment,
   refund and dispute events of those customers again, from the day each plan
   started here. Nectar then adds a follow-up task and holds the automatic
   charge. **A customer whose events you do not send again can be charged by both.**
   If Stripe no longer has an event, compare that customer by hand.
2. Go through the bills that Home and **Charge saved cards** name. A deposit
   that was already on the books holds the automatic charge of an open bill by itself.
   Nothing is charged while that money is undecided. After **Ask for this bill in
   full** the owner [releases that charge](docs/receivables.md#automatic-charges-that-wait-for-you)
   or collects the bill in person.
3. Decide about [credit held](docs/receivables.md#credit-held). An open bill
   whose customer has unused money now sends no bill email, reminder or payment
   page until a person uses the money or chooses **Ask for this bill in full**.
4. Settle anything unclear in [this order](docs/receivables.md#before-you-use-money-charge-again-or-send-a-reminder):
   the original processor first, then both ledgers, then money, charges and
   reminders. Nectar now refuses money for a bill whose card payment has no answer
   (`invoice_charge_unresolved`). For a bill where it was used before the switch,
   [take it off again](docs/receivables.md#before-you-use-money-charge-again-or-send-a-reminder).
5. Inspect every subscription with corrected usage.
   [Review unissued debits](docs/bill-runs.md#review-an-unissued-debit-for-a-voided-reading)
   on drafts, approved drafts and the next bill, then build affected runs
   again. Retiring a duplicate issues no credit and takes none back.
   [Match issued duplicates](docs/bill-runs.md#check-a-charge-for-usage-already-voided)
   against all notes and credits given by hand. A zero preview cannot clear
   the account.
6. Check [the journals and both billers](docs/move-in.md#before-switching-from-stripe-billing).
   Treat blocker counts as minimums. A strict rollback without Finish keeps
   the month open. Verify one biller for each service period even when the check
   shows no held subscription.

Only resume cleared work with the owner's agreement. Leave the rest paused.

### Tell the people who run your integrations

- `balance.apply` and `payment.allocate` without `held` work as before until
  someone chooses **Ask for this bill in full**. After that they answer
  `409 held_money_kept_apart` for that money and that bill. See
  [money kept apart](API.md#review-money-held-for-a-bill).
- `automatic.charge.release` is for the owner in person. No agent can call it.
- If credit comes off the next bill by itself, read **Credit used when this
  bill issues** on the drafts. The setting is unchanged and still uses deposits.
- A report of a whole month refuses `from` and `to` with
  `400 report_takes_a_month`. Read what arrived between two days with
  `GET /api/nectar/money-received`, or give an agent `read.money_received`.

### Go back to 0.1.49

Return only to look, with traffic, writes and both schedules off. **Keep 0203
and the current stores**, with every task, decision and erasure. A local
rehearsal went back this way: pages opened and every row stayed. Going forward
again, the same bills still waited.

0.1.49 has none of these holds. It charges a bill whose automatic charge waits
for the owner here, and uses money kept apart when asked to apply credit. It can
count a retired debit again, and it cannot check a new credit allocation or a card
replay. Never narrow the constraint, restore old books, repeat a payment, send
a message again or reverse a decision to undo software. Repair forward before
you resume.

## Moving from 0.1.48 to 0.1.49

### Make one switch

1. Confirm Stop is adopted. Let running calls settle. Pause traffic, billing,
   collection, transfers, queues, writes and both schedules. Have finance
   [hold unresolved accounts](docs/backup-and-restore.md#bill-from-another-service)
   in both services. Keep a shared schedule off if it includes one. These are
   operator controls. Nothing in the upgrade decides a credit or a move.
2. [Save the database and objects](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update),
   Worker, bindings, migration history, latest erasure journal and move journal
   privately. Record job IDs and states, both next numbers, open approvals,
   balances and delivery outcomes. Check earlier removal receipts and settings.
3. Rehearse in an empty, isolated destination at the matching revision.
   From signed 0.1.48 through 0199, use the pinned tools and frozen install.
   Apply these files once in order through the normal update before starting
   the whole 0.1.49 Worker. Keep earlier migrations byte for byte.

| Migration | What to compare before enabling writes |
| --- | --- |
| `0200_report_parts.sql` | Existing snapshots stay in their rows. Compare a saved report, its sources and CSV. Long new snapshots use ordered parts. |
| `0201_numbering_source_expiry.sql` | Existing captures keep the same document IDs. Check invoice and credit counters separately for each series. |
| `0202_finish_stopped_undo.sql` | Adds storage for reviewed decisions. Compare move IDs, states and blockers. No existing reversal policy changes. |

No new grant, provider setup or automatic action is required. Compare an
unaffected customer's bill and balance too. Rehearse the relevant cases
below with invented records. Never run a sweep, Finish, charge or send as
a check on a working installation.

### Decide what can resume

- **Interrupted day or missing report.** Have the owner [check each job and
  mail outcome](docs/agents-and-access.md#when-a-daily-run-did-not-finish).
  The monthly report runs last. Earlier work may have committed. Do not
  replay the day or resend a reservation. [Compare the saved CSV and JSON](docs/backup-and-restore.md#check-a-monthly-report-after-restore)
  separately from today's figures. Erased usage is never billable. Its live
  exclusions stop at periods begun by approval in the business timezone.
- **Stalled bill run.** Reconcile the original month against later issued
  lines. If all usage was caught up, only the outstanding base fee belongs on
  the refreshed draft. Review it anew. Leave missing or uncertain evidence
  on hold. [Check the service periods](docs/bill-runs.md#prepare-a-bill-run).
- **Duplicate usage.** On signed 0.1.49, hold unissued re-additions and
  check every invoice for earlier credits. Its preview can miss a note on
  another bill. Leave mixed notes and uncertain relief for finance. The
  [0.1.50 checks](#before-the-minute-schedule-runs-again) also hold and show
  unissued debits that were counted twice.
- **Blocked completed move.** Keep the move intact. There is no Finish.
- **Stopped undo or new Recurly rollback with a review.** In **Move journal**
  compare what stays and what goes. Only the original operator, or also the
  owner for Recurly, can [confirm that review](IMPORTING.md#undo-after-an-erasure).
  Recheck after every step or interruption. Never reuse a stale review.
  Wait for `undone` or `rolled_back` and reconcile retained and erased records
  before closing a period once.
- **Legacy strict `rolling_back` with blockers and no review.** **Blocked.**
  Preserve the database, journal and job ID. Escalate just the ID to the
  maintainer. Do not retry, erase, replay, change the policy or force close.
  Keep the period open and affected billing paused.

Only resume cleared work with the owner's agreement. Check due removals
before restoring the daily schedule.

### Resume blocked financial removals after 0.1.48

A plan change and its credit could stop the sweep with
`financial_retention_dependency_cycle`. An imported document used for
numbering could stop it with a foreign key error. Each customer has a
separate transaction. Earlier removals may already have committed, while
the failed group and later groups may still be waiting.

1. Pause jobs and writes, let current work finish and [save the database](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update)
   and objects privately. Keep the latest erasure journal. Check earlier
   receipts and settings [as described below](#check-earlier-removals).
2. Complete [all three migration checks](#make-one-switch). Verify each
   due date against the latest issue or payment date in the business
   timezone. Compare the retained bill, plan change and credit or source
   document with the corresponding erasure receipt.
3. In **Privacy erasure**, the owner can review each **Erasure receipt** and
   its business-local expiry. Let the daily job run with an active owner,
   or choose **Remove expired retained documents** once ready. **This removes
   every due group.** It needs no new approval for an already approved
   erasure. If approval itself failed on a customer numbering capture, the
   request still needs the owner's explicit approval after verification.
4. Match each completed removal to one `erasure.financial.remove` audit entry.
   Check the deleted record counts and the separate count of detached
   numbering captures. The expired documents and retained legal labels go.
   The series, its next numbers, the evidence left after erasure and the
   audit stay. A repeat sweep leaves completed removals alone.
5. If another customer's draft stalled when a peer was erased, [prepare
   the original month again](docs/bill-runs.md#prepare-a-bill-run). Check
   later invoices for usage already billed. For older erasures, [check
   which voids are uncertain](docs/agents-and-access.md#after-a-customer-is-erased)
   before interpreting an export.

If a due receipt still has no removal after a retry, preserve the error,
receipt and audit for investigation. Leave the records and numbering alone.

### Recovery after the switch

Stop traffic, writes and jobs and back up again. Only before any new writes
or Finish can you restore the matching 0.1.48 backup with its original
Worker and bindings in an empty destination. Keep it isolated and read-only
with schedules off. Check the original receipts, counters and move states.

**After Finish or any new writes, repair forward only.** Keep all three
migrations, the latest stores, erasure and move journals and job IDs.
An older Worker cannot safely handle a retained decision, split report
or detached numbering evidence. Never rewind a database, delete migrations,
put back an older Worker or revive erased records. [Check reports and numbering together](docs/backup-and-restore.md#check-a-monthly-report-after-restore)
before resuming.

## Moving from 0.1.47 to 0.1.48

An older sweep could remove business settings when it removed a customer's expired financial records after a usage correction. It could also leave parts of that correction behind. Both the daily job and **Remove expired retained documents** use the same sweep. The button acts on every group due. **Do not use it to test a working installation.**

1. Pause scheduled jobs, queues, new requests and writes. Let work in progress finish. Keep the current Worker and bindings and [save the database](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update) and objects privately.
2. Check for earlier removals as described below. Switch the whole Worker on the same stores. From 0.1.47 with migrations through 0199 there is no migration, backfill, new permission or new setting.
3. Check the same receipts, a retained invoice and another customer's balance. Compare the prepaid refund notice senders and templates and the retry policy with the owner's approved choices. Resume the usual schedule and traffic only after reconciling any differences.

### Check earlier removals

As the owner, open **Privacy erasure** and expand each **Erasure receipt** with a removal. Read the **removal** record kinds and counts separately from the changes made at approval. Compare with the audit entries for `erasure.financial.remove`. An earlier receipt that lists a settings table needs investigation even if a row exists today.

On a private, isolated copy of the current database, these read-only checks return only counts and table names. Use the database snapshot for this check. A portable archive omits the privacy counter.

```sql
SELECT
  (SELECT count(*) FROM nc_privacy_generation WHERE id = 1) AS privacy,
  (SELECT count(*) FROM nc_prepaid_refund_mail_settings WHERE id = 1) AS refund_mail,
  (SELECT count(*) FROM nc_retry_selection_generation WHERE id = 1) AS retries;

SELECT json_extract(item.value, '$.kind') AS record_kind,
       sum(json_extract(item.value, '$.records')) AS removed_rows
FROM nc_erasure_requests AS r, json_each(r.receipt_json, '$.removal.records') AS item
WHERE r.purged_at IS NOT NULL
GROUP BY record_kind ORDER BY record_kind;
```

The first query should give **1, 1, 1**. These are row counts. The counter values themselves vary. The second query should never list those three tables. Also check any unexpected kind against a trusted earlier snapshot, including `nc_pantry_mapping` and `nc_company_number_start` if used. An empty result alone cannot prove that the settings are intact.

**If anything is missing or uncertain**, keep affected work paused. Preserve the current database, receipts, audit and latest erasure journal. Have the owner and the person responsible for privacy compare trusted backups in isolation with all later changes, including mail stops, payments, erasures and removals. Account for any remaining expired history. Agree on a recovery plan and rehearse it on a separate copy before resuming. Keep erased identities and expired documents out of the working installation.

A receipt records counts, not the lost values. This update does not recreate settings, reset counters or repeat earlier removals. Never insert defaults, rerun migrations, clear removal markers, replay payments or mail, or restore an older database over the current one. Where the evidence cannot establish a value, leave it unresolved and seek recovery help.

### Going back to 0.1.47

For an isolated read-only check, stop traffic, writes and jobs and take a fresh backup. Use the signed 0.1.47 Worker and its original bindings on the same stores. Compare the surviving invoices, settings, receipts and audit. Return to 0.1.48 and check again before allowing writes or jobs. This was tried locally with invented records, including an approved correction and a completed removal. Removed bills stayed absent in both versions.

**Going back is unsafe if either scheduled or manual removal can run.** A group can fall due while the old Worker is running. Stay on 0.1.48 if you cannot keep both paths closed. Switching versions cannot undo a removal.

## Moving from 0.1.46 to 0.1.47

The limits for support staff and for the second person count what was given to one customer in 24 hours. A lost card dispute, or a refund made in Stripe, comes before the people who approve and ends nothing by itself. Nothing of this was tried against the real Stripe.

1. Settle waiting approvals and [save the database](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update).
2. Switch the whole Worker on the same stores. There is no migration, and no record changes. Keep the minute schedule running.
3. List the tools again. Give an agent `read.money_taken_back` only if it should see which payments were taken back.
4. Tell the owner that Home now lists every lost dispute and every Stripe refund without a credit note, old ones too. A person decides each one. Then go through **Look once, after the update** in [the changelog](CHANGELOG.md).

To undo, first follow **Before the undo** for 0.1.47 in [the changelog](CHANGELOG.md): decide the open items and write down the reference of each refund whose bill was opened again. Then restore the signed v0.1.46 on the same stores. A bill that was opened again stays owed there. Issue no credit note there for its refund.

## Moving from 0.1.45 to 0.1.46

A customer whose card was declined, lost or has expired puts in a new one and pays the refused bill with it, once. Money given back counts in the month it left. Nothing of this was tried against the real Stripe.

1. Settle waiting approvals and [save the database](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update).
2. Apply `0198_mail_stops_said_again.sql` and `0199_undo_compared_move.sql` once, in that order, then switch the whole Worker on the same stores. No record changes. Keep the minute schedule running.
3. List the tools again. Give an agent `read.card_attention` only if it should see whose card needs a new one.
4. Read [the known money faults and what to look at once](CHANGELOG.md). Stop what still runs in Stripe for a customer who moved here before you send them a card link.

To undo, first follow the steps under **Before the undo** for 0.1.46 in [the changelog](CHANGELOG.md): decide the proposals for a card link, end the open links and check each charge that is not confirmed. Then copy both files unchanged into `migrations/core` of the signed v0.1.45 and deploy that on the same stores. Without them `rer deploy` refuses.

## Moving from 0.1.44 to 0.1.45

This version only mends. **Update today.** There is no migration and nothing new to grant.

1. Settle waiting approvals.
2. [Save the database](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update).
3. Switch the whole Worker on the same stores. Keep the minute schedule running: it frees places on limited links and settles top-ups whose answer was lost.
4. Go once through **Look once, after the update** in [the changelog](CHANGELOG.md).

To undo, restore the signed v0.1.44 on the same stores. No record has to be changed. The faults are open again there, and bought credit whose purchase is not paid can be used again. A program that repeats a call which made a key, a secret or a link on 0.1.45 gets a new one there, not the same.

## Moving from 0.1.43 to 0.1.44

A company that bills with Stripe Billing, Chargebee, Paddle, PayPal, Xero or a sheet can bring its customers, plans, prices and open bills over, is billed by one side only on the day of the change, and knows how to go back. No real book has been moved yet.

1. Settle waiting approvals. A prepared contract change that still waits is prepared once more after the update.
2. [Save the database](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update).
3. Apply `0196_webhook_orders.sql` and `0197_mail_stops.sql` once, in that order, then switch the whole Worker on the same stores. No bill, payment or endpoint changes. Keep the minute schedule running.
4. List the tools again. Give an agent `stops:read` or `stops:write` only if it should carry the stops: a company whose mail goes through its own relay needs neither.
5. Read [what changed and which bills to look at once](CHANGELOG.md): charges added to a plan paid in advance, and old bills' money on new bills.

Bills are past due from the day after their due date. `/app/collect` is now `/app/card-charges`, and a script that called `collection.batch.*` calls `collection.charge`.

To undo, first follow the five steps under **Before the undo** for 0.1.44 in [the changelog](CHANGELOG.md): among them, issue approved bills, bill waiting added charges on their own, and close links that let a member choose the first day. Then copy `0196_webhook_orders.sql` and `0197_mail_stops.sql` unchanged into `migrations/core` of the signed v0.1.43 and deploy that on the same stores. Without the two files `rer deploy` refuses. The changelog also says what not to do on the older version, and what to check after moving forward again.

## Moving from 0.1.42 to 0.1.43

A small software company sells monthly and yearly plans per person by a link and is paid by card without a person confirming each charge, rehearses its move from Stripe Billing with one command, and sees beforehand what the switch would have changed. **Imports of real books stay on hold.**

Settle waiting approvals. There is no migration: switch the whole Worker on the same stores. A hosted deployment now asks for the secret `PORTAL_KEY`. Keep the one the installation has. If it has none, add a random value of at least 32 characters once, because the customer portal does not open without it. `STRIPE_WEBHOOK_SECRET` can now be saved the same way. Keep the minute schedule running: it charges, tries again and mails. List the tools again afterwards. Give an agent `read.switch_preview` or `read.move_check` only if it should use those tools. A link that was approved before the update sends no signup, trial or declined-card mail; an offer that still waits for approval is prepared again. A link in a mail sent before the update opens only if it is the newest of that customer. Read the known money faults in [the changelog](CHANGELOG.md).

To undo, **close first every signup link with automatic charges, a choice of people or a yearly price**, and wait until no automatic charge is in progress. Then restore the signed v0.1.42 on the same stores. It issues and mails the bills and charges none of them. Do not stop the charges on each subscription for this, because a stop is final. After moving forward each open bill of the last 14 days is charged once; collect older ones yourself. The changelog says what else the older version does with newer records.

## Moving from 0.1.41 to 0.1.42

An agent bills a taxed sale to the cent, mails the bill and a reminder after one yes from the owner for each kind, and brings in card money taken elsewhere. **Imports of real books stay on hold.**

Settle waiting approvals. Apply `0194_agent_mail.sql` and `0195_waiting_mail.sql` once, in that order, then switch the whole Worker. No bill or payment changes. Keep the minute schedule running: it issues planned bills and sends mail that waited for a sending limit. List the tools again afterwards. Give an agent `send.bills`, `send.reminders`, `prepare.card_payments`, `read.bills` or `read.open_bills` only if it should use those tools. Before you do, look for a rule about customer sends (`external`) in your agent policy: it already counts as the owner's yes, or no. Update Nectar before Platter if you sell with GST or VAT. Read the known money faults in [the changelog](CHANGELOG.md).

To undo, **turn off mail to customers first**, because 0.1.41 mails the bills it issues without a first yes when **Invoice email delivery** is on. Then restore the signed v0.1.41 on the same stores and keep both migrations. Leave waiting lists of card payments and waiting plans alone there. The changelog says what else the older version does with newer records.

## Moving from 0.1.40 to 0.1.41

From a signed sale an agent can set up the first bill and every later one; one person approves once and Nectar issues each on its day. **Imports of real books stay on hold.**

Apply `0193_planned_bills.sql` once, then switch the whole Worker. No other migration is new, and no record changes. Keep the minute schedule running: it issues planned bills. List the tools again afterwards. Give an agent `prepare.bills` or `read.planned_bills` only if it should use those tools. Save your payment details under **How customers pay you** so that bills say how to pay. Read the known money faults in [the changelog](CHANGELOG.md).

To undo, restore the signed v0.1.40 on the same stores and keep the migration. **Planned bills silently stop there.** Before you undo, look at Planned bills, cancel each amount you must bill in the meantime and bill it there under a new reference. Do not approve or reject a plan still waiting. The changelog says what else the older version does with newer records.

## Moving from 0.1.39 to 0.1.40

An agent can check whether a customer's card may be charged before it promises a charge, and an existing customer can pay one bill on a page. **Imports of real books stay on hold.**

There is no new migration: switch the whole Worker, then list the tools again. Give an agent `read.customer_card` only if it should use that tool. The boxes a customer ticks about later charges have new words, and you should decide what a card chosen under the older words allows. Read that and the known money faults in [the changelog](CHANGELOG.md) before you charge a card.

To undo, first deactivate every payment link that pays one invoice, paid ones included, at `/app/payment-links`, then restore the signed v0.1.39 on the same stores. A pay page left active there takes money again as an ordinary one-time link. The changelog says what else the older version does with newer records.

## Moving from 0.1.38 to 0.1.39

An agent can read a bank statement and mark the right bills paid, move a payment off the wrong one, turn signed offers into bills and read back what became of them. Seat changes can start on the renewal day.

Apply `0192_payment_moves.sql` once, then switch the whole Worker. No other migration is new. List the tools again afterwards. Give an agent `read.bank_matches` or `record.payments` only if it should use those tools. Read the known money faults in [the changelog](CHANGELOG.md) before you record a statement.

To undo, restore the signed v0.1.38 on the same stores and keep the migration. Before you do, settle waiting approvals, above all bills proposed with `bills.propose`: the older version cannot approve them. Do not type a bank transfer there that a statement already recorded. The changelog says what else the older version does with newer records.

## Moving from 0.1.37 to 0.1.38

A company keeps its books in Pantry with one send and one check, handles write-offs, balances and plan changes in its own currency, and can send a paid customer a copy of their invoice. **Imports of real books stay on hold.**

Before the switch, follow the steps in the 0.1.38 entry of [the changelog](CHANGELOG.md). Apply `0188_imported_price_intervals.sql` and `0191_own_currency.sql` once, in that order, then switch the whole Worker. No other migration is new. List the tools again afterwards. Sending to the books needs a Pantry with the sales ledger. Prepare waiting write-offs again, and in another currency than US dollars also contract setups, price simulations and notices. Read the known money faults in the changelog before the first bill run.

To undo, restore the signed v0.1.37 on the same stores and keep both migrations. Do not press **Sync invoice and payments** there for a company that has sent to the books. The changelog says what else the older version does with newer records.

**Moving in from Stripe Billing.** Daily, weekly, monthly and yearly prices keep their interval, renewal date, trial, coupon and quantity. `shadow/check` compares the last bill Stripe sent for each subscription with what Nectar would bill, and says what is ready, what is held and why, and what ends in Stripe. The owner starts everything that is ready with one decision. `shadow.handover` then names every subscription that both sides would bill, or neither. The move is in the currency the company is set up with. Records in another currency stay in Stripe, and nothing is converted.

**The hold on real books.** The move was tested with invented Stripe companies, not with a real account. The hold can be lifted when all five of these are true:

1. The revenue-history limits in the 0.1.31 notes are closed, or Finance has reconciled the full history independently.
2. A capture from a real Stripe test account has gone through preview, apply, check, undo and apply again.
3. One full month there equals Stripe's own upcoming invoices, customer by customer, with tax.
4. The largest book you expect fits the limits of your Cloudflare plan.
5. The owner has decided how each customer pays the first invoice here.

**What stays in Stripe.** Cards stay in Stripe. So do paused, scheduled, tiered and one-time records, and prices or past invoices that already include tax. Nectar has one tax rate, so customers taxed at a second rate are held, and a trial that Stripe will tax at another rate stays there. A subscription with a fixed-amount coupon on a daily or weekly price stays too, unless the coupon applies once. A subscription cancelled on the day it started is not imported. One that renews on the day of the check is held, because Stripe may already have billed it. Purchase order numbers, requests not to be mailed and customer balances are listed, not carried.

**Books imported before this version.** Undo that import, then import again before you start anything in it. Earlier versions billed its fixed prices after the period instead of before it.

Follow [how to keep the books](docs/agents-and-access.md), [how to move in](docs/move-in.md), [credit notes and their limit](docs/receivables.md#credit-notes) and [what Nectar does not do](docs/limits.md).

## Moving from 0.1.36 to 0.1.37

When an agent asks a person for a yes, the person now has 30 days to answer, or as long as the company's own policy says. Before this release the request ended with the agent's key, after about five minutes. [How long a request waits](docs/agents-and-access.md#how-long-a-request-waits-for-a-person) says what ends it early.

**Check the wait in your policy.** A policy saved before this release keeps the wait written in it, and Nectar's policy form wrote one day. To get 30 days, set the wait to `P30D` where the company's policy is managed, in Business or in Nectar, and save it.

**Requests already waiting at the update** keep their short deadline. Answered in time, they run. One that has expired stays expired: the agent asks again and then has the full wait.

Keep rer 0.2.262, frozen dependencies and migrations through 0183. This update needs no migration, setting, binding or new permission. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy. If you delete old `agent_door_events` rows, keep the first `policy.adopted` event of the current sequence. The paired Business reads the sign-in details again to issue longer keys.

For an undo, restore only signed v0.1.36 with its original bindings on the same stores, and keep migration 0183. There is nothing to undo in the database. Then do not answer requests made on 0.1.37: a yes given after the asking key ended closes the request as `approval_authority_lost`. Nothing runs, and it stays closed after the next upgrade, so the agent must ask again. Requests nobody answered can be answered again after the upgrade. Version 0.1.36 accepts keys of at most 15 minutes, so the Business must issue short ones again. It collects an approved read only with the consent that asked. Never rewind, backfill, reissue, replay or rewrite a packet.

## Moving from 0.1.35 to 0.1.36

A payment link now takes a buyer's money once, whatever is retried, closed or late. Money sent back by hand can be recorded in any currency.

**One payment for each purchase.** Stripe's page now places a hold on the buyer's card. Nectar takes the money once, when the buyer returns, when Stripe reports it or within a minute. It releases the hold when the same email address already paid for that link within a day, or when the link or the live switch was off at the time of payment. The buyer's page then says the card was not charged, and an agent reads the reason as `notCharged`. A buyer who wants a second one ticks a box on the page or sends `repeat`.

**Refunds count what Stripe already sent back.** `invoice.refund.preview` reads the charge at Stripe, and shows refunds made there that no webhook reported. Before this release, a credit to the customer balance could be recorded for money that Stripe had already refunded. That is now refused as `exceeds_refundable_amount`.

**Returned money in any currency.** `payment.return` now covers every currency Nectar bills in, and card payments taken on a desk terminal in AUD or NZD. Nectar records the return and its credit. It never sends the money. The refunds report is in US dollars at the rate recorded for that day. The owner's limit for a second approver is a US dollar amount, so while it is set, a return in any other currency is refused as `currency_credit_policy_not_supported`.

**Four limits of 0.1.34.** The notes for 0.1.34 left these out, and 0.1.35 still has them. All four are fixed here:

- Double charge within a minute: two pages open for one buyer could both be charged. Now one is charged and the other hold is released.
- The open page of a deactivated link could still charge a card. Now the page closes at once, and a later payment is released.
- For 24 hours after a key change, a page left open could still charge a card, and Nectar did not record it. Now the page only holds the amount. Nectar takes nothing without the old key, and the hold lapses after about seven days.
- An event for a Stripe customer Nectar does not know was answered with 409. It now gets 200, is not recorded and raises no alert.

**What still stands.** Another email address counts as another buyer. A second subscription signup is refused only after the buyer saved a card. A page opened by 0.1.35 or earlier still charges at once until it expires, within 24 hours. `nectar.refund.status` covers US dollar invoices only, so read the invoice to see a return in another currency. The limits on invoice email and refund credits in the 0.1.35 notes and the finance limits in the 0.1.31 notes stand, unchanged. Keep imports paused and keep the Finance hold.

**Live links have been proven only against a simulated Stripe. No real card has been charged.** First buy once through a test link on real Stripe with a test-mode key. Then the owner makes one small live purchase and checks that Stripe authorized and captured it once for the exact amount, that Nectar shows one paid invoice with mode `live`, that a second purchase with the same email address is released, and that a refund appears once in both. Add a live-mode Stripe webhook first.

For example, a hotel paid 221.40 EUR by bank transfer and gets 110.70 EUR back from the company's bank. A person records it with `payment.return`. The invoice stays paid, a credit of 110.70 EUR takes back 90.00 of revenue and 20.70 of VAT, and repeating the request changes nothing.
Follow [how live payment links work](API.md#live-payment-links), [the first live purchase](OPERATIONS.md#live-payment-links)
and [how to record returned money](API.md#returned-wires-and-checks-pay-004).

Keep rer 0.2.262, frozen dependencies and migrations through 0183. This update needs no migration and no new permission. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy. If live payment links are on, a page already open at Stripe still charges at once until it expires. To avoid that, the owner turns live links off and waits until `unfinishedCheckouts` is 0 before the switch, then turns them on and activates each link again. List the tools again after the switch. Do not turn on live payment links, change the credit limit or ask for the Stripe key yourself.

Before an undo, turn live payment links off while their key is saved, and wait until `unfinishedCheckouts` is 0. Settle every open refund and return. Then restore only signed v0.1.35 with its original bindings on the same stores, and keep migration 0183. Version 0.1.35 cannot take or release a hold: the buyer sees the payment as pending, nothing is charged, and the hold lapses after about seven days. Finished link purchases stay paid and recorded once. A return in another currency stays on its invoice with its credit, but the 0.1.35 refunds report shows it as the same number of US dollars, so do not use that total. Version 0.1.35 also refuses new returns in other currencies and has the four limits above again. After the next upgrade Nectar takes or releases the holds that remain, once each, and the report is right again. Never rewind, backfill, reissue, replay or rewrite a packet.

## Moving from 0.1.34 to 0.1.35

A refund made in Stripe can now be credited once in Nectar, an invoice can be emailed by private link through the Business relay, and an agent can see what happened to that email.

**Refunds made in Stripe.** Nectar shows the money leaving as soon as Stripe reports it. The refund stays marked as not credited until a person issues its credit, and until then the revenue for that month says it is not final. `revenue-journal` and `revenue` give the exact request to send. Only whole US dollar refunds of one invoice can be credited this way. The credit takes its share of the tax, is made once, never exceeds what the invoice charged and sends no money. While such a refund waits, Nectar refuses to send another refund on that invoice as `processor_refund_not_credited`.

**Invoices sent by link.** The Business relay takes no attachments, so each recipient gets a private link to the invoice and its PDF for 30 days. The relay sends nothing to customers until the owner turns that on; those invoices stay not sent, and finance can send them afterwards. Finance can also send to a corrected address. A person who said stop, or did not ask for the mail, is never sent another invoice and gets no resend. Sent means the mail service accepted the message. It does not mean the customer received it. If the service's answer is lost, the result stays unknown and Nectar never sends to that address again.

**What an agent can check.** `nectar.invoice.delivery` says whether an invoice email was accepted, refused, waiting or unknown, with the reason and next step. It names roles, never addresses, and cannot send. An agent limited to named reads needs the new `read.invoice_delivery` permission. Refused requests now name the wrong argument, and a read says which arguments it did not use. Clients should list the tools again.

**Stop.** The signed policy must match the paired Business settings. If they name different installations, Nectar counts as stopped until they are reconciled. Stop and a mismatch both hold invoice mail through the relay.

**What was not proven.** The relay was tested only as a fake, and no real mail, card or Stripe refund was used. A refund that covers several invoices, or that belongs to an imported, prepaid, usage-correction or plan-change invoice, cannot be credited this way. A credit already issued stays if Stripe later fails the refund. Nectar cannot see a refund until Stripe reports it, so add the live-mode Stripe webhook.

The live payment limits in the 0.1.34 notes and the finance limits in the 0.1.31 notes still stand, unchanged. Keep imports paused and keep the Finance hold.

For example, someone refunds 100.00 of a taxed 1,080.00 invoice in Stripe. Cash falls by 100.00 at once. An agent reads the refund in `revenue-journal` and hands the owner the request. After one approval revenue falls by 92.59 and tax by 7.41, and repeating the request changes nothing.
Follow [how to credit a refund made in Stripe](API.md#refunds-made-in-the-processor-pay-004), [how invoice email works](API.md#issued-invoice-email)
and [how an agent checks it](docs/agents-and-access.md#check-an-invoice-email).

Keep rer 0.2.262, frozen dependencies and migrations through 0183. This update needs no migration. Before replacing the Worker, confirm Stop is adopted, check that the signed policy and the paired Business settings name the same installation, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy. List the tools again after the switch. Ask the person who grants access to add `read.invoice_delivery` for agents limited to named reads; do not add it yourself. Invoices issued while invoice email was off are not sent later.

Before an undo, issue every prepared credit for a Stripe refund, let queued invoices send, turn invoice email off, and remove `read.invoice_delivery` from grants. Then restore only signed v0.1.34 with its original bindings on the same stores, and keep migration 0183. A credit already issued stays, once, with its refund completed and sent. An invoice already mailed keeps its record and its link still opens. Version 0.1.34 has no `nectar.invoice.delivery` and does not mark uncredited refunds, so its revenue looks final when it is not. It shows a prepared credit for a Stripe refund as `not_sent` although the money went back, cannot approve it, and does not stop a second refund of that money: send no refund there on an invoice already refunded in Stripe. It cannot send invoice mail through the relay and marks a queued invoice blocked. After the next upgrade the unfinished credits can be issued, and a blocked invoice needs a person to review a resend. Never rewind, backfill, reissue, replay or rewrite a packet.

## Moving from 0.1.33 to 0.1.34

An agent can now bill something sold once, see what changed and match a payment to its invoices. The owner can also let payment links take real cards.

**One-off invoices.** An agent with a `prepare` credential can propose an invoice for a new or existing customer. One approval adds the customer, issues the numbered invoice and sends it. Every request carries a lasting `reference`, such as a deal ID, so a repeat makes no second invoice.

**What changed.** `changes` returns new subscriptions, plan and seat changes, cancellations, failed payments and recovered payments in one read, and says where to continue. `subscriptions` lists every subscription. `payments` and `nectar.customer.billing` show which invoices a wire, check or card payment paid, with its amount before tax and its tax. These reads and refund requests show `mode`: `live`, `test`, or null where Nectar verified no card.

**Returned wires and checks.** A person can record money already sent back with `payment.return`. Nectar sends nothing. The invoice stays settled, so if the customer still owes, bill again under a new reference.

**Live payment links are off until the owner turns them on.** The owner saves the live Stripe key, confirms a second factor and opens **Payment links**, **Live payments**. That page names the Stripe account that receives the money. No agent, credential or finance member can turn them on. A test link never becomes live.

**This has been proven only against a simulated Stripe. No real card has been charged.** Before sharing a live link, the owner should buy one small item through one, check it in Stripe and in Nectar, and refund it.

**Before you change the key or undo.** Turn live links off first. That refuses new payments at once and closes the Stripe pages still open. With the old key gone, Nectar cannot close them, and a buyer can still pay on one. A database rewind can bring the switch back, so remove `STRIPE_BILLING_SECRET` before a rewind.

**Add a live-mode Stripe webhook.** Without it, Nectar does not see disputes or refunds made in Stripe.

**What stays in test mode.** Automatic collection, card changes by customers, part payments and bank transfers. The switch covers payment links only. A live subscription link saves a real card. If someone then separately confirms a collection, trial charge or prepaid top-up on that card, it takes real money, even with live links off. Refunds cover only untaxed US dollar invoices paid in full by one verified card payment.

The limits on revenue reads and closed books in the 0.1.31 notes still stand, unchanged. Keep imports paused and keep the Finance hold.

For example, a sales tool closes a 500.00 onboarding deal and proposes its invoice under `DEAL-77`. The owner approves once. When the customer's wire arrives, the tool reads it under `payments` with that invoice beside it.
Follow [the one-off invoice request](API.md#propose-a-one-off-invoice), [how to keep another tool in step](API.md#keep-another-tool-in-step)
and [how the owner turns on live payment links](API.md#live-payment-links).

Keep rer 0.2.262 and frozen dependencies. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy. On signed v0.1.33 with migrations through 0182, apply 0183_live_payment_links.sql once, then switch the whole Worker. The migration adds one empty table and changes no existing record. No new permission is needed. Do not turn on live payment links for the owner or ask for the Stripe key.

Before an undo, turn live payment links off while their key is still saved, and wait until `unfinishedCheckouts` is 0. Decide every open one-off invoice proposal, and settle every open refund and pending payment return. Then restore only signed v0.1.33 with its original bindings on the same stores, and keep migration 0183. Version 0.1.33 refuses live links, does not record a live payment made on a page left open, and ignores the switch, so a switch left on is on again after the next upgrade. It can reject one-off invoice proposals through the API but cannot approve them or open their pages, even decided ones. Invoices, payment returns and payments already recorded stay as ordinary records, and money already taken or sent stays so. Never rewind, backfill, reissue, replay or rewrite a packet.

## Moving from 0.1.32 to 0.1.33

An agent can now get a refund, a plan or seat change and a cancellation decided with one approval each, and can report what happened to the money.

**Subscription changes.** An agent with a `prepare` credential can propose a plan change, a seat change or a cancellation. Nectar works out the effect. Nothing changes until an owner or finance member approves, and that approval applies exactly what was shown, once.

**Refunds.** Up to the owner's second-approver limit, one approval now sends a proposed refund. Above the limit one person still prepares it and a different person approves. An identical request returns the proposal that is already waiting. Refund reads add `delivery`: `not_sent`, `unconfirmed`, `sent`, `credited` or `failed`. When the processor's answer is lost, **Check existing refund** on the proposal page reads the refund and never sends another.

**Clearer requests.** Pending proposals name their invoice, and `invoices?search=` finds an invoice by its number. Each proposal asks for one thing. A request flag that is not exactly `true`, or two flags together, is refused. Refusals say which proposal to send instead.

**What still needs a person.** Every approval. A failed refund: someone must arrange another way to pay the customer, and the credit note and cash record stay as first recorded. A cancellation that would credit service already invoiced: a member starts it from the subscription.

**What is still refused.** Payment links refuse a live Stripe key. Refunds cover only untaxed US dollar invoices paid in full by one test-mode card payment.

The limits on revenue reads and closed books in the 0.1.31 notes still stand, unchanged. Keep imports paused and keep the Finance hold.

For example, an agent proposes four more seats from 16 November and the owner approves them once. A customer who was charged twice gets 49.00 back after one approval, and the agent then reads `delivery: sent` before replying.
Follow [the refund walkthrough](docs/receivables.md#answer-a-refund-request-from-a-support-ticket)
and [the request fields](API.md#proposals-the-agent-prepares-a-person-approves), or play [a working week](examples/halyard-desk/README.md).

Keep rer 0.2.262, frozen dependencies and migrations through 0182. This update needs no migration or new permission. Integrations that send a request flag such as `invoice_refund` with a value other than `true` or `false` are now refused. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy.

Before an undo, decide every open plan, seat and cancellation proposal and settle every open refund. Then restore only signed v0.1.32 with its original bindings on the same stores. Version 0.1.32 can reject these subscription proposals through the API but cannot approve them, and it cannot open their pages, even decided ones. It asks a person to prepare every proposed refund, whatever the amount, and has no page button to check an unconfirmed one; use `invoice.refund.reconcile`. Changes, cancellations and refunds already approved stay as ordinary records, and money already sent stays sent. Never rewind, backfill, reissue, replay or rewrite a packet.

## Moving from 0.1.31 to 0.1.32

An agent can now take a new installation to its first paid invoice in Stripe test mode, and can see what each ad or other source has earned.

**First customer.** `nectar.setup.status` lists the remaining steps in order, who takes each one and where. An agent with a `prepare` credential can propose a new product with its first monthly price, existing prices or a one-time amount, together with the payment link a buyer opens. Nothing is created until the owner approves that exact offer with a fresh second factor. The proposal then returns the link, its state and its signups. Refused API requests can carry a `next` sentence. A one-time link payment can be refunded through the existing refund approval.

**Money by source.** For `confirmed_collections`, `nectar.billing.summary` now splits gross, refunded and net cash by the source on each account's join link. The split adds up to the unchanged totals in each currency. It shows which link an account joined through, not why it bought.

**This is not yet a first real payment.** Payment links refuse a live Stripe key. The owner still enters the Stripe key and the billing identity, and declares and reviews tax. Refunds on taxed invoices are still refused.

When a customer is erased, or a store is restored from an export, that money moves from its source to `source_removed`. A source can then read lower than before. The totals do not move.

The limits on revenue reads and closed books in the 0.1.31 notes still stand, unchanged. Keep imports paused and keep the Finance hold.

For example, an agent proposes a 50.00 workshop and the owner approves it. A buyer who arrives through `utm_source=ads.example` pays, and 20.00 is refunded. The `ads.example` row then shows 5000 gross, 2000 refunded and 3000 net, in cents.
Follow [the steps to a first paying customer](docs/agents-and-access.md#from-a-new-installation-to-the-first-paying-customer)
and [how to prepare an offer](API.md#prepare-an-offer-and-its-payment-link).

Keep rer 0.2.262, frozen dependencies and migrations through 0182. This update needs no migration or new permission. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy.

Before an undo, reject every open offer proposal and settle every open refund of a one-time link payment. Then restore only signed v0.1.31 with its original bindings on the same stores. Version 0.1.31 cannot approve offers or prepare these refunds, and it cannot open the page of any offer proposal, even a decided one. Products, prices and links already approved stay as ordinary records and keep working. Deactivate any link that should close. Money by source is only a read, so it leaves nothing to undo. Never rewind, backfill, reissue, replay or rewrite a packet.

## Moving from 0.1.30 to 0.1.31

Agents reading monthly revenue now get a refusal when the order of issues around the first close was swapped without leaving a gap, or when a counted invoice or credit was changed. Version 0.1.30 could return wrong figures in both cases. Each new close records how many invoices and credits it counted, with digests of their IDs, amounts, dates and links. Reports, journals, both CSVs and signed monthly reads check them, including reads collected on an earlier approval.

Approving one customer's erasure no longer blocks other customers' months or the next close.

**What can still be wrong.** Closes made on 0.1.30 or earlier have no such record, and upgrading does not add one. A swap around them can still return wrong figures. Changes to invoices or credits issued after the latest close are not detected. An erasure approved on an earlier version may already have damaged a saved close, and the affected months stay refused. When retention ends and an erased customer's records are removed, months that relied on them refuse. Other months return only the remaining customers' amounts.

Agents must check the tool result even on HTTP 200. `book_read_unavailable` means there are no figures. Keep imports paused and keep the Finance hold until the full history, packets and ledger are reconciled independently.

For example, B is billed 50 cents in June for March service, after an
empty April close. May should show 50. If the issue and close swap places
with no gap, 0.1.30 shows 50 in March and zero in May. For a close made on
0.1.31, both months are refused instead.
Follow the [Finance steps](docs/agents-and-access.md#when-a-monthly-revenue-read-fails)
and note [what changes after an erasure](docs/agents-and-access.md#after-a-customer-is-erased).

Keep rer 0.2.262, frozen dependencies and migrations through 0182. This update needs no migration or new permission. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy.

For isolated rollback, restore only signed v0.1.30 with its original bindings on the same stores. It ignores the new close records, so swapped or edited books return wrong figures again, and an erasure approved there can damage a saved close. Keep revenue reads, exports, erasure approvals, posting and close shut until corrected code returns. Never rewind, backfill, reissue, replay or rewrite a packet.

## Moving from 0.1.29 to 0.1.30

Nectar now checks for a gap between the first revenue close and a later invoice or credit. The issue could have occupied the close’s current position and the close could have occupied the gap. When that uncertainty changes a month or its opening balance, Nectar withholds the affected reports, journals, both CSVs and signed monthly reads, including retrieval after approval. It also blocks the next close. Independent months and supported late adjustments remain available.

A complete reorder or a lost tail can leave no visible gap. Genuine late activity can also be withheld. Keep imports paused. Hold affected figures, openings, comparisons, cached results, exports, forecasts, posting and close until Finance independently reconciles the full sequence, source records, packets, openings, journals and ledger.

For example, a credit at 3 and an empty April close at 4 may now appear
as a close at 3 and a credit at 5. Even with the same packet and balanced
journals, March can show 300 cents and May −10 instead of 290 and zero.
Follow the [Finance reconciliation steps](docs/agents-and-access.md#when-a-monthly-revenue-read-fails)
on an isolated copy. Check the entire range with current authority and
both exports. Escalate any frozen or posted discrepancy to the accountant.

Keep rer 0.2.262, frozen dependencies and migrations through 0182. This update needs no migration or new permission. Even under Stop, isolate calls, decisions, events, retries, queues and jobs outside the Worker. Pause intake, billing and transfers. Reconcile uncertain effects against requests, receipts, audit, packets and ledger. Resolve each native hold separately. Retire each affected grant while linked, including separate owner grants. Confirm receiver enforcement, revoke affected consents, withdraw links and verify denial. Close remaining policy and decision delivery. Drain, freeze writers and back up the Worker, bindings, D1 and objects.

For isolated rollback, restore only signed v0.1.29 with its original bindings on the same stores. Preserve migrations, ledger, packets, issue evidence, grants, holds, decisions, keys, receipts, usage, erasures, audit and revocations. Never rewind, backfill, reissue or replay. Version 0.1.29 can silently move a March credit into May. Keep affected paths shut until corrected code returns and Finance completes independent reconciliation.

## Moving from 0.1.28 to 0.1.29

Nectar checks whether missing audit entries could have held both an invoice and its credit, or the first revenue close itself. When the order could change a figure, Finance reports, journals, both CSVs and signed monthly reads withhold it. This includes a single month requested again after approval. Nectar also blocks the next close. Independent months and supported late adjustments remain readable.

A filled gap or a missing end of the audit history can still hide a change. Keep imports paused. Withhold affected figures, opening balances, comparisons, exports, cached results and forecasts. Suspend posting and close until Finance reconciles the full sequence, source records, packets, journals and ledger against an independent archive.

On a private restored copy, compare the original approvals, issue events,
credits and first close in sequence order. A balanced journal can put
earnings in the wrong month. Follow the [Finance reconciliation steps](docs/agents-and-access.md#when-a-monthly-revenue-read-fails)
and recheck both exports and current authorized reads across the full range.
Escalate posted differences to the accountant.

Keep rer 0.2.262, frozen dependencies and migrations through 0182. No migration or new access is required. Even under Stop, isolate calls, decisions, events, retries, queues and jobs outside the Worker. Pause intake, billing and transfers. Resolve native holds individually. Reconcile uncertain effects with original requests, receipts, audit, packets and ledger. Retire affected grants individually while linked, including separate owner grants. Confirm retirement at the receiver, revoke affected consents, withdraw links and verify denial. Close remaining decision and policy delivery. Drain, freeze writers and back up the Worker, original bindings, D1 and objects.

For isolated undo, restore only signed v0.1.28 and its original bindings on the same stores. Preserve migrations, ledger, packets, issue evidence, grants, holds, approvals, keys, receipts, usage, erasures, audit and revocations. Never rewind, backfill or replay. Version 0.1.28 can silently overstate or understate March revenue. Keep all affected paths closed until corrected code is back and Finance completes independent reconciliation.

## Moving from 0.1.27 to 0.1.28

Keep imports paused. Retain rer 0.2.262, frozen dependencies and migrations through 0182. No new migration. Even under Stop, isolate calls, decisions, events, retries, queues and jobs outside the Worker. Pause intake, billing and transfers. Resolve each native hold separately through restricted controls. Reconcile uncertain effects against original requests, receipts, audit, packets and ledger before retiring affected grants. Confirm retirement, revoke affected consents, withdraw links and verify denial. Close decision and policy delivery. Drain work, freeze writers and back up the Worker, bindings, D1 and objects.

For isolated undo, restore signed v0.1.27 with its original bindings on the retained stores. Preserve migrations, ledger, packets, issue evidence, holds, grant history, revocations, receipts, usage, audit, erasures and keys. Never replay, rewind or infer order from dates. Version 0.1.27 can silently shift January earnings into April or a March credit into May. A further close can freeze the error. Keep affected data, exports, comparisons, posting and close blocked until corrected code is restored and Finance independently reconciles the full history.

On an isolated copy, follow the [Finance reconciliation steps](docs/agents-and-access.md#when-a-monthly-revenue-read-fails).
Compare each issue and credit with the complete audit sequence, packet
keys, journals and ledger. A balanced journal can contain a displaced
amount. Recheck authority and reread the entire range before resuming.

## Moving from 0.1.26 to 0.1.27

Keep imports paused and rer 0.2.262 paired with the frozen dependencies and migrations through 0182. No new migration. Before switching, isolate affected calls, decisions, events, queues and retries outside the Worker even under Stop. Resolve each native hold separately under restricted controls. Reconcile uncertain outcomes against receipts, audit, packets and ledger before retiring grants. Confirm retirement, revoke affected consents, withdraw links and verify denial. Close policy and decision delivery. Pause jobs, intake, transfers and billing. Drain and freeze writers. Back up the Worker, bindings, D1 and objects.

For isolated undo restore signed v0.1.26 with its bindings on retained stores. Keep migrations, ledger, packets, issue evidence, holds, revocations, authority history, receipts, usage, audit, erasures and keys. Never replay, rewind or guess event order from dates. With missing evidence, 0.1.26 can show a false January zero and move earnings to April. A further close can freeze those amounts. Keep affected paths and writers closed. Withhold affected reports, exports, cached comparisons and derived totals until corrected code is restored and Finance verifies the full history.

On an isolated copy, compare Finance and signed monthly reads with each
issue snapshot, audit sequence, packet and journal. Follow the
[recovery steps](docs/agents-and-access.md#when-a-monthly-revenue-read-fails)
on any refusal or mismatch. After reconciliation, reread the whole range
with current authority. A receipt verifies a decision, not current amounts.

## Moving from 0.1.25 to 0.1.26

Keep imports paused. Before switching either way, isolate affected calls, decisions, events, queues and retries outside the Worker even under Stop. Resolve each hold separately through restricted native controls and reconcile uncertain outcomes with audit and ledger evidence before retiring grants. Revoke affected consents, withdraw links and verify denial. Close policy delivery and decision access. Pause jobs, intake, billing and transfers. Drain and freeze writers. Back up the Worker, bindings, D1 and objects. Keep rer 0.2.262 and the frozen dependencies together. Keep migrations through 0182. No new migration.

For isolated undo restore signed v0.1.25 and its bindings on the retained stores. Preserve the ledger, packets, issue evidence, holds, authority history, revocations, receipts, usage, audit, erasures and keys. Do not replay or rewind. Keep writers and affected routes closed. Withhold affected comparisons, exports and derived totals until the corrected Worker is restored and Finance reconciles the full range. The older projection can move January recognition to April and mark January closed. Closing April there can freeze that displacement permanently.

On a restored copy, compare the same full period range in Finance and
the authorized monthly reads. Check packet membership, the issue audit
sequence and each journal against the ledger. A month without a packet
before an existing close cannot be closed retroactively. For
`revenue_close_balance_mismatch` or a missing signed result, withhold
the whole comparison. Never splice months from different builds or
substitute cached figures. Recheck from the beginning after reconciliation.
The older migration rehearsal below applies to installations before 0181.

## Rehearse on a copy

1. Commit the company source you want to keep. Record the exact running commit,
   the owner email and where private settings are kept. Stop the app and
   take a fresh backup before changing source or applying migrations.

   ```sh
   rer dev --stop
   rer export --output exports/before-upgrade.rer
   git rev-parse HEAD
   ```

2. Clone the company checkout into another directory. Check out the running
   commit, install and import **before** setup. Follow the fresh-checkout
   steps in [RUN-LOCALLY.md](RUN-LOCALLY.md#restore-into-a-fresh-checkout).
   A separate clone gives the rehearsal its own local state. Verify the restored
   copy before updating it. If your old version predates the archive comparison
   script, run it from a newer checkout with absolute paths to the two old-version
   archives. Once you upgrade, use **Restore sign-in** to reissue native team access.
3. Fetch the target from your upstream Nectar remote. The example assumes
   `upstream` points at Nectar and the fetched tag is the intended release.
   On the rehearsal branch, inspect the migration changes and merge the tag.

   ```sh
   git fetch upstream tag NEW_TAG
   git diff --name-status OLD_TAG NEW_TAG -- migrations/core
   git merge NEW_TAG
   ```

   A company-only directory normally merges cleanly when the release adds no
   files there. Settings saved in the database have no Git hunks. A company
   edit to an upstream form, route or theme can conflict. Use `git status` to
   list the files, keep the new upstream behaviour and reapply the company
   intent through settings where possible. Review dependency and generated
   files against the incoming pins. Run `rer install` with the new checkout's
   pins. If the migration inventory changed, run `rer build` and
   `rer run delivery:spec` to refresh the generated deployment specification.
   Regenerate the edition lock even after a clean merge, since it also covers
   the company files. Stage any resolved source files first. The lock tools and
   generated contract instructions are listed in [AGENTS.md](AGENTS.md). Commit
   generated updates with the upgraded company source.
   Keep the names and bytes of migrations already applied. Put company schema
   changes in new migrations. If two branches assigned the same name to
   different migrations and both have already run, stop and resolve the
   histories before starting the app.
4. Run setup with the same saved owner and origin. Run that checkout's quick
   checks before using the result.

   ```sh
   rer setup --owner-email owner@example.test
   rer check
   rer dev
   ```

   Compare the company name and invoice wording, representative record IDs,
   currencies and totals, searches and downloads, and what a restricted member
   can read or change. Confirm that each expected migration ran. Stop the app
   and export a new archive from the upgraded version. Rehearse restoring that
   archive separately before switching over.

When restoring an older backup, preserve any newer unexpired Business access denials from the source or keep Business access closed until those tokens expire. The erasure journal alone does not establish that a newer denial was restored.

Some migrations rewrite data. A newer checkout can return
`schema_mismatch:migration_data` if importing an older archive would skip those
changes. Keep the pre-upgrade source
and archive together. Restore on the matching old source, then run the upgrade
on that populated copy. Compare exports only within the same schema version.
For migrations 0181 and 0182, follow the code rollback below. For other
migrations that require restoring a backup, use a fresh checkout of the
recorded old company commit and the pre-upgrade backup. Reconcile later
writes before switching back.

## Agent approvals across migrations 0181 and 0182

These migrations prepare the store for a coordinated door and verifier
upgrade. The door shipped with Nectar 0.1.24 still exposes report counts on some
unapproved calls. Applying SQL alone does not change its responses or make
it a safe writer for the new authority model.

1. Before upgrading or rolling back, isolate affected reads, direct calls,
   queued deliveries, retries and event routes outside the Worker. Verify
   isolation even under Stop. Resolve holds individually through authorized
   controls, retire affected consents, withdraw links and verify denial.
   Close policy delivery and human decisions. Pause jobs, intake, billing and
   transfers. Drain old writers and outstanding executions. Freeze changes
   and back up the Worker, bindings, D1 bookmark and objects privately.
   Reconcile the installed exclusion lists with the issuer.
2. On the copy, inspect `PRAGMA table_info(agent_door_reviews)`. With Nectar
   through 0180 the last column is `marked_at`. Apply 0181 once to append
   `version`, then 0182 once to install withdrawal on the existing token,
   policy and Business Stop writes. Discard old review snapshots. Existing
   marks start at version zero.
3. Keep `approval_unbound` refusals closed. Reconcile any `uncertain`
   execution against native records and audit. Never supply a replacement
   grant, reset a claim or replay a request to recover its outcome. Keep
   successful reads subject to the original authority and deadline.
4. Switch all writers together with rer 0.2.262 and its installed verifier. Compare the
   private approvals, marks, audit, usage, denials and native books. Check
   that a stopped installation stays stopped. Signed policy Resume cannot
   undo a withdrawal. Nectar's signed detachment has no Resume route.

For a local synthetic rehearsal, set `PREVIOUS_SERVER` to the absolute
path of the saved 0.1.24 `dist/server` outside the checkout. Run these checks
from the refreshed seed after installing the matching verifier. The sponsor probe covers a reminder request. Only trial reports support
an individual staff decision.

```sh
pnpm run build:app
pnpm run typecheck
node node_modules/@runeditrun/rer/cli/agent-door.mjs "$PWD"
node tests/nectar/sanity.mjs --clause door-sponsor sponsorApprovalFlow
node tests/nectar/door-upgrade.mjs "$PREVIOUS_SERVER"
```

For a code rollback, repeat step 1. Restore signed 0.1.24 and its bindings,
frozen dependencies and rer 0.2.243 together. Keep the migrated database,
authority history, keys, decisions, audit, usage, receipts, reporting epoch,
migration history, newer withdrawals, closed claims, erasures and completed
effects. Do not replace it with the earlier snapshot. Keep the outer isolation in place. Leave Business traffic,
policy delivery, decisions and retries closed on an older Worker until
equivalent enforcement is restored. An older writer can ignore withdrawals
or mark reviews without advancing their versions.
