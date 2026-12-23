Open **Billing → Normalized MRR** or **Normalized ARR**. Billed recurring remains a separate report based on issued consideration. The normalized reports instead evaluate retained subscription terms at the end of each calendar month in the business billing timezone. Their source links open the exact subscription snapshot, contract operands and source reference used for that month. Trials, pauses and cancellations remain drillable even when their contribution is zero.

Simple fixed and seat prices are supported, in one currency: your company’s or US dollars, whichever every record uses. Where records mix currencies, the report reads US dollars. Monthly prices divide by the number of months; annual prices divide by twelve. Weekly prices multiply by 52 and divide by twelve and the interval count; daily prices use 365 instead of 52. Dated price overrides and renewal uplifts apply before active percentage discounts. Percentage discounts add within their applicable subscription, product or item scope and cannot reduce a fee below zero. Each item's rational MRR rounds once, half away from zero; ARR multiplies the exact rational amount by twelve before rounding independently. The report sums those displayed item cents.

Trials contribute zero until their end. Effective native pauses and cancellations contribute zero, while a future period-end cancellation contributes until its effective date. Captured active and past-due source subscriptions contribute; other captured source statuses contribute zero. A source collection pause leaves the contract rate active. Metered usage, one-time fixed credits, amount coupons, minimum commitments, prepaid balances, tax, proration, credit notes and refunds do not change this run rate. A subscription in a second currency and nonsimple fixed or seat prices are refused rather than silently omitted.

The uploaded subscription creation and update snapshots establish pre-adoption terms. Invoices never substitute for missing contract snapshots. Adoption continues the same subscription history using native terms from the cutover date, without resetting customers or cohorts. Corrections preserve the retained source months; governed proposals freeze their exact before and after MRR and ARR using the same definition as the report.

Stripe keeps events for 30 days, so most subscriptions move in without their creation snapshot. Their terms are then known from the day they were read from Stripe. The series begins in the month in which every subscription is known, and that month is only an opening balance: it names no new or lost customers, and no cohort starts in it. Earlier months are refused. A subscription that has not started in Nectar counts as last read from Stripe, and the report says how many there are. `knownFrom` carries the month and that number.

## Customer movements and retention

All analytics amounts use MRR, including on the ARR page. A paying customer has positive MRR summed over its selected subscriptions. Multiple subscriptions belonging to the same customer count once. Each month's opening amount is the preceding month's closing amount.

- **New:** the customer's first positive month-end MRR.
- **Expansion or contraction:** an increase or decrease between two positive customer balances.
- **Churn:** a positive customer balance becomes zero.
- **Reactivation:** a zero balance becomes positive after an earlier positive month.

Opening MRR plus new, expansion and reactivation, less contraction and churn, equals closing MRR. These are net month-end customer movements; changes entirely between snapshots are not separately counted. Movement evidence includes both months' exact subscription contributions.

Logo churn is lost paying customers divided by opening paying customers. Revenue churn is contraction plus churn MRR divided by opening MRR. Net revenue retention includes expansion of opening customers; gross revenue retention excludes expansion. Neither includes new or reactivated customers outside the opening population. Average revenue per account divides closing MRR by paying customers and rounds once to cents. A missing denominator displays no basis, never a zero rate.

Customer cohorts begin in the first positive selected month. Each monthly cell retains the original customer count and starting MRR, the current paying count and MRR, customer retention, net revenue retention and gross revenue retention. Reactivation can restore cohort retention; net retention can exceed 100 percent, while gross retention caps each member at their starting MRR. Starting and current subscription evidence remains available.

Trial cohorts begin in the first observed trial month per subscription. Conversion is the first positive month-end MRR, and the cumulative rate is evaluated only through the selected report month. Each member links to its observed trial and, when converted, its first positive contribution. An unpaid trial that ends without positive MRR never converts. A capture that omits a trial entirely between its snapshots cannot establish that trial.

## Filters and access

The report's month, plan-price, customer-segment and billing-entity controls apply together. A plan price selects the whole subscription containing that exact native price or its original source reference at that month's end. Changing out of a filtered plan can therefore appear as churn within that selected population. Current customer segment metadata and current billing-entity assignment apply across the history; they are not claims about historical assignments. A segment matches exactly, including its case. Empty selections include all values.

Reports retain their existing read authority. Segment filtering additionally requires customer read authority, and changing or revoking a role applies on its next request. Filter choices reveal catalog labels only to catalog readers and customer segment or entity choices only to customer readers. Reading a metric changes no billing record. Erased customers and their retained contract operands are excluded; anonymous normalized-history retention and normalized scheduled snapshots are not implemented.

