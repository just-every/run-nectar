Nectar records payments received outside the installation and shows who owes what.
Approved reminders and historical correction explanations use the configured
mail provider; provider acceptance does not confirm mailbox delivery.

## Charge saved cards

**Receivables → Charge saved cards** is for a company whose customers saved a
card and allowed later charges. It lists the issued invoices that are due, and
says how many fall due later. Nectar never works through this list by itself.

1. Press **Review the next 5**. Nectar reads each card at Stripe and shows the
   customer, the card and the amount. Nothing is charged. A customer whose card
   cannot be charged is named with the reason, and you can leave anyone out.
2. Tick **Charge exactly these cards** and press the button. Each card is
   charged once at most, and a decline does not stop the others.
3. Read the result for each invoice and go on with the next five.

A declined invoice stays unpaid under **Tried and still unpaid**. A result that
is not known yet is never charged again: open the invoice and check the
existing payment. An invoice is due after the **Payment terms (days)** under
**Business and tax**; 0 makes it due on the day it is issued.

## Credit notes

On an issued invoice, **Issue credit note** with an amount and a reason. A
credit note is numbered and can never exceed what the invoice still owes.
The amount includes tax. Nectar gives tax back in the invoice's own ratio, saves
the before-tax and tax parts on the note and shows both to the customer. The
**Invoice tax** report falls by that tax in the month the note is issued. An
ordinary credit note issued before Nectar saved this keeps its tax as unknown:
it lowers no tax figure, so check those with your accountant.

Limits the owner sets for credits are in US dollars. Nectar never compares them
with other money. When a limit is set, a second person decides every credit,
refund and return in another currency. Support cannot issue credits in other currencies.

Historical usage corrections have a separate governed path from the issued
invoice's **Historical usage replay** link. Their numbered credit notes retain
full original-tax attribution even when the original invoice is paid. Under
**Next invoice**, the full credit carries forward; other policies offset the
unpaid original and carry the excess. The invoice shows **Face amount** and
**Applied here** separately. Customer records and **Credit balances** report
show the remaining historical correction liability, with source, CSV and frozen
monthly-report parity. Later recurring, manual and correcting invoices apply
that liability once after their total, with the credit number on an informational
line. This records no cash refund and no negative invoice. General overpayment,
goodwill, prepaid and refundable balances remain separate unfinished capabilities.

## Write-offs and bad debt

On an issued invoice, **Bad debt write-offs** lets a person with approval write
off an uncollectable balance with a reason. The saved request names the exact
balance, amount, reason and accounting effect (debit **Bad Debts**, credit
**Accounts Receivable (A/R)** for the customer). Execution removes the amount
from ageing, the AR report and collection, and leaves the issued invoice
unchanged: invoiced = credited + paid + written off + owed. The owner's
second-person threshold (set with the credit threshold) applies: above it,
**Write off now** is refused and a different authorized person must approve the
saved request; at or below it one person executes. A changed balance, policy or
already-executed request is refused and changes nothing. Agents cannot write
off, prepare or approve.

A later recovery is recorded with **Record recovery**: pick the recorded payment
and the amount (never more than the payment's unallocated amount or the
write-off still outstanding). The payment is allocated to the invoice, the
write-off's net amount falls, and the ledger receives the reversing entry.

While any part of an invoice's write-off is unrecovered, Nectar gives no credit
for that invoice's service, not even for a part that was paid, because the
credit could otherwise be money the customer never paid. Ending a plan with a
credit for unused days (`cancellation_source_written_off`), a change to a
smaller plan inside the billed period (`plan_change_source_written_off`) and a
usage correction that lowers that invoice (`correction_source_written_off`) are
refused and change nothing. End the plan at the end of its term (`term_end`,
no credit) or make the change at period end (`period_end`). Once the write-off
is fully recovered, the credit is available again.

