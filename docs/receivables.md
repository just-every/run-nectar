Nectar records payments received outside the installation and shows who owes what.
Approved reminders and historical correction explanations use the configured
mail provider; provider acceptance does not confirm mailbox delivery.

## Charge saved cards

[Keep held accounts out of collections](/docs/backup-and-restore#bill-from-another-service).
Pause automatic billing and charging for them and untick those bills
before any batch charge. A listed balance alone cannot settle a usage
correction or an uncertain payment.

**Receivables → Charge saved cards** is for a company whose customers saved a
card and allowed later charges. Nectar never works through this list by itself.
An invoice that an automatic charge or its retry takes is never offered here, so
the two cannot charge one bill twice. An invoice of a customer who stopped
automatic charges is not offered either; the page says how many these are.

1. Read the list. Nectar asks Stripe for each card and shows the customer, the
   bill, the card and the amount. Bills that are due are ticked. Bills due later
   are shown and not ticked. Opening the page charges nothing.
   A due bill is not ticked either while you hold money or credit for its customer
   that is on no bill, or while a transfer from them waits for a person.
   A bill marked **On hold** cannot be selected. [Review the funds](#credit-held)
   first. A bill with money deliberately kept separate remains unticked. You
   can select it after checking both histories.
   Nor is one ticked that you have to
   [compare with what Stripe took](/docs/move-in#charged-on-both-sides) for the same days,
   also when that follow-up task was closed. Read the task and both histories, then
   tick the bill yourself if it is still owed.
2. Record your bank's latest lines first when customers can pay by transfer. A bill that
   prints your payment details can be paid that way while you charge its card, and Nectar
   knows only transfers that were recorded here. The page says how many bills print them.
3. Untick what should wait and press **Charge the ticked cards**. Each card is
   charged once at most, for exactly the amount shown, and a decline does not
   stop the others. When a long list takes several presses, check the selection
   again each time. A new transfer or comparison task can leave a bill unticked.
   A bill you ticked before one of them turned up is not charged.
4. Read **What the cards answered**.

**Owed, but not by card** names each customer whose card cannot be charged, with
the reason. A declined invoice stays unpaid. Once the customer has a new default card
in Stripe, the owner charges it with **Review the new card** on the invoice.
A result that is not known yet is
never charged again: open the invoice and check the existing payment. Only a
charge Stripe never received is offered again. An invoice is due after the
**Payment terms (days)** under **Business and tax**; 0 makes it due on the day
it is issued.

### Automatic charges that wait for you

Nectar charges some bills by itself because the customer agreed to it. That
charge, and each later try of a refused one, waits for the owner when:

- Stripe Billing took money for the same days, also after you mark the
  follow-up task done; or
- you chose **Ask for this bill in full** and kept money apart from the bill.

Home and **Charge saved cards** name these bills. Other bills go on as usual.

1. Open the bill and compare both billing histories.
2. If the amount is still owed, tick **I checked both histories** and press
   **Release this charge**. The card or bank account is charged once, within
   a few minutes.
3. If it is not owed, correct the bill or use the money held. Leave the charge
   as it is, or withdraw it.

The release is for that one bill and amount. A new payment, a new comparison or
a changed amount makes the charge wait again. A charge the customer agreed to for
the day of issue ends with that day, and one agreed to at signup ends 14 days
after issue. After that you collect the bill yourself.

## Credit notes

For corrected or voided usage, [reconcile every affected bill and prior
credit](/docs/bill-runs#check-a-charge-for-usage-already-voided) first.
Keep the account paused while relief is uncertain. Never repeat a usage
credit by hand or turn it into a second goodwill balance.

For an ordinary reduction on an issued invoice, use **Issue credit note**
with an amount and a reason. A credit note is numbered and can never
exceed what the invoice still owes.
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

An invoice whose correction left unused credit cannot be written off
(`write_off_carried_credit`). Review the source note, its tax and any
applications with finance. Carried credit applies oldest first on a later
eligible invoice. Do not invent a charge to consume the credit or grant
it again as goodwill. Leave the write-off pending while the block remains.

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

The limits hold for a day, not for each piece. Nectar counts what one person or
agent gave the same customer in the last 24 hours, in credits, goodwill and
write-offs together, in the bill's currency. A refusal says the sum so far. A
piece that two people decided is not counted for either of them, and what an
agent prepared counts for that agent and for the person who approved it. A void
does not count, because its replacement asks for the same total. Refunds,
returned payments and their credit notes are money that went back. Voids and
returned money are each still measured by themselves. While no limit is set,
nothing is counted.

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
reference of the money the business sent back (Nectar sends none). It counts on
the day you give under **Date returned**, also when you record it after the
month's end; once that month is closed it falls in the first open one. A return
that waits for a second approver keeps the day the first person gave. One return
is recorded for each payment and reference: a second is refused as
`return_reference_exists`, also when the same amount was recorded under that
reference on one of the customer's paid bills. Another transfer needs the
bank's own reference.
The balance is kept in the customer's own currency. The owner's
second-person threshold applies: above it, **Prepare for a second approver** and
a different approver executes the saved request. The balance applies to an
invoice when an approver presses **Use this credit** on the
issued invoice (`balance.apply`), or automatically when it issues if the owner
presses **Take credit off the next bill by itself** under **Credit balance** and
confirms it under **Policy changes** (`balance_application` in `credit.policy`);
goodwill applies first, then the oldest cash. That setting uses
[a deposit too](#keep-a-deposit-when-credit-applies-by-itself). The credit balances report, its
source pages, CSV and scheduled snapshots equal this ledger.

When a bill was paid twice, for example by card and by bank transfer, the second
payment stays here as unallocated cash. First check that both payments arrived, each with
its own reference. Then do one of two things, never both: send the money back and record
that return, or leave it for the next bill. If credit comes off the next bill by itself,
record a return before that bill issues. Money used on a bill can no longer be returned
as balance.

### Before you use money, charge again or send a reminder

Nectar can miss an answer from Stripe or your bank. A bill can then look owed
although a card has paid it. Take these steps in this order for each affected
customer, and for whoever pays their bills:

1. **Pause both sides:** bills, automatic charges, retries and reminders, in
   Nectar and in the service you moved from.
2. Open **Billing tools → Planned bills**. Cancel or move every bill of theirs
   that would go out meanwhile.
3. Under **Charge saved cards**, untick every bill that is not clear.
4. **Withdraw the permission to charge** before you use, return or separate
   money: **Withdraw collection** on the bill, and automatic charges on the
   subscription's page if the customer agreed to them at signup. Stopping those
   is final for that subscription, so tell the customer how to pay later bills.
   A charge already sent cannot be withdrawn.
5. **Look in Stripe or at the bank first.** Find every charge, refund and
   transfer already sent. If one is pending or unknown, wait: use no money on
   the bill, charge nothing again and send no reminder. For a card, press
   **Check existing payment** on the bill once Stripe shows the result.
6. **Then compare both ledgers** for the customer and for the payer: payments,
   refunds, credits and transfers. A refund that failed leaves the money with you.
7. Only when all of this agrees, put the money on its bill, give a credit or
   try again. Charge or remind only for what is still owed.

If anything is unclear, stay paused.

**Use no other money on a bill whose card payment has no answer.** The bill says
**Payment result uncertain**. Nectar refuses to put a transfer or credit on it until
the owner has pressed **Check existing payment**. On 0.1.49 and earlier it did not.
If a transfer was used there and the card was charged after all, **Check existing
payment** refuses, and the card money is missing from your books. To put it right,
take the transfer off the bill again. Under **Credits and payments** enter another open bill of the
same customer as **Right invoice number** and press **Move payment**. If there is
none, an agent uses
[`nectar.payment.move`](/docs/agents-and-access#take-a-payment-off-a-bill), which
gives the money back to the customer's credit. Then press **Check existing
payment**, and decide about the transfer afterwards.

### Credit held

Money may already be there for a bill you are about to send or charge. Nectar
looks for it under the customer, under the head office that pays the bill and,
on a shared bill, under each branch. It counts recorded money on no bill,
transfer advices nobody confirmed yet, and transfers waiting in Stripe. A draft
lists it before you approve. On an issued bill, open **Credit held**. Check the
references, amounts and any payment already under way. Keep the bill on hold if you do not know what a payment was for.
The bill still has a number and a due date. While you check, Nectar pauses
its email, reminders, pay pages and new collection attempts. Earlier emails
and payment instructions already sent cannot be recalled.

- If the money is for this bill, **Use this credit** applies up to the amount
  owed. For one payment or a portion, choose the reference and amount under
  **Use this customer’s credit**. Review a remittance on **Receivables**.
- **The head office paid ahead.** If the payment is for this bill, press **Move
  … and use it here**. The whole payment moves to the branch and pays the bill;
  anything left over stays with the branch as credit. A payment has one
  customer, so if one transfer paid several branches, record each branch's part
  as its own payment.
- **An advice nobody confirmed is not received money.** Look at your bank. If
  the transfer came, press **Review the advice** and confirm it. If it never
  came or is recorded already, choose **Set advice aside** there and say why.
  The bill is then asked for as usual.
- **A transfer in Stripe:** press **Review the transfer** and put it on the
  bill. If the customer authorized an automatic charge for the bill, press
  **Withdraw collection** first, so the card is not charged as well.
- For an unrelated deposit, **Ask for this bill in full** keeps the funds
  separate for this bill only. The balance stays due. A new payment calls
  for a new decision. **Use this credit instead** changes an earlier decision.
  Nothing else does: a connected tool or an agent that asks to use the
  customer's credit gets only money you did not keep apart from this bill.
  What is left after you return part of a deposit stays apart too.
- **Issue credit note** lowers the bill itself and leaves held money unused.

While a card payment of the bill has no answer yet, do none of this:
[find out first](#before-you-use-money-charge-again-or-send-a-reminder) what happened to it.

Only a person with approval can apply the balance or keep it apart. A queued
bill email is checked again within 15 minutes. A fully paid bill says it is
paid and a partly paid bill gives the remainder. Check **Invoice email** for
other holds, a missed send or a changed message that needs fresh approval.
Keeping money apart takes nothing from the customer's card or bank account. An
automatic charge of that bill then
[waits for the owner](#automatic-charges-that-wait-for-you). When you use a part of
the money, a charge the customer agreed to at signup takes the rest. One that
was agreed to for the whole amount no longer runs, so collect the rest yourself.
The queue expires after 30 days. Do not send a second copy while it waits.

### Keep a deposit when credit applies by itself

With **Take credit off the next bill by itself**, a bill uses the customer's
held money as it issues, and Nectar cannot tell a deposit from an overpayment.
Before you issue, the draft shows **Credit used when this bill issues**: each
payment, how much of it the bill takes and what is left to pay. The bill run and
the evening's list name the customers whose money will be used.

To keep the deposit unused:

1. Before the bill issues, the owner opens **Credit balance** on the customer,
   presses **Let a person apply each credit** and confirms it under **Policy
   changes**. This covers every customer, so other credit then waits for a person.
2. Issue the bill.
3. Open it and choose **Ask for this bill in full**.

That decision is for this bill only. If the owner turns the setting on again,
bills already issued stay as they are, but the next bill to issue uses the
deposit. If a bill has already taken it, a credit note does not give it back.
Decide with the customer what they still owe.

## Payments

Open **Receivables → Payments received** and **Record payment**: the customer,
the amount, the date it was received, the method (**Bank transfer**, **Check**
or **Card (taken outside Nectar)**) and its reference.
Nectar keeps one payment for each customer and reference. A customer who sends
the same reference every month, such as their name or account number, needs the
date received added to it, for example `ACME 2026-11-05`. A second payment under
a reference already used is refused. First check the earlier one: the same
amount, currency and day is the same money, so do not record it again.
Then open the invoice and choose **Use this customer's credit**. The box stands
there whenever the customer has money on no invoice, from this payment or an
earlier one. It never uses more than the payment has left or the invoice owes.
Do not issue a credit note for it: a credit note lowers the invoice for good
and leaves the customer's money unused.

An agent can do this from the bank's own export: see
[Record a bank statement](/docs/agents-and-access#record-a-bank-statement).
That needs an agent connected through Business. Without one, record each payment
here. An agent can also bring the card payments of a day in one list, and you answer
each one with yes or no on one page: see
[Card payments taken outside Nectar](/docs/agents-and-access#card-payments-taken-outside-nectar).
Compare the list with your card machine first, because Nectar did not see the
charges.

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

Before you approve, open the bill. If it says **Payment result uncertain**, the
card may have been charged already: [check that first](#before-you-use-money-charge-again-or-send-a-reminder).
The list of overdue bills does not leave such a bill out.

After a charge that was never sent, the bill can still name the reason the bank
gave for the earlier card, such as a stolen card. Look in Stripe for an attempt
on the new card before you ask the customer for another one.

Approving a reminder opens a dated follow-up task. Close it with what happened
(for example, "Ada confirmed payment run").

## Correct the name or address on an issued invoice

An issued invoice keeps the name and address it was issued with. Changing the
customer's record changes later bills only. When a customer asks for another
name on a bill they have, such as the full company name, open the bill and use
**Billed to**: the name, the address and the reason. Tick the box to change the
customer's record too. An agent can prepare the same correction with
[`nectar.bill.correct`](/docs/agents-and-access#correct-the-name-on-a-bill) or an
`invoice_correction` proposal, and one person approves it.

The page and PDF then print the new name and say that the bill was corrected and
when. The bill shows you who changed what and why. The amount, the tax and the
number never change. The customer's earlier link shows the corrected bill. To
mail it, use **Send it again** under **Invoice email**, to the same address if
you like. Each press sends one message. A person who said they did not ask for
your mail gets none, bills included.

Bills issued before Nectar kept the address print their issued name and no
address. A correction can add one.

## Void and reissue an unpaid invoice

When an unpaid bill has to go out again under a new number, for example with new
payment details or a later due date, open it and use **Void and reissue**. It is
there for an owner or finance person with approval while the bill is wholly
unpaid and has no credit notes. It works for an ordinary bill in any currency,
taxed or not. If money or credit has already been applied, check what
remains with finance. Above the owner's credit threshold it reads **Ask
another approver to void**, and a different approver confirms it on the same page.
The replacement draft has the same lines, amount and tax, which cannot be edited.
Review and issue it like any other. The void mails nothing; the replacement is
mailed as any new bill is.

If the lines, amount or tax are wrong, check the cause before replacing
a bill. [Correct billed usage](/docs/bill-runs#correct-historical-usage)
through replay. For other errors on a wholly unpaid, uncredited bill,
review the full credit and corrected draft together.

The same action is `/api/nectar/invoice.void`, with any required fresh factor.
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
charge. If Stripe's message already recorded the payment, reconciling settles
the request with that payment and records nothing twice.
A successful capture makes the invoice paid and ineligible for void.
A definitive no-capture refusal leaves ordinary unpaid correction available.

Review the replacement through the ordinary `invoice.approve` and
`invoice.finalise` actions. Its copied service lines retain their original source
evidence and receive a new invoice number. Issuing it does not consume the
original sources again or reopen their recurring billing period. An invoice whose
tax is neither none nor a flat rate, and one with credit-consumption lines, is
refused.

## Read-only refund estimates

`/api/nectar/invoice.refund.preview` requires permission to read invoices and
payments. Send `invoice`, `amount` and `destination` (`original` or `balance`).
The invoice must have one verified native Stripe card capture funding
its whole total: a collection from the saved card, an automatic charge, or a
one-time payment link. Anything else answers `original_card_capture_required`
or `verified_card_capture_required`: return that money where it was taken.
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

### When the card company takes a payment back

When you lose a card dispute, or somebody refunds a payment in Stripe, the money
is gone but the bill still counts as paid and the customer keeps access. Nectar
puts each such bill on Home for everybody who may approve. The line names the bill,
the customer and the sum, and opens the bill, where you choose:

- **Collect again** makes the customer owe the sum on that bill once more. No card
  is charged and no email goes out then. Your reminders include the bill again,
  unless another dispute still holds the customer.
- **End access** ends the subscription on the day you name.
- **Leave as it is** closes the item. Choose it for a refund you meant as a favor.

For a refund, issuing its credit note on the bill closes the item as well. If you
end access or leave the item and change your mind, the bill still offers
**Collect again**. If you then give up on the sum, write it off.

If you win a dispute, or a refund fails, after you opened its bill again, the
customer paid after all. Write off what the bill still asks for, so they are not
asked twice. An agent with the grant `read.money_taken_back` can tell you what is
waiting. It cannot decide.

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