## Source comparison boundary

These definitions deliberately differ from billed recurring revenue and can differ from a Stripe account's analytics settings: calendar month-end, fixed 52-week and 365-day conventions, additive percentage discounts, per-item rounding and excluded instruments are explicit. The original source's analytics report and settings are not imported or represented as verified. A live source import and cutover and an actual comparison with that account's analytics report remain unqualified. The uploaded capture journey is synthetic public-door proof, not a live-provider receipt.

Same-price seat replacements retain the adopted item discount and its original dates through each approved replacement. An item discount never spreads to a sibling sharing its price. Metered prices remain part of whole-subscription plan membership in captured history, even though their usage contributes no normalized MRR or ARR.

A shadow correction whose captured subscription history is incomplete remains reviewable with its normalized metric explicitly unavailable. That absence and the retained sources are bound into the reviewed preview; no supported zero or native backfill is claimed for those source months. Historical metric reports continue to require complete captured contract history.

## Read monthly retention through Business

Ask the installation owner for separate consent to `read.retention_month`.
Use a signed Business client with a current sponsor who can read native
reports. The company must answer the `sensitive` policy. Existing summary,
customer, collections and monthly revenue grants confer no retention access.
See [delegated billing reads](/docs/agents-and-access#delegate-billing-reads)
for pairing, staff eligibility and withdrawal.

Send these requests separately to `POST /mcp`. The only input is `period`
in the business billing timezone. The result covers all retained customers.
Use the native report for filters and drill-through.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}
```

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"nectar.retention.month","arguments":{"period":"2026-03"}}}
```

```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"nectar.retention.month","arguments":{"period":"2026-01"}}}
```

```json
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"nectar.retention.month","arguments":{"period":"2025-12"}}}
```

```json
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"nectar.retention.month","arguments":{"period":"2025-11"}}}
```

For `input_required`, wait for the designated person's decision in
`/agents`. For an approved March request, resume with the same arguments and a
current bearer for the same sponsor, agent and client, replacing the
placeholder with that request's `requestState`.

```json
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"nectar.retention.month","arguments":{"period":"2026-03"},"requestState":"REPLACE_WITH_APPROVED_REQUEST_STATE"}}
```

Each executed read uses one sensitive measure, including an unavailable
answer. A pending, rejected or refused request uses none. An approved retry
checks current access and policy without a second reservation. Nectar also
checks the original billing evidence. A change to the installation's billing
records can invalidate approval even if the totals stay equal. On
`approval_evidence_changed`, discard the old state and request a new decision.
Respect denial, Pause, Stop and withdrawal. This grant authorizes no billing,
customer contact or other action.

### Interpret the result

Use `result.structuredContent`. With `available: true` and `coverage: complete`,
add all five **signed** movements to opening MRR. Contraction and churn
already carry minus signs. `movementCustomers` counts distinct customers in
each movement. Each rate includes the numerator, denominator and fractional
value. A null value or ARPA has no basis. `currency` names the money.

Only subscriptions count. `customersOnDatedBills` is the number of customers
with an approved bill dated in that month, as `nectar.bills.planned` lists
them. Those bills are in no other figure here. When it is not zero, MRR is not
all that customers pay the company regularly: say so when you quote it.

Coverage describes currently retained, unerased contracts. Before any
history exists, `no_source` gives no figures. A month still open or in
the future returns `partial` with `month_not_ended`. Unsupported prices,
a second currency and missing captured contract evidence refuse the
report as a whole. For `normalized_instrument_unsupported` the refusal counts
the subscriptions in another currency or with a seat price in tiers or blocks,
and `next` says where a person with the report finds each one. Check the native
report before quoting any figure.

A positive month-end balance can come from a subscription with no invoice.
`paid_starts` counts first qualifying payment applications. Applied cash
requires allocations, confirmed collections measures first applications
and verified returns, and recognized revenue follows revenue schedules.
Each has its own definition and access requirements.

### Reproduce the synthetic book and undo

The disposable lab uses America/Los_Angeles. March becomes observable on
1 April 2026 at 07:00 UTC. Compare call 2 with the last row of `saas.months`
from the authorized native `GET /api/nectar/reports/normalized-mrr?period=2026-03`.
The signed read omits all sources and identities.

| Synthetic account | February USD | March USD | Signed movement in cents |
| --- | ---: | ---: | --- |
| A adds an $80 subscription | 100.00 | 180.00 | Expansion +8,000 |
| B receives a 50% discount | 60.00 | 30.00 | Contraction −3,000 |
| C cancels on March 31 | 40.00 | 0.00 | Churn −4,000 |
| D resumes after a February pause | 0.00 | 30.00 | Reactivation +3,000 |
| E finishes a trial on March 31 | 0.00 | 40.02 | New +4,002 |

