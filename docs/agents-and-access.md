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
**End access** ends their access and every session they hold.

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
form, API call and download sends them back there.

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
an answered company policy. The book reads use `sensitive`. The billing
summary keeps its existing `standard` policy and separate grant.

### Link an existing staff member

The installation owner can sponsor all listed billing reads. Setup and customer
billing still require the owner. Hosted Business currently signs the owner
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
consents, withdraw all links and verify the denials. Bearer
expiry alone leaves a held request eligible for approval.

### Check the permitted reads

Nectar checks the active operator and membership, including saved custom
permissions, on discovery, execution and approved retries. Full `read`
covers every family. Otherwise the sponsor needs every listed family.
For example, Collections can sponsor the overdue queue, reminder plans, delivery checks and refund status.
A custom role with only `read.reports` can sponsor monthly revenue and monthly retention
under separate grants. The summary also requires invoice and payment access. Use exact IDs from trusted installation records.
Verify the requester's association with the account independently before
disclosing customer information.

| Tool | Grant | Native read families | Arguments | What to check |
| --- | --- | --- | --- | --- |
| `nectar.invoice.preview` | `read.invoice_preview` | Subscriptions, invoices | `subscription` UUID and `period` YYYY-MM | Compare each live calculation's pretax, tax, total and exceptions. The billing date is the scheduled billing day. Only `issued` identifies an issued calculation. |
| `nectar.reminder.due` | `read.reminder_due` | Full `read` or customers, invoices and payments with `receivables` | Optional integer `limit` and returned `cursor` | Find overdue USD invoices and check holds before opening a plan or delivery record. |
| `nectar.reminder.plan` | `read.reminder_plan` | Customers, invoices, payments | `customer` UUID | USD overdue amounts, due dates and recorded causes. Promises pause reminders and an unresolved account dispute blocks the plan. Treat an unknown cause as unknown. |
| `nectar.reminder.delivery` | `read.reminder_delivery` | Full `read` or customers and invoices with `receivables` | Issued `invoice` UUID and integer `stage` | Check one cadence reminder and its bounce follow-up. |
| `nectar.reminder.recovery` | `read.reminder_recovery`, `read.reminder_delivery` and `read.collection_detail` together | Full `read` or customers, invoices, payments and reports with `receivables` | UTC `from`, `to`, `asOf` | Count invoices with newly recorded payments and check applications, cash refunds and reversals after reminder attempts. |
| `nectar.refund.status` | `read.refund_status` | Invoices, payments | `invoice` UUID | Local USD requests, destinations and states. A balance credit has no cash effect. Escalate claimed or uncertain requests for reconciliation. Never initiate a replacement refund. |
| [`nectar.invoice.allocations`](#reconcile-payment-allocations) | `read.invoice_allocations` | Customers, invoices, payments, reports | `invoice` UUID and UTC `asOf` | Dated applications, reversals, verified refunds and open debt on one issued invoice. |
| `nectar.collections.detail` | `read.collection_detail` | Reports, payments, invoices | UTC `from`, `to`, `asOf` | First payment applications and verified refund evidence by currency. |
| `nectar.revenue.month` | `read.revenue_month` | Reports | `period` YYYY-MM | Business-local USD pretax opening position plus net billings less recognized revenue equals closing position. Negative is accrued and positive is deferred. |
| [`nectar.retention.month`](/docs/saas-metrics#read-monthly-retention-through-business) | `read.retention_month` | Reports | `period` YYYY-MM | Check normalized MRR movements, paying customers, churn, retention and ARPA for one elapsed business-local month. |
| [`nectar.trials.outcomes`](/docs/saas-metrics#compare-trial-outcomes-with-payments) | `read.trial_outcomes` | Customers, subscriptions, invoices, payments, reports | Local dates `from` and exclusive `to` | Compare recorded outcomes with applied payments, retries, refunds and reversals for trials due in the window. |
| `nectar.billing.summary` | `read.reports` | Reports, payments, invoices | `metric`, UTC `from`, `to`, `asOf` | Check coverage and denied sources before quoting a number. |

An autonomous read runs immediately. Review returns the figures with a
linked review in `/agents`. For staff sponsorship, select `role:owner` for
human review or prior approval. Only the owner can open those screens.
For `input_required`, route the request to the designated approver. After
approval, resume with the same arguments and `requestState`. Nectar reads
current records again. Stop on restriction,
withdrawn consent, Pause or Stop. Never grant a scope or approve a request
on the agent's behalf. An unavailable result cannot establish a zero.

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
   request below with identical arguments and the same consent. Approval
   covers the measured page. Nectar checks the source and authority again
   before returning it. A settlement, a new invoice, a change of business
   day or aging payment evidence can invalidate a pending or executed
   approval, even when the row count stays the same. On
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
eligible queue. It includes active, unerased customers' native issued USD
invoices with a positive current balance. It excludes imported history,
drafts, settled balances and future or current due dates. With
`unsupported_currency`, coverage stays partial even on the last page.
Use the native currency report for other currencies. Never infer zero from
partial or unavailable evidence. Discovery grants no contact, retry,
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
  USD invoices on currently active, unerased accounts with a native cadence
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

### Reconcile payment allocations

From **Collections** or **AR**, open **Payment allocations and reopened
balances**. The page starts with the last 30 days of activity and the
balance now. Set the UTC window and cutoff to repeat an earlier comparison.
On an issued invoice, **Credits and payments → Dated applications, reversals
and refunds** shows how the recorded payment changed the amount owed.

The signed summary uses `read.reports` and returns counts and cents by
original currency. No invoice, payment, customer or event identifiers
are included. A separate `read.invoice_allocations` grant permits a
sensitive read of one invoice. The sponsor needs native customer, invoice,
payment and report access. Neither the summary nor `read.collection_detail`
opens this read. Use the UUID from an authorized native invoice or a
separately authorized overdue queue. Keep it private.

Send each request separately to signed `POST /mcp`. For the fourth call
replace the example UUID with that invoice's ID. Check `result.structuredContent`.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nectar.billing.summary","arguments":{"metric":"confirmed_collections","from":"2026-10-22T10:00:00Z","to":"2026-10-22T10:00:02Z","asOf":"2026-10-22T10:01:00Z"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"nectar.billing.summary","arguments":{"metric":"paid_starts","from":"2026-10-22T10:00:00Z","to":"2026-10-22T10:00:02Z","asOf":"2026-10-22T10:01:00Z"}}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"nectar.billing.summary","arguments":{"metric":"allocation_balances","from":"2026-10-22T10:00:00Z","to":"2026-10-22T10:00:02Z","asOf":"2026-10-22T10:01:00Z"}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"nectar.invoice.allocations","arguments":{"invoice":"00000000-0000-4000-8000-000000000001","asOf":"2026-10-22T10:01:00Z"}}}
```

For the same two reports use a signed-in staff session with the listed
families. Substitute the invoice UUID for `INVOICE`.

```text
GET /api/nectar/reports/allocations?from=2026-10-22T10:00:00Z&to=2026-10-22T10:00:02Z&asOf=2026-10-22T10:01:00Z
GET /api/nectar/reports/allocations/INVOICE?asOf=2026-10-22T10:01:00Z
GET /api/nectar/invoices/INVOICE
```

**Read the three parts separately.** Keep each currency separate.

* `activity` covers UTC `[from,to)`. A recorded receipt can remain entirely
  unapplied. At its first application the whole receipt enters
  `firstAppliedPaymentCents` once, even if split across invoices.
  `appliedCents` counts only the amounts actually applied in the window.
  `appliedFromOlderPaymentsCents` comes from receipts recorded before
  `from`. Reversals have their own effective window. The subset
  `reversedFromEarlierApplicationsCents` reverses applications before `from`.
* `windowApplications` follows only applications made in that window.
  Subtract their linked reversals through inclusive `asOf` from
  `activity.appliedCents` to obtain the amount still allocated from them.
  Moving `to` changes the population. Moving only `asOf` can change its balance.
* `atCutoff` covers all active, unerased local accounts through that instant.
  Recorded cash equals gross applications plus unapplied cash plus recorded
  returns of unapplied cash. Subtract linked reversals from gross applications
  to get `allocatedCents`. Reversals never replenish unapplied cash.
  `reopenedCents` is the additional debt still open because of reversals,
  capped per invoice by both the reversed amount and remaining balance
  after credits, applications and net write-offs. A replacement payment
  can reduce it to zero. Verified invoice-linked cash refunds are shown
  separately and never subtracted a second time. They do not themselves
  reinstate debt. Counts of positive allocations do not measure retained payers.

**Check the clocks.** The first two calls retain historical face value less
verified cash refunds and first qualifying account applications. They stay
unchanged after a reversal. The allocation reads use effective facts visible
at `observedAt`. A late notice can restate an earlier cutoff. They cannot
reconstruct what staff knew then. The invoice issue day and receipt day are
local dates. The issue timestamp, payment recording, application, reversal
and refund timestamps are separate. `firstNoticeAt` dates the first matching
direct processor event received, when available. A notice alone cannot
verify a debit. The effective refund time uses the elected native completion
or processor debit. An exact refund needs both invoice and payment links.
Never add payment face values or remaining cash repeated on application rows.
The last native call always shows live debt. Compare it with a fresh cutoff.

Use only complete coverage for a tie-out. Missing or conflicting links,
uncertain cash returns and ambiguous legacy dates can leave refund totals
null or the whole balance unavailable. A detail list over 100 entries
withholds the evidence. An unknown or erased invoice returns the same
unavailable result. Approval binds the new reads to the evidence and
consent. On `approval_evidence_changed`, discard the old request state and
seek a fresh decision. An approved replay rechecks access and policy
without a second usage reservation.

#### Reproduce the reversal in a disposable lab

Save the built `dist/server` from
`fb072cc4fb2bb6e2fd722d931946c50217a52b99` as
`$HOME/nectar-allocations-base` before building the update. Use the pinned
toolchain in each checkout. The last three commands use synthetic records
and local network fixtures.

```sh
corepack pnpm@10.12.4 install --frozen-lockfile
corepack pnpm@10.12.4 run build:app
NECTAR_ALLOCATIONS_BASE="$HOME/nectar-allocations-base" node tests/nectar/clause-runner.mjs allocation-balances allocationBalancesFlow
node tests/nectar/clause-runner.mjs reminder-recovery reminderRecoveryFlow
node tests/nectar/clause-runner.mjs trial-adjustments trialAdjustmentsFlow
```

On 22 October 2026 the lab applies USD 64 at 10:00 UTC. The reversal takes
effect at 10:00:05 and arrives at 10:01. Both builds report 6,400 historical
net cents and one start. The base has no allocation metric. With the update,
repeat calls 3 and 4 with these cutoffs.

| UTC cutoff | Allocated cents | Reversed cents | Still reopened cents | Refunded cents | Unapplied cents |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10:00:02 | 6,400 | 0 | 0 | 0 | 0 |
| 10:00:05 after intake | 0 | 6,400 | 6,400 | 0 | 0 |
| 10:01:00 | 0 | 6,400 | 6,400 | 0 | 0 |

At 11:00 a USD 25 application from an older USD 100 receipt leaves
USD 39 reopened. Later applications cover the remaining USD 39 and a
second USD 20 invoice. A USD 6 return leaves USD 10 unapplied. The CAD
receipt and its balance stay in CAD.

Under their own grants, check `nectar.reminder.due` with `{}`,
`nectar.reminder.recovery` with call 3's dates alone and
`nectar.trials.outcomes` with `{"from":"2026-08-01","to":"2026-08-02"}`.
At 10:01 the invoice is overdue again. There is no dated reminder claim.
One converted trial has both a historical application and a reversal.
For any attribution require dated exposure on the exact invoice and stage
or subscription, and a linked later payment and application. Check actual
delivery and bounce dates in the authorized cadence record. A reservation,
claim, acceptance, tied timestamp, older funds, sibling invoice or conversion
total cannot prove impact. For trial outcomes check the subscription's
effective trial end, qualifying post-trial recurring service and actual
payment link. No report proves causation, settlement or authority to act.

To undo, pause activity, close pending decisions, revoke the affected
consents and withdraw affected staff links. Verify denials and switch back
to the base Worker on the same store. The lab checks that revoked discovery,
erasure, usage and decisions survive rollback and a return to the update.
No migration, restore, financial correction, replay or send is needed.

### Reconcile collections

For example, compare this request with `nectar.billing.summary` using the
same dates and `metric` set to `confirmed_collections` under its separate
`read.reports` grant.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nectar.collections.detail","arguments":{"from":"2026-11-22T00:00:00Z","to":"2026-11-24T00:00:00Z","asOf":"2026-11-24T00:00:00Z"}}}
```

Use complete coverage for a tie-out. Sum `netCents` within each currency.
This historical net survives allocation reversals. Check
[allocation balances](#reconcile-payment-allocations) for the remaining amount.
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
directly or manages access.

## Proposals

With `prepare`, an agent proposes:

- **Contract terms** from a signed agreement, quoting each clause and flagging
  anything ambiguous.
- **A price change** for selected subscriptions from an exact date.
- **A usage correction** to a draft bill run, with its sources.
- **A collections reminder.**

Nectar computes each proposal's effect on invoices itself. Open **More →
Proposals** to read it, then **Approve** or **Reject**. A proposal whose
records changed after it was prepared cannot be approved; ask for a new one.
Approving a usage correction prepares the draft run again; its invoices still
need their own approval.
