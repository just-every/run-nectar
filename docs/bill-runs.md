## Prepare a bill run

**Check account holds first.** Pause automatic billing and charging for
corrected, voided or erased usage, a missing original month's calculation
after another customer's erasure, unsettled imports or uncertain relief
for a duplicate.
[Reconcile the account](/docs/backup-and-restore#bill-from-another-service)
before approving, applying credit or resuming. Keep held accounts out of
bulk approvals and finalization even if a draft is clean. Never bill erased
usage. For an interrupted day, [check the jobs that ran](/docs/agents-and-access#when-a-daily-run-did-not-finish)
before doing anything by hand.

Open **Billing**, choose the **Month** and press **Prepare draft**. Nectar
drafts one invoice for every subscription period that started in that month and
has ended. Periods not yet due, not yet ended or already invoiced are listed,
not drafted. A plan billed ahead, such as a yearly one paid in advance, is drafted
from the day its period starts, and the page offers the current month when you
sell nothing else. Preparing again replaces the draft.

If a run stalled after you erased a customer, choose the same month and press
**Prepare draft** again. Nectar leaves the erased customer's records and all
issued invoices untouched. Earlier approvals do not carry over. A fresh
draft cannot restore the original month's calculation. If you cannot
establish that basis for another customer, leave that account paused.
Compare the new drafts with the source records and review only cleared
accounts. Do not undo an import or restore erased data to clear a hold.

A later invoice may already include the earlier month's usage. For a plan
with a monthly fee and a per-unit price, check which events that invoice
billed. If March already billed all of February's usage, prepare February
again and check for just the February fee. Leave the March invoice in place.
If the draft repeats any usage charges, hold it for review. Once finance
has verified the original basis, the remaining fee and its tax, approve
and finalize the refreshed February draft once. Check both invoice numbers
and confirm the two months together include each event and each fee once.

## Review it

The bill run shows the month on one page:

- **Invoices**, **Subtotal**, **Tax**, **Total**, and the change against the
  previous month's run.
- **Exceptions**: missing usage, a large change against the customer's previous
  invoice, unrated usage, no billing email, tax not declared, credits that
  exceed charges, and a mismatch with the previous biller. Tax not declared and
  credits exceeding charges block approval until they are fixed. A change of
  seats or plan that a person approved since the last invoice is not a large
  change when the invoice holds flat and seat prices only. Automatic invoices
  leave every draft with an exception here for a person.
- **Draft invoices**, each with its change against the last invoice. **Review →**
  opens one.
- **Credit is used as these bills issue**, when the owner's setting takes credit
  off the next bill and a customer here has money held. Each name opens the
  draft, which shows what it will use. To keep a deposit, see
  [Keep a deposit when credit applies by itself](/docs/receivables#keep-a-deposit-when-credit-applies-by-itself)
  before you finalize.

### Reconcile unbilled usage

Match the service dates in **Usage** with the source in **Unbilled rated
usage**. The inspection counts source records. A time-weighted line can also
use a snapshot from before the period. Use the line’s saved quantity and
event references to check the charge. Check the usage CSV’s effective status
before counting a reading. Omit `voided` events. Treat `unknown` as
unresolved. The report lists erased usage separately under **Not in this
total**. Its record counts and plain sums have no billable amount. Never
add them back, even from an earlier frozen report.

Add current rated usage and approved next-invoice debits before tax. For
example, $12.50 of calls plus two $5 debits gives $22.50. A customer with
only a debit can have a charge with no new events. Match each debit to its
original invoice and correction. Preparing a new draft leaves it pending.
After issue, check those lines on the numbered bill and the original tax
adjustment separately. A monthly snapshot keeps the figures it had when
generated, even after the live entry disappears.

The report places a debit in the month of the last reviewed period’s
exclusive end. Check the next eligible invoice if the customer has several
billing intervals or a different period was issued first. Do not add live
monthly previews together. The same late reading can appear in more than
one until billed. A frozen report from an earlier version can lack the
breakdown and omit pending debits. Use the approved corrections and issued
lines to reconcile it.

## Read an invoice

Each line shows its charge, quantity, unit price and amount, with its rule
underneath (for example `unit × quantity`, or `sum of event quantities × unit,
rounded half away from zero once`). **Details** on a line holds the full
evidence: the days, the events, the price version. Under the lines are the
subtotal, the tax at the declared rate and the total.

**Comparison** shows the customer's previous invoice and, for a subscription
moved in from Stripe, whether Stripe's invoice agrees on every price.

## Approve

**Approve clean drafts** approves every draft with no exceptions. When
exceptions are listed, tick **I reviewed the exceptions** and press **Approve
reviewed drafts**, or approve one invoice from its page.

Approval names the exact inputs. If usage, a price, a contract exception or the
tax policy changes before finalizing, the approval no longer holds: prepare the
bill run again and review it.

## Finalize

**Finalize approved** numbers and issues every approved invoice whose inputs are
unchanged. The invoice date can be any day from the end of the billed period up
to today (it defaults to today); the due date follows your payment terms. Each
period is billed once, and each usage event is billed on one invoice only.

To send a bill from your own mail, open the invoice and press **Download the bill
(PDF)**. An agent with a credential reads the same file at
`GET /api/nectar/invoices/ID/pdf`. A download is not recorded as a delivery. To
have Nectar email new invoices, turn on **Invoice email delivery** under
**Billing** first: a bill issued before that is not emailed later by itself.

The PDF names itself an invoice with its number. It carries your legal name and
address as they were when you issued it, the customer's name and address, and
dates the way your country writes them. Nectar never writes "Tax invoice". Where
your tax office asks for those words, put them in the invoice footer.

Issued invoices never change. For an ordinary reduction see
[Credit notes](/docs/receivables#credit-notes). For billed usage, first
[check for existing corrections and credits](#check-a-charge-for-usage-already-voided).

## Bills with a later day

A signed sale can have several billing dates that are not a subscription, such
as a deposit now and further amounts on the first of the next three months. An
agent [prepares every bill at once](https://github.com/just-every/run-nectar/blob/main/API.md#plan-the-later-bills-of-a-sale).
You see each day, amount, tax, total and recipient on one page and approve the
whole plan. Nectar issues each bill on its day in your time zone, from the hour
set for automatic invoices, and emails it if issued-invoice email is on.

**Billing tools → Planned bills** shows what goes out when, what was issued and
what is held, with the reason and the next step. **Home** counts bills that did
not go out. You can move or cancel one bill, or all that remain. Nectar never
issues a planned bill for another total than you approved. A corrected address
does not stop it.

A planned bill is not an invoice. It is not in what customers owe, in overdue
amounts or in revenue until it is issued. **Receivables** and the money reports
name the planned amounts they leave out.

## Keep the evidence

**Download bill run (JSON)** saves every invoice in the run with its lines,
calculation inputs, fingerprint, approval and issue events.

## Correct historical usage

Before any action, compare the original readings and service dates with
issued lines and tax, numbered credits and every pending or approved
adjustment. From an issued invoice open **Historical usage replay**.
Preview every billed month through the latest issue, first with empty
event lists, then with the actual proposed changes. Preview uses saved
prices, metric versions, opening readings and tax. It writes nothing.
An export or an unbilled total alone cannot establish the balance.

For more than 36 months, inspect consecutive ranges of up to 36 issued
months. A later month can depend on an earlier one. Do not sum previews
or use a short range to settle the full history. If any month or its
original inputs are missing, leave the account on hold. Check for
[duplicate charges](#check-a-charge-for-usage-already-voided) before
preparing a change.

Once reconciled, **Prepare governed correction** saves a proposal for
the complete affected chain, including tax, revenue, the reason and
the explanation to the customer. For longer chains use **Prepare
complete correction**. Verify all periods and any credit assignments
on the full proposal before deciding. If you cannot verify them, stop.

The owner's governed correction policy chooses the next invoice, a separate
correcting invoice, or a credit note. Positive differences bill next period or
on a separately reviewed invoice; negative differences always use numbered
credits. Above-threshold credits need a human financial preparer and a different
approver. Stale or duplicate approvals are refused; originals stay unchanged.
Unresolved historical usage and pending corrections block ordinary issue.

Carried credits reduce what is owed after the new invoice total; they do not
reduce new tax or revenue. A correcting draft whose available credits change
must be refreshed and reviewed again. Approval reserves the frozen customer
explanation atomically with the financial adjustment. Message outcomes remain
visible; provider acceptance is not delivery, and uncertain sends are not retried.

### Review an unissued debit for a voided reading

A correction saved before upgrade may have added an opening reading after
an earlier correction voided it. A later replay can show zero change while
the old debit still waits on a separate draft or the next invoice. Even an
approved draft can be on hold. **Do not issue it or give a hand credit.**

1. Follow **Review the unissued debit and earlier void** on the invoice or
   open **Historical usage replay** on the subscription. If the request is
   still pending, reject it. Preview any real additions separately.
2. For an approved correction, match the reading, earlier void, original
   bill, saved explanation, subtotal and tax under **Unissued debit on hold**.
   Check later corrections and any credits. New drafts and live unbilled
   totals exclude the suspect debit. Saved drafts, evening previews and
   delivered reports still show the figures captured at the time.
3. If the entire debit and its tax came from that reading, an owner or
   finance approver can confirm **Retire unissued debit**. This records the
   decision in the audit trail and discards any dedicated correcting draft.
   It sends no message and issues no bill or credit. There is no undo.
   If the option is absent or the evidence is unclear, leave the debit on
   hold for finance. Keep automatic billing paused during reconciliation.
4. Review any genuine usage changes through the latest issued month.
   Prepare affected bill runs again, compare each month's net charges and
   tax against the corrected usage, and check the new totals before approval.
   Keep the earlier reports with the decision and share a fresh report if
   needed. Before reverting to older software, stop automatic and manual
   issue. Older software can pick up the queued line again.

**A credit given by hand for this debit is now too much.** Retiring the debit
does not take that credit back, and neither a preview of zero nor a balance of
zero shows it. Match every hand credit on the account to the charge it was for.
If that charge was never issued, finance decides with the customer how the
amount is billed again. Keep the account paused until then.

Some debits have no **Retire** option: when the reading lasted into a second
month, or when another reading of the same subscription was billed twice.
Nectar has no way out of these yet. Leave the subscription on hold.

An account can have both kinds of debit. Open each subscription and check
its own drafts and pending lines. If a line has an issued invoice number,
follow the issued-charge review below. Check notes on the other subscriptions
too. Retirement cannot reverse an issued charge. An allowance for an outage
stays separate even when it equals the debit. If an older correction has
already displaced the evidence, reconstruct the amounts from the original
documents with finance and keep the account paused.

### Check a charge for usage already voided

A snapshot from before service started can set the opening quantity on a
time-weighted bill. Its invoice number can be blank in the usage CSV even when
it affected the bill. An approved void stands across that customer's
subscriptions. An attempt to add the event again returns
`correction_event_already_voided` (HTTP 409), even at approval of an earlier
request. Reject that request and prepare any valid additions separately.

If an older version billed that event again, keep automatic billing and
charging paused. **Never credit the duplicate again by hand.** An upgrade
does not reconcile past charges. Check the customer's net charges across
all affected bills first.

1. Match the usage CSV's `effective_status` of `voided` and `correction_id`
   to the approved void. Find the event in a later correction's
   `payload.add_event_ids` in
   `GET /api/nectar/usage/corrections?subscription=ID`. Follow its documents
   to the issued correcting bill or the correction line on the next bill.
   An event citation by itself does not show that it was charged twice.
2. Open **Historical usage replay** from the original bill. Include the
   original period through the latest issued month. Preview with empty event
   lists to inspect the current position. This cannot issue a note. A zero
   change with **Review needed** leaves the duplicate undecided.
3. For a genuine later correction, enter the actual events and preview again.
   Under **Check the duplicate charge**, compare **all** this customer's
   issued bills and numbered notes, including other subscriptions. A settled
   balance or equal amount cannot establish intent. Check the reasons against
   finance records. Follow **Already allocated** to see a previous decision.
   Leave those cents and notes tied to other actions out of new allocations.
4. For each available note, choose the charge it covered or **Unrelated to
   these duplicates**. Several notes can cover one charge. For a mixed
   note leave the full amount choice blank and open **Split**. Enter the
   amount before tax and tax for each charge and for any unrelated part.
   The parts must account for every cent of both figures. Choose **Preview
   with reviewed credits**. Only the outstanding subtotal and tax on each
   charge enter the change. Check **Still to credit including tax**.
5. For goodwill, write-offs, returns and refunds, only choose **Verified
   unrelated** if finance has established that. Applying goodwill spends the
   original grant. Never count it twice. Leave any related or uncertain entry
   on hold. Check payments, prepaid draws, minimums and any relief outside
   Nectar too. The account view cannot establish what happened elsewhere.
6. Before authorizing or approving, confirm the full account review, signed
   changes for each period, tax, customer explanation and destination of
   each credit. Next-invoice policy carries the note forward. Other policies
   credit the unpaid original and carry the excess. When checking balances,
   subtract outstanding carried credit once. If another approval used a
   note or the evidence changed, reject the stale proposal and start again.

For example, a duplicate of $5.81 plus $0.58 tax on a separate bill makes
$6.39. A February note for that duplicate leaves just the $17.89 later
usage reduction. January through March now net $59.61 including $5.42 tax.
A $2.20 note for the duplicate leaves $4.19 more to credit, for the same net.
A $6.39 outage allowance is independent and leaves $53.22. If one $10 note
covers both the duplicate and an outage, enter $5.81 plus $0.58 tax for the
duplicate and $3.28 plus $0.33 tax for the outage. That leaves $56.00.

Keep drafts, uncertain tax or service periods, and differences you cannot
trace on hold for finance. An earlier approval stands even if the amount
was wrong. Save the original documents, correction references and decision.
Have finance reconcile any remaining difference before resuming. An upgrade
cannot repair a completed double credit. Never invent an event or classify
uncertain relief as unrelated to get past review.
