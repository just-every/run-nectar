## Roles

| Role | Can |
| --- | --- |
| Owner | Everything, including exclusive control of business settings, tax policy, member access and move-in cutover |
| Finance operator | Keep records, import usage, prepare and approve bill runs, record payments and work receivables |
| Accountant | Read and export billing records, including reports |
| Collections | Work receivables and read the related billing records |
| Sales | Read customers, catalogue and subscriptions and draft changes for approval |
| Support | Read customer billing records, add notes and issue credits up to the owner-set limit |
| Developer | Read billing records and manage agent credentials and webhooks |
| Custom | Use the capabilities the owner selects under **Custom roles** |

Every page, form, API call and download checks the role itself.

## Give someone access

Open **More → Access → Give someone access** with their name, email and role,
and press **Invite**. For someone who reconciles the books, choose
**Accountant**. Choose a custom role if they should see only selected
record types. In a hosted installation with mail configured, the member
opens the invitation and subsequently signs in with their own email.
**End access** ends their access and every session they hold. Credentials and
webhooks they set up keep running, so a metering pipeline does not stop: the
answer lists them, and Access and Outbound webhooks show who set up each one.
Revoke or disable any that person may still hold.

### Rehearse locally with the invited member

Local delivery stays in the outbox. The owner can rehearse on the same
computer using a separate browser profile or private window. Open the private
link printed by the ordinary `rer dev` command in that window. Once the app
opens, go to `/signin` at the same origin and choose **Sign in as** followed
by the invited person's name. The separate profile keeps the original owner
session available. Keep the owner link private and use this procedure for
local testing. Honor any configured second factor in each fresh session.

As the accountant, open **Customers**, search for a known customer and
download their records from **More → Exports**. Check that **Add a customer**
and the owner's people-management controls are absent. If your integration
calls the API, repeat its normal read and try a write with the member's
session. The write should receive HTTP 403. As owner, use **End access** and
verify that the old member session can no longer read customer records.

### Restore sign-in after a backup

A `.rer` archive retains Nectar roles and membership history. Fresh setup
establishes the owner and the restored team's native sign-in identities need
fresh invitations. In **More → Access**, select **Restore sign-in** beside
each intended member marked **Sign-in needed**. This keeps their existing
role. Use **Resend invitation** if delivery failed or the first link expired.
Use **End access** for anyone who should lose access, including members with
pending invitations. Ask each reinstated member to sign in and verify their
access. A member marked **Enterprise sign-in needed** requires enterprise
identity recovery with their provider before they can sign in again.

## Multi-factor sign-in

Under **More → Access → Multi-factor sign-in**, the owner requires a second
factor for chosen roles (the suggested selection includes Owner, Finance, Support and Developer) or for everyone. A
required member opens **More → Sign-in security**, adds an authenticator app or
a passkey, and keeps the ten one-time recovery codes shown once. Until they
have a factor and have confirmed it in their current session, every page,
form, API call, download and account setting under `/auth/` sends them back
there; signing in and signing out stay open.

Credits, access and credential changes, changing the requirement and adopting
a moved-in subscription ask for a fresh code once the last check is more than
15 minutes old. **Reset factor** on Access removes a member's factors and
signs them out everywhere. Agent credentials can never do any of these.

Authenticator-app secrets are sealed with the installation's `MFA_KEY`, which
setup generates. Keep a copy with your archives: a restore without it puts
members back at enrollment, with the reason shown on Sign-in security.

## Delegate billing reads