Three paying customers became four. A counts once. Closing MRR is 28,002
cents, up 8,002. Logo churn is 1/3 and revenue churn is 7,000/20,000.
Net retention is 105%, gross retention is 65% and ARPA rounds to 7,001
cents. The book has no invoices or payments. January has 23,000 cents of
new MRR and no opening rate basis. December has a trial, zero MRR and null
ARPA. November has no source.

Run from the checkout with its pinned Node and pnpm. For the retained-store
test, first build the unchanged base (`ffa6d2aa4d8a976cb0b56af386cee4d1aec92162`)
in a separate checkout with the first two commands. Save that build's
`dist/server` at `$HOME/nectar-retention-base`. Then run the following
in the updated checkout.

```sh
corepack pnpm@10.12.4 install --frozen-lockfile
corepack pnpm@10.12.4 run build:app
export NECTAR_RETENTION_BASE="$HOME/nectar-retention-base"
node tests/nectar/clause-runner.mjs retention-month retentionMonthFlow
node tests/nectar/clause-runner.mjs retention-month retentionRefusalsFlow
node tests/nectar/clause-runner.mjs delegated-reads delegatedReadsFlow
```

To undo, pause activity. Have the owner close pending requests, revoke
affected consents and withdraw affected staff links. Verify denials, then
switch to the previous Worker with the same store. The lab checks that the
old Worker omits the tool and returns `tool_not_found`, revoked discovery
still returns 401, and the native report retains 10,002 cents after erasing
A. It checks usage, owner decisions and revocation again after switching
forward. No migration, data restore or billing replay is needed.

## Compare trial outcomes with payments

To answer **“Of the trials due on September 15, how many paid?”**, compare
`withAppliedPayment` with `due`. To check how many recorded conversions
still lack a qualifying application, use `convertedWithoutPayment`.
A card choice alone can produce a recorded conversion.