The same applies the other way round. An invoice whose correction left credit the
customer has not used cannot be written off (`write_off_carried_credit`). Use the
credit up first: bill an untaxed charge for that amount and issue the invoice.
The credit comes off it, so it owes nothing, and then the write-off goes through.
The charge is untaxed because the correction note and the write-off already give
the tax back. Carried credit is used oldest first; if the customer had earlier
credit, include it in the charge and give it back as goodwill.

Write-offs are in the invoice's own currency. When the invoice carries VAT or
GST, the write-off shows the tax inside it: the tax reports fall by that tax in
the month of the write-off and rise again in the month of a recovery. A country
may allow the relief only later. In the UK it is six months after payment was due
and the supply was made, so check the date before a tax return uses the figure.
The bad-debt journal carries the amount with tax; make its tax adjustment in the
ledger.

The second-person threshold is in US dollars and is never compared with other
money. While one is set, a different person approves every write-off, goodwill
credit and return in another currency.

Each write-off and recovery saves its balanced journal entry in the same
transaction and posts it to QuickBooks Online with the installation's
`QUICKBOOKS_ACCESS_TOKEN`, `QUICKBOOKS_ENVIRONMENT` (`sandbox` or `production`)
and the entity's recorded company (or `QUICKBOOKS_COMPANY_ID` when the customer
has no billing entity). A failed or unconfigured post never undoes the
write-off: it waits as a pending posting with an error code, and **Retry
pending ledger postings** (`ledger.post`) posts it once, adopting an entry the
ledger already recorded. Granting and refreshing the connection is part of the
full books sync (`BOOK-001`).

## Customer credit balance

A customer's **Credit balance** (customer record) is their unallocated cash
(overpayments), goodwill credit and carried correction credit, with its own
ledger. **Grant goodwill credit** adds goodwill; **Record return of balance**
returns the unallocated cash of a payment and records the wire or check
reference of the money the business sent back (Nectar sends none). One return
is recorded for each payment and reference: a second is refused as
`return_reference_exists`, so another transfer needs the bank's own reference.
The balance is kept in the customer's own currency. The owner's
second-person threshold applies: above it, **Prepare for a second approver** and
a different approver executes the saved request. The balance applies to an
invoice when an approver runs `balance.apply`, or automatically when it issues
if the owner sets `balance_application` to `automatic` through `credit.policy`;
goodwill applies first, then the oldest cash. The credit balances report, its
source pages, CSV and scheduled snapshots equal this ledger.

## Payments

Open **Receivables → Payments received** and **Record payment**: the customer,
the amount, the date it was received, the method (**Bank transfer**, **Check**
or **Card (taken outside Nectar)**) and its reference.
Nectar keeps one payment for each customer and reference. A customer who sends
the same reference every month, such as their name or account number, needs the
date received added to it, for example `ACME 2026-11-05`. A second payment under
a reference already used is refused. First check the earlier one: the same
amount, currency and day is the same money, so do not record it again.
Then allocate it on the invoice with **Allocate payment**. An allocation never
exceeds the payment's unallocated amount or the invoice's balance.

An agent can do this from the bank's own export: see
[Record a bank statement](/docs/agents-and-access#record-a-bank-statement).

**On the wrong invoice?** Open that invoice and use **Move payment** with the
right invoice's number and a reason. It may belong to another customer. The old
invoice is owed again and still shows the payment that left, who moved it and
when. Nectar refuses to move a card payment, a payment that a processor or a
remittance file recorded, one that was partly returned or applied from the
customer's credit balance, one that recovered a write-off, one already sent to
the company's books, and any payment to a customer who has another with the same
reference. So correct wrong invoices before you send to the books.

Every invoice shows the sum: invoiced = credited + paid + written off + owed.

## Ageing

**Ageing** lists each customer's balance as **Not yet due**, **1–30 days**,
**31–60 days**, **61–90 days** and **Over 90**, with what is past due in total.

## Reminders

**Draft reminder** prepares a message stating the overdue invoices, balances
and recent payments. A person checks the recipient and wording and presses
**Approve recipient and wording**; if the balances change first, the draft must
be prepared again. **Download message** saves it to send from your own mail.

Reminders and cadences work in every billing currency, each in the customer's
own money. A cadence rule's minimum is in one currency (the workspace currency
unless the rule names another) and is never compared with a balance in another.
An invoice whose segment has rules only in another currency gets no reminder;
the cadence page and `cadence.enroll` say so, and the owner can prepare a rule.

