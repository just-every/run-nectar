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
an answered company policy. The eleven book reads use `sensitive`. Billing
summary keeps its existing `standard` policy and separate grant.

### Link an existing staff member

The installation owner can sponsor all twelve reads. Setup and customer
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
consents, withdraw all links and verify the denials. A held request expires no later than its original bearer.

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
| `nectar.collections.detail` | `read.collection_detail` | Reports, payments, invoices | UTC `from`, `to`, `asOf` | First payment applications and verified refund evidence by currency. |
| `nectar.revenue.month` | `read.revenue_month` | Reports | `period` YYYY-MM | Business-local USD pretax opening position plus net billings less recognized revenue equals closing position. Negative is accrued and positive is deferred. |
| [`nectar.retention.month`](/docs/saas-metrics#read-monthly-retention-through-business) | `read.retention_month` | Reports | `period` YYYY-MM | Check normalized MRR movements, paying customers, churn, retention and ARPA for one elapsed business-local month. |
| [`nectar.trials.outcomes`](/docs/saas-metrics#compare-trial-outcomes-with-payments) | `read.trial_outcomes` | Customers, subscriptions, invoices, payments, reports | Local dates `from` and exclusive `to` | Compare recorded outcomes with applied payments, retries, refunds and reversals for trials due in the window. |
| `nectar.renewal.dispute` | `read.renewal_dispute` | Owner or Finance with full read and approval | Exact `subscription` and original `hold` UUIDs | Compare one historical review and paid interval with current renewal settings. |
| `nectar.billing.summary` | `read.reports` | Reports, payments, invoices | `metric`, UTC `from`, `to`, `asOf` | Check coverage and denied sources before quoting a number. |

An autonomous read runs immediately. Review returns the figures with a
linked review in `/agents`. The owner handles reviews and the approval queue.
Use an explicit `role:owner` rule for staff-sponsored approvals except for
the individual trial and renewal read decisions below. Route each request to its designated approver. After
approval, resume with the same arguments and `requestState`. Nectar reads
current records again. Stop on restriction,
withdrawn consent, Pause or Stop. Never grant a scope or approve a request
on the agent's behalf. An unavailable result cannot establish a zero.

### Hand off a disputed invoice privately

Use a current native Finance session for a combined invoice and renewal
review. For invoice facts alone, an existing Collections member has the
customer, invoice and payment reads plus receivables for cadences. Keep
the restricted renewal review with Finance. Neither task requires adding
a manager grant. If a manager already has a signed Business read, use
only the relevant projection below. Never put correspondence, staff notes
or approval evidence in tool arguments. Keep the handoff within the
authorized team. Do not send a reminder, initiate or repeat a payment,
change a term or lift a hold from these observations.

1. Match the installation, customer, issued invoice, line and original
   dispute UUIDs against the restricted case. In the native session use
   GET under `/api/nectar/`. Check `invoices/{invoice}` for customer, line,
   currency, total and balance. In `customers/{customer}` match
   `billingRecord.invoiceDisputes[]` on all three of `invoice_id`, `line_id`
   and `id`. This records the portal session's request. An internal note
   or staff-created dispute has different provenance. Open
   `/app/invoices/{invoice}#dispute-{dispute}` to review it privately.
2. In `cadences` find that invoice in `invoices[]` and the exact open
   dispute in its `disputes[]`. Compare `balanceCents`, `disputedCents`
   and `collectibleCents`. For the full USD 120 example they move from
   12000 / 0 / 12000 pending to 12000 / 12000 / 0 held. Check the top-level
   `disputes[]` for who recorded and resolved it and when. A portal request
   can close directly from pending. A resolved row alone cannot prove an
   earlier hold. Recheck other holds and the current balance separately.
3. With `read.reminder_due`, `nectar.reminder.due` can show
   `account_disputed` on **both** overdue bills even when the second has
   zero disputed cents. It covers an account contact restriction. It
   identifies neither the contested line nor permission to debit.
   Absence from the queue cannot prove settlement or release.
4. At shift change, the incoming Finance reviewer signs in independently
   and repeats the joins. Verify identity, authority, sequence and exact
   scope from the original restricted correspondence. A question about
   service leaves the dispute open. “I withdraw that objection” and a
   later “I authorize USD 120 on invoice A only” are separate statements.
   Neither proves a Finance decision. Neither resumes renewal. Nectar
   does not authenticate these later statements through the dispute read.
   A staff outcome can exist even without withdrawal and is visible in
   the portal. Keep private evidence out of it. On missing or conflicting
   evidence, changed IDs, a new dispute or changed access, stop and refer
   privately. Never reuse an old resolution.
5. After a separate Finance resolution the example returns to
   12000 / 0 / 12000. Check `billingRecord.processorPayments[]` by customer
   and invoice for native card attempts, status, capture and payment ID.
   Check `billingRecord.receipts[]` for actual allocations. Open
   `payments/{payment}/receipt`, match customer and currency, then match
   `allocations[].invoice` and cents, allocation ID and source provenance.
   Compare paid and outstanding amounts on the invoice. A decline has
   no payment here. An unallocated transfer does not pay the bill.
   A recorded allocation establishes local application only. Reconcile
   partial payments, credits, returns, refunds and uncertain outcomes
   before relying on a net figure.
6. Skip the owner-only `nectar.customer.billing` lookup for this task.
   Its four scopes still yield a customer-level `lastCharge`. Adding an
   undeclared invoice argument does not filter the result. A USD 120
   capture on B can remain the last charge after a decline on A and
   even after a USD 120 bank transfer is allocated to A.
7. Follow the separate renewal check below only for a renewal question.
   Keep the subscription, term, cycle, renewal hold, paid service invoice
   and receipt separate from A and B. Report the paid interval with an
   exclusive end, the current automatic setting and the original review
   independently. Even a recorded restoration is a staff decision.
   Recheck entitlement for the service date. These reads give no new
   deadline, guarantee of access or assurance that a queued job will stop.

### Verify one disputed renewal after handoff

Finance first signs in as the active installation owner or a Finance member.
Use `GET /api/nectar/subscriptions/{id}/renewal-review` and match the original
instruction in `reviews[]` to the restricted correspondence. Check the term,
cycle, renewal boundary, issued invoice, advance service dates and direct
receipt allocation. Match later replies to the actual question they answer.
Give the manager only the subscription UUID and that row's original `id`
as `hold` over a private channel. The latest hold, receipt number, list
position and a reply about an invoice balance cannot identify the dispute.

The manager needs a separate signed Business MCP grant for
`read.renewal_dispute`, current consent and a company policy for `sensitive`.
The active owner or a linked Finance reviewer must sponsor it with native
full read and approval rights. Accountant, custom reporting access, trial
and billing grants alone cannot supply it. The issuer must explicitly issue
this scope in a live `at+jwt` for this installation's `/mcp` audience.
Use the paired issuer, installation and Business, the sponsor's `sub` and
current email, a separate executor in `act`, client ID and consent ID.
Require signed settings, policy and prompt delivery of withdrawals.
For staff, require the signed roster and native link described above.
Hosted Business staff issuance remains unavailable. Never expand existing
consents from discovered scopes or substitute a local credential.

Have the signed client POST JSON to `/mcp` with its bearer,
`MCP-Protocol-Version: 2026-07-28`, `Mcp-Method: tools/call` and
`Mcp-Name: nectar.renewal.dispute`. Replace these synthetic UUIDs together
with the verified pair from Finance.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "nectar.renewal.dispute",
    "arguments": {
      "subscription": "00000000-0000-4000-8000-000000000001",
      "hold": "00000000-0000-4000-8000-000000000002"
    },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": { "elicitation": { "url": {} } }
    }
  }
}
```

After restoration and a second objection, `result.structuredContent`
could look like this.

```json
{
  "available": true,
  "cycle": 0,
  "review": "restored",
  "paidFrom": "2026-01-01",
  "paidUntil": "2027-01-01",
  "receiptNumber": "RCT-00000001",
  "currentAutomaticRenewal": "off",
  "currentHold": "another",
  "definition": "Historical paid interval at hold, end exclusive. Staff review and current settings do not establish buyer authority, collection, settlement or service now or later."
}
```

Read `review` (`held`, `restored` or `nonrenewal`) only for the requested
hold and its zero-based cycle. The receipt and business-local invoice
interval describe the paid record used when Finance placed it. The end
is the disputed renewal date. The current active term can differ.
`currentAutomaticRenewal` is `on`, `off` or `no_active_term`. `currentHold`
is `this`, `another` or `none`. Another hold's ID and decision stay private.
Verify any later refund, reversal, actual settlement, service entitlement
or invoice separately. A staff decision cannot authenticate the buyer,
authorize a payment or predict collection. This read cannot resolve a
dispute, resume billing, issue, send or collect.

Only ask about a known pair. Missing, mismatched and erased evidence all
give `{"available":false}`. Stop there and return to Finance. Never search
for alternatives. For a policy requiring approval, use the assigned owner
or sole `sponsor` in their native session. Resume with identical arguments
and the returned `requestState` under the original authority. Changes to
the review or even unrelated billing writes can invalidate the decision.
Request fresh review without that state if still authorized.

Keep both IDs and the result private. The signed scope can check **any
known pair** in this installation. It has no per-case allowlist. Agent
Door retains its own actor attribution, opaque audit targets, approval
arguments and completed approval results, including receipt number and
dates. Customer erasure closes fresh and resumed reads but does not purge
those approval records, private archives or copies already returned.
The projection excludes correspondence, decision evidence and customer
and reviewer identities. Protect the approval store and limit exports.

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

An earlier move can leave a hole after an issue. A missing tail without
a later action, a filled hole or a renumbered history can leave no visible
gap. Equal timestamps do not resolve order. Reconcile even successful
reads with independent evidence before resuming Finance work.

Never insert a guessed event, reissue a bill or close over the gap. If two
orders still fit, keep the affected figures unavailable. An independent
book or an intact packet can still be reviewed within its own scope.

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
   assignment, agent, client, consent and arguments. The lab returns one
   unpaid trial. Execution uses one sensitive measure. Retry uses no more.
   On `approval_evidence_changed`, discard the old state and start again.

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

Retiring a bearer closes its holds and stops further reads under its
approvals. A new token cannot extend the original deadline. Revoking
consent or pausing also withdraws affected approvals. Resume does not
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