Pair the installation owner through Business. Obtain the owner's permission
for each kind of work before granting it. Use signed MCP `tools/list` and
`tools/call` at `/mcp`. Each tool needs its own grant, current consent and
an answered company policy. Setup status, customer billing and billing summary
use `standard`.
The other reads use `sensitive`. The tools that write are
[`nectar.bills.propose`](#bill-a-signed-offer), which prepares a bill for a
person to approve, [`nectar.invoice.send` and
`nectar.reminder.send`](#mail-a-bill-or-a-reminder), which mail the customer and
use `external`,
[`nectar.card_payments.propose`](#card-payments-taken-outside-nectar), which
prepares a list of card payments for a person to approve,
[`nectar.books.send`](#keep-the-books-in-pantry-right), the two that
[record a bank statement](#record-a-bank-statement) and
[`nectar.stops.take`](#when-a-person-says-stop), which uses `standard`.

`tools/list` shows only the tools the grant opens. If it opens none, the list
is empty and `result._meta["com.runeditrun/notice"]` names Nectar's scopes.
Ask the owner for the ones the work needs, `setup:read` first.

### Link an existing staff member

The installation owner can sponsor every tool. `nectar.setup.status` and
`nectar.customer.billing` require the owner. Hosted Business currently signs the owner
as the grant subject and the executor as the actor. Signed settings identify
the installation and owner with `team: null`. The owner needs no roster.

**Staff sponsorship is a receiver capability tested with a synthetic issuer.**
Hosted Business sends no signed staff roster, staff grants or withdrawal
stream today. Leave staff access closed until your issuer delivers all three.
Never infer a sponsor from a computer, name or address. Nectar does not
automatically invite or reconcile the team. To exercise the receiver with
an eligible issuer, follow these steps.

1. Confirm the staff member already has active Nectar access and has
   accepted their native invitation. Verify the Business person ID and
   Nectar operator ID independently. Neither an email match nor an admin
   role establishes a link.
2. As the installation owner, confirm with a passkey or authenticator in
   **Sign-in security**. Within 15 minutes open **Access → Delegated billing
   reads** at `/app/access`. Choose the Business person and the Nectar
   operator separately. Check both IDs, addresses and the billing role,
   then choose **Link for billing reads**. The addresses must agree.
   Linking creates no account, invitation, grant or consent.
3. Request only the approved scopes below. Check `tools/list` and call
   each permitted tool. Provider-managed accounts and staff who require
   native MFA cannot sponsor these reads. A Business grant carries no
   proof of a native session. Keep those protections in place.

If no person is available, check that Business delivered a current, signed
settings revision to `/api/rer/business-settings` for this installation
with `owner_id` and a `team` entry whose durable `id` equals the staff
token’s `sub`. The policy and grant must name that Business. Missing
identity evidence keeps staff access closed. Ask the installation service
for a corrected signed roster. Never enter IDs by hand or edit the store.

To end the delegation, confirm again if necessary and choose **Withdraw
link**. This leaves native access intact. Ending membership, removing the
person from the signed roster or replacing their identity also ends the
link. If the roster omits identity evidence, have the owner link again
after it is restored. A replacement or restored installation needs its own
links. Previous approvals cannot transfer to a new link. Revoke consent with the issuer as well to
prevent reuse after a new assignment. Before a downgrade, revoke affected
consents, withdraw all links and verify the denials. A held request can wait
long after the bearer that asked has expired, so revoke and withdraw rather
than wait for bearers to lapse.

### How long a request waits for a person

When the signed policy asks for an approval, the request waits for the time
in that rule's `wait`. Nectar's starting rules and policy editor use `P30D`,
30 days, and a shorter wait the company chose wins. The bearer that asked can
expire meanwhile. The agent keeps `requestState`, and after the yes it sends
it with a current bearer for the same sponsor, agent and client that has the
same scopes. That bearer may carry a newer consent.

These close a waiting request at once, also after the first bearer expired:
rejecting it, pausing or stopping agents, ending the person's link, revoking
that bearer, the agent or its consent, and unpairing. Lifting a pause does not
reopen it. The policy in force when the person answers decides: a policy that
now blocks the request refuses the yes. A read that answers
`approval_evidence_changed` found that the records it was approved on have
changed, so ask again. Records can change in 30 days, so answer soon when the
result matters.

### Check the permitted reads

Nectar checks the active operator and membership, including saved custom
permissions, on discovery, execution and approved retries. Full `read`
covers every family. Otherwise the sponsor needs every listed family.
For example, Collections can sponsor the overdue queue, reminder plans, delivery checks and refund status.
A custom role with only `read.reports` can sponsor monthly revenue and monthly retention
under separate grants. The summary also requires invoice and payment access. Use exact IDs from trusted installation records.
Verify the requester's association with the account independently before
disclosing customer information.

To [compare paid and free job costs](#check-job-costs-and-earnings),
use `nectar.jobs.cost` with `read.job_cost`. It also works when you sell
outside Nectar.

| Tool | Grant | Native read families | Arguments | What to check |
| --- | --- | --- | --- | --- |
| [`nectar.setup.status`](#from-a-new-installation-to-the-first-paying-customer) | `setup:read` | Owner only | None | Call it first. `next` names each remaining step to a first paid invoice, who takes it, where and how. `billSignedOffer` says how to bill what a customer already signed. `billsSayHowToPay` is false while the company has saved no payment details to print on its bills. `billEmail` says whether an issued bill goes out by email, by itself or when you ask, and who changes that. `subscriptionBills` says whether a customer who joined through a link is billed by itself or waits for a person. Its `notIssued` counts the subscriptions with a bill due by `dueThrough` that nobody issued or drafted and names the months to prepare; `inDraft` counts those already in a draft. Home says the same to the owner and finance. |
| `nectar.customer.billing` | `read.customers`, `read.subscriptions`, `read.invoices` and `read.payments` together | Owner only | `customer` UUID or `external_id` | One customer's plans, last charge with its refunds, payments, open bills in `openInvoices` and what is `owed` in each currency. |
| `nectar.customer.card` | `read.customer_card` | Customers, payments | `customer` UUID | Read it before promising a card charge. Only `chosen` means the customer allowed their card for later invoices. `chosen_older_words` means they ticked the box while it still said it does not authorize a charge: promise nothing and ask the owner. `saved_not_chosen`, `none` and `unusable` cannot be charged, and `unknown` means Stripe did not answer. For a customer who already has a card in the company’s Stripe account, `none` says where the owner connects the two and confirms the charge. `next` names the step that works. When the customer already has an unpaid bill, that is getting it paid, not sending another. |
| `nectar.cards.attention` | `read.card_attention` | Customers, payments | None | Whose card the bank declined, has expired or expires this month or next, in `attention`. Who had a new card put in use in the last 90 days, and whether the customer or a member did it, in `changed`. From Nectar's own records, so a card changed in Stripe itself shows after the next charge. `next` says how the customer puts in a new card. |
| `nectar.money.taken_back` | `read.money_taken_back` | Customers, invoices, payments | None | Bills whose money left again and that wait for a person: a card dispute the company lost, or a refund made in Stripe without a credit note. Each names the bill, the sum and the `choices`. The bill counts as paid and access goes on until a person decides at the page `next` names. The agent cannot decide. With `stripeReports: false` Stripe does not tell Nectar of refunds and disputes, so an empty list proves nothing: ask the owner to set up the webhook. |
| `nectar.invoice.preview` | `read.invoice_preview` | Subscriptions, invoices | `subscription` UUID and `period` YYYY-MM | Compare each live calculation's pretax, tax, total and exceptions. The billing date is the scheduled billing day. Only `issued` identifies an issued calculation. |
| `nectar.reminder.due` | `read.reminder_due` | Full `read` or customers, invoices and payments with `receivables` | Optional integer `limit` and returned `cursor` | Find overdue invoices, each in its own currency, and check holds before opening a plan or delivery record. |
| `nectar.reminder.plan` | `read.reminder_plan` | Customers, invoices, payments | `customer` ID | Overdue amounts in the customer's currency, due dates and recorded causes. Promises pause reminders and an unresolved account dispute blocks the plan. Treat an unknown cause as unknown. |
| `nectar.reminder.delivery` | `read.reminder_delivery` | Full `read` or customers and invoices with `receivables` | Issued `invoice` UUID and integer `stage` | Check one cadence reminder and its bounce follow-up. |
| [`nectar.invoice.delivery`](#check-an-invoice-email) | `read.invoice_delivery` | Customers, invoices | Issued `invoice` UUID | Whether the invoice email was accepted, refused or unknown, with the reason and next step. |
| `nectar.bills.planned` | `read.planned_bills` | Customers, invoices | Optional `status`, `customer` UUID and `plan` | Read it every day: which later bills go out when, what was issued and what is held. `needsAttention` counts the ones that need someone, a plan that waits for approval included, and `next` says who does what. `invoiceId` is the ID `nectar.invoice.send` takes. A planned bill is not owed until it is issued. |
| [`nectar.move.check`](#check-a-move-from-stripe-billing) | `read.move_check` | Full `read` | Optional `source`, `list` and `page` | For one subscription source (Stripe Billing, Chargebee or Paddle), what can start here, how each customer will pay the first bill, who has no way to pay it and what a person does next. |
| `nectar.reminder.recovery` | `read.reminder_recovery`, `read.reminder_delivery` and `read.collection_detail` together | Full `read` or customers, invoices, payments and reports with `receivables` | UTC `from`, `to`, `asOf` | Count invoices with newly recorded payments and check applications, cash refunds and reversals after reminder attempts. |
| [`nectar.statement.match`](#record-a-bank-statement) | `read.bank_matches` | Customers, invoices, payments | `content`, the bank's CSV or OFX file | Which invoice each bank line pays and why. It records nothing. |
| [`nectar.bills.read`](#bill-a-signed-offer) | `read.bills` | Invoices, payments | `since`, a day or the last `next_since`, or up to 40 of `reference` | Each bill made from a signed offer as it stands now, with its tax, balance, payments, refunds and credits. |
| [`nectar.bills.read` with `open: true`](#see-who-owes-what) | `read.bills` and `read.open_bills` together | Customers, invoices, payments | Optional `limit`, returned `cursor`, or one `customer` | Every open bill, due or not, and the money held for each customer, with totals per currency. |
| `nectar.refund.status` | `read.refund_status` | Invoices, payments | `invoice` UUID | Requests, destinations and states, in the invoice's currency. A balance credit has no cash effect. `delivery: sent` means the processor accepted it at `completedAt`; the customer's bank may not have posted it. `failed` includes a later processor failure. `mode` is `live` or `test` for the card that paid, and null for a returned wire, check or card payment a person recorded. A refund made in the processor is listed once a person prepares or issues its credit. Escalate claimed or uncertain requests for reconciliation. Never initiate a replacement refund. |
| `nectar.money.received` | `read.money_received` | Payments | Local days `from` and `to`, both included | What came in between two days and how much it is together: payments by the day they arrived, each currency by itself, with money given back beside them. |
| `nectar.collections.detail` | `read.collection_detail` | Reports, payments, invoices | UTC `from`, `to`, `asOf` | First payment applications and verified refund evidence by currency. |
| `nectar.revenue.month` | `read.revenue_month` | Reports | `period` YYYY-MM | Business-local pretax opening position, in the company's one `currency`, plus net billings less recognized revenue equals closing position. Negative is accrued and positive is deferred. When `refundsNotCreditedCents` is present, that much cash was refunded and no credit has taken it out of this revenue yet, so the month is not final. |
| [`nectar.jobs.cost`](#check-job-costs-and-earnings) | `read.job_cost` | Customers, subscriptions, invoices, payments, reports | Local dates `from` and exclusive `to`, currency and readings | Check paid and free jobs, cost per job, earnings after refunds and fees, unused credit and remainder. |
| [`nectar.retention.month`](/docs/saas-metrics#read-monthly-retention-through-business) | `read.retention_month` | Reports | `period` YYYY-MM | Check normalized MRR movements, paying customers, churn, retention and ARPA for one elapsed business-local month. |
| [`nectar.switch.preview`](/docs/move-in#last-month-as-if-you-had-already-switched) | `read.switch_preview` | Full `read` | Optional local dates `from` and exclusive `to` | What would have happened in a past month had the company already left Stripe Billing. Say which period it covers, where `better` is `old`, and everything in `not_compared`. |
| [`nectar.trials.outcomes`](/docs/saas-metrics#compare-trial-outcomes-with-payments) | `read.trial_outcomes` | Customers, subscriptions, invoices, payments, reports | Local dates `from` and exclusive `to` | Compare recorded outcomes with applied payments, retries, refunds and reversals for trials due in the window. |
| `nectar.billing.summary` | `read.reports` | Reports, payments, invoices | `metric`, UTC `from`, `to`, `asOf` | Check coverage and denied sources before quoting a number. For what came in since a day, read `confirmed_collections`: one total per currency, with the refunds of the same time beside it. Its `definition` names what it leaves out. Money that Stripe Billing still collects by itself is not in it. |
| [`nectar.stops.read`](#when-a-person-says-stop) | `stops:read` | None | Optional `since`, the last `mark` | Who told the company not to write to them, when and where. |

If a call is refused with `invalid_arguments`, `problems` names each argument
to correct and what fits there. A read ignores an argument its tool does not
take and still answers. The answer names what was left out, in `_notice` in
the structured result or in a second text item. Check for it before using
the figures, because they do not reflect that argument.

An answer with `available: false` has no figure. `reason` says why and `next`
says what to do: for example, `not_yet_due` for a customer whose bill is not
overdue, or `not_found` for an ID that names nothing readable. A billing
summary gives its `reasons` instead, such as `billing_not_started`. An invoice
date is a day in the company's own timezone, so billing starts at that day's
midnight there. In UTC that can be the day before.

An autonomous read runs immediately. Review returns the figures with a
linked review in `/agents`. The owner handles reviews and the approval queue.
Use an explicit `role:owner` rule for staff-sponsored approvals except for
the individual trial decisions below. Route each request to its designated approver. After
approval, resume with the same arguments and `requestState`. Nectar reads
current records again. Stop on restriction,
withdrawn consent, Pause or Stop. Never grant a scope or approve a request
on the agent's behalf. An unavailable result cannot establish a zero.

### Check job costs and earnings

Have the owner grant `read.job_cost` explicitly with current Business consent.
An existing reports grant alone cannot open `nectar.jobs.cost`. List the tools
again with `tools/list`. Each read counts as one sensitive measure. Nectar
leaves prices unchanged. Take any proposed change of terms to the owner.

Call the tool for completed
days in the billing timezone, starting at local midnight on `from` and
ending just before local midnight on `to`. Use a single supported currency
(USD, CAD, EUR, GBP, AUD or NZD). Enter money as nonnegative decimal strings
in major units with up to six fractional places. In USD, `"0.0025"` is a
quarter of a cent. Nectar does no exchange conversion.

For example, a rendering service sells outside Nectar. Send this through
the paired MCP client, with its usual protocol metadata.

```json
{
  "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": {
    "name": "nectar.jobs.cost",
    "arguments": {
      "from": "2026-02-01", "to": "2026-03-01", "currency": "USD",
      "jobs": {"source": "render-log.v1", "paid": 4, "free": 2},
      "cost": {
        "source": "compute.v1", "currency": "USD", "basis": "average",
        "from": "2026-02-01", "to": "2026-03-01",
        "checkedAt": "2026-03-01T08:00:00Z", "all": "0.0025"
      },
      "money": {
        "source": "outside-seller.v1", "currency": "USD", "status": "actual",
        "earned": "10", "refunds": "1.25",
        "cardFees": "0.30", "unusedCredit": "80"
      }
    }
  }
}
```

Read `result.structuredContent`. Four paid jobs and two free jobs cost an
estimated 0.015 USD together. Subtract 1.25 of refunds and 0.30 of card
fees from 10 earned to get `afterFees` of 8.45. Subtract `totalCost` to
get an estimated `remainder` of 8.435. The unused 80 stays in credit.
This measures the work alone, before any other expenses.

- Give each reading a nonpersonal source label that identifies the report
  and revision. The person reviewing a hold can see the arguments. Keep
  names, credentials and customer references out. Product counts cover
  completed jobs. A sale, receipt, invoice or credit draw cannot supply them.
  Use the same period for the job counts and the money. Their dates come
  from your request. Only the cost has its own coverage and check time.
- For `money`, give gross earnings from paid work before refunds and fees,
  excluding tax and credit sold for future work. Include only refunds against
  earnings that have not already been reversed and card fees attributable
  to that work. Use the unused paid balance at the end of the period.
  Mark the reading `estimate` if any part is estimated. Nectar takes these
  figures as supplied. It never calls a seller or assigns a purchase fee
  to a particular job.
- For `average`, give one rate for `all` jobs or individual `paid` and `free`
  rates. Nectar applies them to this period's counts as estimates. Check
  the observation's own dates and `checkedAt` (an instant with an offset,
  after coverage). `cost.stale` flags coverage ending more than 30 local
  days before `asOf`, even after a recent check. Quote old rates with their dates.
- For an actual bill, replace `cost` with the following object. The period
  and covered counts must match. A single `all` bill with both counts also
  works but gives no cost split. Nectar rounds displayed averages to six
  decimals, half away from zero, and calculates the remainder from totals.

```json
{
  "source": "compute.v2", "currency": "USD", "basis": "bill",
  "from": "2026-02-01", "to": "2026-03-01",
  "checkedAt": "2026-03-01T08:00:00Z",
  "paid": "2", "paidJobs": 4, "free": "0.01", "freeJobs": 2
}
```

Now `perJob` is 0.335 USD, `paidPerJob` is 0.50, `freePerJob` is 0.005
and 6.44 remains. Omit `free` and `freeJobs` from that bill and only
the paid cost is known. The pooled cost, average and remainder have
`value: null` with a reason. Omit any unknown reading and state known zeros
explicitly. A zero job count gives no average for that group.

#### When customers buy credit in Nectar

Choose `useNectarPrepaid` only if purchased credit covers all paid work
for this reading. Supply job counts, costs, work refunds and allocated
card fees. Omit external `earned` and `unusedCredit`. Here two customers
each bought 20 USD by bank transfer and used 4 USD apiece in March.
With no refunds or card fees, 8 USD was earned, 32 USD remains in credit
and the estimated remainder is 7.985 USD. On April 1 the February rate
is already flagged as stale. Check a newer cost before proposing terms.
A purchase by itself establishes neither earnings nor a job count.

```json
{
  "from": "2026-03-01", "to": "2026-04-01", "currency": "USD",
  "useNectarPrepaid": true,
  "jobs": {"source": "render-log.v2", "paid": 4, "free": 2},
  "money": {
    "source": "bank-and-returns", "currency": "USD",
    "status": "actual", "refunds": "0", "cardFees": "0"
  },
  "cost": {
    "source": "compute.v1", "currency": "USD", "basis": "average",
    "from": "2026-02-01", "to": "2026-03-01",
    "checkedAt": "2026-03-01T08:00:00Z", "all": "0.0025"
  }
}
```

**While bills are open**, read `prepaidActivity`. Nectar posts a draw
when it issues the bill. The report counts active, unvoided usage events
awaiting issue for customers with purchased credit in this currency.

- `recordedDraws` shows the amount posted so far for service in the period.
  Never subtract the cost of all jobs from a partial amount.
- Check `unissuedUsageEvents` and `unissuedTimeWeightedUsage` together.
  A positive count or a true flag leaves `earned`, `afterFees`, `remainder`
  and `unusedCredit` unknown with reason `unissued_usage`.
- `earlierUnissuedUsageEvents` and `earlierUnissuedTimeWeightedUsage`
  cover service before the start. Earlier work alone leaves the closing
  credit unknown. A reading that continues into this period can also
  keep this period's earnings open.
- A meter can combine many jobs in one event or measure time or data.
  `unbilledJobs` stays unknown. Get the job count from the product.
  An event without a matching price can keep the reading incomplete.

For example, on March 16 two events might cover 13 paid jobs so far.
With two free jobs and the rate above, the estimated cost through March 15
is 0.0375 USD. Before issue, the recorded draws are 0.00 USD and there is
no earnings total. With only one bill issued, even a known draw of 4 USD
still leaves the remainder unknown.

**A meter can keep running without a new event.** Suppose a customer
starts using one GPU in March and keeps it through April at 0.05 USD
an hour. Even after March is billed, April has 720 hours to bill. Nectar
checks each time-weighted price for service outside its issued bills.
It respects pauses and the meter’s filters. A draft or approval leaves
that time open.

If another customer has already used 6 USD of credit in April,
`recordedDraws` shows 6.00 and `unissuedUsageEvents` can be zero.
With `unissuedTimeWeightedUsage` true, a 20 USD cost bill gives no
remainder yet. When the 36 USD draw posts, the same reading with no
refunds or fees shows 42 USD earned and 22 USD left after costs.

**A late reading can change an issued bill.** If the customer released
that GPU on March 31 but only reported it on May 1, the April bill still
shows a 36 USD draw. The event belongs to March and the April time flag
is true. Earnings and remainder stay unknown while the correction waits.
After approval, check April again. The GPU earned nothing that month.

**Check coverage after issue.** A customer might use 24 USD of service
against 20 USD of credit. If a service bill still has a metered charge
after credit, Nectar returns `uncovered_usage` for earnings, after fees
and remainder. The check covers the bill as a whole, so a shorter window
touching it can also be uncertain. It includes a metered charge on a
second live plan for the same customer. It cannot detect every sale elsewhere,
unrelated meter, adjustment or chargeback. For mixed payments use one
reconciled outside reading covering all work. Include a reversed payment
against earnings only once. A chargeback does not update the prepaid
ledger automatically.

Nectar uses live subscriptions across the installation and excludes erased
accounts. Check `prepaidTestPayments` during rehearsals. Promotions, expiry
and rollover contribute no earnings. Posted expiry, rollover and refunds
of unused credit affect the closing balance. A hold can limit spending.

**After a correction**, check the same service days again. Approved changes
to draws count on the original days. Pending decisions and later card
adjustments can still change the answer. Supply corrected counts and costs
yourself and check any outside money again. Use a fresh call with all
readings and no `requestState`. The read saves no measurements or financial
entries. The usual approval and audit records remain.

**Reproduce locally.** Agent door conformance checks the example with four
paid jobs and two free jobs as one sensitive read. On push, Verify runs
`jobCostFlow` after `delegatedReadsFlow` in the same journey. Each uses a
separate disposable Worker. The report checks cover missing costs, an open
cycle, a second bill awaiting issue, a reading that spans two bills,
mixed payment, an approved correction, a late reading that resets the
next month's usage to zero and refusal to reuse approval with changed inputs.

From the seed root with Node 22.20.0, run the checks individually.

```sh
npm_config_ignore_scripts=false corepack pnpm@10.12.4 install --frozen-lockfile
corepack pnpm@10.12.4 run typecheck
corepack pnpm@10.12.4 run build:app
node node_modules/@runeditrun/rer/cli/agent-door.mjs "$PWD"
node tests/nectar/clause-runner.mjs job-cost jobCostFlow
node tests/nectar/clause-runner.mjs delegated-reads delegatedReadsFlow
node scripts/test-budget.mjs
node scripts/contract-docs.mjs check
node node_modules/@runeditrun/rer/edition-authoring/cli.mjs check
```

### Bill a signed offer

`nectar.bills.propose` prepares the bills for what a customer signed: one amount
due now, or every amount of a sale with several dates. It uses the grant
`prepare.bills`. The person behind the agent must be allowed to keep billing
records in Nectar: an owner or finance member. It needs no agent credential and
no Stripe key.

A fixed monthly plan that is no subscription in Nectar is billed the same way,
one call for each customer. Give the arrangement a lasting name of your own as
`agreement`, such as `PLAN-BIRCH`, with revision 1 and no `signed_on`, and each
month its own `reference`. Bill one month a call, or put the coming months in
`later` if the owner wants to approve them now.

It gives no right to issue, send or collect. It makes proposals. A person
approves them once at `approve_at`. That issues a bill due now the same day, and
Nectar issues each later bill on its day. The company's agent policy can also
hold or block the call.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nectar.bills.propose","arguments":{"idempotency_key":"REPLACE_WITH_A_NEW_UUID","reference":"OFFER-9/1/deposit","source":{"agreement":"OFFER-9","revision":1,"stage":"Deposit","title":"Rebrand","signed_on":"2026-06-09"},"customer":{"external_id":"crm-77","name":"Birch","billing_email":"ap@example.test"},"currency":"USD","lines":[{"description":"Rebrand: deposit","amount":"315.00","taxable":false}],"total":"315.00","due_date":"2026-12-31"}}}
```

| Field | Use |
| --- | --- |
| `reference` | Required. A lasting ID for this one amount, such as one instalment of one revision. It is billed once. |
| `source` | Required. `agreement` and `revision`, a whole number. Optional `stage`, `title`, `signed_on` and `changes`, the agreement this one changes. |
| `customer` | Required. `external_id`, `name` and `billing_email`. Approval adds the customer if Nectar does not have it. `external_id` takes letters, digits and `. _ : -`, and starts with a letter or digit. An email address does not fit. |
| `card_payment` | Only when the customer [already paid by card](#card-payments-taken-outside-nectar) outside Nectar. It also needs the grant `prepare.card_payments`. |
| `currency` | Required. As signed. |
| `lines` | Required. 1 to 20 of `description`, `amount` without tax, and `taxable`. |
| `tax` | `rate`, `amount` and optional `label`, as signed. Leave it out when the offer states none. |
| `total` | Required. Lines plus tax, as signed. |
| `due_date` | Required. Today or later. |
| `service_date` | The day the bill goes out. The default is today. A later day plans it. |
| `tax_note` | Words about tax the customer signed, such as why none is charged. Printed on the bill as given. The later bills of the sale print the same unless they have their own. |
| `later` | 1 to 19 further amounts of the same sale. Each has `reference`, `stage`, `service_date`, `lines`, `total`, `due_date` and, if signed, `tax`, with `replaces`, `tax_on_top` or `tax_note` where they apply. The customer, currency and agreement are those above. |

1. **Send the offer's own figures.** Nectar works out the tax itself. If its
   rate or total differs from the signed one, it refuses the bill and shows
   both. Whether a line is taxable is the company's decision, so ask.
   `taxPolicy` in `nectar.setup.status` is the policy the owner saved. Compare
   it with the offer before you bill. If the customer signed GST or VAT and the
   policy says no tax or another rate, tell the owner: only the owner changes it,
   under **Tax policy** at **Business and tax**. Then send the same bill again.
   Issued bills stay as they are. A bill that waits for approval is rejected
   and prepared again. Never take the tax out of a bill to get it through.
2. **Give a person the link** in `approve_at`. The page names the currency.
   When it is not the company's own, `currency_note` and the page say so.
   Nectar converts nothing, and a customer keeps one currency.
   `payment_note` appears when the bill would not tell the customer how to pay,
   because the company has saved no payment details. Pass it on before anyone
   approves. The owner can add the details under **How customers pay you** at
   **Business and tax**, and the bill that waits then prints them. An agent can
   ask for them but cannot save them. Nothing is held back: the bill can be
   approved without them when the customer pays in cash or already knows how.
   If the owner changes or removes details that a waiting one-off bill already
   shows, prepare that bill again. Each bill of a plan prints the details saved
   on the day it goes out.
3. **Read what became of it** by sending the same call with a new
   `idempotency_key`. `status` is `pending`, `approved` or `rejected`, or for a
   bill of a plan also `planned` or `cancelled`. `invoice` gives the number,
   due date and balance. `invoice.paymentNote` says when an unpaid bill went
   out without payment details. Nothing is made twice.
   `credit_note`, or `invoice.creditNote` once the bill is issued, says that
   money may already be there for it: the customer's own credit and how much, a
   transfer nobody confirmed, or money of whoever pays the bill. Tell the
   company before a yes, and call none of it paid. With automatic application,
   issuing the bill uses the customer's own credit, [a deposit included](/docs/receivables#keep-a-deposit-when-credit-applies-by-itself).
   With manual application, have an approver
   [review the money held](/docs/receivables#credit-held) on the issued bill.
   Leave the decision to them and send no other request for payment.
4. **Bring bills and money back** to the tool that holds the offer with
   `nectar.bills.read`, under the grant `read.bills`. Hand its `billed` on
   unchanged. Send `next_since` as `since` next time, and read again while
   `more` is true. In Platter, `platter.billing.sync` takes these records.
5. **After a refusal**, follow `next`. For `customer_may_exist` send
   `customer.id`, or `customer.create: true` when the buyer is new. After a
   rejection send `replaces` with the rejected proposal's ID.

**Several instalments.** Send every amount of the sale in one call: what is due
now as the bill, and each later amount in `later` with the `service_date` it
goes out on. Where nothing is due now, give the first amount its later
`service_date` at the top level. If the first amount is billed already, send only
the later ones, each once. A person approves the plan once. Nectar issues
each bill on its day, so do not prepare it again then and keep no follow-up task
for it. Read `nectar.bills.planned` (grant `read.planned_bills`) to see what
went out and what is held. When the agreement changes, the bills already
approved still go out until a person stops them. `still_planned` in the answer
lists them with day and total: tell the company before anyone approves the new
bill. A person cancels or moves them on the new proposal's page or at
`/app/planned-bills`; an agent cannot. To have an approved bill go out on an
earlier day, ask a person to move it there. Do not send it again: under the same
`reference` you get the existing bill back with its old day, and under a new one
the customer would be billed twice. The rules of a plan are in
[Plan the later bills of a sale](https://github.com/just-every/run-nectar/blob/main/API.md#plan-the-later-bills-of-a-sale).

**Several bills at once.** The first link on **Proposals** opens
`/app/proposals/waiting`. It shows up to 20 waiting proposals: each new bill
with its card payment, and each list of card payments. A person answers every
line with yes, no or not now, and saves once. Each bill is issued by itself
under its own number. A line left at **Not now** stays there for everyone until
a person changes it, and a later save never records it. A line that does not
add up also starts at **Not now**, with the reason in bold: the slip and the
bill have different amounts, or the same receipt is given for another bill.
**Card payments by day** gives the total and the number of slips for each day,
to hold beside the card machine's own list. A bill that changed after the page
was opened is not issued. The page names it and what is different, and it stays
to be read again. Pressing twice, or sending the answers again after a lost
connection, issues and records nothing twice. The page then lists what became
of each line in the last day.

### Mail a bill or a reminder

An agent mails the customer from Nectar itself, so Nectar knows what was sent,
to whom and what came of it. Do not mail the same bill another way as well.

| Tool | Grant | The person behind the agent | Arguments |
| --- | --- | --- | --- |
| `nectar.invoice.send` | `send.bills` | Reads customers and invoices, and may approve | `invoice` UUID, optional `copy` |
| `nectar.reminder.send` | `send.reminders` | Reads customers, invoices and payments, and handles receivables | `invoice` UUID, optional `has_bill` |

No earlier grant includes either one.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nectar.invoice.send","arguments":{"idempotency_key":"REPLACE_WITH_A_NEW_UUID","invoice":"00000000-0000-4000-8000-000000000001"}}}
```

**The owner says yes once.** Bills and reminders are two kinds of mail. Under a
policy that lets agents act without naming customer mail, the first of each kind
waits for the owner, who reads the exact words and addresses. The owner allows
that one, or also later ones of the kind, and can take a lasting yes back on
**Agents** at `/agents`. A policy rule that names `external` decides instead: it
can let mail go, ask each time, limit it or block it.

**On the owner's Today.** In an installation paired with Business, every held call
that only the owner can answer carries `business_request`, not only mail to
customers. Pass it on to Business unchanged. A call that already waited when
the installation moved to this version carries none. The owner answers it on
**Agents** in Nectar.

**What goes out.** Nectar's own words in the customer's language, with the invoice
and how to pay. A bill paid in part says what is paid and what is still owed. A
bill goes once to each billing address. If one address refused it or was
corrected, the next call goes to that address only. `copy: true` sends the bill
again on purpose, and the mail says that it is a copy.

**A customer who left your newsletter still gets the bill.** Through the Business
relay a bill and its reminder go out marked as mail about something this person
bought. News, offers and win-backs carry no such mark and reach nobody who opted
out. [Which mail carries which mark](https://github.com/just-every/run-nectar/blob/main/API.md#mail-to-someone-who-opted-out)
lists them all. Never use a bill to carry an offer.

**One reminder at each stage**: 1, 7 and 15 days after the due date. None goes when
the bill is paid, void, written off, disputed, promised or being collected, or
when a reminder schedule the owner set up sends it. None goes for a bill
Nectar never mailed, unless you know the customer got it another way and say so
with `has_bill: true`. A payment that arrives between the yes and the sending
stops the reminder. When money waits that might already pay the bill, also under its
head office or in a transfer nobody confirmed,
`nectar.reminder.due` reports `money_held`. The bill and reminder send tools
can refuse with `invoice_money_held`. Have the company check **Credit held**
on the invoice before trying again. A decision to keep money separate leaves
the outstanding amount due.

**Read the answer.**

- `accepted` means the mail service took the message, never that it arrived, was
  read or was paid.
- `waiting` with a sending limit means Nectar keeps the mail and sends it once by
  itself when the limit passes, if it is still true then. After a yes for that one
  mail it goes only with the same words. Do not call again and do not mail it
  another way.
- `refused` and `not_sent` mean nothing went. `next` says who settles it. When the
  service refuses for a while, a lasting yes stays: call again later with a new
  `idempotency_key`. A yes for that one mail is used up.
- `unknown`, and any refusal or error that says `uncertain`, `execution_failed`
  or `approval_uncertain`, means the mail may have been sent. Do not repeat it,
  also not with a new key or another way. Look at the invoice with
  `nectar.invoice.delivery` or `nectar.reminder.delivery` and at the mail
  service, and tell the owner. Only when the customer says that a bill never came,
  send it with `copy: true`. A copy whose outcome is unclear is not followed by
  another one: a person sends that on the invoice.
- A refusal names its reason, such as `invoice_already_mailed`,
  `reminder_already_sent`, `invoice_never_mailed` or `cadence_sends_it`. With
  `mail_off` or `invoice_mail_turned_off`, only the owner can change it.

**Invoice email delivery** on the Billing page is a separate choice: Nectar then
mails each bill itself when it is issued, and `nectar.invoice.send` says so instead
of mailing it twice. If the owner turned it off, the agent cannot mail bills
either. An installation where nobody ever set it lets the agent mail bills under
the owner's yes.

### When a person says stop

Somebody tells the company, in any of its tools, not to write to them. Nectar
then sends them no letter, also none that was prepared or approved before. Their
own bills, receipts, card notices, renewals and sign-in links still go. A letter
in Nectar is a win-back offer, the end of a trial, a usage alert or correction, a
credit correction, a certificate reminder, and any notice or reminder in the
company's own words.

**With a Business there is nothing to carry.** Nectar asks the company's mail
relay before each letter, so a stop said to another tool holds here at once, and
it tells the relay each stop it is given. If the relay does not answer, the relay
still refuses the letter itself, and Nectar tells it the stop again each minute
until it has it. When somebody says stop to you or the owner, on the phone for
example, record it with `nectar.stops.take`.

**Without a Business you carry them.** Every tool has the same two calls under its
own name. Once a day, and always before letters go out, call `stops.take` on each
tool with the stops you have and the `since` mark of its last answer. The answer
returns the stops that tool learned of since. That is one call for each tool. Give
an earlier tool what a later one brought.

| Tool | Grant | Arguments | Answer |
| --- | --- | --- | --- |
| `nectar.stops.read` | `stops:read` | Optional `since` | `stops` with `email`, `at` and `said_to`, the next `mark`, `more`, and `address_unknown` for people since erased |
| `nectar.stops.take` | `stops:write` | `stops`, up to 1,000, and optional `since` | How many it has `taken` and had `already`, rows it finds `unreadable` and why, `newer_yes`, always empty here. With `since`, what `read` answers too |

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nectar.stops.take","arguments":{"idempotency_key":"REPLACE_WITH_A_NEW_UUID","stops":[{"email":"ada@example.test","at":"2026-03-31","said_to":"On the phone to the owner"}],"since":"0"}}}
```

- A stop is only ever added. The same one twice, or one with an earlier time,
  counts as `already` and changes nothing. No call takes a stop back, and no yes
  travels between tools.
- When a person says stop again later, give it again with the new time. Another tool
  may have had a yes in between, and only the later stop ends its letters. Nectar
  keeps the later time, counts it as `taken`, lists it again after every mark it has
  given out, and tells the mail relay again.
- `at` is when the person said it, as a day or a time with its zone. For an old
  list without days give the day of the list.
- An address in capitals, with a name around it or as `mailto:` is the same
  person. It need not be a customer yet.
- After an outage call with the old mark. Nothing is lost.
- The customer page shows since when and where they said stop. A letter that was
  held is recorded as `rejected` or `failed`, is not tried again, and is in the
  audit trail as `mail.letter.held` with the day.
- Erasing a customer removes the address and the words. A one-way mark stays, so
  the stop still holds.

### Card payments taken outside Nectar

A card machine at the desk or a payment page elsewhere takes the money, and
Nectar never sees the charge. An agent can bring what it was told. It cannot
record the money: a person who may approve and record payments says yes. The
grant is `prepare.card_payments`, and the person behind the agent must be
allowed to record payments themselves. No other grant includes it.

**At a desk, use this order.** The bill then goes out as paid.

1. Take the card payment first and keep its receipt number.
2. Prepare the bill with `nectar.bills.propose` and put the payment in
   `card_payment`.
3. A person approves the bill. That one yes issues it and records the payment
   on it. The email, the page and the PDF say paid, with the day, and ask for
   nothing.

```json
"card_payment": {"amount":"90.00","received_on":"2026-12-22","reference":"T1-0040","told":"Paid 90 by card after the visit","told_by":"Tess at the desk"}
```

**When the bill is already issued**, call `nectar.card_payments.propose` with
the day's `payments` in one list, up to 40. Each has the same five fields and
`bill`, the number on the bill, and `currency`. At `approve_at` a person
answers each payment with yes, no or not now. If the bill's email has already
left, it said the bill was due and stays as it was sent. Nectar sends no second
one. The private link in that email then opens a page that says paid, with the
day. Tell the customer yourself if it matters.

| `state` | What it means |
| --- | --- |
| `waiting` | A person has not answered yet, or left it for later. The bill still counts as unpaid. `set_aside` means a person left it at **Not now**: ask what they are waiting for. `same_reference` names another bill that waits with the same receipt: read the receipts again, because only one can be right. |
| `recorded` | The money is on the bill. `payment` shows it. It may be one that a person typed in under another reference; `next` then says so, and what to do if the card was charged twice. |
| `rejected` | A person said no to this payment, and `why` is their reason if they gave one. The other payments of the list go on. To bring it again, send `replaces` with that proposal's ID. |
| `refused` | It does not fit. `next` says what to do. The other payments go on. |

Send the same list again at any time to read what became of it. A payment is
recorded once: the bill and its `reference` name it. If a person typed the
same amount in meanwhile, the yes leaves that line out and says so. A line that
no longer fits at the yes is named with its reason, and the others are
recorded.

- **`reference`** names one payment. From a list of the company's own Stripe
  account, take the payment ID that starts with `pi_`: Pantry finds the payment
  in its payout by that ID. If the machine gives one number for the
  day, or one card payment covers several bills, add the bill number to it.
  Never send a card number.
- **The customer paid twice.** A bill that a transfer or other money already
  paid answers `invoice_already_settled`, and `detail.payments` shows what paid
  it and how. `payment_may_be_recorded` means that the same amount from this
  customer is already in. Ask a person. If it is other money, send the payment
  again with `separate_from` set to `detail.separate_from`. For a payment that
  is `recorded` under another reference, use the ID in `payment`. The page
  tells the approver which money you say it is not. After the yes the second
  payment stays as the customer's credit.
- **The customer paid more than the bill.** Send the whole amount that was
  charged. `credit_cents` is the part above the bill. Check it against the
  receipt. The page shows the approver that this part stays as the customer's
  credit, and the yes covers exactly that part. If the bill owes another amount
  by then, nothing of this payment is recorded: send it again.
- **That credit** is the one Nectar keeps for every customer. Credit from a
  card payment pays another bill only when a person opens that bill and chooses
  **Use this customer's credit**, unless the owner set the credit policy to use
  credit automatically. The page says which. Credit from a bank transfer you may
  [put on that same customer's own open bill](#put-held-money-on-a-bill)
  yourself. See [customer balances](/docs/receivables).
- **The bank.** The card machine's payout on a statement is
  `not_customer_money`, because its payments are recorded one by one. A bank
  line that names a customer whose card payment of that amount is already in
  is a `question`. If a person says it is a second payment, answer with the
  `customer`, and the money stays to their credit.
- **What the record says.** The payment keeps who brought it, who said it, who
  approved it and that Nectar did not see the charge. It is never shown as
  confirmed by a card provider.
- **Money given back.** A card payment cannot be moved to another bill. A person
  who approves records the refund on the invoice, under **Record a returned
  payment**: the amount, the day it went back and the card company's refund
  reference. That makes the credit note too, dated that day. Never ask for a
  second one.
- **A disputed payment.** While the bank decides, record nothing: the bill stays
  paid. If the company wins, nothing changes. If it loses, a person records
  the amount the same way, dated the day it was lost, with the dispute's ID as
  the reference. Its fee is a cost of the company, not of this bill. With
  Pantry, call `nectar.books.send` next. Then settle the dispute in Pantry with
  `pantry.payout.resolve` and the `creditId` of that credit note.

### Correct the name on a bill

A customer who has a bill may ask for another name on it, such as the full
company name. `nectar.bill.correct` prepares that. It uses the same grant,
`prepare.bills`, and changes nothing until a person approves it once at
`approve_at`.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nectar.bill.correct","arguments":{"idempotency_key":"REPLACE_WITH_A_NEW_UUID","invoice":"INV-0007","name":"Birch Trading Pty Ltd","reason":"The customer asked for the full company name by email."}}}
```

- `invoice` is the number the customer sees, or the ID. `name` and `reason` are
  required. Leave `address` out to keep the address the bill has, or
  send `""` to print none.
- `update_customer: true` puts the same name and address on the customer's
  record, for later bills.
- After approval the page and PDF print the new name and say that the bill was
  corrected and when. The amount, the tax and the number stay. The link the
  customer already has shows the corrected bill.
- Nothing is mailed. To mail it, a person opens `invoice_at` and uses **Send it
  again**, also to the same address.
- For a wrong amount, line or tax, a person issues a credit note on the bill. Then
  prepare a new bill.

### Keep the books in Pantry right

An agent keeps Nectar and [Pantry](https://run-pantry.com) equal with one send
and one check. The owner first connects Pantry. In Pantry, create an
integration credential with `contacts:write`, `invoices:write`,
`payments:write` and `post`. Put Pantry’s address in `PANTRY_ORIGIN` and the
credential in `PANTRY_INTEGRATION_TOKEN` in this installation’s private
settings.

| Tool | Grant | The person behind the agent | Arguments | What it does |
| --- | --- | --- | --- | --- |
| `nectar.books.send` | `books:send` | May approve in Nectar | Optional `incomeAccountId`, `bankAccountId`, `badDebtAccountId`, `salesTaxCodeId`, `exchangeAccountId`, `inBooks`, `recordLateOn`, `after` | Records in Pantry each invoice, credit note, void, payment, refund, return, write-off and recovery it does not hold yet, except what is [never sent](#what-the-books-do-not-get). |
| `nectar.books.check` | `books:check` | Full `read` | `from`, `to` | Compares a period and names each difference. Changes nothing. |
| `nectar.books.entries` | `books:entries` | Full `read` | `from`, `to`, optional `cursor` | Lists the same entries for books kept elsewhere, 100 at a time. A period that runs past today is answered up to today, and `cutTo` names that day. |

1. Call `nectar.books.send` with only an `idempotency_key`. If Pantry has
   several accounts of one kind, the refusal lists them, accounts for sales
   before interest and other income. Ask the owner which to use and call again
   with its ID or code. When only one account is named for sales and every
   other for interest or other income, sales go to that one and nobody is
   asked. A bank account also goes by the ledger account ID that
   Pantry’s own tools give. The account for card payouts is no second bank when
   Pantry marks it as clearing. A Pantry that does not is asked about on each
   send, until a person saves the bank account at `/app/pantry`. US sales tax
   goes to Pantry's one active code at the rate the bills charge. If several
   fit, the refusal lists them for `salesTaxCodeId`. If none does, Pantry
   refuses the bill until a person adds the code there. Once Pantry has
   recorded a Stripe payout, it keeps an account for the money Stripe still
   holds. Stripe payments and refunds go there on the day of the sale and
   everything else goes to the bank, unless you name a `bankAccountId`, which
   then takes all the money in that call. Before the first payout is recorded
   there is no such account: that money goes to the bank and `message` says so.
2. Follow `next` for each entry in `attention`. `message` names each bill in
   another currency that was left out, with its amount and why. While `more` is true, call
   again with `after`. Use a new key for each call.
3. Call `nectar.books.check` for the month. The month is right only when
   `agrees` is true. Otherwise settle each entry in `differences`. Tell the
   owner what `outsideBooks` names: Pantry has no place for it, so it is no
   difference. It names only this period’s records; `outsideBefore` counts the
   earlier ones.

A payment settles its invoice on the day the money came, however late it was
matched, and never before the invoice’s own date. Two cases use the day it was
matched instead: the month the money came in is closed in the books, or that
month is before the books start. An entry already sent keeps the date it has in
the books. In `nectar.books.entries` such a match is an `application` dated the
day the money came, with the later day in `matched`; it is listed for both days
under one ID.

When customers pay by bank transfer, give the bank file to
`nectar.statement.record` before the send. Then import the same file in Pantry
with `pantry.statement.import` and call `pantry.match.record` with its
`statementId`. Each payment is sent with the bank's own words, or with Stripe's
payment ID, so Pantry finds it on its bank line or inside its card payout and
books it once. Do not enter these payments in Pantry by hand.

Repeating a send is safe. Pantry knows each entry by its ID and records it
once, so send again after a lost answer. A send uses `standard` for the number
of new entries and `commitment` for their total in the currency of the books.
Pause, Stop, a policy change and withdrawn access are checked again before
each group of at most 20 entries.

An invoice from before the books start is inside Pantry’s opening balances, so
Pantry refuses it as an invoice. A payment of it is therefore never sent, and
never waits. A send lists it in `other`, and the check of its month in
`outsideBooks`. `next` gives the amount and the day: the person who keeps the
books records that receipt in Pantry once, into the bank and against the
customer’s opening receivable, and leaves the payment on its invoice in Nectar.
The same holds for a refund of that payment, and for a credit, write-off or
recovery on that invoice. Nectar cannot see that it was done, so later sends
still list it.

A company policy can hold a send for a person. The request shows the number and
total of each kind, the dates and a batch reference. It waits as long as the
policy says, so after the yes repeat the call with the same `idempotency_key`,
its `requestState` and a current bearer. A yes covers only the entries shown.
If a different set is due by then, the send is refused as
`approval_evidence_changed`: call again with a new key and no `requestState`.

A send cannot take a payment back, so Nectar refuses to move a sent payment to
another invoice. Record bank statements and correct wrong invoices first.

#### Invoices in another currency

Pantry keeps what is owed in the invoice’s own currency, and its worth in the
currency of the books. Nectar never works out a rate. It uses:

- for an invoice, the rate the owner recorded for exactly its date at
  `/app/reports/currency`. Without one, `attention` says `rate_needed`. Send
  again with `inBooks`: the entry’s ID, a published `rate` (the book currency
  for one unit of the invoice’s) and its `source`;
- for a payment, the amount that arrived in the bank, as recorded from the
  statement. Without one, or for a refund, `attention` says `amount_needed`.
  Send again with `inBooks`: the entry’s ID and the `amount` on the bank
  statement, in the smallest unit of the book currency. The credit note of a
  refund says `waits_for` until then, and goes with it.

The first such payment asks for `exchangeAccountId`, the account for exchange
gains and losses. The owner chooses it once. An approval request shows each
rate and amount. What the books already hold never changes, so a rate recorded
later does not touch it. A bank fee taken from the money on its way counts as
part of the exchange difference.

#### What the books do not get

In another currency, Pantry takes a payment only when all of it settles invoices
dated by the day it came. Money left on account, a credit applied later and a
recovery stay out as `not_supported`; the accountant posts them by hand. A
Pantry that takes no other currency gives `other_currency`: update Pantry, then
send again.

These have no ordinary record in Pantry. They are never sent. A send lists them
in `other` with the reason, and a check of their period names them:

- goodwill credit. Applying it to an invoice later sends nothing either, so that
  invoice stays open in Pantry until someone records the credit there;
- a prepaid purchase invoice;
- invoices, payments and refunds of a separate billing entity;
- an invoice with a total below zero, or whose tax Nectar cannot state as whole
  sales lines;
- credit notes, write-offs and recoveries on any of those invoices;
- a refund whose credit note is dated after the period, or a credit note whose
  money went back after it. The check names the credit note and its day, and
  nothing is left to do: a check that ends later has both. Only when no credit
  note exists at all does it say to issue one;
- a refund the payment processor later failed. No money went back. Its credit
  note is sent, and the refund is listed by the processor’s reference. A later
  refund of the same amount on the invoice takes its credit note and is sent
  once, in its place. If the books already hold the failed one, reverse it
  there;
- a record of a customer who was erased before it was sent.

A bill for nothing, a paid invoice copy and the end of a plan move no money and
add no entry. A write-off and a recovery are sent with their VAT or GST inside
the amount, not as a separate tax line, so the check’s tax on sales does not
include that relief. Nectar’s tax report does.

### Record a bank statement

Two tools write, both under the grant `record.payments`. The sponsor needs
customer, invoice and payment reads and `receivables`.

| Tool | Arguments | What it does |
| --- | --- | --- |
| `nectar.statement.record` | `content`, optional `answers` | Records every clear line as a bank transfer in one transaction, at most 60 a call, and returns the rest. |
| `nectar.payment.move` | `payment`, `to`, optional `from`, `reason` | Moves a payment to the right invoice, also another customer's. The old place stays visible. With `from: "credit"` it puts a customer's held money on that customer's own open bill. |

Pass the bank's file unchanged as `content`. Nectar reads the columns and the
date order from it, and asks for `dateOrder` or `columns` only when the file
does not settle them. Name the bank `account` when there is more than one, and
use the same name every time. Amounts are whole minor units.

Each line comes back with one status:

- **`clear`**: its words name the invoice or the customer, and the amount fits
  one way. An amount alone never makes a line clear, and neither does a name
  beside an invoice number or a month that is none of these bills: that money
  may be for an old bill kept elsewhere. Nectar cannot see such a bill when the
  words are only the customer's name. While a customer still owes one, match
  first and answer that line.
- **`question`**: `why` says what is unclear, and `candidates` what speaks for
  each choice. Ask a person, then send the same file with `answers`: `bills`,
  a `customer` to keep money as credit, or `notCustomerMoney`. Use the last
  one also for money that pays an old bill in another system, and record it
  there.
- **`recorded`**: Nectar already has this money, from an earlier statement or
  typed in by hand.
- **`money_back`**: money out to a customer that is not in Nectar yet. No agent
  tool records it. Give a person who approves the link in `page` and what to type
  there: the amount, the day it left, the bank's reference and a reason. There
  are two forms:
  - Money that paid a bill goes under **Record a returned payment** on that
    invoice. Nectar makes the credit note itself, dated the same day. The form is
    there for a transfer, a check or a card taken outside Nectar. A refund in
    Stripe on a card Nectar charged comes in through Stripe's webhook only.
  - Money the customer paid too much or twice goes under **Record return of
    balance** on the customer's page, with no credit note. First keep the second
    payment to the customer's credit, as an answer to its own line.

  Do this before the month is closed. The next match shows the line as
  `recorded`.
- **`not_customer_money`**: fees, interest, tax, card payouts and money out
  that names no customer.

A line is known by its account, currency, date, amount and words. Overlapping
exports and repeated calls record it once. A line that may be money Nectar
already has, such as the same amount from the same customer on the same day
under other words, is a `question`, never recorded on a guess. The class is
`commitment`, with the total in one currency, so the policy can review or hold
it. To undo a recorded line, move the payment; no agent tool deletes one.

A bank often repeats a reference every month. The payment's reference is the
bank's words followed by a short line code, such as `ACME RETAINER · 1a2b3c4d`,
so each is kept and still reads as the bank wrote it. Typing the same words,
amount and day by hand is then refused as a repeat.

`currency` is the account's. A file whose headings or amounts state another
currency is refused as `statement_currency`: call again with the file's own.

**Money for a bill in another currency** is always a `question`, because no
amount or rate can settle it. When the words name the bill or its customer in
full, `otherCurrency` lists that customer's open bills. `otherCurrencyBills`
lists every such bill that is still open. Find out from the payer's advice or a
person which bill it paid and how much of it. Then answer with both:
`{"line": "…", "bills": [{"number": "INV-000007", "amount": 600000}]}` for a
US dollar bill of 6,000.00 that arrived as £4,712.35. `amount` is in the bill's
currency and is required.

- The payment is recorded in the bill's currency, for the amount settled, on the
  day the money came. The amount that arrived stays beside it as the bank's
  evidence. Nectar uses no rate. `why` shows the two amounts against each other,
  so a wrong figure is easy to see.
- A smaller `amount` leaves the rest owed. An amount above what the bill owes is
  refused: record what it owes, and tell a person about the rest.
- One line can pay several bills of one customer in one currency.
- One call has one currency for the policy, so these lines go after the ordinary
  ones, in a call of their own. `later` says when to call again. The
  `commitment` is the amount settled, in the bill's currency. A policy limit in
  another currency does not cover it, so the next rule decides, normally a
  person.
- To undo it, move the payment to the right bill in that currency or to the
  customer's credit. Its amount and currency stay as recorded, so check both
  before recording.

A payment already sent to the company's books cannot be moved
(`payment_in_company_books`). Correct wrong invoices first, then send.

#### Put held money on a bill

A customer who paid too much, or before the bill, has money held on no bill.
You may put it on that same customer's own open bill yourself:

```json
{"payment":"PAYMENT_ID","from":"credit","to":[{"number":"INV-000009"}],"reason":"Paid too much on INV-000006","idempotency_key":"NEW_UUID"}
```

`nectar.bills.read` with `open: true` lists held money. Use a payment whose
`usedBy` is `nectar.payment.move`. The limits:

- Only held money is used, up to what the bill owes. Bills that the payment
  already pays stay paid. Without `from`, the whole payment leaves those bills.
- Money a person kept apart from that bill, such as a deposit, stays held
  (`held_money_kept_apart`). `keptApartFrom` on the held payment names those
  bills. Only a person with approval changes that, under **Credit held** on the bill.
- It must be a bank transfer, a check or other money that a person or a
  statement recorded. **Held card money stays with a person**, who opens the
  bill and chooses **Use this customer's credit**.
- It is refused once the payment was sent to the company's books, partly
  returned or used from the credit balance, and for money from a processor or a
  remittance file.
- To undo it, call the tool again with `from` set to that bill and `customer`
  set to the same customer. The money is then held again.

### Take a payment off a bill

A transfer was used on a bill while a card payment of that bill had no answer
yet. The owner's **Check existing payment** then refuses with
`native_collectible_balance_required` or `native_collection_basis_changed`. Give
the transfer back to the customer's credit. No other open bill is needed:

```json
{"payment":"PAYMENT_ID","from":"INV-000006","customer":"CUSTOMER_ID","reason":"The card payment of this bill has no answer yet","idempotency_key":"NEW_UUID"}
```

Leave out `to`. The bill is owed again and the money is held, so nothing asks
for payment. Then the owner presses **Check existing payment**. If the card was
charged, the bill is paid by card and the transfer stays as credit. If not, a
person decides with **Use this credit**, and a pay page can take the rest.

Do not put money on a bill, or write to its customer about paying, while its
card payment has no answer. `nectar.reminder.due` and the list of open bills do
not leave it out, so ask the owner to look at the bill first.

### See who owes what

`nectar.bills.read` with `open: true` answers in one call who owes what and whose
money is held. It needs the grants `read.bills` and `read.open_bills` together;
no other grant includes the second. It lists every customer with an open bill,
due or not and however it was made, and every customer with held money.

- **`bills`**: what each open bill `billed`, and how much is paid, credited,
  written off and still owed, with its due date. A card payment that waits for
  a person's yes is not paid yet. `chargeRefused` is the latest charge a bank
  refused, and `promisedThrough` the day the customer promised to pay by. When
  a customer tells you a day, ask a person to record it at
  `/app/cadences?invoice=ID`.
- **`held`**: money received that is on no bill, who may use it, and in
  `keptApartFrom` the bills a person kept it apart from. Goodwill
  and correction credit are not received money and are not listed.
- **`totals`**: one row for each currency, over everyone and not only this
  page. Never add two currencies.
- **`customersLeft`**: how many customers follow. Call again with `nextCursor`
  until it is null. `limit` is 50 customers, or up to 100.

Reading it is no permission to contact anyone. For reminders use
`nectar.reminder.due`, which respects promises and disputes.

Statements and bills name customers. Erasing any customer deletes every saved
call, approval and review of `nectar.bills.read`, of the three statement and
payment tools, of `nectar.bills.propose`, of `nectar.card_payments.propose`, of
`nectar.move.check`, of the two that mail customers and of the two about people
who said stop. The owner's lasting yes names no customer and stays.

### Check a move from Stripe Billing

`nectar.move.check` answers before and after the owner starts subscriptions
here. The `read.move_check` grant covers subscription cutover for one
`source` at a time. With no imported subscriptions the check defaults to
Stripe. Even `held: 0` can coexist with a blocked Recurly rollback. Ask
the owner to inspect the [Move journal](/docs/move-in#undo-after-an-erasure)
at `/app/import#jobs` and the erasure journal. Keep unresolved accounts
on hold in both services.

For Stripe, a person uploads the files, the owner starts subscriptions
and links cards, and a person stops them in Stripe. A `prepare` credential
still cannot open `GET /api/nectar/shadow/check`.

`howCustomersPay` counts the customers whose first bill here is ahead. One
customer can count under several ways:

| Way | Counts a customer when | What it takes |
| --- | --- | --- |
| `savedCard` | The owner linked them to their Stripe customer, their default card there is live, unexpired and not refused for good, and the bill is at least 50 cents, in any currency Nectar bills in | The owner reads the bills, cards and amounts at `/app/card-charges` and charges the ticked ones together. Check separate automatic charges and retries first. The bank can decline. |
| `payPage` | Company and bill are in US dollars, no billing entity or paying parent is set, live pay pages are on, the bill is at least 50 cents and a billing email is on record | An agent prepares a page for each issued bill, the owner approves it and the company sends its address. |
| `bankTransfer` | The company saved its payment details and a billing email is on record | Nectar prints the details and does not check them. A person records the money, or an agent records the bank's statement. |

`cardsToLink` counts customers whose card in Stripe would work once the owner
links it. When Stripe does not answer, `savedCard.how` says for how many
customers, and none of them is counted. A way to pay is not a payment.

`names` returns 50 rows of one `list` at a time: `no_way` (the default),
`ready`, `started`, `held`, `ending`, `cards_to_link`, `open_invoices` or
`open_disputes`. Each `ready` and `started` row has `payBy`: an empty list means
no way, and null means nothing is due at first. Read `nextPage` until it is null.

Before the switch, [pause schedules and check both histories](/docs/move-in#before-switching-from-stripe-billing).
An automatic charge waits for the owner only when Stripe has already reported a payment for
the same days. After the switch a person sends a
fresh Stripe list to `shadow.handover`, which names every subscription that both
would bill or neither would.

### When a monthly revenue read fails

**Managers** should stop quoting the month if `nectar.revenue.month` returns
`book_read_unavailable`. An approved retrieval checks the records again.
A prior receipt cannot establish today's figure. Mark affected comparisons
and forecasts unknown, including any that used an earlier export. Give
Finance the installation, business-local month, time and refusal code through
a private channel. Keep the grant unchanged. Retry after Finance reconciles
the history, with current authority and any required approval.

Keep imports paused. If the order is in doubt, withhold affected figures
even after a successful read. Include opening balances, cached results,
exports, comparisons and forecasts. Suspend posting, retries and close
until Finance reconciles the entire range against independent records.

**Finance** should check the same month in **Revenue schedules**. If it says
“revenue close evidence unavailable”, suspend the affected reports, CSVs,
journal posting and next close. Start with the first saved packet in
`/api/nectar/period-closes` and check later packets for adjustments.
A balanced journal and a zero opening can hide earnings and billing
that moved together. Preserve the current store and ask the owner to
[rehearse a verified backup](/docs/backup-and-restore) separately.

1. Compare the first and later packet IDs, key and packet hashes,
   roll-forwards, journal lines and posting references against the archive.
   Match each contribution by invoice, line or credit ID, kind, original
   month and signed cents. Keep amounts already owned by a packet there.
2. For each unassigned native snapshot before the first packet, locate its
   own issue and the first packet's close by action and subject ID in the
   complete retained audit history. Check exact sequence numbers across
   **all** actions, including the beginning. A recent activity list can be
   truncated. Match approval, parent invoice and linked credit request
   records. A credit in the first packet or issued before that close
   requires an issued parent, even if the packet has no keys.
   A single later issue row can be a copy if a preceding slot is empty.
   Dates, matching event text and a gap alone cannot identify the original.
3. With the accountant, recompute each source month through the open month
   in pretax cents. Add billings and signed credits to opening, subtract
   net recognition and carry closing into the next opening. Compare accrued
   assets and deferred liabilities per invoice before netting. Match both
   sides of each journal to its sources and each ledger reference once.
   Check the restored reports, both CSVs and a fresh authorized monthly read
   against those amounts before resuming comparisons or posting.

For example, suppose the verified archive shows both invoices and the
credit issued before the first close, with no other activity. January
service of 100 cents billed in February leaves a January position of −100
and February at zero. March billing and earnings of 300 less a 10-cent
credit give 290 net for each. With only March closed, April stays at zero.
With only an empty April closed, May stays at zero. Stop if an export
instead shows 100 billed and earned in April or −10 in May. Withdraw
affected comparisons and review any posted difference with the accountant.

Check March on its own even when January and February net to zero.
Suppose the only close is empty April at sequence 4, the March invoice
is at 2 and the first invoice and its credit now appear at 11 and 12.
Slots 1 and 3 could hold their originals. The same records could reflect
genuine late issues with unrelated missing events. The surviving invoice
cannot settle the credit date. Withhold March and May in either case.
If someone filled both slots with other actions, the sequence could look
complete. Compare all actions and subjects with independent archives
even when the report succeeds.

In a longer history, approval at 12 and the empty April close at 22
can both be intact. If issues at 13 and 21 now appear at 29 and 30,
the original invoice and credit still fit after approval and before
close. March alone could incorrectly show 300 instead of 290. Withhold
January, February, March and May. The empty April packet stays at zero.

Check the close itself too. Suppose the first invoice, March invoice and
credit remain at 1, 2 and 3. The archive shows the empty April close at 4
and a late March credit of 7 cents at 5. March should show 290 and May
should show −7. If the only close now appears at 6 and 4 is empty, the
same packet and balanced journals could accompany 283 in March and zero
in May. Withhold both months, including previously approved retrievals.
January, February and April still reconcile independently in this example.

Even a gap entirely between the two events can hide a different order.
Suppose the invoices remain at 1 and 2, April closes at 3, slot 4 is
empty and the March credit of 10 cents appears at 5. The same evidence
fits a credit originally at 3 and close at 4. March could show 290 or
300 and May could show zero or −10. Withhold both, including downloads
and collection of earlier approvals. An invoice earning in January and
billed in March can also change February’s opening without any February
activity. A contiguous history with an uncontradicted late issue still
puts the adjustment in May.

An earlier move can leave a hole after an issue. A missing tail without
a later action, a filled hole or a renumbered history can leave no visible
gap. Equal timestamps do not resolve order. Reconcile even successful
reads with independent evidence before resuming Finance work.

**Check the first packet against an independent archive.** Even an empty
month can have issue evidence. Match `issueWitness.closeId` to the close
ID and check the packet period against the close and its audit entry.
Compare the recomputed packet hash with both the saved hash and the
close audit’s `packetHash`.

- **Versions 2 and 3** record two row counts and an issue digest. In ascending SQLite `rowid` order, take the first
  `schedules` rows of `nc_revenue_schedules` and the first `credits` rows
  of `nc_revenue_credits`. Count every row, including multiple schedules
  for one invoice. Form a sorted list of distinct `invoice:ID` and
  `credit:ID` strings from those rows. Both counts must match, and the
  lowercase SHA-256 hex digest of the list’s canonical JSON must equal
  `issuesHash`. A restore that moves later rows across either boundary
  can invalidate this check.
- **Version 3** also records `factsHash`. Check the latest counted book
  as well as the first boundary. Match signed cents, dates, customer
  and issuer IDs, and the links from invoices and lines to schedules
  and recognition entries, and from credit notes to credit snapshots
  and their invoices. The digest covers the counted rows as a group.
  A mismatch on the same IDs can withhold the whole live report, even
  for a single customer. You can still inspect the saved packet.
  For example, editing a counted March credit from −10 to −20 cents
  in both records must withhold March, even under the original approval.
  Version 2 checks membership alone and can return 280 instead of 290.
- **Version 1** lists the sorted IDs directly in `issues`. Compare that
  list with the archived snapshots at close. Preserve the original packet.

Only the evidence added per close has bounded size. Reading it still
requires the counted records. Versions 1 and 2 cannot check amounts or
parent links. Preserve older packets as written.

**Keep the Finance hold.** Independently reconcile the complete action
history through a known final boundary, including approvals, issue order,
customer and issuer custody, signed amounts, journals and ledger references.
The uncounted tail remains unresolved. A late credit after the latest
close can change or disappear without changing that close’s digest.
Successful reads cannot certify a restore, settlement or the entire book.

**Check when each month was closed.** Closes made on 0.1.30 or earlier
have neither `issueWitness` nor `packetHash`. Upgrading does not add them.
If the first closed month is one of these, a clean swap of issue order can
still put revenue in the wrong month and return it as a normal answer.

**Read the tool result every time.** A refusal arrives as HTTP 200 with
`isError` and `book_read_unavailable`, and no figures. Never treat the
status code, or an earlier receipt, as proof of the amount.

The set identifies native snapshots present at close. It does not assign amounts
to a packet or resolve gaps in audit order. If only one of `issueWitness`
and `packetHash` survives, treat the evidence as damaged. Keep affected
reports, exports, approved reads, posting and the next close on hold until
Finance independently verifies issue order, packet contents and ledger
references.

If the credit appears in April’s set but follows April in the audit,
Nectar withholds March and May even with no gap. The same applies to
a late credit moved before the close. A genuine late credit absent from
the set belongs in May when the audit supports that order.

Legacy packets without a witness cannot distinguish that swap from a genuine late credit.
No later close supplies the missing history. If both markers were removed
and the hash replaced, or all local evidence was rewritten consistently,
only independent records can expose the change. Use the verified archive
and ledger references before relying on the affected figures.

Never insert a guessed event, reissue a bill or close over the gap. If two
orders still fit, keep the affected figures unavailable. An independent
book or an intact packet can still be reviewed within its own scope.

### When a daily run did not finish

At 14:00 UTC Nectar runs its daily jobs in order. **Do not restart the
whole run.** A stopped job may have done part of its work. Repeating
a bill, charge, export or message can cause harm.

Have the signed-in owner open `GET /api/nectar/job-runs` promptly.
Only the owner can read the last 50 invocations, including minute runs.
Find `0 14 * * *` for the date in question. Check the invocation ID,
scheduled time and **all** the jobs in order. Two invocations can have
the same scheduled time. If the run has already fallen off the list,
check the job's own records with the owner. Absence proves nothing.

| What you see | What to do |
| --- | --- |
| `running` | Wait and check again. After 30 minutes without a heartbeat a later tick marks the run and its running job `interrupted`. |
| `failed` or `interrupted` followed by `not_started` | Check the stopped job for partial results. The later jobs did not start in this invocation. Check what is still due at the next normal tick. |
| `job_reported_failure` with later jobs completed | Inspect that job's own records. The dispatcher continued. Even `completed` does not guarantee each item succeeded. |
| `job_reported_failure` for `paid-on-both-sides` | A closed [comparison with Stripe](/docs/move-in#charged-on-both-sides) could not be opened again. The others were. Under **Receivables → Follow-up tasks** each closed one says what came in. The next daily run tries again. |
| Only `scheduled-reports` is unfinished | This is the last job. Earlier jobs returned. Check the reader's report below and leave the earlier work alone. |

Give the owner the job name, time and `error_code` for investigation.
Compare the numbered bills, payment attempts and mail outcomes before
any follow-up. Ordinary ticks check eligibility and existing claims.
They do not automatically recover interrupted `invoice-automation`.
For that job, [hold affected accounts](/docs/backup-and-restore#bill-from-another-service)
and have finance review which periods actually issued. Use [Billing](/docs/bill-runs)
only for the verified work still due. Never retry an uncertain payment or send.

#### Check the reader's monthly report

Even after a completed run, each recipient should open **Monthly financial
reports** at `/app/report-schedule`. Only that reader with current report
and export access can open their snapshot. Check the previous month in
the business timezone and the chosen day of the month.

| Mail outcome | How to recover the figures |
| --- | --- |
| No entry for the month due | Check the schedule and access. If still eligible, the next daily run can reserve it until the end of the local month in which it is due. |
| `preparing` | Wait for the run to finish. If interrupted after reservation, there is no snapshot and no automatic second attempt. |
| `failed` | Open the delivery to check whether a snapshot was saved. The reservation still stands. |
| `sending` or `uncertain` | Open the saved report here. Mail may have gone out. Do not resend. |
| `accepted` | Open the saved report. The mail service accepted the message. Arrival is unconfirmed. |
| `rejected` or `suppressed` | The saved report is available here even though the service refused the message or Nectar withheld it. |

Nectar reserves once per reader and month. In `GET /api/nectar/report-deliveries/ID`,
`csv: null` with no saved figures and a CSV download returning
`report_not_ready` (409) mean there is no snapshot. Download the nine
live reports starting at `/app/reports/billings?period=YYYY-MM` if you
need a current comparison. Label them with today's date. They cannot
recreate the earlier figures.

A long snapshot is saved in ordered parts. Check all nine totals, the
CSV and one `sourceEvidence` record per contributing entry. Keep
`EXCLUDED` rows separate. If a download fails or entries are missing,
[check the complete backup](/docs/backup-and-restore#check-a-monthly-report-after-restore).
Never edit, delete or recreate a reservation to run the job again.

### After a customer is erased

Approving an erasure clears that customer's personal details. Financial
amounts, dates and record links remain subject to retention. Check the
months affected before relying on the next close. An edit to a counted
amount or a swap across the first close is still refused.

- Before approval, check open service periods and corrections with finance
  and the person responsible for privacy. [Pause billing and charging on
  affected accounts](/docs/backup-and-restore#bill-from-another-service).
  A live plan can remain on the erased record. Never bill its erased usage.
- If approval returns `erasure_row_too_large`, the erasure did not complete.
  An older unsplit report can be too large to rewrite. Keep the request
  open, notify the owner and the requester, and preserve the evidence.
  Do not edit the database. New report storage does not split old snapshots.
- An erasure approved on 0.1.30 or earlier may already have changed a
  saved close. Its recomputed hash no longer matches, and months that
  depend on it stay refused. The upgrade does not repair it. Keep the
  packet as it is and give Finance the period and the error.
- If the erased customer's name, email or other private text exactly
  equals text in the close, such as the closer's email or an issuer's
  name, that text is withdrawn too, with the same result.
- When retention ends, removal deletes the counted records. Months that
  needed them to settle issue order then refuse, and so does closing the
  next month when it is affected. **Other months still answer, with only
  the remaining customers' amounts**, even for a closed month and even
  under an approval given before removal. The amount check no longer
  applies to closes that counted the removed records. Use the saved
  close packet for the original total.
- The close tie-out leaves out an erased customer as soon as the erasure is
  approved, before the revenue report does. Do not read that difference as
  a missing entry.
- The unbilled usage report counts only customers who can still be billed. It
  lists the erased customer's unbilled usage as `excluded`, with record counts
  and plain quantities but no amount. Neither tells you its price. A monthly
  report frozen before the erasure keeps the earlier figure.
  Do not estimate the difference or add it back. If a different customer's
  original month can no longer be reproduced after this erasure, keep that
  account on hold too.
- When retention ends, a correction can be removed with the bill it corrected.
  Usage that was never billed stays. With a new erasure, a voided event keeps
  the effective status `voided`, but its `correction_id` can be empty.
- `usage/inspect` still lists an erased customer's subscriptions, marked
  `erased`. A calculated metric has no total there, only the count and plain
  sum of its records. Do not read that sum as the metric.
- Erasures through 0.1.48 can lose the link between a correction and the
  events it voided. The usage CSV shows `voided` when the surviving records
  prove it and `unknown` for possible voids. Expiry can remove the service
  dates and counts that narrowed the possibilities. The unbilled report and
  `usage/inspect` say how many counted records may be void. An upgrade cannot
  recover a lost link. Check the issued bills, credit notes and approved
  corrections for the financial amounts.
  Do not count an `unknown` event as used or as void. Do not restore a backup
  from before the erasure to find out, because that brings the erased customer
  back.

### Decide a staff-sponsored trial report

For `nectar.trials.outcomes` the signed `sensitive` rule can require
`"approver":["sponsor"]`. The linked sponsor needs both the five reads in
the table and Nectar's `approve` capability (Finance). A custom reader can
sponsor a read but cannot approve it. A Business admin title adds no
Nectar permissions. Keep required MFA and provider restrictions in place.

1. As the manager, use a signed grant for `read.trial_outcomes` and an active
   consent. For the local UTC lab, send this JSON to `POST /mcp` with
   `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method: tools/call` and
   `Mcp-Name: nectar.trials.outcomes`. For a legacy client, use its version
   header and omit `_meta`.

   ```json
   {"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nectar.trials.outcomes","arguments":{"from":"2026-11-01","to":"2026-11-02"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{"elicitation":{"url":{}}}}}}
   ```

2. Keep `result.requestState` private. With MCP 2026-07-28, `input_required`
   carries the link in `result._meta["com.runeditrun/approval"].url`.
   With 2025-11-25 or 2025-06-18, `approval_required` carries it in
   `result._meta["com.runeditrun/error"].approval.url`. Give the link only
   to the designated person. No counts are available yet.
3. The sponsor signs in to Nectar and opens `/agents/approvals/{id}`.
   Check the agent, sponsor, dates and policy, then **Approve** or **Decline**.
   The page uses the person's session. An API client with that same session
   can GET `/agents/api/approvals/{id}`. Copy only `revision` and
   `summary_sha256` from the returned `approval` into a JSON object. POST it
   to that path plus `/approve` or `/reject`, with the installation's Origin.
   Never include a bearer. Staff cannot browse other holds, audit or policy.
4. After approval repeat call 1 with a new RPC id and the returned
   `requestState` alongside `arguments` in `params`. Keep the same sponsor,
   assignment, agent, client and arguments, with a current bearer. The lab
   returns one unpaid trial. Execution uses one sensitive measure. Retry uses
   no more. On `approval_evidence_changed`, discard the old state and start
   again. A staff-sponsored request also ends this way when the company adopts
   a newer policy.

`trial_approver_unavailable` means no new hold was opened. Check the link and
native role. Staff decisions support only the sole `sponsor` reference.
For a read-only sponsor, ask the policy owner to explicitly select
`role:owner` in Business if appropriate. Mixed or unreachable approvers
require a policy correction. Submit a new call without `requestState`.
Changing the policy never assigns an existing hold to the owner.

**Old holds and withdrawal.** Nectar 0.1.24 did not retain the original
Business grant. Migration 0182 closes those pending holds as
`approval_unbound`. Leave their decisions intact. A prior execution
does not authorize another read. Reconcile uncertain outcomes against the
native record before considering fresh work.

Revoking a bearer closes its holds and stops further reads under its
approvals, also for 31 days after it expired. A later bearer cannot extend
the request's own deadline. Revoking consent or pausing also withdraws
affected approvals. Resume does not
revive them. Stop ends Business access for the installation. For
`approval_authority_lost`, check the issuer, assignment and current policy
before starting a new request. Never substitute another person's grant.

Nectar checks trial approver eligibility during classification and checks
authority again at decision and execution. Classification and saving a
hold are separate operations. If the assignment or policy changes in
between, leave the hold closed to other people. Resolve it separately
with the policy owner. Do not forward its link or replay the request.

**Rehearse and undo.** After the [pinned build](/docs/saas-metrics#run-the-synthetic-trial-lab-and-undo),
run `node tests/nectar/clause-runner.mjs trial-staff trialStaffFlow`.
For an upgrade rehearsal, first save the unmodified 0.1.24 build
(`fb072cc4fb2bb6e2fd722d931946c50217a52b99`) in a separate directory.
Run the following against the updated build with that directory selected.

```sh
NECTAR_STAFF_HOLD_BASE="$HOME/nectar-base-dist/server" node tests/nectar/clause-runner.mjs trial-staff trialStaffFlow
```

The lab applies 0181 then 0182 to a populated disposable store, checks
closed holds and compares decisions, usage and revocations across a
code rollback. Keep all affected reads, decisions, policy delivery, events,
direct and queued calls and retries isolated outside an older Worker, even
under Stop. Revoke the affected consent, withdraw staff links, verify
denial and drain writers before switching. Retain the migrated store and
history. Follow the full shutdown and recovery steps in `UPGRADING.md`.

### Review today's overdue invoices

As the billing manager, ask the owner to authorize discovery with
`read.reminder_due`. For the two follow-up calls obtain `read.reminder_plan`
and `read.reminder_delivery` separately. None implies either of the others.
Keep the owner's signed policy, approvals and no-send choices in place.
Choose 1–10 invoices per call. Omitting `limit` requests five. Each returned
invoice costs one sensitive record, including invoices on hold and multiple
invoices for one customer. Empty pages cost zero. A lookahead for the next
page costs nothing. The company policy applies to the whole page. Other
sensitive reads can use the same daily allowance.

1. With the signed client, send each JSON-RPC request separately to
   `POST /mcp`. Check that `tools/list` offers the intended reads. Start
   without a customer ID or date. The Worker supplies `asOf` in the business
   timezone. An invoice first appears the day **after** its due date.

   ```json
   {
     "jsonrpc": "2.0",
     "id": 1,
     "method": "tools/list",
     "params": {}
   }
   ```

   ```json
   {
     "jsonrpc": "2.0",
     "id": 2,
     "method": "tools/call",
     "params": {
       "name": "nectar.reminder.due",
       "arguments": {
         "limit": 2
       }
     }
   }
   ```

2. Read `result.structuredContent.invoices` oldest due date first, with
   invoice UUID breaking ties. Each row identifies one invoice. A customer
   can appear on several pages. Compare `dueDate`, `daysOverdue` and
   `balanceCents` with **Receivables** at `/app/receivables`. A $100 invoice
   with $25.01 applied shows 7499 cents. This is outstanding debt, including
   held amounts. Keep it separate from the amount in the reminder plan.
3. Follow `next` for each row. Substitute the returned UUIDs and integer
   stage in these example calls. A plan covers the customer, so review it
   once per customer and never add the same plan total twice.

   - For `hold`, check `hold`. A `promise` pauses that invoice through
     `promisedThrough`, inclusive. An `account_disputed` hold applies to
     **every** invoice on the account, even for a partial dispute on one
     line. For `plan_unavailable`, have Finance check the account in Nectar.
   - For `review_plan`, pass `customer` to the plan. For
     `review_stale_evidence`, check the plan again and treat the cause as
     unknown until Finance verifies current evidence. Do not infer a card
     problem from an old observation.
   - For `check_delivery`, look up `invoice` with `recordedStage`, the
     latest local entry, even if it predates today's `stage`. An entry
     can be awaiting approval or superseded. To check the current stage
     separately, use `stage` instead. Only the delivery read gives the
     outcome. Check **Collections cadences** at `/app/cadences` with Finance.

   ```json
   {
     "jsonrpc": "2.0",
     "id": 3,
     "method": "tools/call",
     "params": {
       "name": "nectar.reminder.plan",
       "arguments": {
         "customer": "00000000-0000-4000-8000-000000000001"
       }
     }
   }
   ```

   ```json
   {
     "jsonrpc": "2.0",
     "id": 4,
     "method": "tools/call",
     "params": {
       "name": "nectar.reminder.delivery",
       "arguments": {
         "invoice": "00000000-0000-4000-8000-000000000002",
         "stage": 1
       }
     }
   }
   ```

4. For `more_pages`, copy the entire `nextCursor` into `cursor` with the
   same grant and limit. Continue until `nextCursor` is null. Discard the
   pages and restart at call 2 on `cursor_stale`. A new local day or an
   audited billing change, including settlement, invalidates the cursor.

   ```json
   {
     "jsonrpc": "2.0",
     "id": 5,
     "method": "tools/call",
     "params": {
       "name": "nectar.reminder.due",
       "arguments": {
         "limit": 2,
         "cursor": "REPLACE_WITH_NEXT_CURSOR"
       }
     }
   }
   ```

5. If call 2 returns `input_required`, wait for the designated person in
   `/agents`. After approval, copy that result's `requestState` into the
   request below with identical arguments and a current bearer for the same
   sponsor, agent and client. Approval covers the measured page. Nectar
   checks the source and authority again before returning it. A settlement,
   a new invoice, a change of business day or aging payment evidence can
   invalidate a pending or executed approval, even when the row count stays
   the same. On
   `approval_evidence_changed` or `cursor_stale`, discard the pages and
   start at call 2 without `cursor` or `requestState`. A replacement
   invoice needs a fresh decision.

   ```json
   {
     "jsonrpc": "2.0",
     "id": 6,
     "method": "tools/call",
     "params": {
       "name": "nectar.reminder.due",
       "arguments": {
         "limit": 2
       },
       "requestState": "REPLACE_WITH_APPROVED_REQUEST_STATE"
     }
   }
   ```

Only a complete traversal ending with `coverage: complete` covers the
eligible queue. It includes active, unerased customers' native issued
invoices with a positive current balance. It excludes imported history,
drafts, settled balances and future or current due dates. Every row names its
`currency`. The page `currency` is null when its rows hold several or there are
no rows; never add currencies together. Never infer zero from partial or unavailable evidence. Discovery grants no contact, retry,
scheduling, payment, refund or change authority.

#### Reconcile five records in a local lab

The three budget tests each start with a disposable installation. They
issue five synthetic invoices through the native API, pair a signed agent
and apply a `sensitive` rule for seed `nectar` with `max_per_day` of 5 and
an autonomous decision. A catch-all rule blocks any excess. Use only the
discovery grant during each traversal. Send call 2, then repeat call 5 with
the latest cursor and the same limit until the cursor is null. Send call 2
again with `{"limit":1}` to check the exhausted allowance.

| Limit | Invoices and sensitive measures per page | Usage before each page | Next nonempty read |
| --- | --- | --- | --- |
| 2 | 2, 2, 1 | 0, 2, 4 | `policy_blocked` |
| 1 | 1, 1, 1, 1, 1 | 0, 1, 2, 3, 4 | `policy_blocked` |
| 5 | 5 | 0 | `policy_blocked` |

Compare `result._meta["com.runeditrun/decision"].classes[0].facts.measure`
with the invoice count and match the decision ID in the owner's
`GET /agents/api/audit`. The tests also reconcile the stored usage and
policy evidence in D1. Refused, stale and pending calls consume nothing.
An approved execution reserves once. Resuming the same approved page
checks current policy and visibility without a second reservation. An
exhausted allowance can still block the resume. A fresh call without
`requestState` counts the returned invoices again.

With the pinned Node and pnpm, run these commands from the checkout.
On Cloud builders with the process reaper installed, prefix each command
with `"$HOME/reap"`.

```sh
corepack pnpm@10.12.4 install --frozen-lockfile
corepack pnpm@10.12.4 run build:app
corepack pnpm@10.12.4 run typecheck
node tests/nectar/clause-runner.mjs reminder-due-budget reminderPairsFlow
node tests/nectar/clause-runner.mjs reminder-due-budget reminderSinglesFlow
node tests/nectar/clause-runner.mjs reminder-due-budget reminderFiveFlow
node tests/nectar/clause-runner.mjs reminder-due reminderDueFlow
node tests/nectar/clause-runner.mjs collection-diagnosis collectionDiagnosisFlow
node tests/nectar/clause-runner.mjs delegated-reads delegatedReadsFlow
node tests/nectar/clause-runner.mjs reminder-delivery reminderDeliveryFlow
node tests/nectar/clause-runner.mjs book-reads bookPlanningFlow
```

For a retained-store rehearsal, save the 0.1.21 build's `dist/server`
outside the checkout as `$HOME/nectar-021-server` before building the change.
Run the following after the new build.

```sh
export NECTAR_DUE_PREVIOUS="$HOME/nectar-021-server"
node tests/nectar/clause-runner.mjs reminder-due-budget reminderUpgradeFlow
```

On 0.1.21, the third call with limit two asks for two records and is
blocked. The new Worker accepts the same cursor for one record on the
same store. Earlier approvals lack page evidence and require a new decision.
The separate `NECTAR_DUE_BASE` option on `reminderDueFlow` is for a Worker
that predates discovery entirely.

To undo, pause traffic and jobs. Have the owner revoke affected consents, close outstanding
approvals, withdraw affected staff links and verify denials. Switch back
to the previous Worker on the same store. Confirm that the old grant
still fails, the balances and daily reservations remain and the previous
page-size charge applies again. No migration, settlement reversal or
message replay is required.

### Check a reminder

Use a signed Business bearer with `read.reminder_delivery` at `POST /mcp`.
The plan grant alone cannot read delivery. Supply the issued invoice ID
and the stage in calendar days relative to its due date (`-3`, `1`, `7` or `15`).

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nectar.reminder.delivery","arguments":{"invoice":"00000000-0000-4000-8000-000000000001","stage":1}}}
```

Read `structuredContent` as local evidence only.

- `available: false` gives no answer. With `available: true`, `no_record` means
  there is no entry for this stage. `not_attempted` means an entry exists
  and Nectar has never claimed it for sending.
- `uncertain` includes in-flight and interrupted attempts. `accepted` records
  provider acceptance only. Neither establishes delivery. `rejected`,
  `rate_limited`, `failed` and `suppressed` describe submission outcomes.
- `delivered` and `bounced` reflect recorded events. Late evidence can yield
  `delivered_and_bounced` in either order. Escalate conflicting evidence.
- `followUp` describes only the linked bounce task. It is `open` or `done`,
  `unknown` if the link cannot be verified, or `none` without a recorded bounce.

Delivery does not establish that anyone read the reminder or paid the invoice.
Never retry, contact the customer or create a task based on this read.
[`nectar.reminder.send`](#mail-a-bill-or-a-reminder) sends one under its own grant,
and refuses when it must not go.

### Check an invoice email

Use a signed Business bearer with `read.invoice_delivery` at `POST /mcp`. This is
its own grant: no earlier grant includes it, and it cannot send or resend.
[`nectar.invoice.send`](#mail-a-bill-or-a-reminder) does, under another grant.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nectar.invoice.delivery","arguments":{"invoice":"00000000-0000-4000-8000-000000000001"}}}
```

- `accepted` means the mail service took the message. It does not show that it
  arrived, was read or was paid. Check the balance for payment.
- `refused` carries the service's `reason`. `business_mail_recipient_opted_out`
  means no news and no offers to that person, by any route. A bill they owe, or
  its reminder, may still be sent on purpose. `business_mail_recipient_did_not_ask`
  means nothing more goes to them, bills included: the bill stays open, and the
  company says who else should receive it. A new code is shown as it is.
- `unknown` includes a send in progress and a lost answer. It may have gone, and
  Nectar will not send it again by itself. Do not repeat it. Look at the
  invoice's deliveries and at the mail service, and tell the owner. When it never
  came, a person can send it again on the invoice.
- `waiting` has not been sent. A Business Stop holds mail that goes through the
  Business relay. At the relay's sending limit Nectar keeps the mail and sends it
  once by itself when the limit passes. `not_sent` means nothing went out. With
  `business_mail_recipient_forbidden`, the owner has not turned on mail to
  customers; it can be sent once they do.
  `not_emailed` means there is no invoice email on record.
- `sends` gives each outcome by role, without addresses. A person sees the
  addresses on the invoice and can approve a resend there. An agent with `prepare`
  can propose a copy of a paid invoice.

An agent with a Nectar key reads the same answer as `delivery` in
`GET /api/nectar/invoices/ID`, and in `invoiceState` of its own one-off invoice proposal.

### Measure payments after reminder attempts

Use the owner's approved signed client at `POST /mcp`. The same consent must
carry `read.reminder_recovery read.reminder_delivery read.collection_detail`.
The existing delivery and financial grants alone do not authorize the join.
The Collections role lacks reports access. Keep it unchanged. The owner
can sponsor the read or use an already authorized delegate where staff
sponsorship is supported. Respect a hold, Pause, Stop or denial.

Send these calls separately. Read `result.structuredContent` after any
required decision. The second call measures the full lab group. The next
two check the first stage and a cutoff with incomplete refund evidence.
The last compares the installation's separate cash report.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/list",
  "params": {}
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "nectar.reminder.recovery",
    "arguments": {
      "from": "2026-09-28T07:00:00Z",
      "to": "2026-10-03T00:00:00Z",
      "asOf": "2026-10-23T00:00:00Z"
    }
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "nectar.reminder.recovery",
    "arguments": {
      "from": "2026-09-28T07:00:00Z",
      "to": "2026-10-02T07:00:00Z",
      "asOf": "2026-10-02T07:00:00Z"
    }
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "method": "tools/call",
  "params": {
    "name": "nectar.reminder.recovery",
    "arguments": {
      "from": "2026-09-28T07:00:00Z",
      "to": "2026-10-03T00:00:00Z",
      "asOf": "2026-10-22T10:00:05Z"
    }
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 5,
  "method": "tools/call",
  "params": {
    "name": "nectar.collections.detail",
    "arguments": {
      "from": "2026-09-28T07:00:00Z",
      "to": "2026-10-23T00:00:00Z",
      "asOf": "2026-10-23T00:00:00Z"
    }
  }
}
```

**How to read the figures**

- Use UTC instants with `from < to ≤ asOf ≤ now`. The group contains issued
  invoices in the company's own currency (`currency`) on currently active, unerased accounts with a native cadence
  send claim in `[from,to)`. Paid invoices stay in the group even after they
  leave `reminder.due`. An enrollment, manual download or due date gives no
  send time. Promises and disputes can prevent an attempt.
- `stages` counts every stage by its recorded outcome through `asOf`.
  `not_attempted` counts reservations made in the window still unclaimed
  at the cutoff, including skipped stages. `unknown_date` flags an attempt
  with no claim time on a reservation in the window. Neither contributes money.
  `byFirstOutcome` partitions `totals` by each invoice's earliest in-window
  claim, breaking ties by stage. This includes unsuccessful attempts.
  `multipleStages` counts invoices with several attempts in this window.
  Do not add overlapping windows or combine separate stage reports.
- `invoicesWithNewPayments` counts distinct invoices with a payment both
  recorded and applied **after** that claim through the inclusive cutoff.
  `invoicesWithPriorPayments` counts invoices linked by the cutoff to a
  payment recorded before or at the claim. An invoice can appear in both.
  A receipt day alone cannot order cash arrival relative to a reminder.
- `laterAppliedCents` sums actual allocations, including
  `appliedFromPriorPaymentsCents`. Earlier and tied applications appear
  separately in `appliedBeforeOrAtCents`. `appliedBelowRequest` counts
  invoices with positive later applications below the first claim's
  collectible amount. Credits and unapplied funds add nothing.
- `refundedCents` counts verified, invoice- and payment-linked cash refunds
  once per processor account and refund, using the first verified date from
  collections detail. `reversedCents` counts separate allocation reversals
  by occurrence time. Both cover events after the claim through the cutoff
  and identify their older-payment portions. Keep gross activity separate
  from current debt. An unlinked return cannot be assigned by customer.
- These are current local records filtered by event time. A late callback
  or erasure can change the answer. Only `complete` coverage supports a
  zero. With `partial`, use the known amounts for investigation only.
  `refund_date_unknown` includes missing debit dates or two possible legacy
  instants straddling a boundary. Both instants inside count once.
  `refund_evidence_incomplete` flags unresolved, inconsistent, insufficiently
  linked or late evidence. `no_source` and `read_failure` give no totals.

Acceptance alone cannot establish delivery. A delivery and bounce can
coexist. No outcome establishes that someone saw a reminder, that it caused
a payment or that funds settled. This read gives no authority to contact,
retry, approve or move money.

**Reproduce the synthetic lab**

With the pinned installation, run these commands from the checkout.
The journey makes the calls above against a disposable Worker and checks
the figures before erasure. Only the network edges are simulated.

```sh
corepack pnpm@10.12.4 run build:app
node tests/nectar/clause-runner.mjs reminder-recovery reminderRecoveryFlow
```

For call 2, six invoices had seven attempts. The first stage was −3.
Only A had another attempt, accepted at +1. Four +1 reservations still
awaited approval. Two other invoices had no attempt because of a promise
and a full dispute. The hand calculation below uses USD cents.

| Invoice | First outcome | Applied before or at | Later from older payments | Later from new payments | Refunds | Reversals |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| A | Delivered and bounced | 1,000 | 1,500 | 2,001 + 999 | 0 | 0 |
| B | Bounced | 200 | 500 | 0 | 0 | 0 |
| C | Delivered | 0 | 0 | 15,000 | 2,500 | 0 |
| D | Accepted | 1,000 | 0 | 4,000 | 400 | 4,000 |
| E | Uncertain | 0 | 0 | 0 | 0 | 0 |
| F | Rejected | 0 | 0 | 321 | 0 | 0 |
| Total | | 2,200 | 2,000 | 22,321 | 2,900 | 4,000 |

Four invoices recorded new payments. Five had later applications, seven
allocations totaling 24,321. A, B, D and F applied less than requested.
D's 400 refund belongs to its older payment. F's 321 landed at the cutoff,
and 100 one millisecond later is excluded. Call 3 has six attempts, one
invoice with new payments and 5,000 applied later. Call 4 is partial with
2,500 verified refunds because D's debit arrived at 10:00:06 UTC.
Call 5 counts whole payments at first application with an exclusive end.
Its gross is 200 + 8,000 + 15,000 + 4,000 = 27,200. A's 8,000 receipt
also had 2,000 applied outside the group and 3,000 left unallocated.

For a retained-store rehearsal, set `NECTAR_RECOVERY_BASE` to the absolute
path of the saved 0.1.20 `dist/server` when testing the introduction of
recovery. Version 0.1.21 already has this tool. To undo, pause activity, revoke the affected consent,
close pending requests, withdraw affected staff links and verify denials.
Return to the previous Worker with the same store. Keep the owner’s decisions,
erasure and revocation records. No migration, payment adjustment, reminder
replay or reporting transfer is needed.

### Reconcile collections

For example, compare this request with `nectar.billing.summary` using the
same dates and `metric` set to `confirmed_collections` under its separate
`read.reports` grant.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nectar.collections.detail","arguments":{"from":"2026-11-22T00:00:00Z","to":"2026-11-24T00:00:00Z","asOf":"2026-11-24T00:00:00Z"}}}
```

Use complete coverage for a tie-out. Sum `netCents` within each currency.
The window includes `from` and excludes `to`. First applications are positive.
Refunds are negative under their first verified date source, `native` or
`processor`. A later match keeps that source. A `legacy` amount counts once
when both possible instants fall inside. A split window with
`refund_date_unknown` needs a wider comparison. Investigate
`refund_evidence_incomplete` before quoting any figure.

These reads leave drafts, approvals, schedules and reporting queues alone.
Keep existing no-send choices. Only native billing policies authorize
scheduled work. A plan never permits customer contact. Keep checkout
credentials on the trusted receiver. Preserve customer authorization
and the required human checks for refunds, posting and access. The owner
handles provider sign-ins and approvals, account creation, payments, paid
plans and legal commitments.

## Agent credentials

Under **Agent credentials**, the owner issues a credential with a name and
scopes:

- **prepare**: read records and propose work for approval.
- **usage**: submit usage events.
- **orbit** accepts Orbit drafts. **orbit_status** also lets that preparer
  check one saved draft ID for pending or approved status. The owner chooses
  either scope alone. For status, choose 30 days (default) or until revoked.
  To keep earlier IDs, use [Renew for same preparer](https://github.com/just-every/run-nectar/blob/main/API.md#renew-for-the-same-orbit-preparer)
  on the exact credential before or after expiry. A new issue starts a separate
  identity. Revocation and archive restore end the renewal path.

The key is shown once; Nectar keeps only its fingerprint. Send it as
`Authorization: Bearer …` to `/api/nectar/`. **Revoke** ends it immediately.

A credential never approves, finalizes, issues a credit, changes a record
directly or manages access. It cannot preview or apply a move from another
service either: that needs an owner or finance member who is signed in.

## From a new installation to the first paying customer

An agent does the preparing and reading. The owner keeps the decisions that
commit the company.

1. **Find the next step.** Call `nectar.setup.status` at `/mcp`. Its `next`
   list names each remaining step in order, who takes it, where, and how. A
   refused API request carries a `next` sentence for the same purpose.
2. **The owner sets the ground.** At **Business and tax** the owner enters the
   billing identity and the tax treatment and presses **Prepare tax policy**.
   Under **Policy changes** an only approver ticks that they have reviewed it
   and presses **Confirm single-approver change**. Otherwise another owner or
   finance member presses **Approve policy change**, and the owner then
   presses **I have reviewed this tax policy**. An agent never declares it.
   Under **How customers pay you** the owner also types the payment details to
   print on bills, unless customers pay another way.
   **To bill something already signed, stop here** and
   [bill the signed offer](#bill-a-signed-offer): it needs no credential and no
   Stripe. For a payment link, the owner also issues the agent a `prepare`
   credential under **Access**.
3. **The owner connects Stripe.** The owner saves a secret key from the
   company's own Stripe account as the installation secret
   `STRIPE_BILLING_SECRET`, through the private setup answers or
   `rer deploy --set-secret STRIPE_BILLING_SECRET --env-file FILE`. A
   test-mode key (`sk_test_`) rehearses with test cards and takes no real
   money. With a live key (`sk_live_`), payment links stay closed until the
   owner turns them on under **Payment links**, **Live payments**, on a page
   that names the Stripe account receiving the money. An agent cannot do this;
   it reads `livePaymentLinks` in `nectar.setup.status`. Offers keep the mode
   they were prepared in, so prepare them again after a rehearsal. Before
   sharing the first live link, buy once through a test link with the test-mode
   key. Then the owner buys one small item through a live link, checks it and
   refunds it. Never give the key to an agent.
4. **The agent prepares the offer** with `proposal.create`
   ([request and fields](https://github.com/just-every/run-nectar/blob/main/API.md#prepare-an-offer-and-its-payment-link)).
   It can hold a new product and its first price, or a one-time amount.
   Nothing is created yet. A second plan for the same new product, such as a
   yearly one, is a `new_price` offer: prepare it after the first is approved.
5. **The owner approves** on the proposal page after confirming a second
   factor at **Sign-in security**. Where another owner or finance member
   exists, a subscription link also waits for that person under **Payment
   links**, and the owner then activates it. Do not prepare the offer again
   while `next` shows `second_approval` or `activate_link`.
6. **The agent reads the link** from `proposals/ID` (`paymentLink.url`) and
   the company sends it to the buyer. The same read lists each signup with its
   customer, subscription, invoice and payment. The new customer's
   `external_id` starts with `PL-`. If your other tools already have an ID for
   this customer, ask the owner to enter it once on the customer's page under
   **Your own customer ID**. Until then, name the customer by the `PL-` ID.
7. **Money.** A one-time link takes the payment on Stripe's page and issues
   the invoice and receipt. A subscription link saves a card and takes nothing:
   prepare, approve and finalize the bill run, then the owner
   [charges the saved cards](/docs/receivables#charge-saved-cards) that are
   due. On a live link that card is real and collecting charges it. If the
   offer had `automatic_charges: true`, nobody collects: Nectar charges each
   invoice within minutes after it is issued. If money was kept apart from the
   invoice, the charge [waits until the owner releases it](/docs/receivables#automatic-charges-that-wait-for-you).
   No agent can release it. Issuing needs no person either
   once the owner turns it on: under **Automatic clean invoices** at
   **Billing**, tick **Enable automatic issue of clean invoices**, press
   **Prepare policy change** and then **Approve exact policy**. `subscriptionBills`
   in `nectar.setup.status` says whether it is on. With `billing_timing: "advance"` the first period can be billed
   on the day the customer joins.
8. **A declined card** leaves the invoice unpaid. Nectar does not charge it
   again by itself unless the owner has set a retry policy or the buyer
   authorized automatic charges; those are tried again within the limits the
   buyer agreed to. A person cannot simply charge the saved card a second time
   for the same bill: the owner reviews the retained outcome on the invoice. To
   let the customer pay with any card, prepare that bill's own pay page.
   Not every customer can replace a card at `/portal`. It takes three things:
   the owner turned it on once, under **Customer portal** at **Business and
   tax** (`customerPortal` in `nectar.setup.status` says so); the customer
   signs in with a billing email that belongs to one customer only; and a
   Stripe customer is linked to them, because they joined through a signup link
   or the owner linked one. Somebody who only paid by a bill's pay page, or who
   came from Chargebee, Paddle or Xero without that link, has no card page: the page
   tells them to contact you, so send the bill's own pay page.
   The customer opens **Payment methods** and replaces the card.
   Authorized automatic charges can continue within their limits. For a
   refused manual charge, the customer selects the exact bill. Check the
   payment result separately from the card change. A repeat cannot start
   another payment. If the check is unfinished, wait and have the owner
   reconcile any submitted attempt. If nothing went out, resolve any held
   money first. A fresh payment choice may still be needed.
   An agent tells such a customer where that is, or prepares a
   [card link](https://github.com/just-every/run-nectar/blob/main/API.md#a-customers-page-for-a-new-card) for one customer that
   the owner approves. `nectar.cards.attention` lists whose card was declined or
   expires soon, and `customers/ID/saved-card` says when a card can no longer be
   charged.
9. **A refund** starts as an agent's proposal with `invoice_refund: true`. A
   person approves it, and up to the owner's second-approver limit that one
   approval sends it. Above the limit one person prepares it and a different
   person approves.
10. **Read it back** with `nectar.customer.billing` for the customer,
    `entitlements/CUSTOMER` for the access they hold, `nectar.refund.status`
    for a refund and `nectar.billing.summary` for the company's totals.
    `nectar.money.taken_back` lists bills whose payment a lost dispute or a
    refund in Stripe took back. Bring those to the owner, who decides.

## Proposals

With `prepare`, an agent proposes:

- **A new offer** and the payment link a buyer opens.
- **A one-off invoice** for something sold in another tool, with its customer,
  lines and due date. [One lasting reference](https://github.com/just-every/run-nectar/blob/main/API.md#propose-a-one-off-invoice)
  per sale prevents a second charge.
- **Bills for what a buyer signed in another tool**, with the signed total and
  tax. Several can go together, but approval issues each the same day, so send
  only what is due now. An agent at the door
  [prepares one without a credential](#bill-a-signed-offer). [Nectar says so](https://github.com/just-every/run-nectar/blob/main/API.md#bill-what-was-signed-in-another-tool)
  if its own total would differ, and gives back what was paid, credited or
  refunded on each.
- **All the bills of a signed offer with several dates**, such as a deposit now
  and amounts on 1 January, 1 February and 1 March, [in one
  plan](https://github.com/just-every/run-nectar/blob/main/API.md#plan-the-later-bills-of-a-sale).
  You approve it once. Nectar issues each bill on its day and holds one whose
  total would differ from what you approved.
- **Contract terms** from a signed agreement, quoting each clause and flagging
  anything ambiguous.
- **A plan or seat change** one customer asked for, showing the affected
  period and the next before and after.
- **A cancellation**, showing the end date and what stops. If it would credit
  service already invoiced, a person starts it from the subscription. After a full
  refund it can end the plan today, showing what was already returned.
- **A refund** on a paid invoice, or **a credit** on an unpaid one.
- **A copy of a paid invoice**, showing the address and the exact message.
- **A price change** for selected subscriptions from an exact date.
- **A usage correction** to a draft bill run, with its sources.
- **A collections reminder.**

With the same credential the agent reads [what changed, every subscription and
each payment's invoice, tax and refunds](https://github.com/just-every/run-nectar/blob/main/API.md#keep-another-tool-in-step).

Nectar computes each proposal's effect on invoices itself. Open **More →
Proposals** to read it, then **Approve** or **Reject**. A proposal whose
records changed after it was prepared cannot be approved; ask for a new one.
Approving an unbilled usage correction prepares the draft run again. Its
invoices still need their own approval. For issued usage, [reconcile the
original bills and existing credits](/docs/bill-runs#correct-historical-usage)
before preparing a historical correction. Check each subscription for
[unissued debits](/docs/bill-runs#review-an-unissued-debit-for-a-voided-reading)
even when the preview is zero. Only a human approver can retire a verified
duplicate. If a voided reading was charged
again, have the agent show all bills and credits for that customer, earlier
allocations and any other relief. Ask finance what each amount covered,
including the tax on each part of a mixed note. Matching amounts cannot
answer that question. Leave uncertain relief on hold. A person confirms
the prepared review before any credit can be approved.