Approving a reminder opens a dated follow-up task. Close it with what happened
(for example, "Ada confirmed payment run").


## Void and reissue an unpaid invoice

The authenticated JSON action `/api/nectar/invoice.void` supports ordinary
zero-tax invoices that remain wholly unpaid and have no credit notes. It requires
an owner or finance person with approval capability and any required fresh factor.
Send `invoice`, its `source_fingerprint` as `basis`, a `reason` and `confirm: true`.
The operation creates one numbered full credit and one linked replacement draft
atomically with the audit. It preserves every original issued field, line and
consumed charge or recurring billing period. The original screen says **Voided**
and links to its replacement; the replacement links back to the original.

Above the owner's credit threshold, call
`/api/nectar/invoice.void.prepare` with the same invoice, basis and reason first.
A different current authorized person executes `invoice.void` with the returned
`request` and the same invoice, basis and reason. The saved purpose cannot be
used through ordinary credit approval. A changed balance or policy, revoked
preparer, duplicate, payment, partial credit or erased customer refuses without
creating a replacement or credit. An audit failure rolls the entire operation
back. At or below the threshold one person can execute directly.

A claimed or uncertain capture is unresolved even when the invoice still shows
its full balance. Both void preparation and execution refuse with
`invoice_collection_unresolved`, including a saved request prepared before the
capture. Pending automatic settlement and a hosted capture awaiting invoice allocation
are protected too. First reconcile the
original collection through `/api/nectar/collection.reconcile` (or
`/api/nectar/automatic.collection.reconcile` for automatic collection). These
operations read the existing provider attempt; for a hosted payment link,
reconcile the original attempt through its customer return door. They do not
authorize a second
charge. A successful capture makes the invoice paid and ineligible for void.
A definitive no-capture refusal leaves ordinary unpaid correction available.

Review the replacement through the ordinary `invoice.approve` and
`invoice.finalise` actions. Its copied service lines retain their original source
evidence and receive a new invoice number. Issuing it does not consume the
original sources again or reopen their recurring billing period. Taxed invoices,
funding lines and credit-consumption lines are refused by this door.

## Read-only refund estimates

`/api/nectar/invoice.refund.preview` requires permission to read invoices and
payments. Send `invoice`, `amount` and `destination` (`original` or `balance`).
The invoice must have one verified native Stripe card capture funding
its whole total: a collection from the saved card, or a one-time payment link.
`mode` says whether that was a `test` or a `live` payment.
The estimate returns the issued original tax, the independently allocated
reversing tax and pretax amount, the cash or customer-balance effect, the
owner's second-approver requirement and a source-bound `basis`.

Nectar also reads the charge at Stripe. `stripe` gives `refundedCents`,
`refundableCents` and `disputed`, including refunds made in Stripe that no
webhook reported. An amount above what is left answers
`exceeds_refundable_amount` with both numbers in `detail`. `checked: false`
means Stripe could not be read and the estimate uses Nectar's records alone.
Preparing or executing a refund applies the same limit, for a credit to the
customer balance too, and refuses when Stripe cannot be read.

`executionAvailable` is true only when the invoice carries no tax. Taxed invoices
are estimated only, because provider tax reversal is unfinished.
`providerOutcome` is always `"not-attempted"`: the estimate creates no refund,
tax-provider transaction, credit, approval, balance entry or customer message.
A cancellation does not refund a card by itself. A refund made in Stripe that has no
credit yet refuses the estimate as `processor_refund_not_credited`.

### Answer a refund request from a support ticket

This works from any help desk. An agent with a **prepare** credential carries the
facts between the two tools:

1. Find the account with `customers?search=` and the sender's email address. An
   invoice number or the last four card digits also work. Similar names are
   different customers. An address typed into a form proves nothing. Until the help
   desk or a person verifies the sender, keep billing details out of the reply. An
   original-method refund always returns to the card that paid, and Nectar's message
   goes to the recorded billing address. Never change either from a ticket.
2. Open `customers/ID`, then `invoices/ID` for each charge in question. Compare
   lines, dates and `allocations`. Check the invoice's `refunds` and
   the pending rows for that `invoice` in `proposals`, so a request is not repeated.
   If the estimate answers `processor_refund_not_credited`, someone already refunded
   the customer in Stripe. Ask a person with approval to
   [credit that refund](https://github.com/just-every/run-nectar/blob/main/API.md#refunds-made-in-the-processor-pay-004); do not request it again.
3. Send `proposal.create` with `invoice_refund: true` ([example](https://github.com/just-every/run-nectar/blob/main/API.md#proposals-the-agent-prepares-a-person-approves)).
   Put the ticket reference in `evidence`. Give the approver `/app/proposals/ID`.
4. Read `proposals/ID` before replying. `status` is the decision. For the money, use
   `refundRequest.delivery`, also shown as `delivery` in `invoices/ID` refunds:

| `delivery` | What you can tell the customer |
| --- | --- |
| No request, or `not_sent` | The refund is awaiting approval. No money has moved. |
| `unconfirmed` | It was approved and the processor's answer is not confirmed. (A returned wire or check that waits for a second person also reads `unconfirmed`.) An owner or finance member opens the proposal and selects **Check existing refund** (`invoice.refund.reconcile`). Never propose another. |
| `sent` | The processor accepted it on the completion date. Nectar cannot see when the customer's bank posts it, so never say it has arrived. |
| `credited` | It was added to the customer's balance. No cash was returned. |
| `failed` | The processor reported that the refund failed, even if it was first recorded as completed. A person must arrange another way to pay the customer. |

A failure after completion is known only once Nectar receives the processor's event.
The credit note and cash record stay as first recorded, so tell finance.

### End a plan after a full refund

A refund does not end the plan, so the next period would still be billed. Once
the refund shows as sent, propose `subscription_cancel` with mode `immediate`.
The approval page lists what ends and what was already returned. Ending it sends
no further refund and issues no credit. After a part refund, use mode `term_end`:
service runs to the end of the period already billed.

### Review an agent's invoice refund correction

An agent with full record read and proposal authority can prepare an amendment
proposal with `invoice_refund: true`, the paid invoice, amount, destination,
reason, customer explanation, subject, body and exact issued-line citations.
Nectar computes the original and reversing subtotal and tax, cash or balance
change, and revenue amount. The recipient is the customer's current billing
address; the reviewed message is sent exactly as authored in that customer's
language. Preparation moves no money and reserves no message.

Up to the owner's second-approver limit, one owner or finance member approves the
proposal with `proposal.decide` and Nectar prepares and executes it in that step.
Above the limit, one person prepares it through `invoice.refund.prepare` with its
`proposal` identifier and a different person approves. The ordinary amount
limit, fresh factor and different-approver rule still apply. The saved request
cannot execute through the standalone refund door. Changed financial sources,
policy, customer record or recipient require a new proposal. Rejection sends
nothing. The proposal page shows the frozen figures, citations, wording and
actual refund and mail outcomes.

After a definitive provider outcome, the numbered credit and frozen message
reservation commit together. A lost response or interrupted completion uses
`invoice.refund.reconcile` and provider reads, preserving the original refund
identity. Replaying approval or reconciliation cannot repeat the refund or
message. Accepted mail means provider acceptance; it does not establish mailbox
delivery. If the billing contact changes while the processor write is in flight,
the cash outcome is recorded and the message is suppressed with an audit reason.
A pending reservation may be claimed once, while a claimed or uncertain
send is never automatically retried.

This door supports the existing non-taxable native card-capture refund scope.
Provider tax reversal, cancellation-policy refunds and other source variants
remain unproved. Closed revenue periods retain their frozen packet and CSV;
a later refund adjustment appears in the open period.