Ask the owner for the single grant `read.trial_outcomes`. The signed Business
sponsor needs current native read access to customers, subscriptions,
invoices, payments and reports. The company must decide the `sensitive`
policy. See [delegated billing reads](/docs/agents-and-access#delegate-billing-reads)
for pairing, staff eligibility and withdrawal. Summary, customer and normalized
retention permissions do not include this read. The grant returns counts
only and conveys no authority to resolve a trial, contact anyone or move money.

Use the signed client to send these requests separately to `POST /mcp`.
The first discovers the tool. The next two select the due day and the
preceding two days in the billing timezone.

```json
{"jsonrpc":"2.0","id":10,"method":"tools/list","params":{}}
```

```json
{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"nectar.trials.outcomes","arguments":{"from":"2026-09-15","to":"2026-09-16"}}}
```

```json
{"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"nectar.trials.outcomes","arguments":{"from":"2026-09-13","to":"2026-09-15"}}}
```

Use `result.structuredContent`. For `input_required` or legacy `approval_required`,
route the returned link to the [designated approver](/docs/agents-and-access#decide-a-staff-sponsored-trial-report).
After approval, use the same
consent and arguments and the returned `requestState` in `params`.

```json
{"jsonrpc":"2.0","id":13,"method":"tools/call","params":{"name":"nectar.trials.outcomes","arguments":{"from":"2026-09-15","to":"2026-09-16"},"requestState":"REPLACE_WITH_APPROVED_REQUEST_STATE"}}
```

One executed report uses one sensitive measure, including a report without
figures. A hold, rejection or refusal uses none. Resuming a completed
approval rechecks access, consent, policy and evidence without a second
charge against usage. A local date change or a billing write, even a second
allocation that leaves every count equal, can invalidate the decision.
For `approval_evidence_changed`, request a fresh decision without the old state.
Respect approval refusals, Pause, revocation and Stop.

### Read the counts

- Choose 1 to 366 calendar dates. `from` is inclusive and `to` exclusive.
  Each live subscription on an active account counts once on its current
  trial end, including extensions. The date must have arrived by
  `observedOn`. A subscription ending on that date counts. Earlier
  cancellations, shadow and pre-cutover trials and erased accounts are
  excluded. Several subscriptions for one customer count separately.
- `converted`, `endedUnpaid` and `unresolved` add to `due`. The first two
  reflect the saved trial outcome. An unresolved trial has neither outcome.
  `convertedWithPayment`, `endedUnpaidWithPayment` and
  `unresolvedWithPayment` add to `withAppliedPayment`. A payment can exist
  before anyone resolves a trial.
- A positive allocation must match the customer and currency of a positive
  issued recurring invoice for that subscription. The invoice must be dated
  on or after trial end and include a positive service line covering time
  after the trial, including a prorated first period. An older receipt
  applied later can qualify. A draft, a credit, an unrelated payment or
  an invoice containing only a one-time fee cannot. Multiple applications
  and later qualifying invoices still count one subscription.
- `paidOnRetry` requires the matching collected retry or reconfirmation.
  A scheduled attempt or a processor intent contributes no payment.
  The gross count includes partial applications and stays unchanged after
  returns. `withVerifiedRefund` counts linked cash refunds and
  `withReversal` counts reversed allocations. `withAnyReturn` counts a
  subscription in both groups once.
- `complete` describes current retained evidence. The window selects trial
  ends only. Later outcomes and payments can change an earlier cohort.
  There is no historical cutoff. `no_source` returns null totals for a
  missing business or no eligible trials. `partial` flags future dates,
  uncertain collections, indirect consolidated billing or incomplete refund
  evidence. Check `reasons`, `paymentUncertain` and `refundUncertain`.
  Use partial figures only as known observations. A missing application
  cannot establish nonpayment outside Nectar. A read failure gives no report.

These counts establish neither full settlement nor how much cash remained.
A partial return flags the entire subscription. They cannot establish
renewal, causation or net revenue retention. For changes in the contract
run rate of opening customers use the separate [monthly retention read](#read-monthly-retention-through-business).

### Run the synthetic trial lab and undo

Use a disposable local build with the project's pinned toolchain. The lab
pairs a synthetic Business client and uses ordinary authenticated Nectar
actions. The manager's read itself creates no billing records.

```sh
npm_config_ignore_scripts=false corepack pnpm@10.12.4 install --frozen-lockfile
corepack pnpm@10.12.4 run build:app
node tests/nectar/clause-runner.mjs trial-outcomes trialOutcomesFlow
node tests/nectar/clause-runner.mjs trial-retry trialRetryFlow
node tests/nectar/clause-runner.mjs trial-adjustments trialAdjustmentsFlow
node tests/nectar/clause-runner.mjs promotions trialsFlow
node tests/nectar/clause-runner.mjs delegated-reads delegatedReadsFlow
```

In the first lab, September 15 starts at 07:00 UTC in America/Los_Angeles.
Just before midnight call 11 returns `partial` and null totals. At midnight
all three are unresolved. The lab uses `subscription.create` with a $300
monthly price and day-one anchor, then `trial.resolve` through the staff
door. For the September run, it uses `billrun.prepare`, `invoice.approve`
and `invoice.finalise` with an October 1 issue date.

| Trial | Native evidence | Call 11 after billing |
| --- | --- | --- |
| No card | September 15 end, no service billed | Ended unpaid |
| Card choice | September 15 end, $160 service credited in full. A separately paid August fee belongs to the trial period. | Converted without payment |
| Second card choice on the same account | Two one-day `trial.extend` calls move September 13 to September 15. `payment.record` records $160. `payment.allocate` applies $10 to its September invoice and later the remaining $150. | Converted with payment, counted once |

Call 11 gives three due, two converted, one ended unpaid and one with
applied payment. Call 12 has no source. The following day has a paid,
unresolved trial. Erasing the shared account through verified owner approval
leaves only the unpaid trial in call 11 despite retained financial records.
The retry and return labs use synthetic processor responses at the network
edge. They exercise a lost response, subsequent reconciliation, a refund
notice without debit evidence, verified refunds and a bank reversal. The
return lab also checks that a second paid period leaves the count unchanged
and that an extended trial falls due at 08:00 UTC on November 2, after the
25-hour local day.

For a retained-store rehearsal, save the unchanged
`ef87e9299947dc8bfe07827c228cad03f3c0485f` build's `dist/server` directory
at `$HOME/nectar-base-dist/server` before building the change. Then run
the first lab with that directory selected.

```sh
NECTAR_TRIAL_BASE="$HOME/nectar-base-dist/server" node tests/nectar/clause-runner.mjs trial-outcomes trialOutcomesFlow
```

To undo, pause activity, close outstanding decisions, revoke affected
consents and withdraw affected staff links. Verify denial and switch the
Worker back on the same store. The previous Worker omits the tool and
returns `tool_not_found`. The lab checks that erasure, owner decisions,
sensitive usage and revocation survive switching back and forward.
No migration, restore or billing replay is needed. The older Worker still
has its resolved-trial erasure constraint error. Use the corrected erasure
path for any outstanding requests.
