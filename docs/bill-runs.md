## Prepare a bill run

Open **Billing**, choose the **Month** and press **Prepare draft**. Nectar
drafts one invoice for every subscription period that started in that month and
has ended. Periods not yet due, not yet ended or already invoiced are listed,
not drafted. A plan billed ahead, such as a yearly one paid in advance, is drafted
from the day its period starts, and the page offers the current month when you
sell nothing else. Preparing again replaces the draft.

If a run stalled after you erased a customer, choose the same month and press
**Prepare draft** again. Nectar leaves the erased customer's records and all
issued invoices untouched. Check usage and totals in the new run, then approve
and finalize the new drafts. Earlier approvals do not carry over. You do not
need to undo an import or restore a backup.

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

Issued invoices never change. To reduce one, issue a credit note
([Credits, payments and reminders](/docs/receivables)).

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

From an issued invoice, open **Historical usage replay**. Choose the original
periods and recorded event IDs to void or add. Preview reproduces saved prices,
metric versions, predecessor context and original tax; it writes nothing.
**Prepare governed correction** freezes the complete affected issued chain,
its exact before/after tax and revenue effects, reason and customer explanation.
For histories beyond the preview's 36-period exploration limit, use **Prepare
complete correction**, then review the saved proposal before deciding.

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
