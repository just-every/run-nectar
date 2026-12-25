# Nectar API

Everything a person does in Nectar's screens is also a JSON call under
`/api/nectar/`. The same handler serves both doors and checks the caller's
role or credential scope itself.

## Who can call

- **A signed-in person** sends their session cookie. Posts must carry this installation's `Origin` header.
- **An agent or pipeline** sends `Authorization: Bearer nectar_…`, a credential the owner issues under More → Access (or `credential.issue`). The key is shown once; Nectar stores only its SHA-256. Scopes:
  - `prepare`: general billing reads, `answer.read`, `answer.propose`, `proposal.create`, `proposal.withdraw`, `bills.propose` and `card_payments.propose`. It prepares; it never records money.
  - `usage`: `usage.submit` and `usage.control` only.
  - `checkout` gives the trusted [one-time checkout receiver](#one-time-checkout-attribution) its own owner-issued scope.
  - `orbit` accepts `orbit.deal.receive` only.
  - `orbit_status` accepts the same submissions and lets the workflow check the status of drafts it created. The owner issues either Orbit scope on its own.

  A credential never approves, finalises, issues a credit, edits a record or manages access; those calls answer `403`. A revoked key answers `401`.

## Orbit subscription drafts

1. In Nectar, open **Proposals → Orbit subscription drafts**. As owner, map each
   quote product code and its won stage to a monthly catalog price. Use one line
   item per quote, an active simple flat or per-seat price billed in arrears,
   and an existing Nectar customer in the same currency.
2. In **Access**, as owner, clear the default `prepare` selection. Choose only
   `orbit` for intake alone or only `orbit_status` for intake and status checks.
   For the latter, the equivalent request is `POST /api/nectar/credential.issue`
   with `{"name":"Orbit workflow","scopes":["orbit_status"]}`. Store the returned
   credential in the workflow runner’s secret store and record its credential ID.
   By default both permissions expire 30 days after issuance (`expires_at` in
   Unix milliseconds). To keep both until revoked, the owner must select
   **Until revoked** or include `"orbit_duration":"until_revoked"` when issuing
   `orbit_status`. This returns `until_revoked: true` and `expires_at: null`.
   Existing deadlines are unchanged.
3. Set up a workflow using one self-hosted Orbit workspace as the deal source
   for this Nectar installation. Deal IDs must be unique within the source.
   For example, use [Crank’s Orbit connector](https://run-crank.com/contract) to
   poll scoped deal snapshots, filter for the configured won stage, and send an
   HTTP POST to `/api/nectar/orbit.deal.receive` with the bearer credential. Map the
   stable Orbit deal ID and stage, the quoted product code, the Nectar customer’s
   exact external ID, and the quoted quantity, term and start date into this body.
   If Orbit keeps the quote separately, look up those terms before sending.

```json
{
  "deal_id": "orbit-deal-42",
  "stage": "closed-won",
  "product_code": "team-seats",
  "customer_external_id": "ACME",
  "quantity": 8,
  "term_months": 12,
  "start_date": "2027-01-01"
}
```

Use a quantity of 1 for flat prices. Terms are 1, 12, 24 or 36 months. Nectar
returns `{ "id": "...", "replayed": false }` on the first accepted delivery,
the same ID with `replayed: true` on a matching replay, and `{ "ignored": true }`
for a stage outside the mapping. A changed quote for a retained deal returns
`409 orbit_deal_changed`. The saved quote and price version stay visible for
finance review. Set the workflow’s starting point to the deals you intend to
hand off, since a poll can include deals that have already reached the won stage.

### Check one submitted draft

Save the returned `id`. With the original preparer’s current `orbit_status`
credential, call `GET /api/nectar/orbit-drafts/ID`, replacing
`ID` with that value. The response is exactly `{"id":"…","status":"pending"}`.
After a person approves the draft in Nectar, repeat the GET to see
`{"id":"…","status":"approved"}`. This describes review only. The credential
cannot list drafts, read terms, customers or invoices, approve or start billing.

An unknown ID, an erased record and another preparer’s draft all return
`404 orbit_draft_not_found`. A matching replay returns the ID without transferring
access. A credential without status permission gets `403`. Revocation, expiry
or an archive restore ends both permissions with `401`.

### Renew for the same Orbit preparer

1. Pause the runner. In **Access → Agent credentials**, the owner finds the
   current or expired `orbit_status` credential by ID. Open **Renew for same
   preparer** and verify the preparer ID against the original credential ID.
   Names can repeat. If you cannot verify the identity, issue a separate
   credential for future submissions.
2. Choose **30 days from issuance** (the default on each renewal) or **Until
   revoked**, confirm the identity and select **Replace credential**. Renewal
   keeps the scope and API version. The old credential stops immediately.
   If the form is stale, reload Access and verify the current ID again.
3. Store the replacement shown once, update the runner and check a saved draft
   ID before resuming. Approval remains with finance. The runner cannot renew
   itself. A separate issue, even with the same name, starts a new identity.

**Revoke** ends the current grant and its renewal path, including after expiry.
An archive carries submission history without local authority. After restore,
issue a new credential for future work and ask a signed-in reviewer about old
IDs. Neither revoked nor restored credentials can be continued.

For a retained-store rollback to v0.1.18, pause the runner and revoke any
grants you want permanently stopped before switching builds. Keep migration
0180 applied. The older Worker refuses renewed and until-revoked credentials.
On returning to the newer build, unrevoked grants still follow their own
deadlines. Replaced or revoked credentials stay disabled.

### Review in Nectar

Finance reviews the draft in Nectar, confirms or edits the quantity, term and
start date, and approves it there. The detail shows the customer and its current
billing entity. Approval creates the subscription in one write. The normal
bill run rates service from the approved start date using the mapped price.
Signed-in full-read members can read `orbit-drafts` and `orbit-drafts/ID` under
`/api/nectar/`. API approvers pass the detail's `review_fingerprint` along with
the confirmed terms. If the customer or billing entity changes, fetch the
detail again and review it before retrying approval.

## Reads (GET)

`me`, `business`, `customers`, `customers/ID`, `catalog`, `subscriptions`, `subscriptions/ID`, `changes`,
`usage/batches`, `usage/inspect?period=YYYY-MM`, `runs`, `runs/ID`,
`invoices/ID`, `customers/ID/balance`, `ageing`, `promotions`, `write-offs`, `ledger-postings`, `period-closes`, `payments`, `notices`, `tasks`, `proposals`,
[`planned-bills`](#plan-the-later-bills-of-a-sale), `proposals/ID`, `entitlements/CUSTOMER` (all features held today) and
`entitlements/CUSTOMER?feature=CODE&date=YYYY-MM-DD` (one decision, explained
step by step; `CUSTOMER` may be the internal id or the external id), `imports`,
`shadow`, `shadow/check` (what can start here, what is held and why, the totals that arrived and
[how customers pay the first bill](#how-moved-in-customers-pay-the-first-bill)),
`members` and `roles` (owner), `credentials` (owner or developer), `audit`.
`subscriptions/ID` names what comes off a bill in two lists: `amendments` (discounts in percent, credits, agreed prices)
and `couponAmounts` (coupons of a fixed amount, taken off once on each bill; `months` counts from `effective_from`).
Each door answers only within the caller's record families (`GOV-001`): a
collections, sales, support or custom-role member gets 403 `forbidden` on
records their role does not read.

Customer detail, child accounts and customer exports project invoice facts only with `read.invoices`. Customer-context payment references and `GET /api/nectar/customers/{id}/balance` require both `read.invoices` and `read.payments`; `read.customers` continues to open the customer record. Financial notes, metadata search and retained anonymized invoice facts follow the same gates.

`ageing` lists who owes what: every open invoice and customer row names its
`currency`, and `byCurrency` totals each currency by itself. `totals` and
`currency` are null when open invoices use more than one, because Nectar never
adds two currencies. `notIncluded.openAtPreviousBillers` names the invoices that
were still unpaid at an earlier biller (`source`) when its records were taken. They
are paid there and Nectar hears of no payment, so look there before you say who is late.

### Keep another tool in step

`GET /api/nectar/changes` returns what changed, oldest first, in one read for
all customers. Save `next_since` from the answer and send it as `since` next
time; an empty `data` means nothing new. `since` also takes a date
(`YYYY-MM-DD`, business time zone) or an ISO 8601 instant. Without it the read
covers the last 30 days. With `limit`, follow `next_cursor` and keep `since`
the same on each page. One read covers up to 5,000 recorded events; if there
are more, `next_since` stops there, so read again until `data` is empty.

| `type` | Facts |
| --- | --- |
| `payment_failed` | `invoice`, `invoice_number`, `amount_cents`, `currency`, `reason`. Every failed attempt is its own row. |
| `payment_recovered` | A payment applied to an invoice after an attempt on it failed, by any method: `invoice`, `payment`, `method`, `amount_cents`. |
| `seat_change`, `plan_change` | `from` and `to` (`plan`, `price`, `quantity`) and `effective_date`. An added price has no `from`. |
| `cancellation`, `renewal_cancelled`, `term_ended`, `renewal` | `effective_date`; a renewal adds `term_end`. |
| `subscription_created`, `reactivation`, `pause`, `resume` | `effective_date`; a pause adds `until`. |

Each row has `seq`, `at`, `customer`, `customer_external_id`, `subscription`,
`subscription_external_id` and `mode`. `mode` is `live` for a real card and
`test` for a rehearsal. On a payment row it is the card attempt's or payment's
own; on other rows, that of the payment link the subscription came from. It is
null when no card Nectar verified is involved: a payment a person recorded, or a
subscription a person created. A change appears when it is approved, which
can be before its `effective_date`. Payment rows need `read.invoices` and
`read.payments`; without them `not_included` names what was left out. Failures
that only the processor reported, outside a collection Nectar attempted, stay
on `processor-events`.

`GET /api/nectar/subscriptions` lists every subscription with its `id`,
`external_id`, `customer`, `customer_external_id`, `mode`, `status`, `start_date`,
`end_date`, `cancels_on`, `term`, current `items` and `revision`.

`GET /api/nectar/payments` lists every received payment, wires and checks
included: `id`, `mode`, `method`, `reference`, `received_on`, `amount_cents`,
`before_tax_cents`, `tax_cents`, `unallocated_cents`, `refunded_cents`,
`allocations` (each `invoice`, `invoice_number` and its share before tax and
tax) and `refunds` (`kind`, `reference`, `date`, `amount_cents`). Tax follows
the invoice's own ratio and is zero for money not applied to an invoice yet.
Add `customer=ID` for one customer, and `from` and `to` (`YYYY-MM-DD`, both
included) for the payments that arrived on those days. Without `limit` it returns the newest 200;
page with `limit` and `next_cursor` to read all of them.

## Actions (POST, JSON body)

| Action | Who | Body |
| --- | --- | --- |
| `business.configure` | owner | `legal_name`, `timezone`, `invoice_prefix` (Nectar adds the dash before the number, so `LL` and `LL-` both give `LL-000001`), `payment_terms_days`, optional `address`, `address_country` (any ISO 3166-1 alpha-2 code), `address_region` (a state code for AU and US, required when the country changes; elsewhere optional free text), `billing_email`, `currency`, `customer_category_label`, `invoice_remit_to` (how to pay, printed on every bill), `revision` when editing. An unknown field is refused by name |
| `tax.declare`, `tax.review` | owner | `tax_country` (ISO code; when omitted, `tax_jurisdiction` `AU` or a US state code names it as before), `tax_jurisdiction` (the US state; elsewhere omit it or repeat the country), `tax_mode` (`no_tax`; US `flat_rate`; elsewhere `gst` or `vat`), `tax_rate`, optional `tax_registration` (the business's VAT or GST number, printed on invoices) and `tax_reverse_charge` (EU VAT only; needs `tax_registration`), `tax_note`; review takes `revision`. Every rate is the owner's declaration on tax-exclusive lines: Nectar determines no tax, validates no number and files nothing |
| `customer.create` | owner, finance | `external_id`, `name`, `billing_email`, optional `address`, `tax_exempt`, `tax_exempt_ref`, `tax_country`, `tax_number` (VAT or tax number; needs `tax_country`), `language`, `currency`, `customer_category` |
| `customer.update` | owner, finance | `customer`, `revision`, `name`, `billing_email`, optional `address`, `tax_exempt`, `tax_exempt_ref`, `tax_country`, `tax_number`, `language`, `currency`; an omitted `address` stays, an empty one clears it |
| `customer.reference` | owner, finance | `customer`, `external_id`; gives a customer who joined through a payment link the company's own ID in place of the `PL-` one, once |
| `contact.add` | owner, finance | `customer`, `name`, `email`, optional `role` |
| `exemption.claim` | owner, finance | `customer`, `state`; records a claim while its document is missing |
| `certificate.collect` | owner, finance | `customer`, `state`, `reference`, `valid_from`, `expires_on` (inclusive), `file` (PDF/PNG/JPEG, max 500 KB) |
| `certificate.review` | a person with approval | `certificate`, `decision` (`validated`, `rejected`), `review_note`; a decision is permanent |
| `certificate.policy` | owner | `enabled` (boolean); unattended certificate mail is off until the owner enables it |
| `certificate.remind` | owner, finance (a person) | no fields; run the daily expiry check now |
| `product.create`, `meter.create`, `price.create`, `price.retire`, `feature.grant` | owner, finance | price: `product`, `kind` (`flat`, `seat`, `unit`), `unit_amount` (decimal text), `meter` for `unit`, `taxable`, `nickname`, optional `interval_unit` (`day`, `week` or `month`, the default) with `interval_count` (3 months for a quarter) and `billing_timing` (`advance` or `arrears`) |
| `charge.add` | owner, finance | `customer`, optional `subscription`, `effective_date`; either `price` and optional decimal `quantity`, or custom `amount`, `description`, `taxable`; optional lasting `reference`, unique across charges and one-off invoice proposals. Repeating the same charge under it returns that charge with `replayed: true`; other terms answer `409 reference_in_use` |
| `invoice.manual` | owner, finance | `customer`, `charges[]` (1–20 unbilled charge ids), `service_date`, optional `due_date` (otherwise the payment terms set it); returns a standalone draft for normal approval and issue |
| `subscription.addon` | a person with approval | `subscription`, `price`, seat `quantity`, `effective_date`; attaches an immutable catalogue price with recurring proration |
| `orbit.mapping.save` | owner | `product_code`, `won_stage`, `price` |
| `orbit.deal.receive` | `orbit` or `orbit_status` credential | `deal_id`, `stage`, `product_code`, `customer_external_id`, `quantity`, `term_months`, `start_date` |
| `orbit.draft.approve` | a person with approval | `draft`, `review_fingerprint` from the draft detail, approved `quantity`, `term_months`, and `start_date` |
| `subscription.create` | owner, finance | `customer`, `start_date`, `anchor_day` (1–28), optional `billing_anchor_date` (a date up to `start_date`; it keeps a plan of the 29th, 30th or 31st, or a longer interval, on its own days), `trial_end`, `price[]`, `quantity[]`, optional `exception_*`, optional `trial_payment` (`card` or `none`, with `trial_end`) and `promotion_code` (redeemed in the same transaction) |
| `coupon.create` | a person with approval | `name`, `kind` (`percent` or `amount`), `value`, `duration` (`once`, `repeating` with `months`, `forever`), optional `products[]`; amount coupons apply once per eligible invoice, capped at covered positive charges, and support product restrictions and repeating and forever duration |
| `promotion.create` | a person with approval | `code`, `coupon`, optional `max_redemptions`, `expires_on`, `first_time_only` |
| `trial.extend` | owner, finance | `subscription`, `days` (1-90) on a running, unbilled trial; the first charge moves with the end date |
| `trial.collection.prepare` | owner with fresh factor | `subscription`; freeze the first advance invoice, verified saved card and account, exact amount and end date; no charge |
| `trial.collection.confirm` | preparing owner with fresh factor | exact returned `instructions.confirm`; another active owner or finance approves, or explicit `confirm_single` if none exists |
| `trial.collection.approve` | different owner or finance with fresh factor | `request`, `basis_hash`, `decision`; only the exact owner-confirmed terms |
| `trial.collection.revoke` | owner with fresh factor | `request`; only before the durable payment claim |
| `currency.rate.record` | owner with fresh factor | `currency` (AUD, CAD, EUR, GBP or NZD), `rate_date`, positive exact `usd_per_unit`, `source`; append-only, no carried-forward or invented rate |
| `trial.resolve` | a person with approval | `subscription`; at or after the end date a trial with a payment method converts and one without ends unpaid (the daily job does this too) |
| `amendment.propose` / `amendment.decide` | finance / a person with approval | `subscription`, `kind`, `value`, `effective_from`, `effective_to`, `price`, `note`, `clause` / `amendment`, `decision` |
| `change.prepare` / `change.decide` | finance / a person with approval | `subscription`, `item`, `price`, `quantity`, `effective_date` / `change`, `decision` |
| `subscription.end` | a person with approval | `subscription`, `end_date` |
| `subscription.pause` | a person with approval | `subscription`, exact `revision`, `effective_date`, `resume_date`, `access` (`retain`/`suspend`), `reason` |
| `subscription.resume` | a person with approval | `subscription`, exact `revision`, `pause` transition id, earlier `effective_date`, `reason` |
| `subscription.cancel` | a person with approval | `subscription`, exact `revision`, `mode` (`immediate`/`term_end`), optional `effective_date` (business-local today), `reason` |
| `subscription.reactivate` | a person with approval | `subscription`, exact `revision`, `effective_date` inside the cancellation’s saved inclusive window, `reason`; current meter ownership is checked |
| `lifecycle.policy` | owner | `credit_unused` boolean, `reactivation_days` integer (0–3650); prepares an exact policy request for `policy.decide` |
| `usage.submit` | owner, finance, `usage` credential | `events: [{event_id, customer, meter, quantity, occurred_at}]` (up to 5,000; times ISO 8601 with an offset, none before the year 2000) or a CSV `file` |
| `usage.control` | owner, finance, `usage` credential | `customer`, `meter`, `day` (billing timezone), `expected_count`, `expected_quantity`; identical submissions change nothing |
| `usage.acknowledge` | a person with approval | `control`, exact `basis` from `usage/inspect`, `reason`; any later event or source change invalidates acknowledgement |
| `billrun.prepare` | owner, finance | `period` (`YYYY-MM`) |
| `invoice.approve` | a person with approval | `invoice` or `run`, `acknowledge` when exceptions are listed |
| `invoice.finalise` | a person with approval | `invoice` or `run`, optional `issue_date` |
| `credit.issue` | a person with approval | `invoice`, `amount`, `reason`, and optional `refund` to credit [a refund the processor made](#refunds-made-in-the-processor-pay-004); above the owner threshold, use a prepared request and a different approver |
| `credit.policy` | owner | `two_person_above` (decimal dollars; empty disables the threshold), optional `balance_application` (`manual` or `automatic`); prepares a policy request. `automatic` uses held money, deposits included, on [each bill as it issues](#see-what-automatic-credit-will-use) |
| `credit.prepare` | a person with approval | `invoice`, `amount`, `reason`, optional `refund`; returns `request` against the current balance and policy |
| `credit.approve` | a person with approval | `request`; above the threshold, the approver must differ from its preparer |
| `money-back.decide` | a person with approval | `invoice`, `reference`, `decision` (`collect_again` or `leave`), `confirm`; answers a lost dispute or a refund made in Stripe that `GET /api/nectar/money-taken-back` lists. It charges nothing |
| `writeoff.issue` | a person with approval | `invoice`, `amount`, `reason`; at or below the owner's `credit.policy` threshold one person executes, above it use `writeoff.prepare` and a different approver. While a correction credit from the invoice is unused it answers `409 write_off_carried_credit`, as do `writeoff.prepare` and `writeoff.approve`; `next` says how to use it up. Posts the bad-debt journal and returns `posting`, `currency` and `taxCents` ([own currency](#money-in-the-customers-own-currency)) |
| `writeoff.prepare` | a person with approval | `invoice`, `amount`, `reason`; returns `request` saved with the exact balance, amount, reason, accounting effect and policy revision |
| `writeoff.approve` | a person with approval | `request`; above the threshold the approver must differ from its preparer; a changed balance or policy is refused (`write_off_stale`) |
| `writeoff.recover` | a person with approval | `write_off`, `payment`, `amount`; allocates a recorded payment to the invoice and reverses that part of the bad debt. Until an invoice's write-off is fully recovered, no credit is given for its service: `subscription.cancel` with a credit answers `cancellation_source_written_off` (use `term_end`), a downgrade `plan_change_source_written_off` (use `period_end`) and a usage correction that lowers it `correction_source_written_off` |
| `revenue.close` | a person with approval | `period` (`YYYY-MM`); closes that month, freezes its packet and posts its journals |
| `balance.goodwill` | a person with approval | `customer`, `amount`, `reason`; at or below the threshold one person executes |
| `balance.return` | a person with approval | `customer`, `payment`, `amount`, `reason`, `reference`, optional `returned_on` (the day the money left; default now); returns unallocated cash and records the transfer the business sent. It counts on that day, or in the first open month once that month is closed. A second return from the same payment under the same `reference` answers `409 return_reference_exists`, directly or by approval, and so does the same amount already recorded under it with `payment.return` |
| `balance.prepare` / `balance.approve` | a person with approval | `kind` (`goodwill` or `return`) plus the same fields / `request`; above the threshold a different approver executes. The `returned_on` a return is prepared with stays its day, however late the approval. Only when it was prepared without one can the approver send `returned_on`; another day answers `409 returned_on_already_given` |
| `balance.apply` | a person with approval | `invoice`, optional `held` from the [review of money held](#review-money-held-for-a-bill). Applies goodwill then oldest available cash. Without `held` it never uses money a person kept apart from this bill |
| `balance.keep_apart` | a person with approval | `invoice`, `held` from the same review. Records that these funds are for something else and leaves the outstanding balance unchanged. It charges nothing: an automatic charge of the bill then waits for the owner |
| `automatic.charge.release` | owner | `invoice`, `evidence`, `amount_cents`, `confirm: true`, as `automaticCharge.release` on the bill gives them. Lets [an automatic charge that waits](#an-automatic-charge-that-waits-for-the-owner) go, once |
| `ledger.post` | a person with approval | optional `posting`; retries pending QuickBooks postings once each and adopts an entry the ledger already holds |
| `payment.return` | a person with approval | `payment`, `amount`, `returned_on`, `reference`, `reason`, and `invoice` when the payment covers several; records money already sent back from a wire, a check or a card payment a person recorded, applied to an issued invoice in any currency. Above the owner's credit limit it waits, and another person sends `refund` with its ID. While that limit is set, every return in another currency than USD waits the same way |
| `payment.record`, `payment.allocate` | owner, finance | `customer`, `amount`, `received_on`, `method`, `reference`, `evidence` / `payment`, `invoice`, `amount`, and `held` when a person [kept that payment apart](#review-money-held-for-a-bill) from the bill. A customer has one payment for each `reference`; another under it answers `409 payment_reference_exists`, and `detail` names the earlier `payment`, `amountCents`, `currency`, `receivedOn` and `repeat` (same amount, currency and day) to callers who read payments. A repeat is not recorded again; different money takes the reference followed by the date received. Typing the bank's words, amount and day of a payment already recorded from a statement answers the same way |
| `payment.move` | owner, finance | `payment`, `invoice` (the right bill's number), optional `from` (the wrong bill's ID, or `credit` for only the money on no bill; default the whole payment), `reason`; also moves to another customer's bill. The old bill is owed again and keeps the move. Held money stays held when a person kept it apart from the right bill (`409 held_money_kept_apart` when nothing else would move). A payment already sent to the company's books answers `409 payment_in_company_books`. An agent reads and records a bank statement with [`nectar.statement.record`](docs/agents-and-access.md#record-a-bank-statement) |
| `reminder.prepare`, `reminder.approve`, `reminder.discard`, `task.create`, `task.complete` | owner, finance (approve and complete: a person) | `customer` / `notice`, `recipient`, `subject`, `body` / `task`, `outcome` |
| `proposal.create` | owner, finance, `prepare` credential | `kind`, `title`, `payload`, `evidence` (below) |
| `bills.propose` | owner, finance, `prepare` credential | `bills`, 1 to 20 [signed in another tool](#bill-what-was-signed-in-another-tool), for today or [each on its later day](#plan-the-later-bills-of-a-sale) |
| `planned_bill.move`, `planned_bill.cancel` | a person with approval | `proposal` or `plan`, with `issue_on` / `reason`; only bills [not issued yet](#plan-the-later-bills-of-a-sale) |
| `card_payments.propose` | owner, finance, `prepare` credential | `payments`, 1 to 40 [taken by card outside Nectar](#card-payments-taken-outside-nectar), optional `replaces` |
| `proposals.decide` | a person with approval | parallel lists with one place for each line: `proposal`, `line`, `seen`, `answer`, `why`, as `/app/proposals/waiting` sends them ([below](#card-payments-taken-outside-nectar)). Answers `results`, one for each line |
| `proposal.decide` | a person with approval | `proposal`, `decision` (`approved`, `rejected`), `note`; card payments also need `receivables`, and take one answer for each payment in `line`, `answer`, `why` and optional `seen`; supplied collection `recipient`, `subject`, `body` must equal the frozen proposal |
| `proposal.withdraw` | whoever prepared it, `prepare` credential included | `proposal`, optional `note`; takes back a proposal nobody has decided. It closes as rejected and can never be approved. The bills of one sale go together |
| `import.preview`, `import.apply`, `import.job` | owner, finance (a person) | [preview and apply](IMPORTING.md#preview-apply-undo), [review a stopped undo or rollback](#review-a-stopped-undo-or-rollback) |
| `subscription.adopt` | owner | `plan` from `GET shadow/check` (with its `source` when subscriptions from more than one earlier biller wait) starts every ready subscription and returns `stopInStripe`, `stopInChargebee` or `stopInPaddle`; or `subscription`, `cutover_start`, `acknowledge_unreconciled` for one |
| `shadow.handover` | owner, finance (a person) | `subscriptions`: a fresh Stripe, Chargebee or Paddle subscriptions list, with `source` when more than one earlier biller moved in and `site` when several Chargebee sites did. Writes nothing. Returns `clear`, `billedByBoth`, `billedByNeither`, `billedHere`, `stillThere` (also as `stillInStripe` and so on), `notMoved` |
| `access.give`, `access.end` | owner | `email`, `name`, `role` (`finance`, `accountant`, `collections`, `sales`, `support`, `developer` or `custom` with `custom_role`) / `member`. The answer to `access.end` lists the working `credentials` and `webhooks` that person set up; they keep running until revoked or disabled |
| `role.define`, `role.update` | owner | `name`, `capabilities[]` / `role`, `revision`, `capabilities[]` — custom roles combine `read.customers`, `read.catalog`, `read.subscriptions`, `read.invoices`, `read.payments`, `read.reports`, `export`, `notes`, `receivables`, `draft`, `credits.limited`, `propose`; a change applies on each member's next request |
| `credential.issue`, `credential.revoke`, `credential.version` | owner, developer (only owners issue Orbit or checkout credentials) | `name`, `scopes[]`, optional `orbit_duration` (timed or until_revoked for orbit_status) / `key` / `key`, `api_version` |
| `credit.issue` (support) | support or a custom role with `credits.limited` | `invoice`, `amount`, `reason`; at most the support credit limit set through `credit.policy` `support_limit` (zero until set), counted over [24 hours](#credit-limits-hold-for-a-day) |

After a local archive restore, native sign-in must be re-established for
restored members. An owner can call `access.give` with the saved email, name,
role and custom role (if any) for an active member without a native operator.
The action retains the Nectar member ID and role. Repeat it while that restored
invitation is pending to send a fresh link. **Restore sign-in** and **Resend
invitation** under **More → Access** use the same action. Recover
enterprise-managed identities through their provider.

Amounts are decimal text (`"499.00"`, `"0.0004"`); money is answered in integer
cents (`total_cents`). Errors answer `{ "error": "code", "detail": …, "next": "…" }` with
400 (invalid input), 401, 403, 404 or 409 (a stale, already-decided or
changed-since-approval record). `next` appears where Nectar can name the door or
person that takes the step; `error` stays the stable value to act on.

## Proposals: the agent prepares, a person approves

Nectar computes every amount in a proposal itself and records the source
versions it was prepared against. Approval re-reads them and refuses a stale
proposal (`proposal_stale`).

A proposal asks for one thing. An `amendment` is contract terms unless `payload`
carries a request flag. Set one of `payment_link`, `invoice_refund`,
`invoice_credit`, `invoice_copy`, `invoice_correction`, `subscription_change`, `subscription_cancel`, `card_link` or `setup` to
exactly `true` and leave the others out. A look-alike such as `"yes"` is refused
as `invalid_` and the flag's name, and two flags together as
`one_request_per_proposal`. Creating a proposal changes no billing record. It is
decided once: if the reply is lost, read `proposals/ID`. A repeated approval
answers `already_decided` and applies nothing more. Send an `Idempotency-Key`
with `proposal.create`, so that a repeated request returns the first proposal.

- **`amendment`** — contract terms from a signed agreement. `payload`: `subscription`, `kind` (`discount_percent`, `fixed_credit`, `price_override`), `value`, `effective_from`, optional `effective_to`, `price`, `note`. `evidence.clauses` (required): `[{quote, reference}]`; `evidence.ambiguities`: what the agreement leaves open. Never guess a renewal date, tax treatment or missing commitment: list it as an ambiguity. Nectar returns the effect on the period the terms start and the next.
- **`amendment` with `invoice_refund: true`** — money back on a paid invoice, such as a double charge. `payload`: `invoice`, `amount`, `destination` (`original` for the card, `balance` for account credit), `reason`, `explanation`, `subject`, `body` and `citations`, as in the example below. Use `invoice_credit: true` for an invoice with an unpaid balance; on a paid one it answers `invoice_already_settled` with `detail.next: "invoice_refund"`. An identical resend by the same credential while the first is undecided returns that proposal with `replayed: true`. Up to the owner's second-approver limit one approval sends the refund. Above it one person prepares it with `invoice.refund.prepare` and a different person approves. See [refunds from a support ticket](docs/receivables.md#answer-a-refund-request-from-a-support-ticket).
- **`amendment` with `invoice_copy: true`** — a copy of an invoice the customer already paid. `payload`: `invoice` and optional `recipient` (the billing email when omitted). No `evidence` is needed. Nectar returns `impact.copy`: the address, whether it is on the customer's record, and the exact subject and body. One approval sends it once, and `proposals/ID` then returns the mail outcome as `delivery`. An invoice that is not paid answers `paid_invoice_required`. See [issued invoice email](#issued-invoice-email).
- **`amendment` with `invoice_correction: true`** — another name or address on an issued invoice, such as the full company name. `payload`: `invoice` (its ID or number), `name`, `reason`, optional `address` (kept when omitted) and `update_customer: true` to change the customer's record too. No `evidence` is needed. Nectar returns `impact.correction` with `from` and `to`. Approval changes what the page and PDF print and says on both that the invoice was corrected and when. The amount, tax and number never change, and nothing is mailed. See [correct the name on an issued invoice](docs/receivables.md#correct-the-name-or-address-on-an-issued-invoice).
- **`amendment` with `subscription_change: true`** — a plan or seat change one customer asked for. `payload`: `subscription`, `item` (from `subscriptions/ID`), `quantity` for seats, optional `price` (a price id from `catalog`; omit it to keep the plan), `effective_date` in a period that is not invoiced yet. When the subscription renews by itself, that can be the renewal day or later, and the figures include the renewal's uplift. No `evidence` is needed. Nectar returns `impact.change`: the affected period's fixed and seat lines before and after, and the next full period. Approval applies the change once. Use this instead of `change.prepare`, which needs a signed-in member.
- **`amendment` with `subscription_cancel: true`** — a cancellation the customer asked for. `payload`: `subscription`, `mode` (`term_end` or `immediate`), `reason`, optional `effective_date` (today when omitted). No `evidence` is needed. Nectar returns `impact.cancellation`: the end date and the items that stop. Approval ends the subscription. One on an interval price that has not begun yet ends on its first day with `immediate`: it never runs and nothing is billed. A cancellation that would credit service already invoiced answers `cancellation_credit_needs_person`: a person starts that one with `subscription.cancel`. When every invoice for the remaining service was already returned in full, `immediate` ends it with no further refund or credit, and `impact.cancellation.returned` lists each invoice and its refunds. A part refund, an unsettled refund, an open dispute or a payment still on its way answers `cancellation_source_already_adjusted`; `next` says what to do.
- **`amendment` with `card_link: true`** — a link to one customer's card page. `payload`: `customer` (its ID or `external_id`). No `evidence` is needed. Approval opens the link, and `proposals/ID` then returns `cardLink` with `status`, `expiresAt` and the `address` to send. Nectar sends nothing. See [a customer's page for a new card](#a-customers-page-for-a-new-card).
- **`price_change`** — a new price version for selected subscriptions. `payload`: `product`, `kind`, `unit_amount`, `meter`, `nickname`, `taxable`, `effective_date`, `subscriptions[]`. Nectar returns each subscription's before and after for the affected and next period. Approval writes the version and moves exactly those subscriptions from that date.
- **`usage_correction`** — bill-run exceptions. `payload`: `void: [{event_id, reason}]`, `add: [events]`, optional `run` (a draft bill run). `evidence.sources` (required). Approval voids and adds, and re-prepares the run; its invoices still need their own approval.
- **`collection`** — an evidence-derived reminder for the current billing contact, or a request for a missing purchase order. `payload` takes `customer` and optionally an `invoice` to request a missing PO for that one invoice. That request requires a recorded AP rejection and uses its saved contact. Optional `recipient`, `subject` and `body` must equal Nectar's generated values. The proposal freezes the contact, exact wording, overdue balances and cited evidence. Exact-source replay returns the same proposal. Human approval creates one downloadable message and follow-up task. Revocation of the original preparer, erasure, changed facts, a paid invoice in the draft or a dispute anywhere on the account prevents approval and download. The existing manual AR-001 door separately retains its permitted undisputed-amount behavior.

`POST /api/nectar/collection.ap.rejection.record` lets a signed-in owner or finance operator record a missing-PO rejection from the invoice page or API. Pass an overdue, unpaid `invoice` in the customer's currency, a saved `contact` on that account and the AP message or portal `reference`. A change to the contact or reference makes the new rejection current and invalidates earlier drafts while keeping their citations available. Repeating the current contact and reference returns the same rejection.

`GET /api/nectar/customers/{id}/collection-diagnosis` requires full read and returns current invoice diagnoses, typed source citations and the current billing recipient. A recorded missing-PO rejection returns `missing_po` with an `ap_rejection` citation and the `apRecipient` for that invoice. An expired-card cause requires a definitive invoice-linked native payment refusal and the same card in a binding-valid provider observation, both at most fifteen minutes old, with the observation no older than the refusal. The card must actually be expired and agree with the frozen attempted method. Missing, uncertain, conflicting or stale evidence yields `unknown`. AGENT-003 still tracks automatic contact and verification of resolution.

### Propose a one-off invoice

`proposal.create` with `kind: "amendment"` and `payload.one_off_invoice: true`
bills something sold once. It writes no customer, charge or invoice. One
person approves, and that approval adds the customer if it is new, issues the
numbered invoice and, where Nectar sends invoices, sends it.

| Field | Use |
| --- | --- |
| `reference` | Required. Your own lasting ID for this sale, such as a deal ID. It never expires. |
| `customer` | An existing customer's ID or `external_id`. |
| `new_customer` | In place of `customer`: `external_id`, `name`, `billing_email`; optional `address`, `language`, `currency` and the tax fields of `customer.create`. |
| `lines` | 1–20 of `{"description","amount","taxable"}`, or `{"price","quantity"}` from `catalog`. |
| `due_date` | Required, today or later. |
| `service_date`, `currency` | Optional. Today and the customer's currency by default. A later `service_date` is the day Nectar issues it: see [Plan the later bills of a sale](#plan-the-later-bills-of-a-sale). |
| `revises` | After a rejection, the rejected proposal's ID, to propose again under the same reference. |

Nectar works out the subtotal, tax and total, and refuses totals sent by the
caller. State `taxable` for each amount; ask the company if it has not decided.

```sh
curl -X POST "$ORIGIN/api/nectar/proposal.create" \
  -H "Authorization: Bearer $NECTAR_KEY" -H 'content-type: application/json' \
  -d '{"kind":"amendment","title":"Onboarding for Birch","payload":{"one_off_invoice":true,"reference":"DEAL-77","new_customer":{"external_id":"crm-77","name":"Birch","billing_email":"ap@example.test"},"lines":[{"description":"Onboarding","amount":"500.00","taxable":true}],"due_date":"2026-12-31"}}'
```

Repeating the same request returns the same proposal with `replayed: true`,
before or after the decision. The same reference with other terms answers
`409 reference_in_use`. Erasing the customer also erases the reference, so
stop repeating a sale once its customer is erased. Read `proposals/ID` for `invoiceState`: the invoice's
number, status, due date, balance and email [`delivery`](#issued-invoice-email). An issued invoice is not a paid one; see
[`payments`](#keep-another-tool-in-step).

### Bill what was signed in another tool

`bills.propose` takes `{"bills":[…]}`, 1 to 20 bills from a tool that holds a
signed offer or order. Each becomes its own one-off invoice proposal with its
own approval. Nectar rates it with the company's own tax and compares the
result with the signed total. If they differ, no bill is made.

| Field | Use |
| --- | --- |
| `reference` | Required. The other tool's lasting ID for this amount, such as one stage of one revision. It is billed once. |
| `source` | Required. `agreement`, `revision` (a whole number); optional `stage`, `title`, `signed_on`, and `changes`, the agreement this one changes. |
| `customer` | Required. `external_id`, `name`, `billing_email`; optional `address` and the tax fields of `customer.create`. |
| `card_payment` | Only when the customer already paid by card outside Nectar: `amount`, `received_on`, `reference`, `told` and `told_by`. The approval that issues the bill records it, so the bill goes out as paid. Credit carried from a correction or refund pays the bill first; `credit_cents` in the answer is the part of the card money that then stays as the customer's credit. The approval page sends what it showed as `cards_seen`: if that has changed, `proposal.decide` answers `card_payment_changed` and issues nothing. When a person cancels the bill before it is issued, the payment is `not_recorded` with `bill_cancelled`. |
| `currency`, `lines` | Required. 1 to 20 of `{"description","amount","taxable"}`, without tax. |
| `tax` | `{"label","rate","amount"}` as signed. Leave it out when the offer states none. If the line amounts already contain the tax, send `{"label","rate","included":true}` and Nectar takes it out of them. |
| `total` | Required. Lines plus tax, as signed. |
| `due_date`, `service_date` | `due_date` is required, today or later. If approval comes after it, the invoice is due that day. `service_date` is today unless you send a later day: Nectar then [issues the bill on that day](#plan-the-later-bills-of-a-sale). |
| `tax_note` | Optional, up to 400 characters: words about tax the customer signed, such as why none is charged. The bill, its page and its PDF print them as given. Send it with each bill of a sale that needs it. |

```sh
curl -X POST "$ORIGIN/api/nectar/bills.propose" \
  -H "Authorization: Bearer $NECTAR_KEY" -H 'content-type: application/json' \
  -d '{"bills":[{"reference":"OFFER-9/2/GBP/0","source":{"agreement":"OFFER-9","revision":2,"stage":"Deposit","title":"Rebrand","signed_on":"2026-06-09"},"customer":{"external_id":"crm-77","name":"Birch","billing_email":"ap@example.test"},"currency":"GBP","lines":[{"description":"Rebrand: deposit","amount":"1972.22","taxable":true}],"tax":{"label":"VAT","rate":"20.00","amount":"394.45"},"total":"2366.67","due_date":"2026-12-31"}]}'
```

`results` keeps the order you sent. Each has a `proposal` for a person to
approve, or `refused` with `detail` and `next`. One refused bill does not hold
back the others. A repeat returns the same proposal with `replayed: true`.

An agent paired through Business sends one sale at a time with no credential:
[`nectar.bills.propose`](docs/agents-and-access.md#bill-a-signed-offer). It
takes these fields for the first bill and each later amount in `later`.

- **Currency.** The bill is in the currency you send. When it is not the
  company's own, `currency_note` says so here and on the approval page. That is
  information, and the bill can still be approved.
- **How to pay.** When the company has saved no payment details, `payment_note`
  says that the bill does not tell the customer how to pay, and who can cure
  it. That is information too. The owner can add the details while the bill
  waits. `proposals/ID` gives the same as `impact.invoice.paymentNote`, or the
  exact text to be printed as `impact.invoice.paymentDetails`. An unpaid bill
  issued without details has `invoiceState.paymentNote`.
- **Memo.** `impact.invoice.memo` is the customer's invoice memo that the bill
  prints, when one is saved. The approval page shows it too.
- **Money held.** `credit_note` describes unused cash or goodwill in the
  bill's currency and the application policy. `proposals/ID` gives it as
  `impact.invoice.creditNote` and as `invoiceState.creditNote` while an issued
  bill is unpaid. With automatic application, issuing the bill uses that money,
  [a deposit included](#see-what-automatic-credit-will-use). With manual
  application, [review the money held](#review-money-held-for-a-bill) before
  asking for payment.
- **Instalments.** Send every amount of the sale in the same call, each later
  one with its `service_date`, as [below](#plan-the-later-bills-of-a-sale). Do
  not prepare a later amount again on its day.
- **Customer.** Nectar uses the customer with that `external_id`, or adds it
  once however many bills wait for it. If another customer has the same email
  or name, `customer_may_exist` lists them. Send `customer.id` for the right
  one, or `customer.create: true` if the buyer is new.
- **Rounding.** The tax of one stage can be a cent away from this bill's own
  rounding, because the offer's tax was rounded once for the whole. At the
  same rate and within 2 cents, Nectar bills the signed tax and `signed.note`
  says so.
- **Tax that does not fit.** Any other difference in the rate or the total is
  `signed_total_differs`, and nothing is made. `detail` has both figures, the
  company's `saved_policy` and `why`: `policy_charges_no_tax`,
  `policy_has_another_rate`, `policy_has_no_tax_to_add`, `customer_is_exempt`,
  `reverse_charge_applies`, `offer_states_no_tax` or `tax_amount_differs`.
  `next` says who settles it and where. Another rate is refused even when a
  small bill rounds to the same cents. Only the owner changes the tax policy.
  Issued bills keep the tax they were issued with, and a bill that waits is
  rejected and prepared again. `nectar.setup.status` gives the saved policy as
  `taxPolicy`, so compare it with the offer first.
- **No tax in the offer.** If the company's tax goes on top of an offer that
  states none, send `tax_on_top: true`. The approver sees that the buyer is
  asked for more than the signed figure. It is refused while the saved policy
  charges no tax.
- **Another revision.** If another revision of the agreement is billed,
  `other_revision_billed` lists it. A person decides whether to credit it. To
  bill both, name those references in `source.also_billed`. A row that is
  `planned` or `held` still goes out by itself on its `issue_on` unless a person
  stops it. `also_billed` stops nothing. Once the new bill is prepared,
  `still_planned` lists every later bill of the agreement, or of the one it
  changes, that still goes out, with day and total. Its proposal page lists them
  too, with the forms to move or cancel them. A bill without a `source` has no
  agreement to compare, so it gets no such list.
- **After a rejection.** Send the bill again with `replaces` set to the
  rejected proposal's ID.

### Plan the later bills of a sale

A signed offer with several dates, such as a deposit now and further amounts on
1 January, 1 February and 1 March, is one plan. Send every bill in one
`bills.propose` call, each with its own `reference`, `service_date` (the day it
is issued), `due_date` and amount. A person approves the plan once. Nectar then
issues and emails each bill on its day, and nobody is asked again.

```sh
curl -X POST "$ORIGIN/api/nectar/bills.propose" \
  -H "Authorization: Bearer $NECTAR_KEY" -H 'content-type: application/json' \
  -d '{"bills":[{"reference":"OFFER-9/1/AUD/0","source":{"agreement":"OFFER-9","revision":1,"stage":"Deposit"},"customer":{"external_id":"crm-77","name":"Birch","billing_email":"ap@example.test"},"currency":"AUD","lines":[{"description":"Fit-out: deposit","amount":"2469.14","taxable":true}],"tax":{"label":"GST","rate":"10","amount":"246.91"},"total":"2716.05","service_date":"2026-12-10","due_date":"2026-12-10"},{"reference":"OFFER-9/1/AUD/1","source":{"agreement":"OFFER-9","revision":1,"stage":"Stage 1"},"customer":{"external_id":"crm-77","name":"Birch","billing_email":"ap@example.test"},"currency":"AUD","lines":[{"description":"Fit-out: stage 1","amount":"3259.26","taxable":true}],"tax":{"label":"GST","rate":"10","included":true},"total":"3259.26","service_date":"2027-01-01","due_date":"2027-01-15"}]}'
```

No offer tool? Send each bill as `{"reference","customer","lines","service_date","due_date"}`,
with the fields of [a one-off invoice](#propose-a-one-off-invoice) and no
`source` or `total`.

- **What is one plan.** The bills in the call for the same customer and, if they
  name one, the same `source.agreement`, once any of them has a later day. If
  today's amount is already billed, send only the later ones. Each result has
  `plan` and `issue_on`. If one bill is refused, none of that plan is made and
  the others say `plan_not_prepared`. Correct it and send all again. Repeating
  the call after a lost answer plans nothing twice.
- **What approval covers.** Exactly the amounts, tax, total, currency and
  customer shown. A bill dated today is issued at once. Approval gives no
  permission to charge a card. Until a person decides, a change to the customer makes
  the plan out of date for good, so change the customer first and then prepare.
- **The day.** The company's own calendar, from the hour set for automatic
  invoices (06:00 unless changed). If the schedule was down, the bill goes out
  once at the next run with that day's date, and is due no earlier than that.
- **Held, not dropped.** If the company's tax now gives another total, a
  purchase order number is missing or the customer is archived, Nectar holds the
  bill, says why and tries again every minute. Only another amount, currency or
  customer needs a new approval. A corrected address, email or name does not
  stop a bill; it goes out with the correction. Nectar emails the person who
  approved the plan once when a bill is first held, and again if it is moved and
  held again. Approving a plan turns that email on for a person who never saved
  their [email choices](#int-003-team-email-choices). Someone who switched it
  off gets none, and the approval page says so.
- **How to pay.** Each bill prints the payment details saved on the day it goes
  out. Details added, changed or removed while the plan waits or runs apply to
  the bills still to go out, and need no new approval. An issued bill keeps what it was
  issued with. `payment_note` says when bills still to go out would not say how
  to pay.
- **Not owed yet.** A planned bill is not an invoice. It is in no balance,
  ageing or revenue figure until it is issued.

`GET /api/nectar/planned-bills` lists every planned bill. Read it each day.
Filter with `?status=` (`awaiting_approval`, `planned`, `held`, `issued`,
`cancelled`), `?plan=` or `?customer=`. `needs_attention` counts bills that need
someone: held, past their day, or issued with an email that did not go through.
Each has `issue_on`, `due_on`, `total_cents`, `status`, `held.reason`, `next` and
the `invoice` once issued. It needs `read.invoices` and `read.customers`. Agents
connected through Business read the same with `nectar.bills.planned`.

A person with approval can change what is not issued yet, here, under
**Billing tools → Planned bills**, or on the page of a new bill for the same
agreement:

- `planned_bill.move` with `issue_on` and either `proposal` (one bill) or `plan`
  (the rest). Later bills and due dates keep their distance; a move to the same
  day of another month moves the rest by whole months.
- `planned_bill.cancel` with `reason` and either `proposal` or `plan`. Issued
  invoices stay as they are. To bill a cancelled amount after all, send it again
  with `replaces` set to its proposal.

### Card payments taken outside Nectar

`card_payments.propose` takes `{"payments":[…]}`, 1 to 40 card payments taken
at a card machine or on another payment page. They become one proposal, and one
`proposal.decide` by a person who may approve and has `receivables` records
each payment on its bill. When you prepare the bill yourself, put the payment
in its `card_payment` instead, so the bill is issued as paid.

| Field | Use |
| --- | --- |
| `bill` | Required. The bill's number or invoice ID. It must be issued. |
| `amount`, `currency` | Required. What was charged, such as `"90.00"` and `"AUD"`. The currency must be the bill's own. |
| `received_on` | Required. The day the card was charged. |
| `reference` | Required. The receipt number of this one payment, never a card number. |
| `told`, `told_by` | Required. What was said, and by whom. The payment keeps both. |
| `separate_from` | Only once a person said that this is other money: the ID in `detail.separate_from`, or in `payment` of a line that is `recorded` under another reference. It answers for every payment recorded up to that one; a later one is asked about again. |

Send the whole amount charged. What is above the bill, or all of a payment for
a bill that other money already paid, is `credit_cents`: after the yes it stays
as the customer's credit. If the bill owes another amount by then, the line is
`not_recorded` with `exceeds_balance` or `credit_changed`; send it again.

`results` keeps the order you sent. `state` is `waiting` with its `proposal`,
`recorded` with its `payment`, `rejected`, or `refused` with the code, `detail`
and `next`. One refused payment does not hold back the others, and the same
list again makes nothing twice. The answer to `proposal.decide` names each
payment: `recorded`, `already_recorded` or `not_recorded` with the reason.
`proposals/ID` returns the same as `cardPayments`. The order of steps at a desk
is in [the agent guide](docs/agents-and-access.md#card-payments-taken-outside-nectar).

To answer each payment by itself, send `proposal.decide` with
`decision: "approved"` and three lists of the same length: `line` with the
`reference` of each payment, `answer` with `yes`, `no` or `later`, and `why`
with the reason for a no, or `""`. A no is `rejected`, and the agent reads its
`why`. A payment you leave out or answer with `later` goes on waiting in a new
proposal, named in `waiting`. When every answer is no, the proposal is
`rejected`. Without `line`, `approved` covers the whole list except payments
that somebody set aside. Those go on waiting with `code: "set_aside"`; if all
are set aside, the answer is refused with `card_payments_set_aside`.

`later` is kept. `cardPayments` then shows `setAside` with who and when, and
the page starts that line at **Not now** for everyone until a person answers
yes or no. When no answer is yes or no, the same proposal goes on waiting and
`status` stays `pending`. Send an optional fourth list, `seen`, with the value
that the page gave for each payment, `""` when nobody had set it aside. A yes
with another value is not done: the payment stays aside, with
`code: "set_aside_meanwhile"`.

`proposals.decide` answers several one-off invoices and card payment lists in
one request. Its lists `proposal`, `line`, `seen`, `answer` and `why` have one
place for each line. `line` is the payment's `reference`, or `""` for an
invoice. `seen` is the value that the page `/app/proposals/waiting` gave for
that line. For a payment it is `""` until somebody sets it aside. `later` is
kept for invoices too. Each proposal is decided in its own
transaction. Several bills of one sale are one line, under the ID of their
first bill, and one answer covers them all. `results` gives each line a
`state`: `issued` with its `number`, `planned` for such a plan with each of its
`bills`, `recorded`, `rejected`, `waiting`, `changed` or `stale` when the line is no
longer what the page showed (`changes` says what is different for an invoice,
also in `proposals/ID`), `not_issued` for an approved invoice that could
not be issued, `already_approved`, `already_rejected`, `already_recorded`,
`not_recorded` or `refused` with a `code`. Send the same request again after a
lost answer: nothing is issued or recorded twice.

### Read back what became of a bill

`GET /api/nectar/billed?since=N` returns every bill made under a reference
that changed since `N`, oldest change first: issue, payment, credit, refund,
write-off or a void and its replacement. Save `next_since` and send it next
time. While `more` is true, read again. `since` also takes a date. Without it
the read starts at the beginning. `?reference=R`, up to 40 times, reads those
bills instead, and `missing` names any not found. Both need `read.invoices`
and `read.payments`.

Each record is the bill's whole current state: `reference`, `status`
(`proposed`, `approved`, `issued`, `rejected`), `as_of`, `proposal`,
`currency`, `total_cents`, `tax_cents`, `balance_cents`, `planned_for` (the day
of a bill that is not issued yet) with `held` (why it did not go), `invoice` (`id`,
`number`, `issue_date`, `due_date`, `url`), `payments` (`id`, `payment`,
`method`, `reference`, `received_on`, and `amount_cents` applied to this
bill), `refunds` (`id`, `payment`, `reference`, `returned_on`, `amount_cents`)
and `credits` (`id`, `number`, `on`, `reason`, `amount_cents`, `tax_cents`).
A larger `as_of` is always newer. Platter's `platter.billing.sync` takes these
records unchanged. A paired agent reads the same records with
[`nectar.bills.read`](docs/agents-and-access.md#bill-a-signed-offer).

### Take a one-time payment from an existing customer

A payment link for new buyers always creates a new customer. For a customer you
already bill, use the unpaid invoice that asks for this money. If there is none,
issue one as above. Then prepare its pay page:

```sh
curl -X POST "$ORIGIN/api/nectar/proposal.create" \
  -H "Authorization: Bearer $NECTAR_KEY" -H 'content-type: application/json' \
  -d '{"kind":"amendment","title":"Pay page","payload":{"payment_link":true,"invoice":"INVOICE_ID"}}'
```

The invoice sets the amount, tax and customer, so only an optional `name` goes
with it. The owner approves with a fresh second factor. `proposals/ID` then gives
`paymentLink.url`. Send that address to the customer yourself; the invoice email
does not contain it. The page shows the invoice number and the amount, never the
customer. Anyone with the address can pay it.

The card payment is recorded on that invoice and that customer. The page takes
one payment and closes when the invoice is paid, credited, voided or otherwise
changed; `paymentLink.status` is then `paid` or `terms_changed`. `paid` means the
customer's money settled it: a voided or fully credited invoice reads
`terms_changed`. While the money is being taken, a card charge of the same
invoice answers `invoice_payment_in_progress`, and a bank statement line for it
is held as a question. `invoice_pay_page_unavailable` means the invoice is
not open for this: it must be issued, unpaid, in US dollars and billed to the
customer itself, without a dispute, part payment or other collection at work.

#### Whether a saved card may be charged

`GET /api/nectar/customers/{id}/saved-card` asks Stripe now and answers `state`,
`brand`, `last4` and `next`. Read it before you promise a charge.

| `state` | Meaning |
| --- | --- |
| `chosen` | The customer allowed this card for later invoices. A person still confirms each charge, and the bank can decline it. A default set in Stripe itself also reads `chosen`: Nectar has no words for it. |
| `chosen_older_words` | The customer ticked the box under earlier words, which said it does not authorize a charge. Nothing in Nectar stops a confirmed charge, so promise nothing; the owner decides. `next` quotes the words. |
| `saved_not_chosen` | A card is saved, but the customer left the optional box empty. Nectar refuses to charge it. For 24 hours after the signup began, the page they finished on can still take their permission, in the same browser. |
| `none` | No card is saved, or Nectar is not connected to the customer in Stripe yet. `next` says which, and where the owner connects a customer who already has a card there. |
| `unusable` | The chosen card expired, or the bank refused it for good. |
| `unknown` | Stripe did not answer, or the customer has cards in more than one Stripe account. Promise nothing. |

When the card cannot be charged and the customer has an unpaid invoice, `next`
says to get that invoice paid before billing anything new.
`brand` and `last4` are null unless the customer chose a card. A refused charge answers
`stripe_saved_card_required` with `detail.card`, either `saved_not_chosen` or
`none`. Agents on `/mcp` read the same through `nectar.customer.card`.

#### A customer's page for a new card

A customer whose card was declined, lost or has expired puts in a new one by
themselves, under **Payment methods** in the portal. It works for real cards
while live payment links are on, and with a test key for test cards. The
customer needs a linked Stripe customer; how they joined does not matter.

- They agree to the words shown, enter the card on Stripe, come back and
  confirm. Then the new card is the one charged, and the old one is not. With
  more than one subscription the page names each one the card is for and says how
  it is charged.
- A bill that a person charged, and that the bank refused in the last 14 days,
  can be selected if still eligible. It shares one recovery of the original
  PaymentIntent with the owner's `collection.recovery.prepare`. Verify the
  bill, customer permission, outstanding amount and any advance first.
- The customer's `POST /portal/payment-methods/replaced` fixes the selected
  `pay` values with the setup. A changed choice returns 409. A matching
  submission can see `updating` or finish saving the default after an
  interruption. Repeating it cannot start payment. A `complete` setup
  confirms the card change only. Read each bill in `bills` separately.
  `checking` means a check or payment remains unresolved. Do not pay again.
  The owner uses `collection.reconcile` for a submitted attempt with a lost
  reply. `not_charged` means this request could not charge that bill.
  `refused` leaves the attempt unpaid. Verify any held funds, other attempts
  and current balance before a fresh choice. Only `paid` confirms collection.
- Who left the box about later charges empty at signup can agree to it here, in
  the same words, for the card that is already saved.
- A card saved with test keys is not shown or used for real charges.

The customer signs in with their billing email at `/portal`, or opens a card
link. To prepare one, send `proposal.create` with `{"kind": "amendment",
"title": "New card", "payload": {"card_link": true, "customer": "ACME"}}`. After
the owner or a finance person approves, `proposals/ID` gives `cardLink.address`
to a credential or person that may prepare or approve. The link opens the card
page of that customer and nothing else. It ends when a card is in use, after 7
days, when the portal address policy changes, or when a newer link is approved.
`card_link.end` (`proposal`; a person with approval) ends it sooner, with every
page it opened. Whoever holds the address can open the page, so send it to the
customer's own address only.

Nectar charges only its own bills. But the new card is the default of that
customer in Stripe, so for a customer who moved in from Stripe an old
subscription still running there, or an invoice still open there, can be charged
to it by Stripe. Stop those first; the proposal says so in
`impact.cardLink.warning`. A customer from Chargebee, Paddle, PayPal or Xero has
no card page until a Stripe customer is linked to them, or they join through a
signup link. Until then send them the bill's own pay page.

`GET /api/nectar/card-attention` lists whose card needs a new one, from Nectar's
own records, and needs `read.customers` and `read.payments`. `attention` holds
each customer with `reasons` (`declined`, `expired`, `expires_soon`: this month
or next), the `card`, `declinedAt` and `declineCode`. `changed` holds the cards
put in use in the last 90 days: `at`, `change` (`new_card`, or `agreed` for a
card saved before), and `by` (`customer` or `member`, with the name in
`member`). A default changed in Stripe itself shows after the next charge.
Agents on `/mcp` read the same, without names, through `nectar.cards.attention`
with its own grant `read.card_attention`. This is proven only against a
simulated Stripe.

#### Bills whose money went back

A card dispute the company lost, and a refund somebody made in Stripe, end no
access and charge nobody. The bill counts as paid until a person decides.
`GET /api/nectar/money-taken-back` lists each open one in `items` and needs
`read.customers`, `read.invoices` and `read.payments`: `kind` (`dispute_lost`
or `refunded_in_stripe`), Stripe's `reference`, the `date`, the bill's
`invoice` ID and `number`, the customer, `amountCents` and `currency`, the
`subscription`, `accessEndsOn` where that day is already set, and `choices`. A
dispute of a payment that paid several bills gives one item for each bill. A
dispute that is still open, or that the company won, is not listed. Money that
paid no bill is not listed either. `stripeReports: false` means that
`STRIPE_WEBHOOK_SECRET` is not saved: Nectar then hears of no dispute or refund
made in Stripe, and an empty list proves nothing. Nectar also does not know what
happened before the webhook was added, until Stripe sends those events again.

An approver sees the same items on Home and decides on the bill:

- **Collect again**: `money-back.decide` with `invoice`, `reference`,
  `decision: "collect_again"` and `confirm: true`. The bill is owed again by
  `amountCents`. This charges no card and sends no email. The customer pays on
  the bill's page or by transfer, a person charges the card where the bill
  allows it, and reminders that are turned on include it again. While another
  dispute of the same customer is open, or lost with its bill not opened again,
  that customer still gets no reminder. Repeating the request answers
  `replayed: true`.
- **End access**: the ordinary `subscription.cancel`. Unused days that the
  returned money already covers get no credit note on top.
- **Leave it**: `decision: "leave"`. The bill stays paid and access goes on.

The credit note of a refund, issued with `credit.issue`, also closes its item.
A refund whose bill was opened again takes no credit note, because the customer
owes that sum. To give the sum up later, write the bill off. Agents on `/mcp`
read the list, without names, through `nectar.money.taken_back` with its own
grant `read.money_taken_back`; no agent can decide. This is proven only against
a simulated Stripe.

#### Review money held for a bill

For an open bill, a reader with invoice and payment access can check
`GET /api/nectar/invoices/ID`. `heldMoney` lists money in the bill's currency
that may already pay it: `id`, `kind`, `cents`, `reference`, `received_on`,
whose it is and who has kept it apart from this bill. A draft shows it too, so
look before you issue. `balanceCents` is still the amount owed. Only a recorded
allocation or credit changes it.

| `kind` | What it is |
| --- | --- |
| `payment`, `goodwill` | Recorded money or goodwill on no bill |
| `remittance` | A confirmed remittance with funds still to allocate |
| `staged` | An uploaded transfer advice that nobody confirmed. **Not received money** |
| `processor` | A transfer in the customer's Stripe cash balance, on no bill |
| `applying` | A transfer Stripe was asked to put on this bill, without a clear answer |

`whose` is `customer`, `payer` for the customer that pays the bill (its
[parent](#parent-payers-and-division-consolidation-cat-009-partial) when it was
issued), `branch` for a division on a shared bill, or `unknown` for an advice
that names the bill and no known customer. Goodwill counts only for its own
customer. An advice that puts all its money on other bills does not count here.
`usableCents` is the customer's own recorded money. `pendingCents` is `staged`,
`processor` and `applying` together: never call it paid. A reader without
customer access sees that others' money waits, without its name, ID or reference.

While `heldMoney.undecided` is true, the bill stays issued. Nectar pauses
bill mail, reminders, pay pages and new collection attempts for it. Do not
send another request. Check any earlier payment in flight first. Only a
signed-in member with approval can make the following decisions.

- Pass `invoice` and `held: heldMoney.basis` to `balance.apply` to use up to
  `heldMoney.usableCents`, capped at the open balance. Pending remittances
  need their own review. If some funds are already separate, they stay
  separate while other funds are undecided. Applying when all are separate
  explicitly changes the earlier decision. To use just one payment or part
  of it, specify its ID and amount with `payment.allocate`. Add the same
  `held` if that payment was ever kept apart from this bill.
- Money of the payer or a branch is not this customer's credit. When it is for
  this bill, `payment.move` with the source's `id` as `payment`, `from: "credit"`
  and `invoice` moves the whole payment to the bill's customer; what is left
  stays there as credit. `movable: false` means that it cannot move.
- For `staged`, check the bank first. If the money came, confirm the
  [remittance](#reviewed-remittance-receipts). If it did not, or it is recorded
  already, use `remittance.set_aside`.
- For `processor`, apply the transfer with `processor.cash.allocate`. An
  automatic charge authorized for this bill must be withdrawn first.
- Pass both fields to `balance.keep_apart` only when the remaining money is
  for something else. This records the decision for this bill and these
  amounts. It neither spends nor returns money, and it charges nothing: an
  automatic charge of this bill [waits for the owner](#an-automatic-charge-that-waits-for-the-owner).
  New funds need a new decision.

Send the basis you read. A stale decision returns `409 held_money_changed`.
The invoice form always supplies it.

**Money kept apart stays apart** until a person with approval sends a fresh
`held`. The decision covers one payment or goodwill credit and one bill:

- `balance.apply` without `held` still works as before for money nobody kept
  apart. With both kinds present it uses only the free money. If all of it was
  kept apart, it answers `409 held_money_kept_apart` and changes nothing.
- This holds for what remains of a deposit after a part was returned or used,
  although `heldMoney` then asks for a new decision about the new amount.
- `payment.allocate` without `held` answers the same refusal for such a
  payment. `payment.move` leaves the held part where it is. Only a person
  with approval can bring that money to the bill by way of another one.
- While a card charge of the bill is `claimed` or `uncertain` in
  `native-collections`, `payment.allocate`, `payment.move`, `balance.apply` and
  the remittance commands answer `409 invoice_charge_unresolved` for that bill
  and change nothing. Have the owner run `collection.reconcile` first. See
  [the order of the checks](docs/receivables.md#before-you-use-money-charge-again-or-send-a-reminder).
- Do not send the request again after this refusal. Read `heldMoney`, ask the
  person, and send its `basis` only when they decide to use the money here.

An integration that never keeps money apart sees no difference. Another bill
of the same customer needs its own decision.

#### See what automatic credit will use

With `balance_application: automatic`, issuing a bill uses the customer's
goodwill, then the oldest held cash. A deposit is used too. Before issue,
`invoices/ID` shows this as `automaticCredit` to readers of invoices and
payments: `usedCents`, `leftDueCents`, and `sources` with each `heldCents`,
`usedCents` and the bill numbers in `keptApartFrom`. It is null when the
setting is manual, nothing would be used or the bill is issued. `runs/ID`
gives `automaticCredit` as a list of the `customer`, `name`, `currency` and
`heldCents` its unissued bills can use. Nectar reads the money again at issue.

The setting covers every customer. To keep a deposit unused:

1. Before the bill issues, the owner sends `credit.policy` with
   `balance_application: manual` and confirms the policy request.
2. Issue the bill. Its `heldMoney` lists the deposit.
3. A person with approval sends `balance.keep_apart` with the basis.

If the owner turns `automatic` on again, the next bill to issue uses the
deposit, although it was kept apart from an earlier bill. A bill issued already
is not touched.

Queued issue mail is checked again within 15 minutes while held, subject to
other holds and its 30-day expiry. Check `delivery` before mailing again.
An earlier approval for exact words does not authorize changed text.
After `invoice_delivery_words_changed` or `approval_evidence_changed`, review
the new message and get fresh approval before sending it.

#### An automatic charge that waits for the owner

A customer can authorize a charge before anybody knows that the bill may be
paid already. Nectar therefore pauses the automatic charge of a bill, with all
its later tries, once one of these is on record for it:

- Stripe Billing took money for days that the bill covers too.
- Money held for the customer was kept apart from the bill.

Closing the follow-up task does not end the pause. `automaticCharge` on
`GET /api/nectar/invoices/ID`, for readers of payments, then says `paused: true`
with the `authority` (`one_day`, `signup`, `retry`, `trial` or `topup`), the
`amountCents` it would take, and why (`compared`, `keptApart`). It is `null` when
nothing charges the bill by itself. Other bills of the customer go on.

The owner checks both billing histories and sends `automaticCharge.release` as it
stands to `automatic.charge.release`. That sends nothing to Stripe itself. The
next minute's job then makes the one charge that was authorized, on its card and
within its own time. Repeating the request changes nothing. No agent can send it.

A release covers this bill, this amount and what was known then. If another
payment in Stripe, another separation or another amount turns up before the
charge is sent, the charge waits again and an old release answers
`409 charge_review_changed`. While held money is undecided it answers
`409 invoice_money_held`. Without a release a charge for the day of issue ends
with that day, one from signup 14 days after issue, and later tries at their own
last day. Nothing is taken, and the owner can still collect the bill at
`card-charges` or on its page.

#### What came in between two days

`GET /api/nectar/money-received?from=YYYY-MM-DD&to=YYYY-MM-DD` needs
`read.payments`. Both days are included and are the company's own days. `to`
may not be after today, and one read covers at most 366 days; otherwise it
answers `400 invalid_period`. `currencies` holds each currency by itself:
`receivedCents` and `payments` for the whole range, `givenBackCents` and
`returns` beside them, and `days` with the same figures for each day that has
any. The days add up to the totals. A payment counts on the day it arrived
(`received_on`), however late it was recorded and whether or not it is on a
bill. Money given back is not taken off. `unclearReturns` counts returns whose
evidence does not agree; they are in no figure. A payment nobody has recorded,
and one kept only in an earlier billing service, is not here. Agents on `/mcp`
read the same through `nectar.money.received` with its own grant
`read.money_received`.

#### How moved-in customers pay the first bill

`GET /api/nectar/shadow/check` and `shadow.handover` answer `howCustomersPay`
for every customer whose first bill here is ahead, before and after the owner
starts them. It informs and holds nothing back. `plan` does not depend on it.
[The rules of each way](docs/agents-and-access.md#check-a-move-from-stripe-billing)
are the same for a person and for `nectar.move.check` on `/mcp`.

| Field | Meaning |
| --- | --- |
| `customers`, `nothingDue` | Customers starting or started here, and those whose first bill is nothing, such as a trial that ends without a card |
| `withAWay`, `withoutAWay` | Of the customers who will owe something: how many can pay in at least one way, and how many in none |
| `savedCard`, `payPage`, `bankTransfer` | `customers` and `how`. One customer can count under several |
| `invoiceEmail` | `on`, `withoutAddress` and `how`: whether Nectar emails bills itself, and how many customers have no valid billing email |
| `cardsToLink` | `customers`, `how` and `list`. Each row holds the `account_ref` and `stripe_customer_ref` that `collection.customer.bind` takes, with `customerId` as its `customer`. `collection.customers.bind` links many at once. `paysByInvoice` is true for a customer who pays Stripe's bills by transfer today: link their old card only if they agreed to pay by card |
| `noWay` | Every customer without a way: `customer`, `customerId`, `due`, `totalCents`, `why` and `do` |

`shadow/check` also returns `started`, the subscriptions that started here and
have no issued bill yet. Each `ready` and `started` row has `customerId` and
`payBy`, a list of `saved_card`, `pay_page` and `bank_transfer`: empty when there
is no way, null when nothing is due.

### Prepare an offer and its payment link

`proposal.create` with `kind: "amendment"` and `payload.payment_link: true`
prepares something new to sell. It writes no product, price or link.

| Field | Use |
| --- | --- |
| `name` | Required. The link's name in Nectar. |
| `kind` | `subscription` (default) or `one_time`. |
| `max_uses` | Optional limit on completed and in-progress signups. |
| `new_product` | Subscription only. `code`, `name`, `kind` (`flat` or `seat`), `unit_amount`, `taxable`; optional `description`, `nickname` (`Monthly` by default), `quantity`, `features[]`, `interval` (`month` by default, or `year`) and `billing_timing` (`arrears` by default, or `advance`). `unit_amount` is the price for one interval, in US dollars. |
| `new_price` | Subscription only, in place of `new_product`: another price for a product already in the catalog, such as its yearly plan or a new price for new buyers. `product` (ID or code) and the price fields above, without `code`, `name`, `description` and `features`. Existing subscriptions keep their price. Deactivate the old link to stop new signups at the old price. |
| `prices` | Subscription only, in place of `new_product`: `[{"price":"PRICE_ID","quantity":1}]` from `catalog`. All monthly or all yearly. A yearly price needs `months` in whole years. |
| `seats_min`, `seats_max` | Optional, for one `seat` price. The buyer chooses the number of seats within this range on the page. `quantity` is the number the page opens with. |
| `months`, `auto_renew`, `notice_days`, `uplift_percent` | Required for a subscription. The term length and what happens when it ends. |
| `automatic_charges` | Subscription only, optional. `true`: the buyer must authorize [automatic charges](#automatic-charges-from-signup) to sign up. Left out or `false`: no later debit is authorized. |
| `trial_days`, `promotion_code` | Optional for a subscription. |
| `start_within_days` | Optional for a subscription, 1 to 366. The customer may choose a first service day up to this many days ahead, so nobody pays here for days they already paid for elsewhere. Without it, service starts on the day of signup. |
| `amount`, `description`, `taxable` | Required for `one_time`. |

Nectar computes the subtotal, tax and total from the reviewed tax policy and
refuses totals sent by the caller. Leaving out a tax or renewal choice is
refused: ask the company, and do not assume one.

```sh
curl -X POST "$ORIGIN/api/nectar/proposal.create" \
  -H "Authorization: Bearer $NECTAR_KEY" -H 'content-type: application/json' \
  -d '{"kind":"amendment","title":"Pro plan at USD 49","payload":{"payment_link":true,"name":"Pro signup","new_product":{"code":"pro","name":"Pro","kind":"flat","unit_amount":"49.00","taxable":false,"features":["reports"]},"months":1,"auto_renew":true,"notice_days":7,"uplift_percent":"0"}}'
```

A yearly plan of the same product, for one to ten people, sends this instead of
`new_product`: `"new_price":{"product":"pro","kind":"seat","unit_amount":"490.00","taxable":false,"interval":"year","billing_timing":"advance"}`
with `"seats_min":1`, `"seats_max":10`, `"months":12` and `"notice_days":30`.

A trial is free. Billing and the term start on the day it ends, so the first
bill is for a whole month or year. A buyer who cancels inside the trial keeps
access until it ends and is never billed.

Nectar emails a buyer once after the signup with what they agreed to, and once
more a week before a longer trial ends. The approver of the link reads both
texts first; a link approved before 0.1.43 sends neither. Each email has a link
that cancels with one confirmation and no sign-in: inside the trial at its end,
later at the end of the paid period. The link in an earlier email keeps working.

`payment_link` must be exactly `true` and only `amendment` takes it; anything
else is refused as `invalid_payment_link`. Send an
[`Idempotency-Key`](#openapi-idempotency-keys-versions-and-list-cursors-dev-002)
so that a repeated request returns the first proposal. Without one, a repeat
prepares a second proposal, and each would need its own approval.

The owner approves with `proposal.decide` after a fresh second factor. A
proposal is decided once: if the reply is lost, read `proposals/ID`. A repeat
answers `already_decided` and creates nothing.
Approval creates the product, its first price, the granted features and the
link together, or nothing. A subscription offer needs `confirm_single` from a
sole approver. When another owner or finance member exists, the link stays
closed until that person approves it with `payment_link.approve` and the owner
activates it. A link authorizes no later debit, unless its offer has
`automatic_charges: true` ([automatic charges](#automatic-charges-from-signup)). An offer keeps the Stripe mode
of the key saved when it was prepared, shown as `impact.offer.mode`: `test`
takes no real money, `live` charges real cards. See
[live payment links](#live-payment-links).

A link with `start_within_days` takes the first service day in its address.
`?renews=2027-01-20` names the day on which the customer's old service charges
next. If that day is today or past, the old service has already charged it, so
the page offers the same day one month later, or as many months later as it takes.
`?start=2027-01-20` names the first day itself. The page shows the day in its
terms and the customer can choose another within the limit. A day outside it
answers `payment_link_start_out_of_range`, and a link without the setting
answers `payment_link_start_not_offered`. The subscription's `start_date` is the
day the customer accepted; its first bill is due then, not before.

Afterwards `proposals/ID` adds `paymentLink`: `url`, `mode`, `status`, `uses` and up to
20 recent `signups` with `customer`, `externalId`, `subscription`, `invoice`
and `payment`. `status` is `active`, `pending_second_approval`, `rejected`,
`inactive`, `full`, `paid`, `terms_changed`, `live_off` (live links are off) or
`other_mode` (made for the other Stripe mode; prepare it again). Only `active` opens for a buyer. A null
`payment` means that signup has no confirmed payment. When the buyer's address
already belonged to a customer, the finished or refused signup also carries
`existingCustomer` with that customer's ID, `refused` and `next`.

A signup in progress holds its place under `max_uses`, so on a link with that
limit the Stripe page stays open for one hour. Within minutes of Stripe
confirming that the page expired unpaid, the place is free again and the buyer
can start anew. A buyer who finished on Stripe in time keeps the place and can
return for the rest of the day.

When Stripe refuses the buyer's details, the start answers 400 `payment_link_customer_refused`, keeps
nothing the buyer typed and frees the place at once, so they can correct the
details and start again. When Stripe refuses the company's own key or account,
the start answers 503 `payment_link_provider_refused` and frees the place too;
that is for the company to put right, not the buyer. A signup whose answer from Stripe never arrived keeps
its place for a day while the buyer can still check it. If no Stripe page was
asked for by then, the place is freed and what the buyer typed is removed.

#### Live payment links

Live links are off until the owner turns them on, also when a live key is
saved. `nectar.setup.status` reports `livePaymentLinks`: `on`, the Stripe
`account` that receives the money, and `missing`, the steps left with who takes
each and where. An agent can read this and cannot change it.

The owner opens `/app/payment-links/live` after confirming a second factor
within 15 minutes, reads which Stripe account receives the money and confirms
that real cards will be charged. The same two owner-session actions exist as
`payment_link.live.enable` (`account_ref`, `confirm`) and
`payment_link.live.disable` (`confirm`). No credential can call them.

- While off on a live key, links and approvals answer
  `payment_link_test_mode_required` and nothing reaches Stripe.
- A link or offer from the other mode answers `payment_link_mode_changed` or
  `proposal_stale`. Changing the key never changes a link's mode.
- Stripe's page places a hold on the buyer's card. Nectar takes the money when the
  buyer returns, when Stripe's webhook arrives or at the next minute's job,
  whichever is first. It takes one payment for each link and email address within
  a day, and releases the hold of any other one. A payment made after the link or
  the live switch was turned off is released too. A released attempt has status
  `expired` and `notCharged`: `already_paid`, `link_off`,
  `invoice_changed` or `released_at_stripe`.
  A refused second subscription signup has `existing_customer`.
  A hold that Nectar cannot reach for about seven days lapses and takes nothing.
- A buyer who wants the same thing twice in a day sends `repeat` with
  `/pay-links/ID/start`, or ticks the box on the page. An address that differs
  counts as another buyer. A first payment that Nectar refunded in full does not count.
- `payment_link.deactivate` closes the link's open Stripe pages and answers with
  `unfinishedCheckouts` for that link.
- Turning off closes every live link and expires its open Stripe pages, up to 200
  at once.
  `unfinishedCheckouts` counts pages Nectar could not confirm closed and
  payments it has not recorded yet; it retries each minute while the key is
  saved. The owner reads the current number on `/app/payment-links/live`. Payments already taken are still
  recorded, shown and refundable. Turning on again reopens no link: the owner
  activates each one.
- A changed key or Stripe account turns live links off, and so does losing the
  owner who turned them on. Turn them off before you replace the key: an open
  Stripe page can be closed, and its payment taken or released, only with a key of
  that account and mode. With the old key gone, nothing is charged on it.
- Links, signups, subscriptions, `changes`, receipts, payments, `lastCharge`,
  refunds and refund proposals carry `mode`.
  With a live key, or once a live payment exists, billing totals and reported
  company numbers leave test payments out, and `testPayments` says so.
- Starting a link answers the same for every email address, so it does not tell
  who is a customer. A one-time purchase by an existing address becomes its own
  customer record, and the first customer keeps the portal sign-in. To avoid that,
  use [the invoice's pay page](#take-a-one-time-payment-from-an-existing-customer). A second
  subscription signup with an existing address is refused with
  `payment_link_existing_customer`, only after the buyer has saved a card. A
  record that is only a one-time purchase does not count: with no subscription
  and no other bill, it never holds up a signup, and the portal sign-in goes to
  the other customer with that address. Both records stay.
  Within a minute Nectar closes another page the same buyer left open for a link
  they have paid.
- An invoice keeps the tax and total the buyer accepted, also when the tax
  policy changes while they pay. A payment that was refunded or disputed before
  Nectar recorded it is recorded in full; its refund or dispute follows.
- The switch covers payment links and the
  [automatic charges](#automatic-charges-from-signup) buyers authorized through
  them. A live subscription link saves a real
  card. A collection, trial charge or prepaid top-up that is then separately
  confirmed for that customer takes real money, also after live links are off.
  Other automatic collection, card changes by customers, part payments and bank
  transfers work in test mode only.
- This is proven only against a simulated Stripe. First buy once through a test
  link on the company's own Stripe account with an `sk_test_` key. Then, as the
  first real proof, the owner buys one small item through a live link, checks it
  in Stripe and in Nectar, and refunds it.
  [What to check](https://github.com/just-every/run-nectar/blob/main/OPERATIONS.md#live-payment-links).
- Add a live-mode Stripe webhook to `/api/nectar/stripe/payment-events` and save
  its secret as `STRIPE_WEBHOOK_SECRET`. Select these events: `payment_intent.succeeded`,
  `payment_intent.processing`, `payment_intent.payment_failed`,
  `charge.succeeded`, `charge.failed`, `charge.refunded`, `refund.created`,
  `refund.updated`, `charge.dispute.created`, `charge.dispute.updated`,
  `charge.dispute.closed`, `payout.created`, `payout.updated`, `payout.paid` and
  `payout.failed`. Nectar records link payments without
  it, and learns of disputes and refunds made in Stripe only through it.
  These answer 200 with a reason in `ignored`, record nothing and alert nobody:
  a Stripe customer Nectar never had (`not_a_nectar_customer`), a payment or
  dispute on a bill Stripe Billing sent (`billed_in_stripe`; settle it in
  Stripe), and an event type Nectar does not use (`event_type_not_used`).
  One exception: if Stripe Billing took money for days in which a moved-in
  subscription also runs here, one follow-up task for that Stripe invoice asks
  a person to compare both sides. It does not claim a double payment.
  Later refunds and disputes in Stripe update the same task.

`GET tasks` gives such an open task `bothSides`, read anew each time, to a reader
of invoices and payments. A closed one has the same fields as `sinceClosed` when money came
in after it was closed, or when a bill here still asks for those days. `state` is one of:

| `state` | Meaning |
| --- | --- |
| `disputed` | A bank has yet to decide on a payment of either side, or on another Stripe invoice for the same days: give nothing back and collect nothing more |
| `charge_unresolved` | A card charge here has no answer yet, so it is not known whether the customer paid here |
| `refund_unresolved` | A refund or credit here is pending or unconfirmed. Check its outcome before collecting, refunding or crediting |
| `not_billed_here` | Nectar has issued no bill for those days, and the next bill run can |
| `not_running_here` | The plan ended here before those days, as when a move is taken back: no bill run will bill them |
| `draft_here` | Only a draft covers them |
| `unpaid_here` | Nectar's bill for them is not paid |
| `both_paid` | Both sides hold money for them |
| `closed_here` | Nectar's bill is settled and holds no money |
| `returned_there` | Stripe holds none of its money any more: refunded, or taken back by the bank |

`stripe` holds Stripe's invoice: `paidCents`, `refundedCents`, `lostCents` (what the
bank took back), `dispute` (`open`, `lost`, `closed` with the money kept, or `null`), the
`shared` days (one entry for each unbroken period; `to` is the day after the last), and `whole`, which is `false` when
that invoice also holds other lines or days. `sharedCents` of `linesCents` is on
lines that reach into the shared days, before tax and discounts. `here` lists
Nectar's bills for them, with `receivedCents` after `returnedCents` including
reversals. `carried` names the earlier bills that received the customer's money for credit used
on this one (`invoice`, `number`, `cents`): it is money, already counted once there. `creditedCents` separately counts credit given on that bill for later
bills, even when already used. A cash refund's credit note adds nothing to it.
`chargeUnresolved` and `refundUnresolved` still apply during a dispute. `onNoBill` is
unallocated payments by currency, including any deliberately kept separate.
For each bill in `here`, `moneyHeld` flags a collection hold for undecided funds.
Read [the invoice](#review-money-held-for-a-bill) for the individual decisions. `finding` and `next`
say it in words. End, charge or refund nothing on the title alone. An automatic
charge of a bill in `here` [waits for the owner](#an-automatic-charge-that-waits-for-the-owner), also after the task is
closed. Stripe's own schedule goes on. [Pause schedules and check both histories before switching](docs/move-in.md#before-switching-from-stripe-billing).

`changed` says in words what came in since the task was last closed, or is `null`. `closes` on
the task lists every time it was closed: `at`, `by`, `outcome` and `held`, what Stripe and Nectar held
then (`null` for a close before Nectar kept it). `sinceClosed.opensAgain` is `true` when the next
daily run opens the task.

`task.complete` closes the task. Send `basis` from the `bothSides` you read: if anything changed
since, it is refused with 409 `comparison_changed` and nothing is closed. A close settles the money
both sides held then. The daily run opens the task again, once for each change (`task.reopen` in the
audit, with `changed`, `before` and `after`), when both sides hold money and some of it came in or came
back later: a payment, credit from a paid bill, a refund that failed or a dispute that ended without a
loss. It waits while a bank decides. Goodwill and money that leaves open nothing. `outcome` still says
what it was last closed with. Closing does not settle a bill: `compareWithStripe` in
`GET card-charges` stays `true` while the bill asks for days Stripe holds money for.

Example contract terms, with a `prepare` credential:

```sh
curl -X POST "$ORIGIN/api/nectar/proposal.create" \
  -H "Authorization: Bearer $NECTAR_KEY" -H 'content-type: application/json' \
  -d '{"kind":"amendment","title":"Renewal discount","payload":{"subscription":"SUB_ID","kind":"discount_percent","value":"20","effective_from":"2026-09-15"},"evidence":{"clauses":[{"quote":"…reduced by twenty percent (20%).","reference":"Order form §2"}]}}'
```

Example refund. Take the line ID and exact wording from `invoices/INVOICE_ID`:

```sh
curl -X POST "$ORIGIN/api/nectar/proposal.create" \
  -H "Authorization: Bearer $NECTAR_KEY" -H 'content-type: application/json' \
  -d '{"kind":"amendment","title":"Refund duplicate September charge","payload":{"invoice_refund":true,"invoice":"INVOICE_ID","amount":"49.00","destination":"original","reason":"Charged twice for September","explanation":"Two invoices billed the same September plan.","subject":"Your refund","body":"The exact message the customer receives.","citations":[{"line_id":"LINE_ID","source":"/app/invoices/INVOICE_ID/lines/LINE_ID","quote":"exact words from the line description"}]}}'
```

`usage/inspect?period=YYYY-MM` gives each metered subscription’s start (inclusive) and end (exclusive) in the billing timezone. Per meter, `billed` counts records taken by an issued bill or an approved correction. `unbilledFromEarlierPeriods` counts unbilled source records before the period, including predecessors from before service started. These counts omit known voids.

An erased subscription has `erased:true`. An ordinary meter still shows a sum in `total`. A calculated metric has `total:null` and `exact:null` because erasure removes the properties needed to calculate it. Its `events` and `quantity` give the count and plain sum of the source records in the period, including billed records. Several metrics can share one source. Do not add their counts together or use this sum as a time-weighted quantity.

Erasures through 0.1.48 can leave an event’s effective status unknown. `uncertainRecords` on a meter and `uncertainFromEarlierPeriods` on a subscription count the affected records already included in the respective figures. Both fields are omitted when zero. An affected `unattributed` event has `effective_status:"unknown"`, as in the usage CSV.

`usage/inspect` also includes daily `controls` with expected and ingested counts and exact quantities, differences, acknowledgement and basis. A mismatch blocks invoice approval even with the generic exception checkbox. Replaying missing usage or acknowledging the exact difference clears it on re-preparation. Changes after invoice approval invalidate issue.

### Automatic charges from signup

With `automatic_charges: true` the owner approves one rule with the link: each
issued invoice of a subscription bought through it is charged to the card the
buyer saves at signup, and nobody confirms each charge. The offer's `approval`
text and the proposal page state it, with the number of attempts and days from
the owner's default retry policy. They stay fixed for that link.

- The buyer reads the exact words beside a required box of its own, and Nectar
  keeps them with the signup. `GET /pay-links/ID` returns them as
  `automaticCharges`; `POST /pay-links/ID/start` then needs
  `automatic_charges: true`. Signing up charges nothing.
- The minute job charges each issued US dollar invoice once, for what it still
  owes: the chosen seats, monthly or yearly, and after a trial the first whole
  period. A buyer who cancels inside the trial gets no invoice and no charge.
  Issuing an invoice still needs a person, or the owner's
  invoice automation policy (`invoice.automation.prepare`). That policy leaves a
  draft with an exception for a person: look at **Billing** after each billing
  day, because an unissued invoice is not charged.
- A declined charge is tried again within the fixed limits. Some declines, such
  as a stolen card, are never tried again. The customer gets one email for that
  invoice at the first decline, without a person: what is owed, the day of the
  next try, and where to use another card. The approver of the link reads these
  words first; a link approved before 0.1.43 sends none. With `payment_failed`
  set to `processor` Nectar leaves this email to Stripe. Reports work as for any
  other automatic collection.
- An open dispute or a hold on the invoice makes the charge wait. So does money
  the company holds for the customer and has not used, such as an invoice paid
  twice. A person uses it on the invoice (`balance.apply`), and Nectar charges
  what is still owed. If the person keeps it apart instead, or Stripe Billing took
  money for the same days, the charge
  [waits for the owner](#an-automatic-charge-that-waits-for-the-owner).
- When a charge's answer is late and another payment settles the invoice first,
  the charged money becomes the customer's credit. Use it or return it.
- One card is covered: the one saved at signup, or the one the customer put in
  its place. They replace it themselves under **Payment methods** in the portal:
  they agree to the same terms for the new card, enter it on Stripe, come back
  and confirm. Charges go on with it, and it also pays an unpaid invoice the old
  card did not, within the same number of attempts and days. Nobody at the
  company prepares or approves this. It works for test and live links.
- When the default card was changed any other way, such as in Stripe, or an
  invoice was issued more than 14 days ago, Nectar does not charge. The invoice
  shows why. A new card saved in the portal starts the charges again; otherwise
  a person collects.
- The customer stops it under **Payment methods** in the portal or on the
  signup's return page. The owner stops it on the subscription's page or with
  `standing.collection.withdraw` (`subscription`, `confirm`) after a fresh second
  factor; no credential can call it. A stop is final for that subscription and
  ends scheduled retries. A payment already started may still complete.
- Deactivating the link stops new signups only. Turning live links off, or
  losing the link's approval, pauses the charges until it is restored.
- A restored archive carries no authorization. Its customers sign up again.
- This is proven only against a simulated Stripe.

## Invoice terms and fields (`INV-004`, partial)

`business.configure` accepts optional `invoice_fields`, a name/value object for business-wide invoice fields. `customer.create` and `customer.update` accept optional `invoice_settings`; omission preserves the saved settings on update, and an object replaces them. For example:

```json
{
  "invoice_settings": {
    "paymentTermsDays": 45,
    "poRequired": true,
    "poNumber": "BUYER-42",
    "memo": "Please quote our purchase order.",
    "customFields": { "Cost center": "Research West" }
  }
}
```

Customer terms accept 15, 30, 45 or 60 calendar days after actual issue, or null to inherit the business default. Required PO may be saved empty while unresolved; recurring and standalone approval/issue then refuse it as a blocking `po_required` exception. Each business/customer field map has at most twenty names (1–80 characters) and string values (up to 500); the customer's value wins an identical business field name. Outside a reverse charge, a customer's tax number is printed only when it is also such a field, for example `VAT number`; an agent cannot propose that change. PO is at most 120 characters and memo at most 1,000.

The resulting `calculation.inputs.invoiceContent` is included in the draft fingerprint and retained on the issued invoice and bill-run JSON export. New settings invalidate pending approval inputs, so prepare again; issued calculation inputs and due dates never change. Existing issued invoices without these inputs do not gain a reconstructed snapshot. Current rendering is operator review; branding/remit-to, hosted/PDF/email and hidden customer usage detail remain open.

An AGENT-006 setup may include `invoice` with the same settings plus a required exact source `quote`. The reviewer sees each quoted setting, unresolved PO or mismatched source terms prevent approval, and a different human approver installs the settings with the setup in one transaction. Every service-period preview returns `assumedIssueDate` (the service-period end), `dueDate` and `invoiceContent`; issuing then gives those same figures and content. Issuing later moves the due date by the same calendar-day difference.

## Purse invoice status (`AR-005`, partial)

`invoice.purse.submit` and `invoice.purse.refresh` accept `invoice` and
`supplier_link` from a signed-in member with invoice read, approval and
receivables capabilities. The link comes from the buyer's authorized Purse
purchase order. Before sending a positive, wholly unpaid, single-line issued
invoice PDF, Nectar checks the configured buyer's customer external ID and the
saved PO number, currency and unit price.

Both return `status` and `checkedAt` (Unix milliseconds, or null while awaiting
confirmation). An existing submission is checked without a second upload.
After an explicit upload rejection and a fresh authorized read that finds no
invoice, Nectar returns `purse_submission_rejected` and allows a new attempt. A
matching portal status is also shown as `purse` on the member's invoice read.
Refresh uses the original supplier link. Nectar keeps its digest for matching and
records the portal's status separately from local payment allocations.

## Quantity pricing (`CAT-002`)

`price.create` keeps `kind: "seat"` or `"unit"` and accepts `pricing_model`:
`graduated`, `volume`, `package`, or `stair_step`. Supply `tiers` as an array
of `{up_to, unit_amount, flat_amount}`. All quantities and dollar amounts are
exact decimal strings with at most six places; the final `up_to` is `null`
(no limit), earlier limits increase strictly and are inclusive. Omit the
simple `unit_amount` field when supplying a model.

Graduated pricing charges each occupied band's units and optional flat fee.
Volume pricing charges all units at the band reached, plus its optional fee.
Stair-step pricing charges only the band's required `flat_amount` (unit rate
is omitted or zero). Package pricing uses one unlimited tier and a positive
`package_size`: it charges whole blocks, rounded up, plus the optional fee.
Zero units activate no band or fee. Tier sums remain exact until the invoice
line is prorated and rounded once. Seat quantities may be zero for these
models. A scalar contract price override is refused for a tiered price;
create an immutable price version with the agreed tiers instead.

```json
{"product":"PRODUCT_ID","kind":"unit","meter":"api_calls",
 "pricing_model":"graduated","tiers":[
   {"up_to":"1000","unit_amount":"0.002","flat_amount":"0.006"},
   {"up_to":null,"unit_amount":"0.0014","flat_amount":"0.006"}]}
```

The catalogue returns parsed `pricing` terms. Invoice lines expose the exact
band quantities, rates, fees and amounts in `evidence.tiers`, with the exact
sum and proration used for final rounding. The catalogue and invoice screens
show the same breakdown. Modeled invoices record a separate calculation rule
version; existing simple-price inputs and issued invoices retain their rules.

## State exemption certificates (`TAX-002`)

`customers/ID` includes state exemption claims, certificate metadata and reminder history. Documents download privately from `/app/certificates/ID`. The operator collects and an approver validates the document, identity, state and dates; Nectar records this attestation, not an automated legal certification. Once any state is claimed for a customer, only a validated certificate covering the entire service period exempts that state; other states are taxable. A missing or expired claimed document blocks invoice approval. Certificate evidence is fingerprinted with the calculation, so a changed basis invalidates approval and issued evidence never changes. The original reference-only exemption remains the `NEC-02` mode for customers without state claims.

After the owner enables certificate mail, the daily 14:00 UTC cron checks dates in the billing timezone, requests missing/expired documents and sends one reminder within 30 days of expiry. It uses configured Base mail. Status distinguishes provider acceptance, local suppression and failure/uncertainty; acceptance is not mailbox delivery. Sending/uncertain records stay visible for investigation rather than risking duplicate notices.

## Credit approval slice (`GOV-002`, partial)

The owner sets the credit threshold on an issued invoice. A direct `credit.issue` above it refuses even for the owner. `credit.prepare` saves the amount, reason, preparer, balance and policy revision; `credit.approve` requires another person above the threshold, rechecks the exact balance and policy, and atomically issues one numbered credit and closes the request. A duplicate, changed balance or changed policy refuses; prepare a new request. Credits at or below the threshold still need one authorized person. The threshold is in US dollars and is never compared with other money: when one is set, a second person decides every credit in another currency, and the Support limit covers US dollar invoices only. Each credit note saves the amount before tax and the tax it gives back, in the invoice's own ratio (`beforeTaxCents`, `taxCents`); the last credit takes the rounding remainder. Notes issued before this was saved keep an unknown tax. Refunds and write-offs remain outside the completed governance slices; price and policy approval doors are described below.

### Credit limits hold for a day

`two_person_above` and `support_limit` count what one person or agent gave the
same customer in the last 24 hours: credits, goodwill and write-offs together,
in the bill's currency, with the piece being asked for. Above the limit the
answer is `second_approver_required` (409) or, for Support,
`exceeds_support_limit` (403), with `detail`:
`{lastHours: 24, currency, givenCents, amountCents, limitCents}`. `givenCents` is
the sum so far; `limitCents` is null for a currency other than US dollars.
`givenLastDayCents` on `invoices/ID` is the reader's own sum for that bill's
customer. A piece that two people decided counts for neither. What an agent
prepared counts for the agent, and for the person who approved it alone. Do not
split an amount: ask for the second person. Voids, refunds, returned payments,
balance returns and their credit notes are measured one by one. With no limit
set, nothing is counted.

## Returned wires and checks (`PAY-004`)

`payment.return` records money the business already sent back after a wire,
check or other payment was applied to an invoice. Nectar sends nothing. The
invoice stays settled; a numbered credit reverses the amount and its share of
the tax, and the cash refunds report shows the return on `returned_on` with
the bank `reference`. The credit note carries that day too (`creditDate`), so
the books of its month agree. If that month is closed in Nectar, the credit
belongs to the first open one, and `nectar.books.send` sends the money and the
credit on that same day, with the day it left in the reason. Repeating a reference
for the same payment returns the first record, also when two people send it at one
moment. The same amount already returned out of this customer's balance under that
reference answers `409 return_reference_exists`. A payment a processor collected, whose reference starts with
`stripe:`, is refused as `processor_refund_required`: refund it there. A return
shows among the invoice's refunds with `mode: null`. While it waits for the
second person its `delivery` is `unconfirmed`, because the money has already left.

A card payment a person recorded, such as one taken on the desk terminal, is
returned the same way in every currency once it is refunded at the card company.
Send the card company's own refund reference. `evidence` in the answer says what
the record rests on: a person's word, not the card company's. The same refund is
counted once if the card company also reports it to Nectar:

| The card company's report | What Nectar does |
| --- | --- |
| Arrived first | `payment.return` answers `processor_refund_not_credited`, or `refund_already_credited` once it has its credit. `credit.issue` credits it, on the card company's evidence. |
| Arrives later, with the reference you recorded | It joins the recorded return: one cash refund, one credit. |
| Never arrives | The person's record stands. |

If Nectar itself started a card charge for that invoice, a report will come, so
any reference that is not the card company's `re_` or `pyr_` refund ID answers
`card_refund_reference_required`.

The return can be in any currency Nectar bills in. Its amount, credit and tax are
in the invoice's currency, and the credit lowers the **Invoice tax** report of the
month of its `creditDate`. The cash refunds report is in the company's own currency when
it uses only one. With several it is in USD at the rate recorded for
`returned_on`, and answers `daily_rate_required` until `currency.rate.record` has
that day's rate. The second-approver limit is a US dollar amount and is never
compared with other money. While it is set, every return in another currency
waits as `pending` with `needsSecondApprover: true`, as a credit or a refund does,
until a different person approves it. `nectar.refund.status` answers in the
invoice's currency.

When a check bounced and the customer still owes, record the return, then bill
again with a new one-off invoice under a new reference. A recorded return is
permanent, like the credit it issues.

## Money in the customer's own currency

Write-offs and recoveries, goodwill, returned balances, plan changes, usage
corrections, voids, refund credits and parent accounts work in every currency
Nectar bills in: USD, CAD, EUR, GBP, AUD and NZD. Each amount is in the
customer's currency, and the answers name it in `currency`. A plan change and a
usage correction use the tax saved on the original invoice.

| Case | What Nectar answers |
| --- | --- |
| A write-off of an invoice with VAT or GST | `taxCents` is the tax inside the amount. `reports/tax` and `reports/tax-sources` fall by it in the month of the write-off and rise by the recovered part in the month of the recovery. `taxNote` says what to check before a tax return. The bad-debt journal keeps the amount with tax. US sales tax is not changed by a write-off. |
| The owner set `two_person_above` | It is a US dollar amount, never compared with other money. Every write-off, goodwill, balance return, credit, usage credit, void, refund credit and returned payment in another currency then needs a second person (`second_approver_required`). For an ordinary credit, one person sends `credit.prepare` and a different person issues it with `credit.issue`. |
| A parent and a division billed in different currencies | `hierarchy_currency_mismatch`, with both currencies in `detail` |
| Records in two currencies in one request | `currency_mismatch`. Nectar never converts or adds them. |
| A card refund sent by Nectar | `invoice.refund.preview` and `invoice.refund.execute` work in the invoice's currency for invoices without tax. With tax they answer `invoice_refund_provider_tax_required`: refund it in the processor, then credit it with `credit.issue`. |
| Prepaid credit, a card saved during a trial, an ACH payment, in a currency other than USD | `currency_path_not_supported`; `next` names what to do instead |

## Refunds made in the processor (`PAY-004`)

A refund made in the processor, such as one on a taxed invoice, reaches Nectar
as confirmed cash. `reports/refunds` shows it at once. Revenue and tax stay as
issued until a person issues its credit, because a credit needs the company's
approval.

`GET /api/nectar/revenue-journal` and `GET /api/nectar/revenue` answer with
the refunds that belong to the months read. When there are none, these fields
are left out:

| Field | Meaning |
| --- | --- |
| `refunds[]` | `reference`, `date`, `invoiceId`, `number`, `customerId`, `amountCents`, `beforeTaxCents`, `taxCents`, `mode` (`live`, `test`, or `null` when no card was verified), `credited`, `creditId`, `creditNumber` and `revenuePeriod`, the month the credit counts in. Amounts are negative. |
| `refundsNotCredited` | `count`, `amountCents`, `beforeTaxCents` and `taxCents` of refunds that would still change these months. Above zero, their revenue is not final. |
| `next` | On a refund without a credit: the exact request for a person with approval. |
| `blocked` | Why a refund cannot take a credit yet; `next` then says what to settle first. Its split may be unknown (`null`). |

`credit.issue` with the `invoice`, the refund's full `amount`, a `reason` and
its `refund` reference issues one numbered credit. `refund` can be left out
when the amount is more than the invoice owes and matches one refund. The
credit takes its share of the invoice's tax, never more than was charged. It
is dated the day the money went back. If that month is closed, the credit, its
tax and its revenue belong to the first open month, with `adjustedFrom` naming
the original. The invoice stays settled and no money is sent. Repeating the
request with `refund` returns the same credit with `replayed: true`. Above the
owner's credit limit, use `credit.prepare` with the same fields and
`credit.approve` by another person.

Refunds Nectar sent and returns recorded with `payment.return` already carry
their credit, so they are listed as credited and cannot be credited again. If
the processor fails a refund after its credit was issued, the cash leaves
`reports/refunds`, the credit stays, and `blocked` reads
`credited_refund_failed`: the customer is still owed that money. A later refund
of the same amount on that invoice takes over the credit.

Until that credit is issued, `invoice.refund.preview` and every refund request
on the same invoice answer 409 `processor_refund_not_credited`, with the
references in `detail.refundsNotCredited`. The money already went back: credit
it, and request another refund only for more money. In `invoices/ID` and
`nectar.refund.status` the refund appears once its credit is prepared or issued,
with `delivery: sent`. Nectar knows of a refund only after Stripe reports it.

## One-time and standalone billing (`CAT-006`)

Add a charge on a customer record, choosing an immutable catalogue price or entering a custom total. Charges linked to a subscription join its next draft: a bill that holds a price billed in arrears takes the charges dated before that period's end, and a bill wholly in advance takes those dated up to its billing day. Later ones wait for the next bill. Other charges wait for a standalone invoice. Select pending charges and call `invoice.manual` to bill immediately, including a charge linked to a subscription. The standalone invoice has no subscription and uses the normal `invoice.approve` and `invoice.finalise` doors, numbering, declared tax, certificate checks, credits, payment allocation and exports. Custom amounts are approved with the exact invoice inputs before issue. For a standalone invoice, its issue date may start on the service date.

Charge records never change. Issue consumes them in the same transaction as numbering, so another prepared draft cannot bill them again, and immediately billed charges disappear from later recurring drafts. A price retirement does not rewrite a queued charge. The new calculation rule version records one-time lines while unchanged recurring inputs retain their prior rule version. `customers/ID` includes charges and the invoice that consumed each one.

`subscription.addon` requires a named approver, rejects overlaps, retired prices, previous-biller periods and already-issued recurring periods, and records the effective date. The ordinary rating engine prorates the new fixed or seat item and records its exact evidence.

For a member-prepared `price_change` proposal, `proposal.decide` requires a different member for approval, including when the preparer is the owner (`second_approver_required`, 409). Rejection is still available to the preparer. `proposals/ID` exposes `needsOtherApprover` and `needsPreparation` for the current actor. Existing member-prepared price proposals without a saved member identity cannot be approved (`price_proposal_needs_preparation`, 409); reject and prepare again. An agent can prepare but never approve. This rule covers price-migration proposals; the remaining price doors are still part of GOV-002 work.

`GOV-002` also applies to `price_override` amendments through `amendment.decide`, subscription-creation exceptions and member-prepared amendment proposals, and to `change.decide` when `new_price_id` differs from the original item price. The saved preparer cannot approve; another authorized person must. Rejection/discard is still available to the preparer. A legacy pending override or switch without a saved identity refuses approval (`price_override_needs_preparation` / `price_switch_needs_preparation`, 409); prepare it again. Quantity-only changes keep their existing single-person approval. Catalogue revision approval is described below.

Policy preparation doors `credit.policy`, `certificate.policy` and `tax.declare` now return `{request,status:"pending",kind,payload}` without changing active settings. Read `policies` for pending requests and history, and `policies/current` for current credit/reminder settings. POST `policy.decide` with `request` and `decision` (`approved` or `rejected`). A different active owner or finance approver applies the exact stored values. A changed policy revision refuses (`policy_changed`, 409). The preparing owner can confirm alone only when no other active owner/finance approver exists, using a second request with `confirm_single:true`; history and audit record `single-approver`. Without that flag it refuses (`single_confirmation_required`, 409); if another approver exists, self-confirmation refuses even with the flag. Applying a tax declaration clears its owner review; `tax.review` is the owner attestation required before invoice finalisation. An owner who confirms alone can give it in the same request with `tax_reviewed:true`, which is recorded as its own `tax.review` audit entry; the settings page does this. With another approver, or for another kind of policy, the flag is refused (`unexpected_input`, 400).

`price.create` publishes a product's first price (v1) and returns `{id,version}`. Later versions return `{request,status:"pending",version}` without creating an active price. `catalog.priceRequests` contains the exact normalized terms, status, stale flag and `singleAllowed` for each saved request. POST `price.decide` with `request` and `decision` (`approved` or `rejected`) to publish or reject. A different active owner/finance approver publishes; if no other active approver exists, the preparing owner must send a separate explicit `confirm_single:true`. Approval returns the new price `id`, `version` and recorded `mode`. A published competing version refuses (`price_request_stale`, 409), and repeat decisions refuse (`price_already_decided`, 409). Caller-supplied replacement terms cannot change the saved request. Both modes record immutable history and audit; pending requests protect imported products/meters from move-in undo.

## Reports and calculation sources (`RPT-003`)

`GET /api/nectar/reports/{metric}` accepts `mrr`, `billings`, `ar` or `collections`, optional `period=YYYY-MM` and `customer=<id>`. AR is always current; its optional `bucket` is `current`, `1-30`, `31-60`, `61-90`, `90+` (URL-encode `+`) or `overdue`. Responses publish their definition, period, integer-cent total, source entries and operator-screen links. All doors require the read capability. These reports count whole months: `from` and `to` answer `400 report_takes_a_month`. [What came in between two days](#what-came-in-between-two-days) has a read of its own.

`normalized-mrr` and `normalized-arr` are separate month-end simple fixed and seat contract reports in the company's one billing currency (`currency`). They retain full source history before adoption and dated native terms afterward, without changing `mrr` (billed recurring revenue). Each response publishes its exact definition and uninterrupted monthly series; source IDs name subscriptions. Source detail contains typed contracted prices, quantities, billing intervals, active discount percentages, exact rational monthly cents, displayed MRR and ARR, the frozen operand fingerprint and a link to retained source events or native terms. The same report CSV preserves displayed cents and source identity. A moved-in subscription without its Stripe creation event is known from the day it was captured: `series` and `saas` then begin in the first month in which every subscription is known, with `knownFrom.month` and `knownFrom.stillInStripe`, the number not yet started in Nectar. That month opens the balance and names no movements. Earlier months, unresolved price references and unsupported currencies or fixed and seat instruments are refused rather than reconstructed from invoice amounts.

Normalization uses months divided by count, weeks multiplied by 52 and divided by 12 and count, or days multiplied by 365 and divided by 12 and count. Annual fees divide by 12. Percentage discounts apply additively to the original contracted fee after dated overrides and renewal uplifts, with a zero floor; one-time credits and amount coupons are excluded. Each item MRR rounds once to cents, half away from zero. ARR uses twelve times the exact monthly fraction before its own rounding. Trials, native pauses and effective cancellations contribute zero; source active and past-due contracts contribute, including source collection pauses. Other source statuses contribute zero. Tax, metered usage, minimum commitments, prepaid balances, invoice proration, credit notes and refunds are excluded. These fixed conventions can differ from a Stripe account's configured analytics; actual source-report comparison remains owed.

Every current correction kind carries `normalizedMrr.periods`: exact before and after contract snapshots and MRR and ARR deltas for each affected calendar month. Issued-invoice credits and unbilled-usage corrections preserve the contract run rate. Recurring discount and price-override amendments change it during their dated windows; one-time fixed credits do not. Operand fingerprints and localized figures are frozen into the reviewed proposal and its source citations, for the approver and the record. The customer's mail does not contain them. A changed source invalidates approval. Existing human approval and once-only mail custody remain mandatory.

`GET /api/nectar/reports/{metric}/{id}` returns the contributing invoice's signed lines, tax, actual credits and allocations as appropriate. Collections IDs name recorded payments: components are real invoice allocations plus the unallocated remainder, with the original payment evidence. No processor settlement is implied. A noncontributing or filtered-out source is refused.

`GET /api/nectar/invoices/{invoice}/lines/{line}` returns the issued line, parsed evidence, original saved invoice inputs, fingerprint and rule version, and that line's exact saved usage events and quantity sum. The invoice/line/customer relationship is checked. Fixed lines have no usage events; their related metered lines are linked. Later event ingestion or correction does not rewrite the saved calculation. Equivalent pages are under `/app/reports/...` and `/app/invoices/{invoice}/lines/{line}`.

Billed MRR sums issued monthly flat, seat, current-period usage and recurring discount lines by the subscription-period start month, including actual proration; it excludes late usage, one-time fees, fixed credits, credit notes and tax. It is a billed snapshot rather than normalized run-rate MRR. Billings includes original lines and tax by invoice issue month. AR includes current owed balances without allocating payments to lines. Collections includes recorded external receipts in the selected month up to today in the business timezone, and makes each unallocated remainder explicit.

## Invoice lists and expansions (`DEV-002`)

`GET /api/nectar/invoices?limit=100&customer=ID` returns `{data,next_cursor}` (`nextCursor` under version `2026-10-01`) for issued invoices only. `limit` is 1–100 (default 100); customer is optional. Optional `search` matches part of the invoice number (`invoices?search=INV-000004`). Follow with the identical query and `cursor=<URL-encoded next_cursor>` until it is null. Invalid cursors/limits or a cursor used with a changed customer/limit/search are refused. The first request snapshots the immutable invoice-issuance journal. Subsequent pages stay in issuance order within that snapshot, so an invoice issued between requests is excluded even if its draft existed before the first page or its invoice date is backdated. Start a fresh list to include it. All requests enforce the ordinary read capability independently.

`GET /api/nectar/invoices/ID/pdf` returns an issued invoice as the PDF its customer gets, to anyone who can read invoices and payments: the bill lists each payment made on it. It sends nothing and records no delivery.

`GET /api/nectar/invoices/ID?expand=customer,lines.price` returns the customer object in `customer` and immutable price objects in each line's `price`. Without expansion those relationship fields contain ids; a line without a price has null. Expand either relationship independently; unknown paths are refused with `unknown_expansion` (400). Existing `customer_id` and `price_id` fields remain available. The saved calculation, original line amounts and fingerprint are unchanged.
## OpenAPI, idempotency keys, versions and list cursors (`DEV-002`)

- **OpenAPI.** `GET /api/nectar/openapi` returns the OpenAPI 3.1 document for every read door and action to any signed-in member or credential. Each action's body fields are generated from its handler (`node scripts/api-fields.mjs` rewrites `src/nectar/api-fields.ts`; `--check` fails when it is stale).
- **Idempotency keys.** Send `Idempotency-Key: <1–255 printable characters>` with any JSON write. The key belongs to the calling member or credential. Repeating the identical request (same action, version, content type and body) within 24 hours returns the first successful result with `Idempotent-Replayed: true` and runs nothing. A different request under the key answers `409 idempotency_key_reused`; a repeat while the first is still running answers `409 idempotency_in_progress`. A failed write releases its key. An answer with `uncertain: true` may have been done, and what it sends or charges may have gone: do not repeat it, look at the record and at the mail or payment service, and tell the owner. A result shown once, such as a new credential, signing secret, recovery codes or portal session, is stored only sealed under the caller's own `Idempotency-Key`. Stored results are discarded after 24 hours, are never carried by archives or restores, and a GOV-005 erasure redacts the erased customer's personal values from them.
- **Dated versions.** `2026-10-01` is the original shape; `2026-10-20` (latest) names list continuations `next_cursor` (was `nextCursor`). `credential.issue` takes optional `api_version` (default the latest); credentials issued before versions existed are pinned to `2026-10-01`; the owner repins one with `credential.version` (`key`, `api_version`), audited. `Nectar-Version: <date>` answers one call under that version; members' sessions use the header or the latest. An unknown version answers `400 unknown_api_version`. Every answer carries a `Nectar-Version` response header.
- **List cursors.** Every list door (`customers`, `subscriptions`, `changes`, `payments`, `runs`, `proposals`, `audit`, `members`, `roles`, `credentials`, `usage/batches`, `notices`, `tasks`, `policies`, `imports`, `shadow`, `erasures`, `note-members`, `notes/KIND/ID`, `objects/KIND`) accepts `limit` (1–100, default 100) and `cursor`, returning `{data, next_cursor}`; without either it returns the whole list, except `payments`, which returns the newest 200. The cursor continues after the last returned row in the list's current order and binds the path and page size; rows placed before it appear only in a fresh listing, and a cursor whose row has left the list answers `409 cursor_stale`. Other doors refuse paging with `400 not_a_list`.

## Customer notes (`CUS-002`)

`POST /api/nectar/note.add` accepts `kind` (`customer`, `invoice`, `payment`), `record` (the internal record id), `body` (1–4,000 trimmed characters) and optional `mention` (an array of up to 20 distinct active member ids). A signed-in owner or finance member records the note; customer ownership is resolved from the target record, never a caller-supplied customer. The result is `{id: customerId, note: noteId}`. Notes have no update/delete door: add a follow-up. Supplying an id or customer override is refused.

`GET /api/nectar/notes/{kind}/{record}` reads the record's notes. `GET /api/nectar/customers/{id}` includes notes on that customer, its invoices, payments and customer invoice disputes that the reader can access. Both use the existing read capability. `GET /api/nectar/note-members` lets a member with the records capability select active mention recipients. Each note records the server timestamp and author; mention outcomes distinguish provider acceptance, local suppression, failed delivery and uncertain delivery. An uncertain attempt is not automatically retried. Notification links open the signed-in customer or invoice page; payment notifications name the payment reference and link to the customer's notes. For `kind: 'dispute'`, use the customer dispute ID as the record. Dispute mentions link to the exact dispute on the internal invoice page.

`GET /app/exports/customers.csv` requires export capability and contains customer billing details, `currency`, exemption and tax number, `language`, `payment_terms_days` (the company's usual ones where the customer has none), `purchase_order`, `invoice_settings_json` and `contacts_json`, `stripe_customers_json` (the Stripe account and customer linked for card charges) and `goodwill_credit` (credit not yet used), both empty without payments read, `charges_not_billed_json` and `planned_bills_json` (approved bills with a later day, which belong to no subscription), both empty without invoices read, plus `notes_json`, including note contents, author/date, record identity and mention outcomes. Existing installation archives retain both new domain tables through the ordinary export/import path. Operator customer/invoice pages provide the same append-only forms, and customer pages include a payment-note form for each listed payment.

`GET /app/exports/subscriptions.csv` requires export capability and has one row for each subscription item. Beside `unit_amount` and `quantity` it names `currency`, `billing_interval` with `billing_interval_count`, `billing_timing`, `price_name`, the pricing model with its tiers, and `discounts_json`: every approved discount, credit, price override and coupon amount with its dates. A `fixed_credit` comes off one bill; `used_on_invoice` names the bill that has it, and without it the credit is still to come. `billed_through` is the first day of the item no issued bill covers yet, `bill_day` the customer's own bill day, `collection` and `price_provider_ref` what an earlier biller called them. Another biller can bill the same amounts from this file and `customers.csv`.

`GET /app/exports/payments.csv` requires export capability and read access to payments and invoices. Each row is one payment recorded here: date, amount, `currency`, method, reference, the invoices it paid with the part for each (`invoices_json`), `unallocated`, `refunded` and `refunds_json`. `GET /app/exports/earlier-invoices.csv` lists the invoices and credit notes that a move brought from an earlier biller, with their lines, `paid` and `unpaid` as that biller stated them when they were imported.

## Live usage and upcoming invoices (`USE-006`)

`GET /api/nectar/subscriptions/ID/upcoming` requires the existing read capability and defaults to the anchor period containing today in the business timezone. Optional `period=YYYY-MM` chooses the period starting in that month. Invalid months are refused; periods outside the subscription's service dates or owned by the previous biller are refused. Reads write nothing and are never cached.

The response contains exact current-period meter quantities/event ids, earlier unbilled quantities/event ids separately, unused approved one-time contract credits and their applicability dates, and `calculation` with the bill-run engine's exact inputs, lines, tax, exceptions, rating version and fingerprint. Fixed charges cover the full service period while usage includes recorded inputs only, with no forecast of future ingestion. Draft source reconciliation is included. Later input changes produce a new fingerprint and invalidate any older approved bill draft as before. `remainingContractCreditCents` names one-time contract credits, not prepaid credit balances.

An already issued selected period returns `state:"issued"`, its invoice id and immutable saved calculation rather than re-rating unbilled events as a second invoice. Shadow subscriptions return `state:"shadow"`, never an issuable preview. The subscription screen has the same current calculation, a month selector, live usage and approved credits; the Usage screen links each subscription-period to it. Portal parity belongs to PORT-002 and prepaid balance parity to CAT-004 before either ships.

`GET /api/nectar/customers/ID?preview_period=YYYY-MM` also includes `upcoming`: one row per own subscription with its separate anchor period, state (`preview`, `shadow`, `issued` or `unavailable`), exact subtotal/tax/total cents, review exceptions, remaining approved one-time contract credits and a `sourcePath` to the original calculation. Omit the month or leave it empty for each subscription's current business-local anchor period. Issued rows retain saved inputs; outside-service and previous-biller periods have null amounts and an explicit reason. This composition requires the existing customer, subscription and invoice read capabilities; other customer readers receive `upcoming: null`. Erased customers have no preview. The customer screen uses the same rows and month selector. Reading never prepares, approves or issues an invoice and does not combine different subscription periods into a forecast. CUS-001 remains partial for its other record requirements.

## INT-003: team email choices

A signed-in member (including an accountant) reads `GET /api/nectar/notifications` and replaces their own choices with `POST /api/nectar/notification.preferences`: `mentions`, `payment_mismatch`, `billrun_exceptions`, `proposals`, `webhook_failure` and `disputes` are booleans. The HTML form on More uses the same handler. No member-id override is accepted; credentials cannot read or change these choices. Mentions start enabled to preserve existing CUS-002 behavior; the other categories start disabled. `billrun_exceptions` also covers an [approved later bill](#plan-the-later-bills-of-a-sale) that did not go out. Approving later bills turns it on for a person who has never saved these choices; a saved choice is never changed.

Manual payment mismatch means the customer has an issued invoice with a positive current balance and the payment amount equals none of that customer's current invoice balances (after credits and allocations). Drafts and fully settled customers do not trigger it. The payment's alert links to its exact anchor on the customer record. A prepared run with any exception links to that run; a newly pending proposal links to that proposal. The current owner and finance roles receive these three categories only when opted in and still active/authorized. Accountants receive permitted mentions only. New alerts carry the event label and signed-in link, without financial amounts or record content; mention mail retains the note.

The originating write queues each event/member pair atomically. Delivery claims it once, rechecks the member and preference, and records provider acceptance/reference, development suppression, rejection, failure or uncertainty. `accepted` means provider acceptance, never mailbox delivery. Pending unclaimed alerts resume on the scheduled handler; accepted/rejected/failed/uncertain or interrupted `sending` claims never automatically retry. `GET notifications` returns only the caller's recent alert receipts. Mention receipts remain on the note itself. Dispute and webhook-failure event categories remain obligations of AR-003, PAY-004 and DEV-001 before those event capabilities ship.

## DEV-005: metadata revisions

`GET metadata/{kind}/{id}` returns the current map, revision, append-only history and original-record link. Kinds are customer, subscription, price, invoice, payment and credit-note. `POST metadata.write` takes `kind`, `record`, the current numeric `revision` (zero initially), and `metadata`, an object of at most 50 string pairs. It replaces the complete map, keeping every earlier map with server author/time. Keys and values remain exact, including empty keys, whitespace and Unicode. A stale revision returns 409; malformed or oversized maps return 400 without writing. Only owner/finance members with records authority write; accountants and prepare credentials read. Metadata never enters rating inputs or edits immutable financial rows.

`GET objects/{kind}?metadata_key=...&metadata_value=...` lists records whose latest map contains that exact key and string value. The same filter works on `/app/exports/objects/{kind}.csv`; all six kinds have this CSV. Customer/catalog/payment lists and existing customer/subscription/invoice CSVs also support the filter, and original API records project metadata plus metadata_revision. `GET customers?search=...` searches current values on customer-owned record kinds and subscribed prices, as well as customer name/id/email, by case-insensitive substring. Search never uses superseded metadata. The customer screen exposes that search; record screens and Exports link to metadata editors and the collection browser.

The portable installation archive retains every metadata revision. DEV-003 inherits SDK parity and DEV-001 inherits event-time metadata copies in invoice.paid and other relevant payloads before those capabilities ship.

Customer `language` is the tag of a complete translation file (`en` or
`es-US` today). Create defaults to `en`. Update keeps the saved language when
the field is omitted. Unsupported tags return `unsupported_language`.

Set `customer_category_label` (up to 60 characters) in `business.configure` to
expose a customer category. Use `customer_category_edit: true` with an empty
label to hide it. While enabled, `customer.create` accepts `customer_category`
(up to 120 characters, trimmed) and saves it in metadata revision 1 in the
same transaction. A blank or omitted category leaves metadata at revision 0.
Change a saved category with `metadata.write`, preserving other keys in the
replacement map. Use `customers?search=...` for a substring or
`customers?metadata_key=customer_category&metadata_value=...` for an exact
match. Both the search and exact parameters also filter
`/app/exports/customers.csv`.

SUB-003 lifecycle dates use the business timezone and [start, end) intervals. Subscription detail includes append-only `lifecycle`, derived `intervals` and current `lifecyclePolicy`; the subscription CSV includes `lifecycle_json`. Pause bills neither paused service nor paused usage; earlier unbilled usage/fees and contract credits are deferred to resumed service. Cancellation of current in-arrears plans shows full recurring charges less a signed `cancellation_credit` computed from exact earned lines, including discounts; tax uses those signed lines. The existing credit threshold requires another person to approve and issue an invoice above the limit. The saved calculation includes the policy revision, so policy changes invalidate approval. No-credit policy retains the final recurring period, while a later reactivation month only bills active days. Dates touching issued periods are refused. Policy edits use the existing two-person or explicit sole-owner confirmation journal. Future advance-billed cancellations, customer balances and processor refunds remain CAT-001/INV-005/INV-006/PAY-007 obligations.

CAT-007 `price_change` proposals accept `target_price` for an exact active immutable catalogue version (product is inferred; `source_price` optionally limits affected items), or the existing new-simple-price fields. All matching kind/meter items in each selected subscription migrate together; other items and unselected subscriptions are retained. `effective_date` is a business-local date and `timing` is `date` (default) or `renewal`. Renewal means the first monthly anchor on or after the reference, inclusive. Nectar computes `resolved_dates` itself and saves each impact entry’s `effective_date`, subscription label and two invoice previews; caller-supplied resolved dates never control preparation. Approval uses saved dates and exact rating input fingerprints, refuses changed inputs or issued periods, and creates no price copy for an existing target. GOV-002 approval remains mandatory. Future annual-term eligibility/renewal/grandfathering and optional customer notices remain CAT-001/INV-002 obligations.

### Signed commitments and ramps (CAT-003)

`POST contract.prepare` takes `subscription`, exact `revision`, quoted `clause`, and arrays `commitments`, `included`, `ramps`. A commitment has business-local exclusive `from`/`to`, dollar `minimum`, boolean `taxable`. Dates align to the subscription anchor; each explicit window may cover one or several monthly invoice periods. An allowance has `price`, decimal `quantity`, `from`, `to`; it resets each original monthly period and never repeats on late ingestion. A ramp has original `item`, `effective_date`, immutable target `price`, integer `quantity`; all steps for one original item are supplied together. Price kind/meter must match. Preparation returns `{id,contract}` and changes no billing.

`POST contract.decide {contract,decision}` approves or rejects. Only a different active member with approval authority approves; credentials/accountants cannot prepare or decide. Approval checks the saved subscription revision, active compatible prices and issued-period guards, then applies all dated item segments atomically. Approved/rejected signed terms never change. Subscription detail exposes `contracts` and `burnDown`; subscription CSV includes their JSON. Each burn-down window links all issued invoices, with exact earned/true-up contributions. `minimumCents` is the active-day-adjusted minimum; `nominalMinimumCents` preserves the signed amount. `billedCents` is eligible earned plus true-ups, before tax/unrelated fees/credits. Customer portal parity remains PORT-002.

Minimum burn includes fixed/seat/usage after percentage discounts and unused-service cancellation credits; one-time fees/fixed contract credits and other minimum true-ups are excluded. Minimums are reduced for trial/pause/canceled days using calendar-day proration, rounded half away from zero. A positive shortfall is a `commitment_trueup` on the final window invoice (or cancellation final period), with prior issued inputs fingerprinted. Missing earlier monthly invoices block approval. Prior true-ups reduce later settlement after reactivation. Included units are applied chronologically once per price/original period; late usage gets only the unconsumed original allowance. `overage` lines retain `rawQuantity`, `includedQuantity`, `billableQuantity` and original events. Every final line rounds once to cents, before tax.

### Billable metrics and dimensions (USE-002)

Raw `usage.submit` events optionally carry `properties`, up to 30 scalar pairs, with identifier keys up to 60 characters and strings up to 500. Booleans, null and safe integer numbers retain their types; decimal property values use exact strings. Property order does not change replay identity, changed values do. CSV accepts/exports `properties_json`; omitted/empty properties preserve published property-free replay identity. Ingestion accepts source-stream meter codes, never a derived metric version.

`meter.prepare {code,name,unit_label,source_meter,definition}` returns `{request,version}`. Definition fields: `aggregation` (sum, count, maximum, unique, latest, time_weighted), `group_by` (0–5 property names), optional `value_property` (defaults to event quantity), `unique_property`, `entity_property`, `time_unit` (hour/month), and `filters:[{property,operator,value}]`. Filters AND scalar comparisons (`= != < <= > >=`). Or supply `sql` instead of `definition` for the supported grammar below. `meter.preview {request,customer,period}` evaluates a full past calendar month in the business timezone and saves `{preview,period,fingerprint,results}`; each result retains typed `dimensions`, six-place display `quantity`, exact `{numerator,denominator}`, selected `eventIds` and predecessor `contextEventIds`. `meter.activate {request}` requires current records-member authority plus three unchanged distinct month previews for one customer. It atomically activates a new immutable meter with code `code.vN`, returning `{id,code,version}`. Source changes or competing version activation refuse. Catalog exposes requests, previews and immutable meters; read members/prepare credentials can preview, while usage credentials cannot.

A unit `price.create` binding an advanced meter requires `dimensions` with exactly its group-by keys and typed scalar values. Each price keeps its exact meter version. All selected metrics and model prices for a customer's source stream must share its owning subscription; duplicate overlapping version/dimension selections and another subscription's claim refuse. Add-on/reactivation enforce the same boundary. Unit overrides and dated item changes use the actual active intervals; trial/pause/cancellation contribute zero. Included units and all four existing quantity pricing models use the metric's exact rational, never its rounded display. `metric_usage` evidence retains dimensions, aggregation, raw/billable exact quantities, source id, version, plan, active intervals, raw ids and predecessor context. Inspection/upcoming/invoices/report drill-down and CSV preserve these facts.

SQL accepts one aggregate and its projected group keys from `usage_events`: `SELECT properties.model, SUM(CASE WHEN properties.weight >= 1 THEN quantity * properties.weight / 2 ELSE quantity END) AS quantity FROM usage_events WHERE properties.region IN ('us','ca') AND NOT properties.active != true GROUP BY properties.model`. Aggregates: SUM(expression), MAX(expression), COUNT(*), COUNT(DISTINCT properties.key), LATEST(quantity), TIME_WEIGHTED(quantity,'hour'|'month'[,properties.entity]). Expressions support decimal literals, quantity, numeric properties, unary minus, `+ - * /`, parentheses, and CASE WHEN/THEN/ELSE/END in SUM. WHERE supports `= != < <= > >= IN NOT AND OR`, with SQL-like unknown for missing/null operands. Only approved columns/properties/functions are parsed; statements are never executed against D1. Writes, joins/subqueries, schema access, multiple statements and unknown syntax fail. One optional trailing semicolon is accepted.

Sum/count aggregate selected events; maximum/unique/latest operate per original period, latest using greatest `(occurred_at,event_id)`. Unique excludes missing/null and distinguishes number 7 from text "7". Missing grouping values share the null group. Time-weighting holds the latest state per entity, starts at zero without a predecessor and resets to zero at a filtered-out snapshot. A month divides by actual period milliseconds (including DST); an hour is 3,600,000 ms. Exact rational money rounds once, half away from zero, per line. Late nonadditive events raise blocking `metric_late_correction` linked to original ids; historical delta/credit execution is inherited by USE-004 rather than treating late snapshots as a fresh charge.

Exact negative aggregate results remain visible in saved previews. Billing adds blocking `metric_negative_quantity`, with exact signed result and original ids; it leaves that invalid quantity unrated and refuses invoice approval until corrected, even when other positive lines would hide the negative. It never clamps a quantity or issues an ungoverned credit. Correcting the source/definition permits fresh preparation against a new fingerprint. USE-004 retains governed historical credit-note execution.

### Historical pricing simulation (AGENT-004)

POST `proposal.create` with `kind: "price_change"` and payload `{ "simulation": true, "subscriptions": ["subscription-id"], "start_month": "2026-01", "effective_date": "2026-07-01", "source_price": "old-price-id", "target_price": "active-target-id", "cost_cents": 500 }`. Exactly six consecutive issued monthly service periods are required per selected subscription (up to 200 unique ids). Target-seat `quantity` is an integer; it defaults to each original seat quantity for seat-to-seat and is required for another kind to seat. `cost_cents` is optional, assumed per subscription period, and margins are estimates. Native and metric source usage, including billed events and predecessor context, is replayed through the rating engine; signed price-specific terms keep their original bindings.

Read `proposals/{id}` for per-invoice saved before/after lines and cents, source events/fingerprints, six-period totals, most-affected customers, estimated margins, exact future previews and prepared cited customer notices. Member records authority or a prepare credential creates; an active approval member calls `proposal.decide`. A member-prepared change needs a different approver. Approval rechecks all source bases, atomically schedules only the saved cohort/date/quantities, and preserves the original evidence and notice. This door sends no customer email; INV-002 retains delivery. Unsupported future billing intervals/terms stay in CAT-001.

## Executed-order setup (AGENT-006)

Prepare `proposal.create` with `kind:"amendment"`, `payload.setup:true`. The external prepare agent supplies `source:{name,text,execution_reference,original?:{filename,type,base64}}` (original file at most 256,000 bytes), `customer` (existing `id` or new `external_id,name,billing_email`), `catalog` (stable `key`, existing price `existing` or `new_product:{code,name}`/existing `product`, ordinary price fields), `subscription` (new `start_date,anchor_day` and exactly one `end_date`, positive calendar `months`, or `evergreen:true`; existing `id,effective_date`), and quoted `items`, `commitments`, `included`, `exceptions` or existing-item `ramps`. Each mapped row requires an exact nonempty source `quote`. Exceptions are `discount_percent` (recurring flat/seat charges, as in ordinary billing), `fixed_credit` (once at its effective date), `price_override` (simple price only). Windows use business-local dates and exclusive ends; commitment/included windows align to the monthly anchor. On an existing subscription that renews by itself, `effective_date` and `ramps` may start on the renewal day or later; the preview includes the renewal's uplift. Input is retained unchanged.

The proposal contains first/full-term real-engine previews and source custody. Explicit `usage_assumptions:[{period,meter,quantity}]` need `usage_scenario_label`; these are additional hypothetical usage and never ingested. Unknown future usage is excluded, not predicted. Finite terms preview all service periods; evergreen previews 36 with the explicit renewal limitation. Original file/text download: `GET proposals/:id/source` under ordinary read authority. Signature execution is buyer-recorded, never verified by Nectar.

Unresolved `ambiguities:[{issue}]` and unsupported requirements block approval. A records member submits `setup.resolve` with `proposal` and repeated `resolution` values through the ordinary form/API door: this appends a revised immutable-source proposal; it does not mutate the original. Normal `proposal.decide` requires a separate active human approver for a member preparation, refuses stale bases and applies the setup atomically. Invoice approvals remain ordinary separate decisions. SET-001/CAT-001/INV-004 retain future entity, interval and PO/payment-term support.

### Financial reports (RPT-002)

`GET reports/{mrr,billings,collections,ar,credits,tax,unbilled}` takes `period=YYYY-MM` and optional `customer=ID`; AR also accepts `bucket=current|1-30|31-60|61-90|90+|overdue`. Each report returns its exact definition, integer-cent total and source contribution links; `GET reports/METRIC/SOURCE` opens the matching calculation/ledger evidence. Credits use actual business-local creation month, tax is original issued tax without invented credit attribution, and unbilled covers begun, live, unissued service periods starting in the selected month.

For `reports/unbilled`, the report, each subscription period and its source show two pretax amounts in the report currency. They add up to `totalCents` or the entry’s `amountCents`. A total spanning currencies is refused.

- `currentUsageCents` covers the invoice engine’s usage lines, including late events and snapshot continuation through the service period. Rating exceptions remain in the source.
- `pendingCorrectionCents` covers approved historical usage debits awaiting the next recurring invoice, even if the subscription has no new events. Each `usage_correction` line counts once in the month the last reviewed service period ends, using its exclusive end date. Reviewed periods with zero change still determine that date. The first eligible period billed in arrears from that date carries the debit. Drafts and replacement drafts leave the debit pending. Issue removes it from the live figure. Separate correcting invoices, credits and plan changes contribute nothing to this amount.

When several previews include the same charge within a month, it counts on the first one due. The live report reserves nothing. Issuing a different period first can collect the debit there. Raw events still unbilled can appear as late usage in a later month’s preview, so live months are separate snapshots.

The source’s `unbilled.lines` keeps each correction’s original period and `evidence` with the correction ID, original invoice, event IDs and saved `taxDeltaCents`. Neither that tax nor current tax enters the report. Historical citations alone add nothing to the current `events`. The CSV gives the same split in `current_usage` and `pending_corrections` beside the combined `amount`. Earlier snapshots and their CSVs retain the figures and fields they had when generated.

The `excluded` list groups unbillable records by erased subscription, service period and source meter. Each item gives `reason:"customer_erased"`, `sourceId`, service dates, `meter`, `unitLabel`, `usageRecords`, `quantity` and `amountCents:null`. There is no live source to open. Erasure removes pricing evidence. Never substitute zero or add an estimate to the total.

Only open periods that had begun by the recorded erasure approval time in the billing timezone qualify. Counts and plain sums include earlier unbilled usage and omit known voids. A time-weighted source can have zero unbilled records when only billed context remains. Where a previous erasure through 0.1.48 lost the void link, `uncertainRecords` counts possible voids already included in the figures. The CSV appends `EXCLUDED` rows with blank amounts and adds `excluded_` columns only for reports with exclusions. It adds `excluded_uncertain_records` when any count is uncertain. Retained issued bills, payments, credits and balances still count in their respective reports.

An empty `excluded` list means there were no such sources. Reports frozen before these fields existed omit them. A frozen snapshot preserves its own totals and source evidence, subject to erasure of personal details. Use its saved `sourceEvidence` and CSV to check the figures at generation time. A live source can change or disappear on issue or erasure. Report reads require report access. `GET /app/exports/reports/METRIC.csv` uses the same filters, requires export capability and protects spreadsheet formulas.

Members with report read and export authority use `POST report.schedule {enabled:boolean,day:1..28}` to choose their own monthly report (default off), `GET report-schedule` to read their schedule/outcomes, and `GET report-deliveries/ID` to read only their own frozen reports/source evidence. Unknown recipient/member fields are refused. `/app/report-schedule`, `/app/report-deliveries/ID` and `/app/report-deliveries/ID.csv` are the corresponding signed-in screens/download. The daily scheduled handler reserves the previous-month report on or after the chosen business-local day, freezes current records/AR and source evidence, rechecks active authority and opt-in, then sends figures/definitions with an authenticated snapshot link.

Report JSON, source JSON and CSV stay together up to 450,000 combined UTF-8 bytes. Larger snapshots freeze in the same transaction as ordered parts targeting 60,000 bytes each. Whole CSV records and indivisible values can exceed that target. Reads return the complete report and CSV. Splitting does not remove database, memory or request limits. A reservation without a completed snapshot has no saved figures and `csv:null`. The CSV download returns `report_not_ready` (409).

Provider acceptance does not prove delivery. A later scheduled run leaves an existing reservation alone, even after an interruption. Check the delivery status and job history before following up. For a missing snapshot, a new live export describes current records only. For a damaged archive, [restore the complete snapshot](docs/backup-and-restore.md#check-a-monthly-report-after-restore).

Owners and finance members use `POST receivables.export.schedule {enabled:boolean,day:1..28}` and `GET receivables-export` to manage the company’s S3 export and see period outcomes. The signed-in page is `/app/receivables-export`. The destination comes from private installation settings. See [setup and snapshot schema](docs/receivables-export.md).

### Reviewed corrections and customer explanations (AGENT-002)

Prepare an issued-invoice credit with `proposal.create {kind:"amendment",title,payload:{invoice_credit:true,invoice,amount,reason,explanation,subject,body,citations:[{line_id,source,quote}]}}`. Each citation names that invoice's saved line path (`/app/invoices/ID/lines/LINE`, optionally `#evidence` or `#calculation`) and quotes actual saved source text. Nectar recomputes original subtotal/tax/total and the exact unpaid-balance reduction; the issued invoice stays unchanged. `impact.credit` shows the amount before tax and the tax the credit note gives back; both lower that month's tax and revenue. `impact.limit` appears when a US dollar limit cannot be compared with the invoice currency, so a second person decides. The recipient is fixed to the current billing email, and approval uses the immutable saved wording. `impact.mail` is the exact mail: your `body`, then the invoice, the credit, its tax, the `reason` and what is still owed, in the invoice currency. The customer reads your `reason`, so write it for them. The revenue and run-rate effects are in `payload.revenueNotice` and `payload.normalizedMrrNotice`, for the approver only. Above the owner credit threshold, `proposal.credit.prepare {proposal:ID}` creates the proposal-bound ordinary GOV-002 human request; a different authorized human uses `proposal.decide` to approve. The bound request cannot execute through standalone `credit.issue` or `credit.approve`. Proposal details expose `correctionMail` and `creditRequest`; rejection, stale inputs and duplicate approval create no credit/message.

Ordinary amendment and unbilled `usage_correction` proposals retain their existing inputs and gain before/after engine tax, totals and exact input fingerprints. Nectar computes `payload.noticeDrafts` from their real affected subscriptions, usage sources and current billing recipients, ignoring caller-supplied drafts. Each draft's `body` is the customer's mail in their currency; its `approverNote` holds the revenue and run-rate effects and is never sent. `customerMessages` exposes frozen approved message outcomes. The adjustment, decision and mail reservation commit together; one provider attempt follows, with durable honest outcomes. Claimed or uncertain attempts are never automatically retried. Commercial price migrations and executed-order setup retain their separate AGENT-004/AGENT-006 flows. Supported normalized MRR and ARR effects freeze under the published report definition. Broader revenue schedules, normalized instruments, customer portal and attributed credit-tax effects remain explicit in their owning clauses.

### SUB-004 renewal terms

`term.prepare` saves `{subscription, revision, term_start, months, auto_renew, notice_days, uplift_percent, quote?}`. Terms start on the billing anchor, separate from monthly billing. Months: 1–120; notice lead: 1–365 days (automatic annual or longer: 15–45 inclusive); uplift: exact 0–100%. `term.decide` takes `{term,decision: "approved"|"rejected",confirm_single?}` under GOV-002. Preparation is inert. A different active approver confirms; the sole owner must explicitly confirm where GOV-002 permits. Replaced terms invalidate their links.

`term.link` takes `{term}` as an approval member and returns `cancelUrl` once, rotating any old link, those in earlier emails too. The operator form is `POST /app/renewal-link`. Keep the URL private: it permits only canceling that subscription's next renewal. `GET /renewal/TOKEN` never mutates; its same-origin confirmation POST cancels renewal at the saved term boundary, or at the end of a signup's free trial, without signing in or calling. No customer identities or invoice data appear there.

Subscription detail exposes `renewal.terms`, immutable `renewal.events` and notice snapshots/outcomes, also in subscription CSV's `renewal_json`. Daily Cron uses business-local dates, applies each renewal once, compounds unit/tier monetary prices to six decimals half away from zero, and reserves one notice attempt before the mail edge. Notices retain scheduled date, exact quoted figures and accepted/rejected/uncertain/not-configured custody; uncertain sends do not retry and acceptance does not mean delivery. Original catalogue prices and issued evidence remain unchanged. New item prices start their own dated uplift history. Contract setup accepts quoted `subscription.renewal`; full-term historical simulation and catalog renewal migrations use the actual term length/boundary.

### SUB-005 cancellation saves and returns

`GET /api/nectar/retention` (read capability) returns the current policy, immutable policy requests and offer outcomes without bearer tokens. `/app/retention` exposes the same report and owner policy preparation. `retention.policy.prepare` requires owner and the current `revision`; `retention.policy.decide` takes `{request, decision, confirm_single?}` under GOV-002. Policy fields: `enabled`, `save_kind` (`discount`, `pause`, `downgrade`), integer `save_percent` 0–100, `save_months` 1–36, `pause_months` 1–12, exact `downgrade_source_price_id`/`downgrade_price_id`, `winback_enabled`, `winback_days` 1–365, `winback_percent` 0–100 and `winback_months` 1–36. Defaults are off, 50% for two save periods, and 30% for three return periods within 60 days.

Issuing a renewal cancellation link or its scheduled notice freezes one optional save. GET is read-only. Its one form offers either `confirm=cancel` with an optional reason (up to 500 characters), or `confirm=save` with that scoped offer id. Cancellation needs no offer acceptance or reason. A save begins today when a billing period opens today, otherwise when the next one opens, so service already used stays billed. If that first period opens before the customer answers, the page offers the same save from the following one. Discounts cover fixed/seat charges in the quoted periods, never usage or overlapping discounts. One save runs at a time: the next can be offered and accepted from the day after the shown end date of an accepted one. Pause suspends access and billing. A downgrade permanently splits every matching source-price item at the saved date, retaining original item end dates. Stale inputs, policy, prices or issued periods refuse changes.

Daily Cron reserves one win-back per ended subscription in the inclusive business-local window and records actual configured mail-provider outcomes without retries. `GET /return/TOKEN` shows only the offer; its exact-origin `confirm=accept` POST rechecks eligibility, source and meter ownership and atomically resumes service with the quoted discount, without billing inactive days. Tokens are hashed and die after use, expiry or policy replacement. Neither provider acceptance nor a downloaded/prepared offer is called mailbox delivery.

The public-door journey uses `h.advanceClock` on a disposable local installation. The `NECTAR_LOCAL_TIME` runtime binding is honored only in local mode; hosted billing uses real time. This test driver preserves D1 and ordinary auth and is not the future DEV-004 isolated processor sandbox.


## Cited billing answers (`AGENT-007`)

`POST answer.read` takes `customer`, an issued `invoice`, and `question`. It is read-only and requires record-read authority (owner, finance, accountant or prepare credential). The optional `topic` explicitly selects `total`, `comparison`, `seats`, `usage`, `events`, `tax`, `adjustments`, `commitment`, `balance` or `terms`; otherwise the deterministic interpreter identifies supported wording and refuses ambiguity or unavailable questions. Nothing is sent to a model provider.

The answer returns its interpreted topic, exact typed `figures` with a public `source` and RFC 6901 `recordPath`, and operator calculation citations. Comparisons default to the latest earlier issued period of the same subscription; `comparison_invoice` can explicitly select another issued invoice of that subscription. Derived differences retain their before/after operands and grouped line contributions. Customer/invoice/comparison mismatches return 404. Saved invoice inputs, prices, tax, terms and event snapshots remain the evidence after later changes.

Optional `credit_amount` (exact decimal dollars) and `reason` return a validated `proposalDraft` without writing. `POST answer.propose` takes those same fields, requires proposal authority, recomputes the source and saves only an ordinary pending AGENT-002 invoice-credit proposal. The explicit operator form has the same behavior. Original invoice amounts and tax remain unchanged; separate human approval, current recipient/source checks and GOV-002 controls remain mandatory. Unsupported questions return 400; signed-out and usage-only credentials receive 401/403.


## Transfer collections cadences (`AR-001`)

`GET cadences` returns the current policy, prepared policy requests, issued invoices with original balance, explicit disputed amount and collectible remainder, promises, disputes, pending customer `disputeRequests`, reminder custody and owner escalations. Record readers may inspect; all collection mutations below require an owner/finance human with receivables authority. Prepare or usage credentials cannot mutate collection state.

- `cadence.policy.prepare` is owner-only: `enabled`, `require_human`, and ordered `rules: [{segment,minimum_cents,subject,body,currency}]`. Minimums are integer cents of the rule's `currency` (optional; the workspace currency when omitted). A rule applies only to invoices in its currency, except that a zero minimum covers every currency; templates accept `{invoice}`, `{balance}`, `{stage}` and `{business}`. The exact current collectible facts and excluded dispute amounts are appended. The policy starts disabled.
- `cadence.policy.decide`: `request`, `decision` (`approved` or `rejected`), and explicit `confirm_single` only when the preparing owner has no other active owner/finance approver. Otherwise another approver is required.
- `cadence.enroll`: issued `invoice`, explicit `segment`, and operator-recorded `transfer_terms`. This records agreed terms, not verified payment details.
- `cadence.promise`: `invoice`, inclusive business-local `pay_date`, and evidence `note`. A new immutable promise retains the previous one.
- `cadence.dispute`: `invoice`, its positive `line`, `amount_cents`, and `reason`. Open disputes on that line cannot cumulatively exceed its original amount. No debt or tax is changed.
- `cadence.dispute.hold` takes a pending customer `dispute` ID and excludes its exact amount from collection. `cadence.resolve` takes `dispute` and `outcome`. It can also close a pending request without placing a hold. For a customer request, `outcome` is published on the customer's invoice page.
- `cadence.approve`: `delivery` and the exact frozen `recipient`, `subject`, `body`; source, holds and policy must still agree. HTML CRLF line endings normalize to LF after ordinary field trimming, with no other wording changes. It queues that reminder for the next daily tick or `cadence.run`.
- `cadence.run` executes due checks now; the real scheduled handler executes the same checks daily.

Stages use local dates −3/+1/+7/+15 relative to due date. A missed sequence selects only its latest eligible stage. Payments and credits reduce debt before explicit disputed cents are excluded; zero collectible balance or an inclusive promise prevents chase. Human approvals are invalidated by source/policy/recipient changes. The +15 stage assigns an owner task. Actual provider acceptance is never called delivery; claimed, terminal or uncertain sends are not automatically retried. Existing manual reminders and collection proposals honor the same holds.

The signed customer's issued invoice page displays their own line disputes. `POST /portal/invoices/{id}/disputes?session=TOKEN` requires the session's exact Origin and accepts a visible positive `line`, `reason`, and either form `amount` in decimal currency units or JSON `amount_cents`. A submission awaits finance review with the collection balance unchanged. One request per line can be outstanding at a time. Finance can close a settled-invoice dispute and publish the outcome. Eligible owners and finance members who opted in to `disputes` receive one alert with a signed-in link. The customer record and customer CSV include dispute records and internal notes for readers with invoice access.

### Historical usage corrections (USE-004)

`POST /api/nectar/usage.correction.preview` requires billing read authority. Send `subscription`, `from_period`, `through_period` (inclusive YYYY-MM), `void_event_ids` and `add_event_ids` (distinct string arrays, at most 10,000 each). The range must contain every issued recurring invoice for at most 36 monthly periods. Additions must already exist as unbilled usage for that customer and an original source meter. The response reproduces saved originals, replays the selected events with the original rating versions, prices, tax and predecessor context, and returns per-invoice before/after lines, exact signed deltas, fingerprints and citations. It is always unresolved and covers only the chosen range; downstream periods may need another replay. This action changes no billing records and cannot clear an issue block or authorize a financial disposition. The issued invoice links to the same preview at `/app/usage/replay`.

Financial actions use that same saved-source engine but replay the complete issued chain, including downstream periods beyond the read-only preview's 36-period limit:

- `usage.correction.policy`: owner prepares `disposition` (`next_invoice`, `correcting_invoice`, `credit_note`). Ordinary `policy.decide` applies the exact GOV-002 request.
- `usage.correction.prepare`: `subscription`, `from_period`, `through_period`, `void_event_ids`, `add_event_ids`, `reason` and authored `explanation`. Forms accept whitespace-separated `void_ids`/`add_ids`. The inclusive range must cover the earliest affected original period through the latest issued period. Returns a pending id, frozen plan and basis; preparation alone changes no financial totals. `plan.message.body` is the customer's mail; `plan.message.approverNote` holds the replay fingerprints and revenue postings and is never sent.
- `usage.correction.authorize`: `correction`. A human with approval authority takes responsibility for an above-threshold proposal lacking an active financial preparer, including agent preparation. Authorization cannot replace an existing active financial preparer or make that person eligible for self-approval.
- `usage.correction.decide`: `correction`, `decision` (`approved` or `rejected`). Approval revalidates the exact sources, customer, policy, balances, tax and wording. Credits above the threshold require different active owner/finance preparation and approval; agents never approve. Duplicate/stale/foreign decisions are refused.
- `GET /api/nectar/usage/corrections?subscription=ID`: current read authority receives retained source plans, financial effects and honest mail custody. Erased-customer personal receipts are unavailable.
- `invoice.correction.refresh`: `invoice` replaces only an unissued correcting draft after available carried credit or invoice settings change. It preserves approved deltas and wording, discards the old draft, and returns the fresh id for ordinary approval/issue.

For an **unissued** debit, check `stagedDebits` on the saved correction
and `heldDebits` on preview, even when the replay delta is zero. Each
names the adjustment, original invoice, earlier voids, subtotal and tax.
A null `target` means the next invoice. The blocking exception
`usage_debit_held` survives acknowledgment and earlier approval. A pending
proposal with `voidedAdditions` can only be rejected.

Check each subscription on the account. An unissued line does not consume
a credit for an issued duplicate. A held debit prevents preparation on that
subscription even when the issued-charge review below is complete.

After [reviewing an unissued debit](docs/bill-runs.md#review-an-unissued-debit-for-a-voided-reading),
an owner or finance member with a fresh required factor may post
`usage.correction.retire` with `adjustment` set to the debit's `id` and
`review_basis` set to its current non-null `reviewBasis`. A missing,
stale or repeated confirmation returns HTTP 409. The audit records this
one-way decision. The debit stays in the correction history with
`retiredAt`, outside new bill calculations. Prepare a new bill run.

When a previous correction billed a voided event again, `review.charges`
identifies each issued adjustment by `id`, original and charging invoice,
voids, subtotal and tax. The preview still rates only the selected range.
The evidence covers the billed customer's entire native account, including
other subscriptions and separate invoices.

- `review.bills` gives issued totals, tax, payments and balances.
  `review.totals.netCents` is issued bills less numbered notes before this
  change. Check cash, goodwill and write-offs separately.
- `review.linkedCredits` shows notes already tied to a correction, plan
  change, cancellation, void or refund. Never allocate these as manual notes.
- `review.credits` shows manual notes, their bills, reasons, amounts,
  `previousAllocations` from approved reviews and the remaining `available`
  subtotal and tax. Fully assigned notes have no `eligible` adjustment.
  Read `allocations` for each part and its `target`. The older `decision`
  field names only a whole-note choice. Missing tax evidence leaves
  `available` and `unresolved` null and blocks preparation.
- `review.otherRelief` shows goodwill, returns, write-offs and refund
  evidence. An application of goodwill spends the grant once. These entries
  cannot stand in for a manual note with a known tax split.

For preview and preparation, send `credit_review` as a string array.
Use the IDs returned by the preview. Verify intent from business records
with finance. Neither amount nor wording establishes what a credit covered.

| Entry | Meaning |
| --- | --- |
| `NOTE_ID:ADJUSTMENT_ID` | All available cents of this note cover one of its eligible charges. |
| `NOTE_ID:unrelated` | The available amount is independent of these charges. |
| `NOTE_ID:ADJUSTMENT_ID:SUBTOTAL_CENTS:TAX_CENTS` | Assign this part to one duplicate. |
| `NOTE_ID:unrelated:SUBTOTAL_CENTS:TAX_CENTS` | Explicitly account for the independent part of a split. |
| `OTHER_RELIEF_ID:unrelated` | Finance verified this entry was independent. Otherwise leave the correction on hold. |

Use one whole assignment or one part per destination. Each part needs
nonnegative integer cents and a positive total. The parts must exhaust
both available components exactly and fit each charge's remaining subtotal
and tax. For example, a $10 note with $0.91 tax can be reviewed as
`["NOTE_ID:ADJUSTMENT_ID:581:58","NOTE_ID:unrelated:328:33"]`.
Several notes may cover one duplicate. An assignment to another duplicate
in an approved plan cannot be spent again.

While `review.required` is true, `outstandingCents` is null. The preview
excludes duplicate relief and preparation returns HTTP 409
`duplicate_credit_review_required`. Inspect `unresolved` on each note.
Do not interpret zero as settlement. Hold unexplained relief, missing tax
or an unreconciled charge for finance. Never issue another credit by hand.
See [reviewing a duplicate](docs/bill-runs.md#check-a-charge-for-usage-already-voided).

When `plan.review` exists, each human authorizing or approving must
send `review_basis` equal to the prepared correction's `basis`, even if
there are no manual notes. Verify the allocations, outstanding subtotal
and tax per charge and signed period deltas. The server rebuilds the
account evidence at both decisions. Reject a stale proposal and preview
again. Rejection needs no confirmation. An agent may preview and propose
with `prepare` scope. Only a person can authorize or approve.

An empty selection is for inspection. Preparation requires a genuine
usage change. A voided opening reading stays voided
(`correction_event_already_voided`, 409).

All negative differences create numbered credit notes with exact saved tax attribution. Under `next_invoice`, their full amount carries to later invoices; other policies offset the unpaid original and carry the excess. A fully paid customer's credit remains liability. Later recurring, manual and correcting invoices apply available credits once after total, with a source-citing informational line. Totals/tax/revenue are not reduced again, and backdated application before credit issue is refused. Positive differences become next-invoice lines or a normal separately reviewed correcting draft. Original documents never change; unresolved historical additions or pending corrections block ordinary issue.

Subscription commitment burn-down keeps each effective contribution alongside `originalEarnedCents`, `originalTrueUpCents`, signed `replayEarnedCents`/`replayTrueUpCents` and the approving `corrections` ids. Operator drill-through links those receipts and the unchanged original invoice; subscription CSV exports the identical source breakdown. These fields appear when an original period has an approved replay.

Approval atomically records effective replay, credits/queued debits and one frozen customer-message reservation. Native provider acceptance is not delivery; claimed/uncertain sends are not retried. Original-event citations, before/after tax/revenue and the identical explanation appear in the customer's existing scoped `/portal/corrections/ID` projection.

In the usage CSV, `status` is the stored status and `effective_status` reflects approved corrections. `correction_id` names the correction that voided or added the event when known. An ordinary unbilled void changes `status` itself and has no correction ID. New erasures keep the event and void linked by an anonymous ID. After retention expires, an unbilled event keeps its void even if the correction is removed and its ID becomes blank.

Erasures through 0.1.48 can leave a void mark without its event link. The CSV shows `voided` when surviving records prove it, even if the exact correction is unknown. Otherwise a possible void has `effective_status` of `unknown`. Any correction ID then identifies only an addition. Expiry can remove the bills and marks that narrowed the candidates. No unknown record authorizes a new charge or a credit.

`reports/tax` subtracts the tax each credit note saved; `reports/credit-balances`, its source drill-through/CSV and monthly frozen snapshots show current unspent historical usage credits, excluding general overpayments and cash refunds; prepaid paid/promotional lots are included with typed money/unit quantities.


## PORT-005 customer sessions

An owner calls `portal.configure` with optional merchant `brand_name` (up to 120 characters) and `brand_color` (`#RRGGBB`), plus exact origin arrays `hosts` and `parents` (HTTPS; loopback HTTP only in a local installation). Configuration changes revoke earlier sessions. `portal.session.issue` takes `customer`, `origin`, `audience` (`hosted` or `embedded`) and, for embedded sessions, an approved `parent` origin. It returns `id`, `token`, `url` and `expiresAt`. Issuance, configuration and `portal.session.revoke` (`session`: the id) require owner authority and the configured fresh second factor. Treat the returned URL as a credential; do not log or publish it. Never give the installation's `PORTAL_KEY` to a browser.

`GET /portal?session=TOKEN` opens the customer’s read-only billing overview; its invoice links open customer-scoped issued details. `/portal/data?session=TOKEN` returns the same scoped invoice figures as JSON. These doors accept no operator authentication as a customer capability, and customer tokens grant no operator API authority. They send no-store and no-referrer. Embedded HTML restricts `frame-ancestors` to its signed, owner-approved parent; hosted HTML refuses framing. The runnable sample and branded-host routing instructions are in `examples/portal/README.md`. Customer pages use the merchant name/accent and contain no operator navigation or Nectar mark. `/portal/privacy?session=TOKEN` shows only that customer’s request state. Like the existing erasure confirmation page, the privacy form page uses `strict-origin` referrers (never the session URL), so a native browser form supplies its `Origin`; other portal pages retain `no-referrer`. Its form POST requires the exact session origin and `confirm=yes`; it accepts no customer/recipient selector, records an unverified request, and uses the existing on-file email verification and owner approval. Customer sessions cannot verify alternatively, approve or purge. `GET /portal/answers?session=TOKEN&invoice=ID` opens the customer answer form. `/portal/answer` accepts `invoice`, `question`, optional `topic` and `comparison_invoice` as query parameters; customer identity is fixed by the signed session and other fields are refused. All ten issued-invoice topics reuse the deterministic evaluator, which interprets supported English and Spanish wording (accent-insensitive) or an explicitly selected topic. Unsupported authenticated requests retain the customer language; invalid/expired sessions and cross-origin refusals use English. Every figure points to `/portal/evidence/invoices/ID` or its `/lines/LINE` child and an exact JSON pointer. These source doors expose allowlisted saved financial operands, without operator notes, metadata, payment references/evidence or the original raw calculation document. Questions and sources are write-free, scoped to the customer and revoked with the session. Generated customer labels follow the customer language; human charge descriptions remain as written. `POST /portal/answer-proposal?session=TOKEN` accepts only `invoice`, `question`, optional `topic`, `credit_amount` and `reason`, with exact Origin. It creates an ordinary pending AGENT-002 invoice-credit proposal attributed as a customer; no operator Actor, credit or customer message is created by reading. `/portal/proposals/ID` shows only that customer’s request and its human decision. GOV-002 thresholds, separate approval and stale source/recipient refusal remain unchanged. `/portal/upcoming` and `/portal/subscriptions/ID/upcoming?period=YYYY-MM` use the ordinary engine for own live subscriptions, with exact usage and approved remaining contract credits; `/portal/usage.csv?subscription=ID&period=YYYY-MM` exports those same meter-period quantities. `/portal/adjustments` and `/portal/corrections[/ID]` expose only that customer’s approved frozen explanations and exact effects; unapproved/rejected proposals are unavailable. Current amendment and raw/derived unbilled-usage effects equal the next ordinarily issued invoice; issued credits retain original tax and do not change the upcoming calculation. No future usage or mailbox delivery is claimed. Privacy retention, receipts and archive repetition are now asserted beginning with a populated customer request; receipts remain under existing operator authority after erasure revokes customer sessions.

The own-subscription upcoming projection also includes `commitments`: each approved window has nominal and active minimum cents, eligible issued earnings, true-up cents, remaining cents and customer-scoped issued invoice contributions. Approved historical usage deltas remain separate from each immutable original contribution. Contract narratives, preparers and internal correction identifiers are omitted. `quotaDate` and `quotas` describe current business-local usage quotas, independently of a historical billing-month selection: each granted feature exposes only its meter, exact used quantity, limit, remaining quantity and service period from the ordinary quota engine. Neither projection consumes credit or changes access policy. The customer usage screen shows these facts and links to the existing prepaid ledger.

Setup generates a dedicated `PORTAL_KEY`. Installation archives exclude both that key and runtime customer sessions. After restore, issue fresh sessions even when reusing the old key. Owner-approved allowlists and billing records travel; erased customers cannot receive or use sessions. Existing installations must provision the managed key through setup before using issuance.

### Customer usage alerts (USE-005)

The portal's **Usage alerts** page offers raw meters with recorded usage for the signed-in customer or meters on that customer's current live subscriptions. `GET /portal/usage-alerts?session=TOKEN` lists available meters and saved alerts. `GET /portal/usage-alerts/ID?session=TOKEN` shows the alert and its crossings. Both return JSON when requested with `Accept: application/json`.

With the exact session Origin, POST to the list with `meter` (id) and `threshold` (positive decimal text, up to six fractional places). POST to an owned alert with its `revision` and new `threshold`. Each customer can save one alert per meter. Newly recorded API or CSV usage counts from the time the limit is saved. The first total at or above it records a crossing, visible in the portal and under **More → Customer usage alerts** for operators with billing read access. Repeating a save with the same limit retains progress. Changing the limit starts a new count and preserves earlier crossings. An event id replay contributes no usage.

The crossing queues one email to the account's on-file billing address and one signed `usage.threshold_crossed` event for registered endpoints. The event has `data.kind: "customer_usage_alert"`, the customer and alert ids, meter code, and exact decimal strings `threshold` and `used`. The event id is the crossing receipt id. Mail queued for a changed address is suppressed. Archives preserve alert settings and crossing history and exclude pending and sent mail custody.

### PORT-001 passwordless sign-in

On an approved portal origin with mail configured, customers can start at `/portal/sign-in` with the primary billing address or a listed billing contact's email. The mailbox must identify exactly one live customer. The same request receipt appears for unknown, shared and recently requested addresses. A link expires ten minutes after issuance. Opening it displays a confirmation and only an exact-origin form submission consumes it and starts a hosted customer session. A policy revision or loss of current billing eligibility withdraws unused proofs. Installation archives exclude sign-in proofs and local mail captures. Customer erasure withdraws their proofs, local sign-in mail and sessions.

### Metered feature policies (ENT-002)

After `feature.grant`, the owner posts `feature.policy` with `product`, `feature`,
`meter` (id or code), exact decimal `quota`, `quota_policy` (`soft`, `hard`,
`overage`) and optional `grace_days`. This prepares a GOV-002 request; it changes
no access until the ordinary `policy.decide` approval. A blank meter removes
the usage limit; blank grace removes the unpaid-invoice restriction.

`GET entitlements/{customer}?feature={code}` evaluates the current business-local
date and returns `allowed` plus each subscription path’s exact `quota`,
`warning`, outstanding `payment` sources and explanation. Multiple product
grants retain their own decisions. Quantities aggregate recorded active events
within the anchored billing period, using the configured metric definition;
the quota never changes the catalog price. Hard limits deny at the limit.
Unpaid restriction starts at due date plus grace calendar days, inclusive, and
settling the invoice restores access subject to the other restrictions.

### Expired financial records (GOV-005)

The owner's `POST /api/nectar/erasure.purge` with `{}` runs the same due
sweep as the daily job. It returns `removed`, the request IDs completed by
this call. Only approved erasures qualify. The seven-year anniversary uses
the latest retained document or payment date in the business timezone,
clamping leap days to the last day of February. For missing imported dates
the receipt records the approval date as the conservative anchor.

Read `GET /api/nectar/erasures` after a failure. Each customer commits
separately. Approval sets the request status to `complete`. Successful
removal also sets `purged_at` and adds a `removal` to `receipt_json`
matching the `erasure.financial.remove` audit entry. The
`records` counts cover deleted history, including plan changes and their
issued credits. When present, `numberingSourcesDetached` counts captures
kept after their source documents expired. Only the link changes at expiry.
The capture's `source_invoice_id` becomes null and `removed_invoice_id`
identifies the existing erasure record for that document. The capture
cannot start a continuation. Account settings evidence keeps its approved
state and customer-scoped evidence stays redacted. Existing counters and
series assignments continue unchanged. See [resuming a blocked sweep](UPGRADING.md#resume-blocked-financial-removals-after-0148).

### Captured invoice series and number register (MOVE-011, partial)

`GET /api/nectar/number-register` returns every retained imported invoice, issued
Nectar invoice and imported/native credit note, exact series, duplicates, unparsed numbers
and compact inclusive internal gap ranges. Series group by document kind, exact
prefix and recorded suffix width. Gaps run only between the smallest and largest
recorded suffix; they do not infer documents before or after the capture.
`GET /app/exports/number-register.csv` exports entry, series and gap rows with
amounts in stored cents. Both require invoice-read authority; CSV also requires
export authority. These reads write nothing.

The owner opens `/app/numbering` or posts `invoice.series` with the current
business `revision`. Optional `kind` is `invoice` (default) or `credit-note`;
invoice and credit sequences are independent at both scopes. `mode: "continue"` selects a retained `source_invoice` id;
its exact terminal numeric suffix sets the minimum width and next number. A
source of the wrong document kind/customer, or older than another recorded number in that prefix is refused.
`mode: "new"` takes an unused `prefix` and `width` (1–12) and starts at 1.
Optional `customer` chooses that customer's independent sequence; otherwise the
business sequence is used. Customer sequences take precedence. This owner
cutover action inherits the existing fresh-factor check, saves the selected
source in audit and invalidates saved invoice approvals. Imported-number
collisions refuse issue without consuming a number. No request claims to read
or verify live processor configuration. Live settings import and multiple entities
remain unimplemented. An optional `credit_notes` capture (Stripe's list response
and manifest count) retains issued/void credit-note numbers, source references
and amounts in the import journal and register; it creates no balance adjustment.
Each credit needs its captured invoice and matching customer. Tax breakdowns are
not retained or reported as zero. Ordinary `credit.issue` / governed
`credit.approve` consumes the configured sequence atomically; rejected approvals
and number collisions consume nothing. A source used for continuation blocks
strict import undo. No capture is presented as live provider verification.

### Retained Stripe financial history (MOVE-007)

The ordinary `import.preview` / reviewed `import.apply` doors also accept optional
`payments` (`/v1/charges`), `refunds` (`/v1/refunds`), `disputes` (`/v1/disputes`)
and `subscription_events` (`/v1/events`, filtered to `customer.subscription.*`)
JSON files. Each uses the same Stripe list envelope, a matching `manifest.files`
entry with `count` and `has_more:false`, and the existing multipart or
`NAME_b64` / `NAME_name` transport. A declared file cannot be omitted. Capture
all pages before importing; incomplete lists and conflicting duplicate source
ids are refused. Identical duplicates retain the import kit's collapse behavior.

Each retained payment/refund/dispute keeps its original object, source id,
customer, source invoice/subscription references, source status, positive integer
cent amount, lowercase currency and business-local occurrence date. A refund or
dispute needs its charge in `payments` or a complete expanded charge. Referenced
invoices must be finalized and belong to that customer; charge, refund and
dispute amounts/currencies and source relationships must agree. Subscription
events retain the entire event and its original subscription snapshot, including
earlier terms; they do not rewrite the currently imported subscription. Preview
reports rejected records explicitly. `create.history` counts new retained rows.
These are read-only imported records: no native payment, refund, dispute action,
customer balance change, mail or processor request is executed by importing them.

Retained invoices and credit notes also keep their original objects and currency.
Invoice `issue_date` comes only from `status_transitions.finalized_at`; a legacy
capture without it retains a null issue date and cannot establish dated financial
contributions. Credit issue dates use the credit's `created` timestamp. Invoice
due dates are captured when present. Normalized invoice lines retain their source
line id, original service dates, price/subscription references, expanded price
evidence, recurring interval/count and explicit tax-exclusive/discount amounts.
The original shadow-comparison line amounts and separate invoice discount line
remain intact. Original tax breakdowns remain in source JSON and their exact
sum is retained when supplied. Missing original tax-exclusive evidence is not
invented. Capture expanded line prices (or their full objects in `prices`) for
historical recurring interpretation, even where current billing cannot install
that price. Yearly prices import with their interval and are billed ahead; prices
Nectar cannot bill are explicitly rejected, never converted into monthly billing.

The same reviewed fingerprint, retained original file bytes, journal, repeated
apply and strict untouched-batch undo cover these new source kinds. Altered
history or source evidence blocks strict undo. Existing pre-history imports keep
their legacy journal snapshot shape until a new capture supplies source evidence.


### Monthly revenue journal and period close (REV-002)

`GET /api/nectar/revenue-journal` accepts the revenue report's `period` or
`from`/`to` (up to 120 months), and optional `customer` filter. Report readers
receive exact-cent balanced monthly `entries` (account, debitCents, creditCents,
sourcePath), `periods` with opening/closing accrued assets and deferred
liabilities, and original `sources`. `refunds` and `refundsNotCredited` say
[whether cash refunds are in revenue yet](#refunds-made-in-the-processor-pay-004);
the CSV adds a zero `refund-not-credited` row for each that is not.
`GET /app/exports/revenue-journal.csv` requires report-read and export authority;
the Revenue schedules page links to it with the current filters.

These are pretax journals in the company's one billing currency (`currency`): billings clearing, accrued contract assets,
deferred revenue and recognized revenue. They exclude tax, cash, collections and
processor settlement; billings clearing is not gross AR. Each invoice's
asset/liability is classified before aggregation. Signed decreases reverse
debit/credit; zero rows are omitted. CSV source links retain period/customer scope.

`revenue.close` (a person with approval and a fresh factor; `period` `YYYY-MM`; on
the **Revenue** page, `/app/revenue`)
closes the first past month, then each following month in order. A close saves,
immutably, the month's contribution keys, roll-forward (opening + net billings -
recognized = closing), the journals and the frozen billings and collections
reports (opaque source ids and amounts only). It saves one summarized journal per
ledger company (the installation business with `QUICKBOOKS_COMPANY_ID`, and each
billing entity with its recorded company) and posts it to QuickBooks Online under
the accounts Billings Clearing, Contract Assets, Deferred Revenue and Revenue;
imported-source revenue is closed in the packet but has no issuer to post for. A
failed post waits in the `ledger.post` retry queue. `GET /api/nectar/period-closes`
(and `/period-closes/YYYY-MM`) return closed months, packets and postings.

After a close, a saved contribution that was not in its month (a credit note, an
invoice dated inside it, a late recognition) is reported in the earliest open month
with `adjustedFrom` naming its original month; closed months, their journals and
CSVs never change. AGENT-002 previews of corrections that touch a closed month show
`postsIn`, the open month, and refuse approval if a close changed it.

#### Retained months before the first packet

A packet owns its recorded contributions even if it is a later adjustment.
For an unclaimed native issue snapshot in a skipped month, Nectar compares
the unique invoice issue (or prepaid top-up purchase issue) or credit issue
with the first packet's own `revenue.close` in audit sequence order.
New packets record `issueWitness` version 3 with `closeId`, row counts
`schedules` and `credits`, `issuesHash` and `factsHash`. As in version 2,
`issuesHash` is SHA-256 in
lowercase hex over canonical JSON of the sorted distinct `invoice:ID`
and `credit:ID` strings from native snapshots present at close, even
in a zero-key month. Each invoice may have several schedule rows.
Read the first recorded number of rows from each append-only table
(`nc_revenue_schedules` and `nc_revenue_credits`, ascending SQLite
rowid). Require both counts and the digest to match before using that
set. Reordering across the boundary on restore can prevent verification.
Version 1 packets retain the explicit sorted set in `issues`. Neither
older version binds amounts or parent links. Never rewrite old packets.

Version 3 also checks the latest cumulative counted set on live revenue
reads, including on-time closes. For the exact tuple order see
`src/nectar/period-close-facts.ts`. Use SQLite `json_array` for each
invoice, schedule with line, linked entry and credit with note. Include
each parent invoice once. Keep signed cents and dates, opaque links to
customers and billing entities, and the presence of a credit custody or
entry recognition override. Exclude labels, free text, settlement and
subsequent prepaid consumption. Sort the tuple strings in SQLite binary
order, retaining duplicates. The lowercase SHA-256 hex of canonical JSON
of that **array of strings** must equal `factsHash`. Only the additional
witness size is bounded. Reads scale with the counted history.

When IDs match but facts disagree, the digest cannot identify which
rows changed. Live projections, including filtered reads and tie-out,
fail with HTTP 409 `revenue_close_evidence_unavailable`. The monthly tool
withholds figures with `book_read_unavailable` even on an approved request.
The original close packet remains inspectable. The tail after the last
count is unresolved. Keep Finance on hold pending independent history
through that tail, custody and ledger reconciliation. A successful check
cannot establish restore completeness or verify the entire book.

Erasure approval keeps the packet, its hash and the counted facts intact.
Removal at the end of retention deletes counted rows, so `issuesHash` no
longer matches. Reads that need the first boundary then fail with the same
409. Other reads return the remaining book, without the `factsHash` check.
Packets from 0.1.30 or earlier have no witness and gain none on upgrade.

The close audit detail carries the same `packetHash` as the close.
The packet, audit and posting reservations commit together. Presence in
this set establishes which side of that close the snapshot belongs on.
It grants no contribution ownership and cannot resolve an ambiguous
audit sequence. A contradiction in either direction, a damaged packet
hash or a missing half of this evidence blocks the affected projections
described below.

A unique close can itself be a surviving copy. A missing slot before
an apparently earlier issue could put the close first. A visible hole
after an apparently later issue could put the close last, up to the next
uniquely witnessed packet. Check each issue separately. A first-packet
key can independently establish that an invoice existed at close, even
when the sequence has holes. An earlier credit alone cannot do that if
the close could have preceded both issues.

A single later issue can also be a surviving copy. Nectar checks for
conflicting first-packet keys, including a credit that required the invoice
to exist when Finance closed.
Even with an empty first packet, a unique credit issue before that close
contradicts an invoice first issued after it.
Service dates, invoice dates and audit timestamps cannot settle the order.

A gap between the close and the later issue also matters. Both events
could have moved. For example, with a close at 3, a hole at 4 and an issue
at 5, the issue could originally have occupied 3 and the close 4.
Every audit action occupies a slot. Among the observed first close and
the visible gaps from sequence 1 up to the next unique packet close,
consider the latest slot for the close. This leaves the most room for
an earlier issue. It tests a possibility without assigning a new order.
A unique prerequisite after the last available issue slot and before
the surviving issue rules out that placement. An invoice needs its approval.
A credit requires its parent invoice and can also have an issued request
linked to its own preparation. A later parent issue can itself be a copy.
Nectar checks whether two slots could hold the approved invoice and then
the credit before close. The slots may be consecutive. If just one slot
remains after approval and before the surviving parent, it cannot hold
both issues. If the packet is consistent and no earlier placement fits,
the later event places the adjustment in the open month.

Missing, duplicate, conflicting or ambiguous evidence gives HTTP 409
`revenue_close_evidence_unavailable` for a range containing either possible
placement or depending on an uncertain opening. This covers revenue and
journal reports and CSVs. Source drill-down and native close preparation
expose full contribution lists and require the order for every included
source. The scan and next close refuse before recording cases or posting.
The signed read returns `book_read_unavailable` even on approved retrieval.
A packet remains available at `GET /api/nectar/period-closes/YYYY-MM`.
A separate `revenue_close_balance_mismatch` indicates a projection that
disagrees with a frozen consolidated balance.

Use the [Finance recovery steps](docs/agents-and-access.md#when-a-monthly-revenue-read-fails).
Compare the exact action and subject IDs, packet and key hashes, source
amounts and ledger posting references with a verified archive. Keep the
originals intact. A genuine late direct credit and a copy of an earlier
credit can leave the same records when a slot is missing after the parent
issue. Both are withheld. Legacy packets have neither marker and keep the
sequence checks. A gap-free swap can still pass on those books. A later
packet cannot establish order at an earlier close. Removing both markers
and recomputing the packet hash can mimic a legacy close. Consistently
rewriting the set, both hashes and the audit order can also pass. These
local hashes cannot authenticate a rewritten store. Nectar cannot reconstruct
missing sources, date independent prepaid consumption, certify imported
history or prove external settlement.

### Collecting a retained open Stripe invoice

The owner configures the optional installation secret `STRIPE_BILLING_SECRET` through the private setup answers or the declared optional deployment secret. For an existing deployment, use `rer deploy --set-secret STRIPE_BILLING_SECRET --env-file /private/mode-0600.env`; the secret stays out of arguments, archives, audit and responses. This connection does not adopt subscriptions or authorize automatic charges.

A current owner with a fresh required factor calls `imported.collection.prepare` with `invoice` (the retained invoice id). The result freezes the original number, amount, account, source and current provider evidence for review. `imported.collection.execute` takes `request`, `basis_hash`, `confirm: true` and `disable_auto_advance: true`. The supported first slice requires the reviewed customer’s saved default card; unsupported payment-method types refuse before any attempt. It durably claims one attempt, stops the original invoice's automatic advancement, and collects only that reviewed remaining amount. A paid, voided, changed, erased or already-claimed source refuses another attempt. `imported.collection.reconcile` with `request` checks an uncertain result; it does not create another payment. Collection receipts contribute once to collections and reduce aging without rewriting original history. The customer page exposes the same explicit forms. Automatic cutover, dunning, portals and non-Stripe collectors remain MOVE-009 obligations.

Raw provider originals are untrusted custody. `imports` exposes retained-file metadata to the owner; `/app/import/JOB/originals/FILE` downloads the selected bytes as an audited, opaque attachment. Every other role and agent is refused. Customer/report/export views contain allow-listed financial operands and the subscription timeline, without provider prose or metadata. Erasure withdraws original bytes through import custody.

After `imported.collection.execute`, a proven charge remains **mirror pending**. A separate `imported.collection.finalize` request with `request` and `confirm:true` re-reads the source and explicitly marks it paid out of band. Neither execution nor read-only reconciliation mirrors automatically; the paid source's number, amount and reference remain unchanged.


### Prepaid credits and native manual card collection

`GET prepaid/{subscription}` and `prepaid/{subscription}/entries/{entry}` require subscription and invoice reads. They expose typed current money/unit balances and append-only source entries. `/app/prepaid/{subscription}` provides the same ledger and governed forms; `/app/exports/prepaid/{subscription}.csv` also requires export authority. Upcoming subscription/customer projections include current prepaid balances with subscription-read authority, without granting access to the privileged ledger. Credit-balance reports keep unit quantities separate from USD amounts and freeze the actual source ledger in scheduled deliveries.

An owner with a fresh factor prepares `prepaid.prepare` terms (paid or promotional, denomination, effective/expiry dates, global priority and rollover). `prepaid.decide` requires an independent active human approver, or explicit sole-owner confirmation. A paid request prepares a real purchase invoice with `prepaid.purchase.prepare`; `prepaid.funding.confirm` grants credits only against full original, unchanged purchase allocations. Reduced or credited purchases cannot fund grants. Preview reads consume nothing; ordinary invoice issue appends each drawdown once. `prepaid.settle` and the daily job settle approved expiry/rollover; threshold policies alone create uncharged funding requests. Automatic charging additionally requires the exact customer authorization and independent approval described below.

`collection.customer.bind`, `collection.prepare`, `collection.confirm` and `collection.reconcile` are owner-only native issued-invoice operations. Mutations require a fresh required factor. The customer account binding must equal the immutable issued billing-entity processor route. Confirmation binds the exact current owed amount and its currency, customer and saved default card; a durable invoice claim prevents another PaymentIntent. When Stripe Billing took money for the same days, or money was kept apart from the bill, `instructions.confirm` also carries `evidence`, the count of these that you see. If one more turns up before the charge is sent, it answers `409 charge_review_changed` or `native_payment_not_sent` and charges nothing: read the bill again. `collection.recovery.confirm` works the same way. Read-only reconciliation searches and lists existing provider objects. While a charge Nectar asked for is still being recorded, Stripe's own message about it answers 409 `processor_collection_in_progress` for up to ten minutes and Stripe sends it again; after that the message records the payment, and reconciliation settles the request with that same payment. Definitive declines and authentication requirements remain distinct from unknown outcomes. No receipt email is requested. `GET native-collections` is owner-only; it never requires a fresh factor merely to read the retained outcome. This is PAY-008 manual collection, not PAY-003 automatic card/ACH collection or a QuickBooks posting.

`GET card-charges` (owner only) lists every issued bill still owed that nothing else is collecting. `ready` rows name the bill, customer, amount, card and a `charge` string; `heldCents` is money and credit held for that customer on no bill, `waitingCents` is transfers for that customer that wait for a person and may not be received yet, `payerCents` is money of the customer that pays the bill, or of a branch on it, that is on no bill, and `printsPaymentDetails` says that the bill tells the customer how to transfer. `compareWithStripe` says that Stripe Billing took money for the same days and the bill is still to be compared with it, also after the follow-up task was closed. `comparedWithStripe` says that this is on record for the bill; it stays true when Stripe gives the money back. `evidence` counts these comparisons and the times money was kept apart. Look at all of them before you charge: a transfer nobody recorded is not known here. `without` rows say why no card can pay: `no_stripe_key`, `not_linked`, `no_card`, `unusable`, `chosen_older_words` or `unknown`. `recent` holds the last day's outcomes and earlier ones that did not go through and are still owed. `automatic` counts the due bills left out because an automatic charge or its retry has them, or because their customer stopped automatic charges. `paused` names the bills among them whose automatic charge [waits for the owner](#an-automatic-charge-that-waits-for-the-owner). `/app/card-charges` shows the same list, with a tick by default only if the bill is due by `asOf`, has nothing held or waiting, had no money kept apart and was never compared with Stripe. A continued list checks all of that again. A `ready` row identifies a saved card. When `moneyHeld` is true the invoice is on hold, cannot be ticked and refuses a charge even from a previous list. When false, the owner can choose the bill explicitly after review. Separating funds lifts this hold for that bill only. It grants no charge authority, and automatic charges of that bill wait for the owner.

- `collection.charge` takes `charges`, the `charge` strings the owner chose, and `confirm: true`. Each string fixes one bill, amount and card, and what was known about it; send it as you read it. Another amount or card is refused with `native_collection_confirmation_changed`. A payment in Stripe or money kept apart since you read the list is refused with `charge_review_changed`. Every bill goes through the same prepare, claim and confirmation as `collection.prepare` and `collection.confirm`, so a repeated request charges nothing twice. It answers `collected` and one row per bill in `results`: `collected`, `declined`, `customer_action_required`, `uncertain` or `refused` with a `reason`. A row with `uncertain: true` may have been charged: do not ask for the money another way, look at the bill and at Stripe, and settle it with `collection.reconcile`. `uncertain` with `error` `native_payment_not_sent` means that Stripe never received the charge, for example because it turned the request away; `card-charges` then offers that bill again.
- `collection.customers.bind` takes `customers`, each `"CUSTOMER_ID ACCOUNT_REF STRIPE_CUSTOMER_REF"` from one row of `cardsToLink`, and `confirm: true`. It charges nothing. It answers `linked` and `refused`.

Both need the owner's session and a fresh factor. A long list takes several requests: while the answer has `next`, send `next.body` to `next.action`.

`collection.recovery.prepare` takes the original collection `request`. A current owner with a fresh TOTP or passkey reviews one recovery after a definitive soft decline and its published retry delay. The amount must still be the full owed amount originally attempted, on the same card, customer and processor account. The preparation freezes current source, factor, holds and retry policy; it performs no provider write. `collection.recovery.confirm` accepts the returned `instructions.reconfirm` with explicit `confirm: true`. It claims this one recovery before confirming the original PaymentIntent with a distinct stable idempotency key. Replays cannot claim again, and an unknown response permits only `collection.reconcile` reads. Hard declines, authentication, unknown reasons, provider no-retry advice, disputes, promises, expired factors, changed terms and attempt limits refuse recovery. The original refusal stays in recovery reporting, and actual allocated cash is attributed to attempt 2 without an inferred dunning step. Prepared authority is excluded from archives and removed on erasure. Hosted authentication and changed-method recovery remain outside this door.



`prepaid.topup.prepare` freezes the approved threshold policy, current card/account, fixed purchase, business-calendar-month cap and start/end dates. The signed customer reviews `/portal/prepaid-topups/ID`, explicitly accepts the exact basis, and can revoke there. An `embedded` session shows the terms and can revoke; accepting there is refused with `hosted_session_required` (403). A different current human approver confirms `prepaid.topup.decide`; the sole owner must explicitly confirm. Daily evaluation or `prepaid.topup.run` reserves one crossing before one off-session card PaymentIntent. Unknown attempts count against the cap and are reconciled with GET only; card replacement, expiry and revocation end authorization. Original purchase invoices remain immutable; credits become effective on actual capture date. No receipt email, ACH mandate or legal-compliance claim is made.

The signed customer's `/portal/prepaid`, `/portal/prepaid/data`, `/portal/prepaid.csv` and lot source pages expose only their own live subscriptions' typed money/unit balances and ledger. Source requests cannot change customer scope. English and Spanish retain identical numeric values; session revocation/expiry and erasure withdraw access.

`prepaid.refund.prepare` permits the owner to review the complete unused part of a verified original card purchase. Independent fresh-factor `prepaid.refund.decide` approval reserves that lot before one refund request. Pending usage, changed evidence, manual receipts and mismatched account custody refuse. Unknown results retain the reservation; `prepaid.refund.reconcile` checks existing refunds without another POST. A proved refund appends a zero-recognition liability reversal and a numbered credit with no future-invoice balance. `reports/refunds`, source CSV and scheduled snapshots show actual negative cash outflow separately from gross collections and ordinary credit notes. Refunds of taxable service, partial arbitrary amounts and cancellation-policy refunds remain INV-005 obligations.

`GET prepaid/refunds?subscription=...`, `/app/prepaid/refunds` and `/app/prepaid/refunds/ID` expose every typed request lifecycle to current payment-and-invoice readers, including support, collections and accountants. Agents receive typed facts only. Current owner/finance approvers additionally receive the frozen quote and free-text reason. Processor JSON is never inline: `/app/prepaid/refunds/ID/proof` is an audited attachment-only download for those current approvers. `/app/exports/prepaid-refunds.csv` additionally requires export authority and contains typed lifecycle, preparer, approver, approval mode and timestamps only. Erasure withdraws narratives and attachments while retaining the typed financial lifecycle, including the opaque refund identifier. This follows ct batch11 section I; owner-only preparation remains an interim gap. The same narrative custody applies when the refund's numbered credit appears in existing invoice, customer or portal reads and saved report/export copies: shared projections carry only the typed refund category, never a copied request reason. Shared credit reads use the typed refund source link to project `unused_paid_credit`, including legacy reasons in restored archives; saved report/export copies receive the category rather than the private narrative. The gate never matches free text. The numbered credit stores the typed category, and shared invoice/customer JSON and pages and portal invoice JSON/pages expose that category only. The gate applies to existing linked credit rows, including restored archives, without a schema change; the request narrative remains on the private refund request.

## Outbound webhooks (DEV-001, current partial implementation)

Owner/developer `webhook.register` accepts `url` (public HTTPS, default port, no user information or fragment) and `consent: true`; it returns the endpoint id and a signing secret once. More → Outbound webhooks exposes the same form. Registration is audited and does not backfill historical events. The endpoint receives typed identifiers, amounts and **event-time metadata**, no built-in credit/refund reasons, payment evidence or contact fields; owner-authored metadata is copied exactly as explicitly authorized. A customer, subscription, invoice, payment, credit-note and subscribed-price metadata snapshot is captured inside the originating database transaction. Registration, rotation, disabling and replay require the owner/developer’s current credential capability and session and fresh factor where configured. Application credentials cannot manage or read webhooks. The adopted custody default awaits ct approval.

`GET webhooks` returns the owner/developer’s endpoint and delivery log; `GET webhooks/{delivery}` and `/app/webhooks/{delivery}` expose attempts. Current finance members may read only that delivery's event type, opaque event id, attempt numbers, HTTP codes and outcomes; URLs, customer ids, payloads and secrets remain owner/developer-only. INT-003 `webhook_failure` is off by default. Opted-in current owners/developers and finance receive one signed-in exact-delivery link on its first failure; unauthorized/opted-out members receive none. Provider acceptance, refusal, suppression and uncertainty retain the existing mail custody and no uncertain mail retry.

`webhook.dispatch` sends due deliveries; the scheduled handler also does this. An atomic claim fences concurrent dispatchers. Network calls time out after ten seconds, redirects are refused, response bodies are discarded, and only HTTP status/outcome is retained. Retry delays are 1 minute, 5 minutes, 30 minutes, 1 hour, 6 hours, then daily through a final attempt at or beyond 72 hours. A five-minute expired claim is retried after an interruption, because reception may have succeeded. `webhook.replay` takes a delivery id, resets its retry window, keeps its original event id and immutable payload, and signs with the current keys. Disabling an endpoint suppresses outstanding attempts; erased customers' deliveries are suppressed and their metadata payloads are withdrawn. Archives exclude endpoints, signing secrets, events and delivery custody: restoring a business never reactivates an outbound destination.

Requests contain JSON `{id, created_at, type, data, metadata}`. Verify **raw bytes** using `Nectar-Signature: t=<unix seconds>,v1=<hex HMAC>[,v1=<overlap HMAC>]`, with HMAC-SHA256 over `<timestamp>.<raw body>`, a five-minute clock tolerance and constant-time comparison. `Nectar-Event-Id` matches the body id. This is at-least-once transport: commit your application's operation and a unique event-id receipt atomically. See `examples/webhook-receiver/server.mjs` for a runnable local receiver with signature verification and durable reception deduplication. `webhook.rotate` takes endpoint id, revision and `overlap_seconds` (0–86400), returns a new secret once and signs under both secrets until overlap expires. Secrets are AES-GCM sealed under the installation key with endpoint-bound additional data; neither lists nor audit disclose them.

| Stripe event family | Nectar event | Current boundary |
| --- | --- | --- |
| `customer.created` / `customer.updated` | `customer.created` / `customer.updated` | Native customer writes and imported customer row changes |
| `customer.subscription.created` / `customer.subscription.updated` / `customer.subscription.deleted` | `subscription.created` / `subscription.updated` | Complete native post-transaction item snapshots; imported creation snapshots are captured after the complete target and its provenance; authenticated test-shadow event capture is described below; deletion means recorded end-date change, not row deletion |
| `invoice.created` / `invoice.finalized` | `invoice.created` / `invoice.issued` | Saved drafts and immutable issuance |
| `invoice.paid` | `invoice.paid` | Recorded ledger balance reaches zero through allocations, numbered applied credits, carried credits or goodwill; payload labels recorded-ledger-settlement and cash allocated separately; write-offs are not paid |
| `invoice.payment_succeeded` / `invoice.payment_failed` | `payment.recorded` / `payment.failed` | Captured/recorded payment facts and PAY-008 declined/uncertain outcomes; live automatic PAY-004 failure lifecycle remains unbuilt |
| `payment_method.attached` / `payment_method.updated` / `payment_method.automatically_updated` / `payment_method.detached` | `payment_method.attached` / `payment_method.updated` / `payment_method.updated` / `payment_method.detached` | Authenticated test-shadow event capture; the independent PAY-008 collection observation remains `payment_method.observed` |
| `entitlements.active_entitlement_summary.updated` | `entitlements.updated` | Current ENT-002 typed access/quota decisions, including dated pause/resume boundaries, observed in bounded scheduled pages; no raw usage or private reasons |
| Existing ENT-002 quota exhaustion | `usage.threshold_crossed` | Once per observed non-exhausted → exhausted quota period |
| Nectar customer portal usage alert | `usage.threshold_crossed` | Once per saved customer limit on a raw meter, with `data.kind: "customer_usage_alert"` |
| `credit_note.created` | `credit.created` | Numbered credit created; narrative excluded |

### Send paid orders to an advertising tool

A tool such as [Trivet](https://github.com/just-every/run-trivet/blob/main/docs/results.md) sets what each advert or letter cost beside the orders it brought. It needs payments, not customers. Register its address with `orders: true` (More → Outbound webhooks, **Send only paid orders and refunds**) and save the returned `standard_secret` there. That is the one step the owner takes. The endpoint then gets these two events and nothing else. Endpoints registered without `orders` never get them.

```json
{"id":"order-paid:6d1f…","created_at":1804176000000,"type":"order.paid","data":{"orderId":"6d1f…","paidAt":"2027-03-04","currency":"USD","amountMinor":24000,
  "source":"ads.example","campaign":"spring-boilers","firstOrderId":"51c0…"}}
{"id":"order-refunded:6d1f…:6000","created_at":1804262400000,"type":"order.refunded","data":{"orderId":"6d1f…","currency":"USD","refundedMinor":6000}}
```

- `orderId` is the payment's ID and `paidAt` its received date in the business's own time zone. A hand-recorded transfer counts like a card payment. A payment from a test card is never sent.
- `source` and `campaign` come from the payment link the money came through, when it was opened with `utm_source` and `utm_campaign`. Otherwise they come from the link the customer joined with, and then from the customer's `utm_source` and `utm_campaign` metadata. Without any of these they are left out. A label added within 35 days is sent as a second `order.paid` for the same `orderId`.
- `firstOrderId` marks a renewal or repeat purchase. It names the first payment of the same customer record, or of another with the same billing email. For a customer who paid the previous biller it is an ID you have not seen.
- `refundedMinor` is the total returned on that payment so far. It is sent once a refund has succeeded, or once a person has recorded a return. A disputed payment is not a refund until money is returned that way.
- The sweep that runs with `webhook.dispatch` records these events, at most 100 payments at a time. It starts with payments recorded in the last 35 days. After an erasure nothing more is sent about that customer, and queued events are suppressed.

Every request to any endpoint also carries the three [Standard Webhooks](https://www.standardwebhooks.com) headers, `webhook-id`, `webhook-timestamp` and `webhook-signature`, so a receiver can use one of its libraries. `standard_secret` is the signing secret in the form those libraries take: `whsec_` and the secret's bytes in base64. Registration and rotation return it once, next to `secret`.

**Label a buyer who asked first.** When you answer a request that came by form or mail, send the payment link with the label the buyer came with: `https://<your Nectar>/pay-links/ID?utm_source=ads.example&utm_campaign=spring-boilers`. The pay page of an invoice keeps the label too.

`webhook.stripe.consume` accepts local imported `customer`, the explicitly selected `account_ref`, `event_ref` and `consent: true`. Current owner/developer members with credential authority and a fresh factor can capture an event for a customer still in shadow. The server verifies the account and source customer with the installation-held Stripe key, fetches the event by id, refuses live-mode, wrong-customer, wrong-subscription, incomplete lists, unmapped events and events older than endpoint consent. It never accepts caller-supplied event JSON. Account/event receipt keys atomically deduplicate concurrent consumers and retries; the usual HMAC outbox delivers the stable Nectar event id. No automatic polling or historical backfill occurs.

The closed event mapping is `customer.created/updated/deleted` → `customer.created/updated/deleted`, `customer.subscription.created/updated/deleted` → `subscription.created/updated/updated`, `invoice.created/finalized/paid/payment_succeeded/payment_failed` → `invoice.created/issued/paid`, `payment.recorded/failed`; the payment-method rows above, `entitlements.active_entitlement_summary.updated` → `entitlements.updated`, and `credit_note.created` → `credit.created`. The typed data labels `custody: stripe-test-shadow-event` and source account/event/object references; amounts and status are provider facts. These events do not settle a local invoice, grant local access, change the imported billing snapshot or authorize a debit. Local metadata is captured at the Nectar event's observation time; the separate source timestamp names when Stripe created its event. Raw provider metadata, narratives, contact and card details are excluded. Explicit consumption and consent are audited. Receipt keys, like the outbox and destinations, are excluded from archives. This test-only, explicitly requested observer is an adopted conservative default pending ct; continuous mirroring stays with MOVE-006.

DEV-001 remains PARTIAL: the mapped live Stripe shadow-event journey and policy approval remain unproved. Native subscription audit commits snapshot complete item metadata; native lifecycle events contain dates and typed access facts, never narrative. Entitlement observation scans up to 100 customers per dispatch, continues by cursor and does not promise a one-minute bound at arbitrary scale. This map states the current API; it does not claim a live sync or a completed replacement for unsupported event families.

## Parent payers and division consolidation (CAT-009, partial)

`hierarchy.configure` is an owner-only, fresh-factor action with `customer`, `parent`, `billing_mode` (`consolidated` or `separate`), current relationship `revision` (0 for new) and `consent: true`. Authorization is audited. One level, the same billing entity and the same currency are required (`hierarchy_currency_mismatch` names both currencies); cycles, reparenting and stale requests are refused. Relationship changes affect new invoice approvals: invoice inputs include the exact parent, mode and revision, so changing them invalidates a pending approval. They never rewrite issued originals.

Prepare ordinary division bill-run drafts, then call owner-only `hierarchy.invoice.prepare` with `parent` and `invoices` (1–20 source draft ids). Their service periods must match. One parent draft contains each division's saved calculation, subtotal, tax and total and uses ordinary `invoice.approve` / `invoice.finalise`. Issue atomically consumes each division service component and usage event once and discards its unissued source draft; competing consolidated drafts and later division re-preparation cannot bill the same service. Revenue usage allocation retains each division's original event/timezone evidence. The invoice screen shows division subtotals. Current consolidation refuses prepaid, individual signed commitments and historical correction/carried-credit sources. This prevents claiming parity those sources have not proved.

In `separate` mode each new division invoice freezes a parent-payer record at issue. PAY-008 `collection.prepare` reads the **parent's** explicit Stripe association and shows the parent payer, exact card/account and division invoice. Only the owner's confirmation charges it, and the payment is recorded and allocated on the division's original invoice; no second parent receivable is created. Changed/erased payer identity or billing entity refuses the prepared source. Existing unlinked collection behavior and pending basis hashes remain compatible. Linking accounts never creates an automatic charge or grants portal access. Consolidated invoices are withheld from the customer portal until its disclosure policy is approved.

Owner-only `GET hierarchies` and `/app/hierarchies` expose relationships, consolidation forms and shared spending commitments. `hierarchy.commitment` records a parent, amount, `from`/exclusive `to` dates and explicit consent. Its report sums immutable issued division/consolidated sources into exact per-division drawdowns, remaining spend and overage. It is tracking only; it neither funds an invoice nor executes a minimum true-up. Full shared commitment execution and all credit sharing remain CAT-009 gaps. The conservative custody/disclosure default awaits ct approval, so CAT-009 remains PARTIAL.


Shared parent credit execution is unavailable. A branch-only experiment was withdrawn because child financial expiry could recreate spent parent goodwill; independent donor-debit and child-receipt retention custody is required before enabling this capability.

## Issued advance-plan changes (SUB-002, partial)

The owner prepares `lifecycle.policy` with `proration_policy: invoice_now | next_invoice | none`, alongside the existing cancellation/reactivation fields. A different current owner/finance approver applies it through `policy.decide` (the existing explicit sole-owner policy confirmation remains available). The pending review and history show the exact proration choice. It is unconfigured until approved; a policy revision invalidates pending change quotes.

`plan.change.prepare` accepts `subscription`, its current `item`, target `price`, seat `quantity` if applicable, and `mode: immediate | period_end`. It requires records/draft and subscription read authority; non-invoice readers receive only their own minimal priced quote. Current issued support is one compatible fixed/seat advance component with matching cadence/taxability and no prepaid, signed commitment, lifecycle or earlier correction on that source period. Unsupported combinations are refused. Immediate means today's business-local date; period end means the paid service window's existing end. Old/new service pieces use the original validated interval expansion and the ordinary rating core, never today's tax rate or a changed invoice.

A different human approver uses `plan.change.decide` with `change` and `decision: approved | rejected`. An owner who prepared the change and has no other active owner or finance member adds `confirm_single: true`; the audit records `single-approver`. A credit above the two-person limit still needs another approver. `invoice_now` issues the exact positive delta as a separately numbered invoice; payment requires the owner's explicit PAY-008 confirmation. If issue is interrupted after approval, the saved invoice link exposes the ordinary finalisation door; approving the plan again cannot create another document. `next_invoice` retains the exact positive delta and historical tax as a once-only adjustment for the next ordinary invoice. A negative advance delta issues a governed numbered credit against the original invoice; any already-paid part remains carried customer credit for a later invoice, never a claimed cash refund. Credit requests are bound to this change and cannot execute through another door. GOV-002 threshold/fresh-factor requirements continue to apply. `none` waives the quoted current-period difference; no invoice or credit is created. All modes retain the new full price for the next period.

A new current-period advance stub is marked covered by the original invoice and its approved delta or waiver, so an ordinary bill run cannot bill the full new stub again. The issued original and its tax/revenue schedule stay immutable; a debit has an exact saved revenue delta and a credit has separate reversal custody. Changed source balance/revision/policy, a later date for an immediate quote, self-approval, concurrent approval, duplicate execution and a second change in the same issued source period are refused. Erasure withdraws quote/source personal data while retaining typed financial facts. `GET subscriptions/{id}` exposes `planChanges` to invoice-authorized subscription readers; lower-authority subscription readers receive no issued-invoice quotes. The ordinary legacy `change.prepare`/`change.decide` path still serves unissued scheduled changes.

Whole-clause SUB-002 remains PARTIAL: automatic PAY-003 collection, mixed/metered/prepaid/signed-term lifecycle cases and repeated issued-period changes are not proved by this implementation.

Sales and custom draft members with subscription read may prepare issued-plan quotes. Their response and own subscription quote history contain only dates, mode/policy and priced before/after/delta figures; invoice ids/balances, source fingerprints, raw tax/certificate, target-price and revenue internals are omitted. They cannot approve or prepare credit requests. A negative sales quote waits for `plan.change.credit.prepare` by current owner/finance; its bound credit request then follows the GOV-002 threshold, so its preparer cannot execute an above-limit credit. Erased customers’ saved quotes cannot be approved or financially prepared.


## Stripe Billing app call map (DEV-006, partial)

This map names the current doors, their parameter differences and the missing replacements. Native writes retain their existing record capabilities and approval rules. Shadow writes below currently require an owner session and a fresh factor, explicit preparation and confirmation, a frozen source account and **test-mode** Stripe objects. Those conservative app-write defaults await ct approval; credentials cannot execute them. A row marked unbuilt is not a switch-over claim.

| Stripe call | Nectar door and parameters | Current boundary |
| --- | --- | --- |
| `checkout.sessions.create` (`mode=subscription`) | Unbuilt | No hosted subscription checkout or compatible session response; native `subscription.create` is catalog/record setup and does not create a checkout purchase. |
| `customers.create` | `customer.create`: `external_id`, `name`, `billing_email` (Stripe `email`), optional billing/tax fields | Native records only; shadow customer creation pass-through is unbuilt. |
| `customers.update` | `customer.update`: local `customer`, current `revision`, `name`, `billing_email`, address/tax fields | Edits Nectar's record; source customer update pass-through is unbuilt. |
| `subscriptions.create` | `subscription.create`: local `customer`, `start_date`, `price` and parallel `quantity` lists | Native setup; collection/checkout is separate. Shadow subscription creation pass-through is unbuilt. |
| `subscriptions.update` (seat quantity) | Shadow: `shadow.app.prepare` then `shadow.app.confirm`; see below. Native: `change.prepare` / `change.decide` with local item, price, quantity and effective date | Explicit owner-confirmed test-shadow updates for existing imported seat prices; native dated changes retain current governance. Zero quantity and retagging a flat price as seats are refused. |
| `subscriptions.update` (price) | Native: `plan.change.prepare` / `plan.change.decide` or the existing dated change doors | Price approval remains separate; shadow price pass-through is unbuilt. |
| `subscriptions.update` (`cancel_at_period_end`) | Shadow: `shadow.app.prepare` with the boolean, then confirm. Native: `subscription.cancel` with its current revision and `mode=period_end` | Shadow source end date is observed and mirrored; immediate Stripe cancellation is not performed by this door. |
| `subscriptions.cancel` | Native: the governed `subscription.cancel` door | Immediate shadow cancellation pass-through is unbuilt. |
| `billing_portal.sessions.create` | `portal.session.issue`: local `customer`, approved `origin`, `audience=hosted` (or embedded + approved `parent`) | Owner-only customer-scoped Nectar portal; token is a credential. A source-portal session replacement during shadow is unbuilt. |
| `invoices.createPreview` / `invoices.retrieveUpcoming` | `app.invoice.preview`: local `subscription`, `account_ref` while shadow, optional `period=YYYY-MM` for Nectar | Same call selects Stripe's current upcoming preview for shadow or the ordinary Nectar calculation after adoption; integer-cent totals and honest source label, no provider contact/narrative fields. Historical source preview periods are refused. |
| `billing.meterEvents.create` | Native: `usage.submit` takes `events[]` of stable `event_id`, `customer`, `meter`, decimal `quantity`, zoned `occurred_at` | The Stripe request body and period-owned relay remain MOVE-010 obligations; no compatible switch is claimed. |
| `entitlements.activeEntitlements.list` | `GET entitlements/{customer}` (optional `feature`), local customer id | Current local feature/quota explanations; live Stripe entitlement synchronization remains ENT-001. |
| `paymentMethods.list` | Unbuilt compatible list | Reviewed collection card snapshots are not a replacement for Stripe's payment-method list. |

`shadow.app.prepare` accepts local `subscription`, frozen `account_ref`, and either local `item` + integer `quantity` (1–1,000,000), boolean `cancel_at_period_end`, or both. It GETs and freezes the complete active source item list, price references, quantities, state and period end, and refuses a stale local capture, paused/unsupported source, wrong account or a price whose quantity would not affect Nectar rating. It writes a pending request but sends no provider mutation. `shadow.app.confirm` takes its `change` id and `confirm: true`; it rechecks source/local revisions and current owner authority, claims one request atomically, then POSTs once with a stable Stripe idempotency key and `proration_behavior=none`. Only an identity-matched response with the request's metadata marker and exact intended source state permits the local mirror. Existing earlier quantity intervals remain dated; same-day changes retain the immutable imported original and prepared before-image. A provider exception is recorded as uncertain. An interruption after the claim remains in sending custody; neither state permits another confirm POST. `shadow.app.reconcile` only GETs the frozen Stripe subscription, verifies the marker and complete desired state, and applies once. Unconfirmed changes refuse cutover. Request custody stays portable so a restore does not forget the uncertainty fence; no scheduled handler executes these requests.

`shadow.app.preview` is the explicit source-only preview door. `app.invoice.preview` selects the biller internally, returning `subscription`, `customer`, `source`, `currency`, `subtotalCents`, `totalCents`, `amountDueCents` and (for Nectar) its period. It does not save/approve/issue an invoice, collect, send mail or return a provider session. The server-side sample in `examples/stripe-switch/nectar.mjs` keeps its preview method unchanged through adoption. `tests/nectar/stripe-app.mjs` proves real-Worker source writes, lost-response GET-only recovery, cutover refusal, dated mirroring, source/native exact preview parity, period-end cancellation and role/account/stale-source refusal. Full DEV-006 remains partial for the unbuilt rows, a complete call-by-call live switch-over and app-write policy approval.


Invoice presentation and automatic issue

The existing `business.configure` action accepts `invoice_branding` with `color`, `footer`, `remitTo` and base64 RGB JPEG `logo` (at most 100 KB). `remitTo` is the payment details printed on every invoice, at most 1,000 characters; settings show it as **How customers pay you**. Ordinary settings forms also accept a JPEG upload. Branding and the customer's `invoice_settings.hideUsageDetail` join approved invoice inputs; issued invoices retain that image. Customer summary mode groups each metered price into one total and refuses that invoice's customer-answer evidence; operator records and calculation exports retain their detail. This conservative evidence-door default awaits ct approval.

An issued customer invoice at `/portal/invoices/{id}` offers `format=pdf` and `format=logo`, using the same existing owner-issued, fifteen-minute revocable customer session. Neither an operator cookie nor an invoice ID alone grants access. The PDF includes saved branding, terms and fields plus current credits, payment allocations and balance. A buyer's name or an address that the PDF's font cannot print is left off it, and never stops the PDF or its mail: a line says that the name is in full on the invoice's own page. Other unsupported text, such as in a line or memo, is refused. No new long-lived public capability or processor payment door is implied.

`invoice.automation.prepare` takes `enabled` and `hour` (0 through 23 in the business billing timezone). Only the owner prepares. `invoice.automation.decide` takes `request`, `decision`, and the explicit `confirm_single` flag only for an owner without another active owner or finance approver; otherwise a different owner or finance member approves. Both actions require a fresh factor when the installation requires one. Approval uses a signed-in member session. A Finance member can be the second approver. A prepare credential cannot decide, and the delegated Business agent door exposes no decision tool, even when its sponsor is in Finance. Anyone operating a member session acts with that member's authority and attribution. Keep the session with the person who approves. The existing billing page shows pending policies and daily outcomes. `invoice.automation.run` is an owner-only local execution door for the same scheduler Cron uses.

The adopted default is off, with no automatic invoice email or processor charge. A daily durable reservation prevents duplicate attempts; ordinary billing fingerprints, exception refusal and financial transactions remain authoritative. Each approval and issue rechecks the policy revision and current policy-maker and approver roles. Failed or interrupted attempts need human review; automatic recovery and catch-up older than the previous month are not implemented. These automatic-issue defaults await ct approval, and INV-001 remains PARTIAL.
### Prepaid refund intake and notices (CAT-012)

`prepaid.refund.prepare` requires a current owner or finance member with `approve` and a fresh factor. Supply `grant` for direct financial preparation, or `refund` to prepare the current quote for a pending support or customer intake; `reason` is private to financial members. A different current owner or finance member approves via `prepaid.refund.decide`; self-approval is always refused.

`prepaid.refund.request` is support-only and takes `grant`. The signed own-customer portal posts `grant` to `/portal/prepaid-refund.request` with its current session and same-origin request. Repeated submissions return the existing active lifecycle id. Intake moves no cash, reserves no credit and grants no approval authority. Typed reads and CSV preserve `requestedBy`, `requestedByKind`, `requestedAt` separately from the financial preparer.

`GET /api/nectar/prepaid/refund-notices` is owner or finance-only. `prepaid.refund.notice.configure` is owner-only, takes the current `revision`, `language` and each outcome's `_sender`, `_subject`, `_body` (`refunded` and `failed`). Senders are `off`, `nectar`, `processor`; both default off. Templates must retain `{amount}`, `{units}`, `{purchase}`, `{credit}`. Terminal outcomes reserve one notice, and claimed and uncertain and failed sends never retry. Processor-owned outcomes never send Nectar mail. Delivery text and addresses retain financial-member custody and are withdrawn on erasure.

## Currency and composed customer sources

Customers and immutable price versions accept USD, CAD, EUR, GBP, AUD or NZD and use the workspace currency when omitted. With an EU VAT declaration that opted into reverse charge, a customer with a `tax_number` in another member state is invoiced with no VAT, and the invoice, its portal page and PDF carry both VAT numbers and the reverse-charge statement. Workspace currency, billing address and tax jurisdiction are independent. Australian GST uses the supplied flat rate on taxable lines after explicit tax policy review. Every one of them supports native invoices, credits, a saved card the owner charges, and manually recorded payments; any non-USD invoice page offers to record a payment received outside Nectar. The customer currency freezes once billing records exist; item prices, invoices, credits, payments and allocations must match it. Native Stripe collection binds the reviewed lowercase currency and preserves captured transaction currency for USD, CAD, EUR and GBP. `GET /api/nectar/currency/rates` and `GET /api/nectar/reports/currency?from=YYYY-MM-DD&to=YYYY-MM-DD` require report reads. When every record uses the workspace currency, all money reports are native: they carry `currency`, need no rate and convert nothing. When a company uses several, the report converts each invoice on issue date, payment on receipt date, and credit on its business-local issue date using a recorded daily rate; exact integer arithmetic rounds half away from zero once per transaction. Missing rates return `daily_rate_required`, never a substituted quote. Record views keep original money and expose `reporting.status=rate_required` until the dated rate exists. Billings, collections, credits and tax reports and their source and CSV doors convert each transaction once and distribute those exact USD cents across components, retaining original money and the immutable daily source and date and rate. AR, aging, MRR, unbilled, credit-balance, revenue, close tie-out and scheduled bundles containing them refuse a company with several currencies, because amounts in two currencies are never added; read each customer's own balances instead. Reminders, follow-up proposals and cadences work in every supported currency, one invoice currency at a time. What works in the customer's own currency is [listed above](#money-in-the-customers-own-currency); this slice does not complete CAT-008.

`GET /api/nectar/trial-collections?subscription=ID` is a member-approval read. Automatic first-payment authority is separate from ordinary manual collection: one exact USD fixed and seat advance invoice on one date only, approved while its saved terms and card are current. Extensions invalidate it; an explicit new authorization is required. Missed dates expire without catch-up. A durable native claim precedes the sole processor POST; uncertain results use the existing GET-only recovery path. Runtime automatic-debit authority is excluded from archives; native invoice and payment and claim facts remain portable. Arrears, usage and complex financial instruments retain ordinary manual collection.

Customer records compose typed native processor references and verified historical card summaries, prepaid and refund and credit facts, source-scoped audit headers, subscription histories and write-offs and recoveries under each existing family capability. Original refund narratives, processor JSON and audit detail do not enter this projection. `childAccounts` keeps each child's own record and ledger beside its relationship; parent-paid child invoices are never counted as new parent invoices or payments. Moved history remains separate from native totals. Each future payment and refund and dispute or receipt source (PAY-002 and PAY-004 and PAY-006, INV-005, AR-003) must join the same family-scoped composition with erasure and original-source parity before it ships.

`customer.payment_methods.refresh` is an explicit owner-session action with the configured fresh factor. It reads every card and US-bank-account page from each held Stripe customer binding, checks account and customer and mode identities and atomically replaces only complete typed observations. The customer record exposes `billingRecord.savedPaymentMethods` to payment-and-invoice readers: card brand and last four and expiry or ACH bank name and last four and type, provider account and customer references and verification time. It stores no routing numbers or full account numbers or billing-details JSON. Snapshots, including restored copies, are historical observations and confer no debit authority or mandate. A changed binding or erasure withdraws the projection. Card brand plus last four, or last four alone, resolves through the same scoped customer search.

`payment.ach_evidence.record` explicitly verifies an existing external ACH payment. An owner session with the configured fresh factor supplies `invoice`, `account_ref`, `payment_intent_ref` and `confirm`. GET-only provider reads require the exact invoice metadata, bound customer and account and mode, succeeded captured unrefunded bank payment and available settlement transaction for the exact current invoice balance. The atomic ordinary bank-transfer payment and allocation and immutable typed `billingRecord.achPaymentEvidence` preserve the settlement date, bank name and last four. Minimal one-way financial custody hashes preserve duplicate refusal after private provider references are erased. Duplicate attribution, changed sources and foreign bindings refuse; no mandate, debit initiation, provider write or receipt email is created.

Every native recorded payment receives one immutable sequential receipt number, including a deterministic upgrade backfill. `GET /api/nectar/payments/ID/receipt` and `/app/payments/ID/receipt` require both payment and invoice reads and expose only original cash and currency and date, actual allocations and returns and unallocated cash and typed processor provenance. The customer record's `billingRecord.receipts` uses that same source, and receipt-number search resolves only its customer. Manually recorded cash is not represented as bank settlement. Receipt numbering and cash facts survive archives; erasure removes private identities and processor provenance while preserving permitted financial facts. This internal receipt source sends no email and does not complete INV-005's customer delivery obligations.


Numeric entitlement capacity uses the existing `feature.policy` preparation and `policy.decide` approval doors. Optional `numeric_limit` is nonnegative exact decimal text with at most six fractional places; zero is a numeric limit and blank removes the numeric cap. It is independent of the metered quota and billing price. Preparing a policy changes no access; the existing independent approval, fresh factor, stale refusal and audit rules apply. Entitlement paths and each product decision expose `numericLimit`; a denied path exposes no effective numeric capacity. Multiple product decisions remain individually explained rather than combining unrelated limits. Both internal and external customer IDs work on the single-feature and list entitlement doors.

Each subscription path also carries its current native `state.lifecycle` and suspension fact. Financial readers receive a typed `state.payment.status` of `current`, `past_due` or `uncertain`; only the owner receives the underlying issued obligations and typed collection references. Readers without both invoice and payment authority receive no new financial state field. A definitive failed collection or an overdue issued obligation produces past-due input; uncertain collection is never called a definitive failure. Only allocation or another recorded balance settlement clears the relevant outstanding obligation. This projection never mutates subscriptions, bypasses the approved invoice grace period, or claims the future SUB-001 automatic lifecycle.

### Uploaded migration investigations (AGENT-005, partial)

`move.investigate` accepts `{ "owner": "active-owner-or-finance-member-id" }` from a full-read proposer, including a prepare credential. It compares retained uploaded Stripe monthly fixed and seat invoice lines with current rating-engine inputs and opens one assigned `move_comparison` case per differing captured invoice. Repeated scans recheck the same case. A clean comparison creates no case. The ordinary assurance scan also includes these comparisons.

The case evidence contains exact captured quantity, unit amount, service dates and cents, the corresponding engine item and calculation facts, import job, artifact hash, source-object hash and row citation. Original captured prose and objects remain behind the existing owner-only download door. The comparison fingerprint binds the complete retained capture and actual engine inputs. Case detail and lists mark saved explanations stale when that basis changes. Metered, ambiguous, incomplete and unsupported captures are outside this comparison and need separate review; no agreement is inferred for them.

Review `/app/import/investigations` or use the existing assurance case doors. An ordinary amendment proposal linked by `assurance_case` freezes the comparison basis as well as the assignee and proposer. Changed sources, an unavailable assignee or revoked proposer refuse approval without financial changes. Corrections still execute through ordinary human-approved doors. Proposal approval never closes a case: an approver must confirm exact current agreement, then a proposer must successfully recheck. Audit failure rolls back case creation, confirmation and closure. Erasure withdraws case evidence, and the original uploaded customer identity cannot be replayed after erasure.

Investigations prepare no bill run, issue no invoice, move no money and authorize no cutover. Uploaded captures are not live processor or settled-cycle proof; the full AGENT-005 remainder stays in the contract.

### Scheduled assurance (AGENT-010)

The daily Worker tick runs the same comparisons as `assurance.scan` for every customer, over every month that holds a recorded source control. New cases belong to the installation's first active owner until a person reassigns them. A tick only opens or rechecks cases: it prepares no invoice, applies no payment, grants no approval and sends no message. Repeated ticks are idempotent, because each mismatch has one stable subject key, and a failed tick writes nothing partial. GET `assurance-runs` lists each tick with its business day, `status` (`running`, `completed`, `failed` or `interrupted`), counts and `error_code`, newest first, for any full-read caller. A tick never overlaps a running one; a run whose outcome was never written is marked `interrupted` after ten minutes and the next tick starts from the records alone.

### Revenue assurance investigations (AGENT-001)

POST `assurance.scan` with `{ "period": "2026-06", "owner": "member-id" }` using a full-read proposer or a prepare credential. The owner must be an active owner or finance member. One scan compares, for every customer: recorded daily source totals with ingested usage (`usage_source_control`, limited to the period); each signed seat or ramp step (an approved contract, or one still proposed and so never applied) with the issued recurring invoice lines in its window (`seat_ramp`); each signed minimum whose window has ended with its issued earnings and true-ups (`commitment_trueup`); settled payments, goodwill and carried credit with the invoices that still owe (`unapplied_credit`); a recorded cancellation with the features another subscription still grants (`cancellation_access`); and paid advance service that runs past its subscription's end with the credit owed for it (`paid_without_access`). It opens one case per mismatch, deduplicated by a stable subject key, and rechecks existing cases when their source changes. The answer lists its `coverage` and the `opened` and `rechecked` case IDs. The scan reads only: it prepares no invoice, applies no payment and changes no signed term. It runs when called; scheduled execution belongs to AGENT-010.

GET `assurance-cases` lists cases with the ordinary optional cursor pagination. GET `assurance-cases/{id}` includes typed comparison evidence and retained observations. Both require full read authority. Evidence comes from Nectar's comparison, never caller-supplied amounts or narrative. A `usage_source_control` case records the control, customer and meter references, day, expected and actual counts and quantities, differences and exact source basis. A `seat_ramp` case records the contract, item and effective date, the signed price and quantity, each issued line compared (invoice, line, price, quantity, service days, billed and expected cents), linked fixes already billed or credited, the signed minus net billed difference and its `under_billed` or `over_billed` direction; graduated, volume and package seat prices are compared by the same price engine, and lines carrying an approved contract price are excluded as a human-approved exception. A `commitment_trueup` case records the contract window, the active-day and nominal minimum, issued earnings, true-ups and the remaining shortfall, with each issued invoice and, once a true-up line exists, who approved and issued it. An `unapplied_credit` case records each credit source and the open invoices. A `cancellation_access` case records the cancelled subscription, its features and the subscriptions still granting them. A `paid_without_access` case records each invoice's paid amount, unused service, credits and grants already made, and what remains. Evidence comes from Nectar's comparison, never caller-supplied amounts or narrative.

A human approver can POST `assurance.assign` with `{ "case": "case-id", "owner": "member-id" }`. A prepare credential cannot reassign or approve. After repairing the source through its ordinary doors, read the current basis from the usage inspection or `assurance.recheck` response. A human approver POSTs `assurance.approve` with `{ "case": "case-id", "basis": "current-basis" }`. This confirms actual agreement; a mismatch or stale basis is refused. It authorizes no adjustment. POST `assurance.recheck` with `{ "case": "case-id" }` as a full-read proposer to resolve only against that still-current confirmed basis. A regression reopens the same case and withdraws the old confirmation. A revoked assignee must be replaced before follow-through. Each state change and observation is audited atomically; ordinary financial approvals remain separate.

Cases contain no copied customer contact information, event properties or free-text source narrative. Approved customer erasure removes these operational investigations and their observations, and retained source controls cannot recreate them. Scheduled execution and disputed-item collection pauses belong to AGENT-010.


A full-read proposer may add `assurance_case` to an ordinary amendment `proposal.create` request. Nectar binds the open case, its current active owner or finance assignee, the original proposer and the target customer. Cross-customer links and caller-written `evidence.assurance` are refused. Acceptance through `proposal.decide` rechecks both parties in the same transaction as the adjustment: a demoted or deactivated member, revoked prepare credential, unavailable assignee or changed assignment refuses acceptance without a financial change or message. Rejection remains available. Approval does not close the case; exact-agreement confirmation and recheck remain separate human-controlled steps. Other linked proposal kinds remain unsupported.

An over-billed `seat_ramp` case accepts one linked invoice-credit `proposal.create` (`payload.invoice_credit`) against an invoice named in its own evidence, up to the over-billed amount; credits for other customers, invoices or directions are refused. Other fixes are executed by a person through the ordinary door while naming the open case with `assurance_case`; Nectar refuses a case that is closed, of another kind or customer, or no longer showing the mismatch, requires the case's active owner, records the link in the execution's audit entry and never closes the case: an under-billed `seat_ramp` case takes a member-prepared catch-up through `charge.add` (a custom amount no greater than the unbilled difference less charges already pending, for that case's customer and subscription, requiring the `records` capability; a prepare credential is refused), billed only when a person approves the invoice that consumes it; `commitment_trueup` is corrected by approving and issuing the ordinary final invoice, whose true-up line the recheck reads; `unapplied_credit` by `balance.apply` on one of the case's invoices; `cancellation_access` by `subscription.cancel` on a subscription that still grants the feature; `paid_without_access` by a single-person `balance.goodwill` grant no larger than the remaining unused service. After any fix a recheck compares the signed terms with the recorded facts, a human approver confirms that exact basis, and a later recheck resolves the case.

For an open under-billed ramp, pass `assurance_case` with `kind: "amendment"`, a `title`, and exactly `payload: {"ramp_catchup":true}` to `proposal.create`. A full-read proposer can prepare it. Nectar derives the amount and recipient. `GET /api/nectar/proposals/ID` shows the exact charge in `impact.rampCatchUp` and the localized recipient, subject, body and invoice citations in `payload.noticeDrafts`. An owner or finance member decides it with `proposal.decide`. On approval, `result.charge` names the staged one-time line for the next eligible subscription invoice. The same decision queues the saved message and the proposal shows its delivery outcome. Tax is computed by the invoice when applicable. Changed evidence or contact details invalidate the proposal, and out-of-date or rejected decisions have no billing or customer-mail effect. Preparation requires unambiguous issued rating evidence and remaining arrears billing service. Nectar refuses a charge when the historical difference requires discount, commitment or renewal reconciliation.

## Payment method choices and lifecycle

Existing-customer setup evidence is available in the customer's `billingRecord.hostedSetups` through `GET /api/nectar/customers/{id}` under the existing customer, invoice and payment read capabilities. Successful captures retain `paymentMethod.setupIntentRef`. Verified ACH additionally retains the observed `mandateStatus`, `mandateAcceptanceType` and `mandateAcceptedAt` (Unix milliseconds, supplied by the provider rather than the native consent clock). These facts are historical observations, never debit authority. Authorization wording and its version remain explicitly unavailable as `mandateText: null` and `mandateTextVersion: null`; older records with no provider outcome or acceptance time return null for those facts without reconstructing them. The permitted setup facts and their original audit events survive export and import; operational preparation, return capabilities and customer sessions do not. An operator with full read and export authority can retrieve the exact native accepted wording, digest, acceptance time and separate default choice through `GET /api/nectar/audit`, in the original `checkout.setup.start` event after restoration.

`portal.method.prepare` accepts the customer, binding, completed setup, operation (`default` or `remove`) and confirmation. Only the current owner with a fresh local factor can prepare it. The authenticated hosted customer reads their choices at `./portal/payment-methods/actions`, then explicitly confirms through `./portal/payment-methods/action` with the action reference, consent digest and confirmation. `./portal/payment-methods/action/reconcile` reads an uncertain original outcome without a second processor write. These customer paths require the scoped portal capability and exact origin.

`card.lifecycle.consume` accepts the binding, genuine provider event reference and confirmation. The current owner imports the event from the bound processor account; the caller cannot supply an event payload. Customer reads include safe `cardLifecycle` facts under the payment and invoice read capabilities.

`card.expiry.prepare` accepts customer, subscription, prepared replacement setup and confirmation. `card.expiry.send` requires the returned notice reference, exact basis digest and a second explicit confirmation. Customer reads expose `cardExpiryNotices`; only the preparing owner's current fresh session receives the executable preview. Restore retains historical outcomes and excludes executable send authority. These doors neither create debit authority nor retry uncertain mail.

Signed Stripe card observations enter at `POST ./api/nectar/stripe/card-events`. Configure the optional installation secret `STRIPE_WEBHOOK_SECRET` for that endpoint. With no secret the receiver denies intake. It verifies the signature over the exact raw bytes and a five-minute timestamp window, resolves one live native binding, then fetches the genuine event and current card facts from that binding’s processor account. Duplicate deliveries reconcile the original observation. Signed payloads alone never authorize notices, default changes or charges.

### Native payment retry policy and recovery

`POST /api/nectar/retry.policy.configure` requires an owner session with a fresh
factor and explicit `confirm`. `max_attempts` includes the original failure;
`window_days` bounds the elapsed failure window. Optional `plan` is the catalogue
price reference used by that plan. Optional `segment` instead names an explicit retry segment; supplying both is refused. `retry.segment.assign` requires a fresh-factor owner, exact `customer` and `customer_revision`, the current assignment `revision` (blank on first assignment), `segment` and explicit `confirm`. A blank segment clears the assignment. Labels use lowercase letters, numbers, underscores and hyphens, up to 64 characters. No cadence or metadata value enrolls a customer. Applicable plan and segment overrides use the smallest count and shortest window independently; the default applies only without an override. These settings affect only future exact
invoice consent. `automatic.collection.prepare` accepts `enable_retries`; it is
false unless explicitly selected. The customer and human approval steps retain
ordinary automatic-collection custody.

A failed invoice response includes `attempt_count`, `next_payment_attempt`
(epoch milliseconds, or null), and `retry_status`, which is `charge_paused`
while the next try [waits for the owner](#an-automatic-charge-that-waits-for-the-owner). The invoice page and the
consented endpoint's `invoice.payment_failed` snapshot use the same stored count
and scheduled instant at failure. Later holds and revoked authority suppress the
current next time; immutable earlier events remain historical snapshots.

`GET /api/nectar/recovery` reads recorded failed cohorts and actual allocated
payments, with currency, decline reason, attempt and recorded dunning-step
breakdowns. `GET /api/nectar/retry-comparison` publishes the known-outcome test set,
the default and fixed schedules, their rates and amounts, and every configured
policy's replay. Both reports retain their declared read capabilities.

`POST /api/nectar/retry.churn.record` lets a fresh-factor owner explicitly
attribute an actually ended subscription to its unpaid failed invoice. It binds
`invoice`, `subscription_revision` and `end_date`, requires `confirm`, and neither
ends a subscription nor changes a financial fact. Exhausted retries alone never
count as churn. The recovery report exposes eligible exact attributions to the
owner and the resulting count to authorized report readers.

See the [versioned decline table](docs/retry-table.md) and
[published timing comparison](docs/retry-comparison.md). Automatic retry policy
approval and the remaining live processor matrix are still pending; these
native test-mode doors do not establish production operation.

A hard-declined card may be replaced through `retry.method.prepare` with an
owner's fresh factor and explicit confirmation. The own-customer hosted door
`/portal/retry-method-recoveries/:id` records a separate exact acceptance.
`retry.method.decide` requires an independent authorized human when one exists,
or explicit sole-owner confirmation. Approval schedules one confirmation of the
same PaymentIntent within the original caps and deadline. It never modifies the
earlier quote. Executable recovery authorizations are excluded from archives;
historical proposals cannot revive debit authority.

For an exact `authentication_required` refusal, `retry.method.prepare` additionally
accepts `authenticate: true`. This keeps the same saved card and creates separate
exact customer terms and human approval. Approval schedules no attempt. After
approval the accepting customer explicitly confirms at the same hosted recovery
door; one durable claim permits one on-session confirmation of the original
PaymentIntent. The current customer session, owner and approver factors, invoice,
method, dispute stop, original count and deadline are checked again. Other hard
declines cannot use this branch and the card remains blocked for unattended use.

The server follows only the provider's verified HTTPS authentication action on
`hooks.stripe.com`; it never creates another intent or asks for a receipt email.
The return URL contains no customer capability. A short-lived, path-scoped,
HttpOnly SameSite=Lax cookie retains the already accepted hosted session, with
Secure on HTTPS. The callback discards every query parameter and redirects to a
clean page before rendering. A customer check or the scheduled reconciliation
reads the original intent and captured charge; callback parameters never prove
payment. Cancellation, uncertain responses and repeated confirmation cannot
create another provider write. Existing recovery authority exclusions and erasure
apply to this branch. Provider guidance: [server confirmation and redirect
authentication](https://docs.stripe.com/payments/3d-secure/authentication-flow#redirect-to-the-bank-website).

## Dunning sequence preparation

The current DUN-002 slice is owner-confirmed and pending ct policy approval.
`GET dunning` and `/app/settings/dunning` expose policies, failed-invoice
sequences, scheduled local dates and honest send outcomes to the current owner.

`dunning.policy.create` takes `name`, `scope` (`default`, `plan` or `segment`),
`scope_ref` for a price or an explicitly assigned retry segment, comma-separated
`offsets`, `end_day`, `end_action` and `confirm`. Policies are immutable. A
matching specific policy prevents enrollment under a default. An invoice-only
policy uses `keep_active` and sends no update capability. `dunning.enroll` takes
an issued failed `invoice`, the exact `policy` and `confirm`; its first-failure
instant and billing timezone stay frozen.

On a step's exact local date, `dunning.mail.prepare` takes `series`, `step` and
`confirm`. The current owner needs a server-recorded fresh factor. Preparation
sends nothing and freezes the recipient, amount, language, source and wording.
`dunning.mail.send` separately confirms `delivery`, `basis_hash` and `confirm`.
An expired earlier dunning setup is retired only when never started or definitively expired at the provider with no completable SetupIntent; open or uncertain originals block replacement. A durable claim precedes the provider call. Expired, changed, held, settled,
withdrawn or already-claimed steps cannot send. No missed-date catch-up,
uncertain resend or replacement preparation bypass is available.

Update links use the existing fifteen-minute hosted customer session and an
owner-prepared card setup; the earlier original factor deadline also applies.
Saving a new default grants no debit authority. A separately prepared
`retry.method.prepare` may name `dunning_delivery` to bind that exact message to
the unchanged invoice and original PaymentIntent. Existing customer acceptance,
human approval, hard-decline rules and original retry caps remain binding.
Each claimed message is a recorded step exposure. Report groups use the immutable policy identity and step ordinal across invoices; each group links its actual invoices and preserves its configured day offset. Cash is attributed only by
the explicitly linked collected attempt and its actual payment allocation;
other receipts retain unrecorded attribution. No count or amount is inferred
from message timing.

After the final date, `dunning.end` requires the exact `series`, `action` and a
fresh-factor owner `confirm`. `keep_active` leaves access unchanged;
`mark_unpaid` records the native unpaid label without changing debt or features;
`restrict` participates in ENT-002 decisions for only that invoice's
subscription, restoring after actual settlement. For `cancel`, first review and
confirm the existing governed subscription cancellation; final confirmation
records its actual lifecycle transition and never bypasses credit governance.
`dunning.withdraw` takes `series` and `confirm`, stops pending actions and revokes
that sequence's emailed sessions. A restored sequence has historical custody
but no send or terminal-action authority. Archives exclude both dunning
authority tables, and erasure withdraws this record family.

Subscription reads preserve the ordinary subscription source record. Request `include_state=true` on the subscription detail URL to include the current observed state, its effective observation time and immutable transition history. The subscription page and customer history include that projection. Subscription readers without both invoice and payment read capabilities receive only the date and timezone in each cause; the internal schedule checkpoint is never part of the subscription source response.

Native subscription creation retains its own `subscription.created` event alongside the initial `subscription.state_changed` event. Lifecycle observation does not turn creation into an update or repeat either event. A scheduled observer whose read basis loses a race leaves its page pending for the next tick and completes successfully; audit-storage failures still fail the tick and roll back the transition.

## Repository TypeScript SDK

The maintained [TypeScript SDK](sdks/typescript/README.md) provides typed native
metering, explained entitlement decisions and DEV-005 metadata operations. The
[runnable sample](examples/typescript-sdk/README.md) compiles the actual client,
submits a caller-identified observation and gates access on the returned decision.
It supports a usage credential paired with a separate prepare reader, or an
existing authorized member session. Member writes retain the exact Origin check.
No SDK permission is added: accountants and credentials still cannot replace
metadata, and removing authority applies on the next SDK request.

`NectarClient` takes the installation `baseUrl`, existing authentication `headers`
and an optional dated `version`. Omit `version` to preserve native credential
pinning. Every POST takes an explicit `idempotencyKey`; neither the client nor the
sample retries or generates another event identifier. `requestResult` exposes
the response version and replay header; `NectarApiError` retains the native status
and error body. Exact decimal quantities remain strings. Usage responses with
rejected events must be handled before treating an observation as recorded.

`metadata.get`, `metadata.write` and `metadata.list` support customer,
subscription, price, invoice, payment and credit-note records. Replacements name
the current revision and carry the complete map. Maps preserve all 50 exact
string pairs, including whitespace, Unicode, empty keys and own `__proto__`
properties. Filters encode the exact current key and value; pagination retains
both filter strings and the page size. SDK schemas follow the current
[published schema implementation](src/nectar/openapi.ts) and the native handlers;
the generic typed request method reaches other existing JSON operations under
the same authority.

The SDK also wraps native payment-link management and owner-issued portal
sessions. Its server-side examples return an already approved, active checkout
link and an explicitly requested hosted portal destination. They never accept
customer terms, create processor subscriptions, debit a customer or expose an
owner credential in browser code. A subscription payment link collects a card
in provider setup mode; a one-time payment link uses the existing test-payment
flow. Portal issuance requires the existing fresh owner session and approved
host, and returns a short-lived private capability that must not be logged.

### One-time checkout attribution

Use a trusted signup receiver on the checkout origin, for example behind a
same-origin proxy. The owner issues a dedicated application credential with
`POST /api/nectar/credential.issue` and
`{"name":"Checkout receiver","scopes":["checkout"]}` after the usual factor
check. Keep it server-side. This scope can attest to or withdraw attribution
and read a known link and attempt pair in this installation. It cannot list
orders, record payments, ingest processor events or execute refunds.

1. On the original CTA request, before rewriting its URL, the receiver verifies
   the handoff (for example with Trowel `readHandoff` v1 or v2) against the
   expected destination. Strip the raw reference before redirecting, logging,
   tracing or persisting anything. Bind the verified result to the same signup
   in server custody. Require current consent. Discard browser assertions and
   keep editable UTM labels separate. If verification, binding or consent is
   missing or uncertain, omit `attribution`. Never put contact data in these IDs.
2. Fetch `GET /pay-links/LINK` with `Accept: application/json` on the server.
   Keep the returned `attemptToken` private and present the offer to the buyer.
   When `terms.seats` is set, add `?quantity=N` to that address for the buyer's
   number of seats and send the same `quantity` with the start.
   After confirmation send `POST /pay-links/LINK/start` with JSON, the Nectar
   origin in `Origin` and the checkout bearer in `Authorization`. Construct the
   body from an allowlist. Only the receiver supplies the last field.

   ```js
   const body = {
     name, billing_email, address, confirm: true, language: offer.language,
     offer_hash: offer.offerHash, attempt_token: offer.attemptToken,
     ...(verified && consent ? { attribution: {
       consent: true, releaseId: verified.releaseId,
       ...(verified.clickId !== undefined ? { clickId: verified.clickId } : {})
     } } : {})
   }
   ```

   IDs use 1–128 ASCII letters, digits, underscores or hyphens. A release alone
   is valid. Invalid attribution is rejected before checkout. For retries use
   the same token and body. A changed handoff cannot replace a claimed one.
   Persist the returned `id` as ATTEMPT with LINK in the server's checkout job.
   Forward the attempt-scoped `Set-Cookie` to that browser unchanged and send
   it to the returned `url`. Never expose the bearer. If the provider response
   was lost, use the existing reconciliation form on `returnPath`.
3. On return, the browser posts `{"confirm":true}` to
   `/pay-links/attempts/ATTEMPT/finish` with its cookie. A successful JSON
   response and `GET /pay-links/attempts/ATTEMPT` with JSON accept both give
   `status: "complete"` and `orderId`. HTML exposes `[data-order-id]`. Use only
   this opaque ID for browser purchase correlation. It grants no access.
4. The server reads the saved pair with its checkout bearer. Re-read after
   verified refund intake through `POST /api/nectar/stripe/payment-events`.
   The following example produces inputs for the site's signing adapter.
   The receiver supplies the configured site time zone and its own signer.

```js
async function readOrder(origin, authorization, link, attempt) {
  const path = '/api/nectar/checkout-orders/' + encodeURIComponent(link) + '/' + encodeURIComponent(attempt)
  const response = await fetch(new URL(path, origin), {
    headers: { authorization }, redirect: 'error', cache: 'no-store'
  })
  if (!response.ok) throw new Error('Checkout unavailable')
  return response.json()
}

const order = await readOrder(origin, authorization, link, attempt)
const { orderId, currency, amountMinor, purchasedAt } = order
const orderDay = new Intl.DateTimeFormat('sv-SE', { timeZone: siteTimeZone }).format(new Date(purchasedAt))
const original = { orderId, currency, orderDay }
const purchase = await signPurchase({ ...original, amountMinor })

// After each confirmed return, use the saved purchase identity and local day.
const next = await readOrder(origin, authorization, link, attempt)
if (next.orderId !== orderId || next.currency !== currency ||
    next.purchasedAt !== purchasedAt || next.amountMinor !== amountMinor) throw new Error('Order changed')
if (next.refundedMinor > lastSignedTotal) {
  const update = await signRefund({ ...original, refundedMinor: next.refundedMinor })
}
```

Use the destination's documented signing format and a private server signer.
Persist the original day once, even if site settings change. Serialize updates per
order, retry the same signed bytes until acknowledged, and persist the last
acknowledged total. For a USD 7500 purchase captured at
`2026-10-22T06:59:15.000Z`, Los Angeles uses `2026-10-21` for the purchase and
both cumulative refund values, 2000 then 3000. Fees and balance credits never
enter the total. The source reflects recorded, reconciled facts. A pending or
failed refund adds nothing. A success missing its debit, conflicting totals or
an over-refund can return 409. Pause signing on any error.

`paidStart` is null unless this is the first payment applied to a positive
issued invoice. Deduplicate by `paidStart.eventId` and use
`paidStart.occurredAt` (UTC allocation time). The event can fall on a later
local day than capture. Use only the current non-null `attribution`
(`releaseId` and optional `clickId`) while consent still holds. Stop attributed
delivery immediately on withdrawal and call `POST /api/nectar/checkout.withdraw`
with the checkout bearer and `{"link":"LINK","attempt":"ATTEMPT"}`. Purge
receiver copies too. Withdrawal clears the IDs without changing cash.

Migration 0175 stores the order ID at completion and keeps attribution on the
exact D1 attempt. Server reads survive restarts and browser cookie expiry.
Incomplete checkouts, setup and trials, pre-migration completions and erased
orders return 404. Erasure removes the attempt. Portable archives exclude
attempts, so restored financial history cannot be used to resume attribution.
`mode` is `test` or `live`; count only `live` as revenue. Nectar makes no analytics delivery.

### Embeddable pricing table

Owners can publish and unpublish offers on **Payment links**, which supplies
the iframe for a merchant site. `GET /pay-links/pricing` serves the installation's
published offers without a session. It quotes the full price including reviewed
tax before any promotion. Checkout opens in a separate tab and uses the selected
payment link. The optional `language` query parameter selects `en` or `es-US`.

The owner JSON action `payment_link.pricing` takes `link`, `revision` and
`decision` (`publish` or `unpublish`). Pass the link's `pricingRevision` from
`GET /api/nectar/payment-links`. Each successful change returns a new
`revision`. Publication requires a fresh factor and a usable payment link.
The table omits links with retired prices, changed terms, invalid trial dates
or no remaining capacity. Deactivation withdraws publication. Archives keep
link configuration and exclude the live activation with its publication. After
restore, an owner activates the link and publishes it again.

DEV-003 still requires the other six language SDKs and samples, embedded
checkout and portal components, a Stripe test-mode purchase, and the unchanged
metering journey across the full MOVE-010 relay and adoption boundary.


### Normalized subscription analytics

`GET /api/nectar/reports/normalized-mrr` and `normalized-arr` retain their source contribution and series fields and include `saas`: month-by-month customer movements, paying counts, logo and revenue churn, net and gross revenue retention, ARPA, customer cohorts and cumulative trial cohorts. All analytics monetary fields use normalized MRR, including on the ARR page. Ratios retain exact integer numerator and denominator fields; their `value` is null without an opening basis. Movement records retain both months' source contributions; cohorts retain their starting sources and each current cell, and trial members retain trial and first-positive sources.

Optional `period`, `customer`, `plan`, `segment` and `entity` filters combine exactly and remain in drill-through links. Duplicate filter parameters are refused. A plan is a native price ID or its original source reference and selects whole subscriptions containing it at each month end. Segment means the customer's current exact `segment` metadata and additionally requires customer reads. Entity means its current billing-entity assignment. Current memberships apply to the whole selected history. Catalog choices require catalog reads; segment and entity choices require customer reads. These reports preserve current report authority and refuse revoked access on the next request.

[Normalized subscription analytics](./docs/saas-metrics.md) publishes the complete normalization, movement, retention, cohort and filter definitions and the unqualified live-source comparison boundary. Source detail remains the ordinary report contribution door for the chosen metric, subscription and filters.
## Portal plan changes (PORT-003, partial)

The owner prepares `portal.change.policy` with `prices` (catalog price IDs),
`minimum_seats`, `pause_allowed` and the optional `upgrades_allowed` flag.
`policy.decide` requires independent approval or audited explicit sole-owner
confirmation. Upgrade confirmation is disabled by default and requires renewed
approval after a restore. A separately approved SUB-005 pause save also
requires `pause_allowed`. Signed commitment overlaps refuse a pause save.

A signed own-customer session opens `/portal/changes` and
`/portal/changes/ID`. With `Accept: application/json`, these return the same
allowlisted subscriptions, approved compatible choices and pending status.
The index retains request status independently of current change eligibility.
Choices currently support one active simple monthly flat or seat item billed
in arrears. Catalog descriptions are merchant text; interface labels use the
customer's language. No payment execution is authorized.

`POST /portal/change.request?session=TOKEN` requires the exact session Origin
and only `subscription`, `item`, `target_price`, `quantity`, `basis`,
`policy_revision` and `confirm=true` (or `confirm=yes` on the native form).
The displayed basis binds the subscription, approved signed terms, dated
renewal and lifecycle sources, business-local day, customer revision, catalog
choices and approved restriction revision. Changed sources require a fresh
review. Only a lower recurring amount can be requested. A seat quantity below
the configured minimum is refused. A downgrade below the active signed
minimum remains pending for a person, with the existing minimum intact.
Replays of the same exact request return its original identity, including
concurrent submissions. Requests have no execution, collection or mail authority.

Members with customer and subscription read capability can review the queue at
`GET /api/nectar/portal-changes` and `/app/settings/portal-changes`.
Configuration remains owner-only; ordinary governed subscription changes remain
separate. Erasure deletes operational requests and invalidates sessions;
archives may preserve non-executable pending evidence but never customer
sessions, and a later erasure journal refuses older personal archives.
With upgrade confirmation enabled, a hosted billing contact can use
`POST /portal/change.preview?session=TOKEN` with the displayed selection,
`basis` and `policy_revision` to get the prorated difference and the next
recurring invoice total. An eligible quote returns a session-bound
`confirmation`. `POST /portal/change.confirm?session=TOKEN` accepts
`subscription`, `item`, `target_price`, `quantity`, `quote` (the preview's
`confirmation`) and `confirm=true` (or `confirm=yes`). It requires the exact
session Origin and a current quote. The new plan takes effect on the
business-local day and ordinary billing applies the prorated price. Issued
invoices and direct payment collection use their existing flows.

Confirmation covers one active simple monthly arrears item at its current
quantity, starting before the confirmation day. It requires an approved
higher-priced choice of the same currency and item kind, the next unbilled
period, and compatibility with the business's proration policy. Contracts,
lifecycle restrictions, consolidated billing and other billing models require
merchant review. Ordinary downgrades, seat changes, non-term cancellation and
broader proration and collection remain open.

The same signed customer session opens `GET /portal/renewal/ID` to review the
current approved term and one optional approved save, with Cancel renewal always
available. GET is read-only and creates no offer or link. JSON reads use
`Accept: application/json` and project term dates, renewal state, uplift and the
save's exact period totals without internal inputs or signed narratives.
`POST /portal/renewal/ID?session=TOKEN` accepts only the displayed `basis`,
`confirm=cancel` or `confirm=save`, optional `reason`, and the save's `offer` ID.
The same-origin, own-customer, live-session, current-source and policy guards
run with the mutation and audit. Cancellation disables the next renewal at its
existing boundary. It needs one confirmation, with no mandatory reason or save. When the displayed
optional offer is declined, its outcome and optional reason are recorded with
the cancellation in the same transaction.
Save acceptance rechecks exact approved terms and changes billing atomically;
it neither issues an invoice nor collects money. Discount saves last their
quoted periods; pause saves suspend access and charges until the quoted date;
compatible downgrade saves retain existing item end dates, seat floors and
signed minimums. A below-minimum downgrade stays a pending human request.

`GET /portal/return/ID` shows an existing, unexpired own-subscription win-back
under the current approved policy. `POST` accepts only its `offer` and
`confirm=accept`, consumes it once and reactivates under its quoted discount.
No new message or offer is sent by opening the portal. A policy approval records
an operational portal-retention grant, which is excluded from archives. Both
its owner preparer and approver must remain active with their original authority.
Restoring policy and offer evidence alone cannot reactivate portal retention;
a fresh owner-prepared and approved policy is required. Renewal cancellation
remains available independently of the retention grant.


`POST /portal/change.preview?session=TOKEN` is a read-only same-engine estimate
for one current simple monthly flat or seat item billed in arrears. It takes
`subscription`, `item`, `target_price`, `quantity`, the options' `basis` and
`policy_revision`, and requires the exact session Origin. Only compatible
approved prices and quantities above the seat floor are accepted. Issued
periods, scheduled future items, changed sources and unsupported billing
calendars are refused. The answer projects the business-local effective day,
service period, before and after subtotal, tax and total, and their exact
difference. Its returned basis fingerprints the complete rating inputs and
policy; it confers neither execution nor payment authority. No service, invoice,
payment, audit event or outbound message is created. The existing customer form also opens the estimate in the customer language;
its optional hidden `confirm` field has no effect in this read-only door.
Ordinary change confirmation and collection remain unfinished.

### Reviewed remittance receipts

Members with receivables authority and customer, invoice and payment reads upload a USD CSV with `remittance.upload` (`file`, using the ordinary multipart or JSON file representation). No funds are recorded by upload or preview. Each row uses these ordered columns:

```csv
receipt_id,received_on,currency,amount,customer,invoice_reference,allocation_amount
synthetic-nectar-1,2026-10-15,USD,150.00,synthetic-nectar-2,CD-000001,100.00
synthetic-nectar-1,2026-10-15,USD,150.00,synthetic-nectar-2,CD-000002,50.00
```

Repeat the deposit amount and date for each invoice row. Receipt IDs are immutable across all uploads in this installation. Use exact dollars and cents and full invoice numbers. Customer is an exact external customer ID or native ID. Leave customer and both invoice cells empty for an unknown deposit; a person must identify its customer before confirming received funds. Conflicting or unresolved references are never partly guessed. Several equal invoice balances remain ambiguous.

`remittance.preview` takes `receipt` and an optional explicitly identified `customer`. For an advice of a head office this may be a branch whose bills it pays, now or on a bill already issued; an advice that names one branch's bills goes to that branch by itself. Choose before you confirm: a confirmed remittance cannot be moved to another customer. It returns proposed allocations, current balances, remaining funds, review reason and `fingerprint`. `remittance.confirm` takes that receipt, identified customer, fingerprint and `confirm: true`; it records one ordinary numbered received-funds receipt and every supported allocation atomically with the audit. Changed balances require a new preview. An exact repeated confirmation returns the existing payment.

`GET /api/nectar/remittances` lists staged sources, short payments and unallocated funds under the same read authority, with the ordinary `limit` and `cursor` pagination. For received funds awaiting allocation, call `remittance.allocate.preview` with `receipt`, `invoice` and `amount`, then `remittance.allocate` with the same values, returned fingerprint and `confirm: true`. If a person kept these funds apart from that invoice, the preview names them in `keptApartBy`, an earlier preview is stale, and only a person with approval can confirm. Ordinary `payment.allocate` and write-off recovery refuse these sources, and customer-balance application excludes them even under an automatic policy, so the separate review cannot be bypassed. Both confirmation doors require a person; application credentials and read-only members cannot move money. Replays, changed source payloads, stale balances, foreign customers, other currencies and erased sources cannot create another payment or allocation. Source-identity tombstones survive financial removal; restored receipts confer no automatic execution authority.

A staged advice pauses requests for the bills it may pay ([review](#review-money-held-for-a-bill)). When the money never came or is recorded already, a person with approval calls `remittance.set_aside` with `receipt` and `reason`. Those bills are asked for again. Nothing is recorded or moved, and the advice can still be confirmed later.

These doors record an operator-confirmed USD receipt from a file. They do not charge a processor, attest bank verification, claim processor settlement or complete the Plaid and PAY-007 acceptance still named in AR-002.

### Review a stopped undo or rollback

Read `GET /api/nectar/imports` before changing a move. Check the job ID,
state, `canManage` and `blockers`. A completed move with blockers must stay
in place. While a move is applying or reversing, both individual and bulk
cutover for that source wait (`move_unfinished`, 409). The historical shadow
list can include anonymous records. An erased customer cannot be adopted. A blocker with `cause: "erasure"` protects dependencies of retained
financial records. Do not erase anything to unblock a move.

Only when an `undoing` or `rolling_back` job offers `finish` can the importing
operator (also the owner for Recurly) confirm that review. Check the records
in `finish.keep` and the counts by kind in `finish.remove`. POST
`/api/nectar/import.job` with `job`, `action: "finish"`, `fingerprint` from
that review and `confirm: true`. This is irreversible. Never automate a
confirmation or reuse it after `undo_changed` (409). Read the journal again,
including after a lost response. New Recurly jobs can require multiple reviews
of up to 250 retained customers each. `finish.more` counts those still to
review. Check the final state (`undone` or `rolled_back`) and `kept` count.

`revenue.close` returns `import_unfinished` (409) with `detail.job` while a
move is unfinished. For [older strict rollbacks](IMPORTING.md#rollback-of-a-partial-recurly-move)
with blockers and no review, keep the database, journal and job ID. Escalate
just the ID. There is no Finish or forced close. Never retry or change the
job policy. After Finish or any new writes, [repair forward](UPGRADING.md#recovery-after-the-switch).

### Move-in customer investigations and rollback review

`move.investigate` also compares the mapped fields of retained uploaded Stripe customers with their current shadow-customer records. Cases identify changed name, billing contact, address or tax-exemption state without copying private field values into explanations. Corrections use the existing authorized customer update door; confirmation and recheck follow ordinary assurance custody.

The owner can POST `move.rollback.prepare` with `subscription`, `cutover_start`, `processor_ref` and `instructions`, read the retained plans at `GET /api/nectar/move-rollbacks/{subscription}`, then POST `move.rollback.confirm` with the returned `request`, exact `basis` and explicit `confirm`. Existing discrepancies also require `acknowledge_discrepancies`. Preparation and confirmation require the current owner session and fresh factor under the existing MFA policy. Agent credentials and other roles cannot read or change these private plans.

The immutable plan binds the captured source customer, subscription and invoice references, declared processor reference, planned boundary, source hashes, current comparison bases, case ownership and confirmations. Changed sources invalidate it; repeated confirmation records one review. The declared processor reference and instructions are owner-supplied planning evidence: neither is verified live processor readiness. Plans grant no cutover, refund, debit, outbound send or rollback execution authority. Erasure withdraws the plan and prevents captured-source replay.

Where an uploaded customer explicitly names a default payment method and exactly one current source-customer binding has a complete retained method inventory, investigation compares that captured reference with inventory membership. This proves membership only, with no mandate, current-default or collection claim. An absent or ambiguous inventory establishes no agreement.

Authenticated test-shadow subscription events captured through `webhook.stripe.consume` compare their latest active-subscription items with the native quantities effective on the event date. Current source-account binding is required; older event arrivals cannot replace the latest event. Unsupported states or conflicting events at the same timestamp withdraw this comparison. Other event kinds, complete method-detail parity and live cutover remain outside these supported comparisons. Scanning never contacts a provider or dispatches an event.
### Bank deposits and ordinary remittances

`bank.deposit.upload` stages one received bank deposit from `file` (the ordinary remittance CSV format) and a stable `bank_source_id`. Keep the original CSV `receipt_id`: it is the shared payment identity. The bank ID is a separate source reference, never a new payment identity. This is a person-reviewed record of received funds, not provider settlement verification.

Both upload doors return the canonical `id` and an opaque `source`. Pass those as `receipt` and `source` to `remittance.preview`, then confirm its exact `fingerprint` through `remittance.confirm` with `confirm: true`. Confirming the first source records and allocates the received funds. Confirming the other source of an already confirmed receipt records its provenance and audit against the existing payment without adding cash or allocations. This works in either order. Conflicting reuse of either stable identity is refused; matching amounts alone do not establish identity.

The payment receipt API and its native receipt page list both confirmed recorded sources. Unconfirmed sources remain in the receivables review queue. Source confirmation requires the existing member receivables capability; credentials cannot confirm. Customer erasure hides source references and preserves opaque replay tombstones, so a repeated upload cannot recreate erased money.

## Explicit billing notices

The current interim notice commands are owner-only and require a fresh
authenticator or passkey verification. The payment notices below require individual confirmation.
One email needs none: the one after the first declined charge of an invoice from a signup link
with automatic charges. It takes the place of a `payment_failed` notice for that invoice.
`GET /api/nectar/billing-notices` returns sender settings and delivery outcomes.

- `billing.notice.configure` takes `kind`, `sender` (`off`, `nectar` or `processor`), the current `revision`, and `confirm:true`. Specify `language` with paired `subject` and `body` to edit a template. Empty templates restore the translation defaults. Trial-ending templates use `{merchant}` and `{date}`. Invoice templates also use `{invoice}` and `{amount}`. An edited body must retain every fact. For `trial_ending`, omitting the language and template fields changes only the sender.
- `billing.notice.prepare` takes `kind` and `confirm:true`. For `trial_ending`, pass the running trial's `subscription`. For `payment_failed` or `payment_receipt`, pass `invoice`. The optional receipt `event` selects a specific positive allocation.
- `billing.notice.send`: the prepared `notice`, its `basis_hash` and a separate `confirm:true`.

A notice is informational: it grants no payment authority. Sender settings,
recipient, language, source or wording changes invalidate its frozen basis.
Each event can be prepared once. A trial event is identified by its subscription
and end date. An extension invalidates the previous preview and allows preparation
for the new end date. The trial email uses the customer's assigned billing entity
or the workspace legal name. Reserved trial templates containing invoice fields
stay saved and use the customer's locale defaults until the owner updates the
template. Owners can choose the sender, preview and confirm on the subscription
page. Local development captures confirmed trial emails in the development
outbox. Acceptance records provider acceptance. A receipt records a payment
allocation.

### Issued invoice email

The owner prepares `billing.notice.configure` with `kind: invoice_issued`,
`sender: off` or `nectar`, the current `revision`, `confirm: true` and an
optional `archive_email` for BCC. Confirm the returned request through
`policy.decide` as a separate approver, or use the explicit sole-owner path.
Once enabled, the scheduled job can submit each newly issued invoice once. The customer’s
billing email and `billing` contacts receive it, and `billing_cc` contacts are
copied. The localized PDF and an invoice-only link are included.

The link opens while the invoice is owed, and for 90 days after it is settled or
sent, whichever is later. A change of the customer's name, postal address or
phone leaves it open. It ends when the address it went to is corrected or taken
off the customer's record, when its mail bounced, when that person says they
never asked for it, and when the customer is archived or erased. The page then
says so and whom to ask, and shows nothing of the invoice. The same rules apply
to links already sent. The link of a person who opted out of the company's mail
still opens.

With the Business relay (`MAIL_PROVIDER=rer`), which takes one recipient and no
attachments, each recipient gets their own message. It carries a private link to
the invoice, one to its PDF, and the memo, remit-to and transfer details the
invoice prints. Both links live as long as described above. A
Business Stop holds queued relay invoices. So does a signed policy that names a
different installation from the paired Business settings, until they match. If a
Stop lands while a message is going out, the recipients not yet sent to read
`not_sent` with `invoice_delivery_stopped`, and a person can approve a resend.

An owner or finance member can call `invoice.delivery.prepare` with `invoice`
and a corrected `recipient`. The review returns its `id`, `basis` and the
message. Call `invoice.delivery.approve` with that ID as `notice`, that basis
as `basis_hash`, and `confirm: true`. The invoice read returns `emailDeliveries`
for those members, including distinct provider submission and event outcomes.
Finance can refresh a resend review before it is claimed. An address whose mail
was refused or never submitted can be reviewed again. To send the invoice again
to an address that already has it, because it was corrected or the customer lost
it, add `again: true` to `invoice.delivery.prepare`. Each review sends one
message: a double press or a retry sends nothing more, and another needs a new
review. A person who said they did not ask for the mail stays refused. An unconfirmed submission is
never retried by itself. Restored history retains the recorded message
and outcome, with `localAuthority: false` for old links and send approvals.

A paid invoice goes out as a paid invoice. The message, page and PDF say it is
paid, ask for no money, carry no way to pay and name any refund since. Sending it
starts no reminder. An address that accepted the unpaid invoice can be sent one
paid copy, by `invoice.delivery.prepare` or an `invoice_copy` proposal. Void,
disputed, written-off and fully credited invoices are never sent. An address that
bounced, or whose owner said they did not ask for the mail, stays closed.

An issued invoice prints the name and address it was issued with, whatever the
customer's record says later. The invoice read returns them as `billedTo`, with
`corrected` when they were changed since. An owner or finance member corrects
them with `invoice.correct`: `invoice`, `name`, `reason`, `confirm: true`, and
optional `address` and `update_customer`. The page and PDF then say that the
invoice was corrected and when. Its amount, tax and number stay. An invoice
issued before Nectar kept the address prints its issued name and no address.
When the customer's own money is held in the same currency, the message, the
page and `heldCreditCents` on the invoice read say how much. Nothing is applied
by itself.

An invoice paid in part says so in the message: what is paid, or paid and
credited, and what is still owed.

At the agent door, [`nectar.invoice.send`](docs/agents-and-access.md#mail-a-bill-or-a-reminder)
mails one issued invoice under the owner's yes, also where `sender` was never
set. It uses the same records, words and recipients, and sends no second one to
an address that has it. On purpose it can send a copy that says it is one, also
to an address that gave no clear answer.

Anyone who can read an issued invoice also gets `delivery`, and `proposals/ID`
returns it in `invoiceState` for a one-off invoice. It names no addresses:

| Field | Meaning |
| --- | --- |
| `status` | The worst outcome among the billing recipients: `not_emailed`, `waiting`, `not_sent`, `accepted`, `refused`, `unknown` or `suppressed`. |
| `sends` | One entry per recipient: `role` (`billing`, `copy`, `archive`), `status`, `reason`, `delivered`, `bounced` and `next`. |
| `reason` | The mail service's own code for a refusal, or `http_403` and the like when it gives none. A code Nectar does not know is passed on as it is. |
| `next` | The next step, and who takes it. |

`accepted` means the mail service took the message. It never means received,
read or paid. `unknown` may have gone, so Nectar does not send it again. Do not
repeat it: look at the deliveries and at the mail service, and tell the owner.

The Business relay refuses some recipients. Nothing is sent to them:

| `reason` | `status` | What to do |
| --- | --- | --- |
| `business_mail_recipient_forbidden` | `not_sent` | The owner has not turned on mail to customers. Once they do, a person can approve a resend. |
| `business_mail_recipient_opted_out` | `refused` | The person opted out of the company's mail. Send them no news and no offers, by any route. A bill they owe may still be sent on purpose; Nectar does not repeat a refused one by itself. |
| `business_mail_recipient_did_not_ask` | `refused` | The person used the "I did not ask for this" link. Send them nothing more, bills included. The bill stays open. |

After the last one Nectar offers no resend to that address, sends it no later
invoice, whichever mail service the company uses, and opens one follow-up task to
find who else should receive the bill. Other recipients still get theirs.

### Mail to someone who opted out

The Business relay keeps a company's mail from a person who opted out, except
mail about something they asked for or bought. Nectar marks that mail with a
`kind`. One table in `src/nectar/mail-kinds.ts` decides it for every customer mail.

| Mail | `kind` |
| --- | --- |
| Portal sign-in link the customer just asked for | `auth` |
| Issued invoice, its copy or correction, and a reminder of it by an agent | `transactional` |
| Payment receipt, failed payment, refund of a prepaid term | `transactional` |
| Failed card on a subscription, card about to expire | `transactional` |
| Renewal notice, changed terms of a subscription they hold | `transactional` |
| Reminder schedule, and any receipt, notice or refund text the company rewrote | none |
| Win-back, trial that ends, usage alert, usage correction, credit correction | none |
| Certificate reminder, confirmation of an erasure request, the archive copy of an invoice | none |

A customer who said stop to any tool of the company gets no mail that is a letter:
the ones without a kind, except their erasure confirmation. The archive copy goes
to the company itself. Nectar holds such a letter, records it as `rejected`, and
[an agent can give it stops said elsewhere](/docs/agents-and-access#when-a-person-says-stop).

Mail with no kind does not reach a person who opted out. Text the company writes
itself carries none, because Nectar cannot tell whether it holds an offer. The
memo and payment details on an invoice travel with it: keep offers out of them.
The kind changes no consent of the company. The owner's yes, the switch for
outside mail, Stop and the usage limits apply as before.

The relay takes 6 `transactional` mails a day to one person, and 50 a day from
one company to people who opted out. Past a limit Nectar keeps the bill, agent
reminder, receipt, failed payment, renewal, refund or changed-terms mail and
sends it once when the relay allows. What was paid or changed in between is read
again: a reminder of a paid invoice is dropped. A Stop, or mail turned off,
holds waiting mail. A lasting yes the owner takes back ends it. Sign-in links, failed-card and
expiring-card mails hold links that end within minutes, so they are recorded as
refused instead.


### Partial card payment on an issued invoice

The owner uses `invoice.partial.prepare` with `invoice` and `amount_cents`, then
`invoice.partial.confirm` with the exact returned `confirm` fields. Both steps
require a current local authenticator or passkey verification. Confirmation
reserves the original invoice; it does not accept on the customer's behalf.
The owner can inspect `GET /api/nectar/invoice-partial-payments`, withdraw an
unclaimed preparation with `invoice.partial.revoke`, or read the existing
provider outcome with `invoice.partial.reconcile` and `request`.

The authenticated own customer sees the exact approved payment on the existing
invoice page. A protected same-origin POST to `/portal/invoice-payment/start`
accepts `request`, `basis_hash` and explicit `accept`, and creates one test-mode
card Checkout. POST `/portal/invoice-payment/check` reads that existing outcome.
GET on the return page changes no money. No customer session reaches the
processor; its separate opaque return cookie expires with the customer session.
Captured cash and its invoice allocation are recorded together once. Unknown
outcomes retain the reservation and permit reads only. Archive restoration
restores financial history and unresolved reservations with no executable
owner or customer authority. This slice saves no method and schedules no debit.

After submission, editing the customer's billing address does not prevent
read-only reconciliation of that original card or ACH payment. The original
invoice, customer, processor binding, amount and reserved balance still have to
match, with verified provider cash and atomic receipt/allocation recording.
Before submission, changed customer revisions still require fresh preparation.


### Dated ACH remainder instructions

For an ordinary native USD issued invoice with a bound test customer and an
existing verified default bank method and active mandate,
`invoice.partial.schedule.prepare` accepts `invoice`, `scheduled_on` and
`mandate_ref`. The agreed business-local date must be today or later and no
later than the invoice due date. Preparation freezes the full current remainder,
bank method, processor account, customer, mandate and source. Fresh-factor owner
confirmation uses `invoice.partial.confirm` with its complete returned `confirm`
object. The own customer's hosted invoice page separately accepts or withdraws
that exact dated instruction through `/portal/invoice-payment/schedule` or
`/portal/invoice-payment/withdraw`. Merely observing a saved bank mandate grants
no Nectar debit authority.

This conservative current door submits no payment in a scheduled job.
`invoice.partial.schedule.execute` requires the preparing owner, a current local
fresh factor and explicit `confirm`, `request`, `basis_hash`, `scheduled_on`,
`amount_cents` and `payment_method_ref` on the exact agreed date. Changed sources,
methods, balances or revoked customer consent refuse; missed dates never catch
up. A durable once-only claim precedes the sole provider submission. Unknown
outcomes retain the invoice reservation and permit only the existing read-only
`invoice.partial.reconcile` door. Pending ACH and unavailable captured funds leave
the debt open; verified available funds record one receipt and allocation.
Dated acceptance authority is installation-local and excluded from archives;
retained claimed attempts can reconcile their original outcome without any new
provider write. Erasure withdraws authority and customer access.
## Native close preparation

`GET /api/nectar/close-tieout?period=2026-09` returns the current native preparation packet in the company's one billing currency (`currency`): source fingerprint `basis`, separate debt, received-cash, goodwill and revenue totals, exact source citations, explicit coverage states and supported case evidence. Full billing read authority is required. Issued invoices and received payments are selected through the requested month; their current allocations, credits, returns and journal outcomes are used. Customer credit movements are current. Revenue uses active native schedules and existing closed-period adjustments. Erased operational sources are withdrawn. This is a preparation view, not a frozen historical close or a provider reconciliation certificate.

`sources.payouts` lists recorded payouts in the report's currency by processor debit date in the business timezone. When no unique debit record is available, the packet uses the observation date and flags the payout for review. Each payout links to the processor record, its debit and available itemized transactions. The same balance transaction can serve as one payout's debit and another payout's itemized activity when the processor reports both relationships. Gross charges minus itemized transaction fees and refunds plus other signed activity give the computed net. The packet compares this with the processor-reported payout amount. A fee on the payout debit is shown separately. `netDepositCents` is populated when the processor reports the payout paid. Manual and incomplete itemization is reported as `null` with review reasons. Payout evidence participates in the packet fingerprint.

`POST /api/nectar/close.scan` takes `period`, the exact returned `basis` and an active owner or finance member ID in `owner`. It requires full billing read and proposal capabilities, rechecks the source basis and records cases atomically with its audit. Repeated scans reuse the same source case. Unapplied received cash is a review item; a pending existing bad-debt journal is a synchronization failure. These meanings do not establish missing processor fees, unsynced credit notes or failed provider tax commitments.

Use existing ordinary authorized financial doors for any fix. `assurance.approve` only confirms agreement on the exact current case basis; `assurance.recheck` resolves it after that confirmation and a fresh successful comparison. Neither scanning nor confirming grants allocation, journal-posting or period-close authority. The accountant page is `/app/close-tieout`, linked from Revenue schedules. Bank-statement matching, external-ledger fee reconciliation, provider tax qualification and broader connector, entity and currency coverage remain outstanding.

### Native sandbox clocks and test billing

Under GOV-001, current owner and developer members administer Test mode under
Settings at `/app/settings/test-mode`. Other members and application credentials
cannot read or change this sandbox. Administration checks current membership
and the existing fresh-factor requirements. It grants no live financial action.

- `GET /api/nectar/sandbox` returns the current source fingerprint, eligible
  active USD prices, excluded prices, immutable saved catalog copies and
  separate sandbox customers. Eligible prices are simple fixed and seat prices
  and graduated usage prices on meters that sum event quantities. Copy readiness
  requires an owner-reviewed declared tax policy and an eligible price.
- `POST /api/nectar/sandbox.catalog.copy` accepts `source_fingerprint` and
  `confirm: true`. It atomically copies the reviewed timezone, declared tax and
  billing intervals and the default retry count and window with prices. Copied
  prices and meters use separate sandbox identifiers, and graduated tiers are frozen.
  A changed source is refused. Repeating an unchanged copy returns its identity.
  Later live price retirement, new versions and tax changes do not alter it.
- `POST /api/nectar/sandbox.customer.create` accepts `catalog`, a synthetic
  `label`, an ISO `clock` with an explicit offset, optional `trial_end`, and
  parallel string arrays `price` and `quantity`. Use quantity `"1"` for a
  metered price. Only prices from that saved sandbox catalog are accepted.
- `GET /api/nectar/sandbox/customers/{id}` returns its independent clock,
  revision, immutable clock history, copied basis, synthetic usage, saved billing
  previews and isolated test-billing invoices, attempts and timeline.
- `POST /api/nectar/sandbox.usage.record` accepts `customer`, its copied
  `meter` ID, a synthetic `event_id`, decimal `quantity` text and ISO
  `occurred_at` with an explicit offset. An event must belong to a billing period
  that is still open on the sandbox customer's clock and can produce a preview
  within its clock limits. Periods entirely within a trial have no preview.
  Usage during the trial portion of a billed period is saved at zero charge.
  A quantity that would make the resulting preview exceed the rating engine's
  exact amount range is refused before it is recorded. The same event ID and
  values return `duplicate: true` even after the period closes. Different values
  under the same event ID on that customer return a conflict. Event IDs should
  be synthetic identifiers. An event redacted by customer erasure cannot be
  recorded again under its original ID for that sandbox customer.
- `POST /api/nectar/sandbox.clock.advance` accepts `customer`, its current
  integer `revision`, an ISO `clock` and `confirm: true`. Time moves forward
  only, within ten years of the sandbox start and 120 cumulative due windows.
  Concurrent or stale changes are refused atomically with their previews and
  audit. Each billing window is saved once. The same calendar and rating engine
  handles annual terms, trials, calendar-day proration, exact declared tax and
  graduated usage from the sandbox events in each newly due period.

- `POST /api/nectar/sandbox.processor.bind` accepts `customer`,
  `stripe_customer_ref`, optional `test_method_ref` and `confirm: true`. The installation-held Stripe
  binding must return a test-mode balance. The separate provider customer must
  have exact `nectar_sandbox_customer` and `nectar_sandbox_catalog` metadata and
  a saved test card. An explicitly supplied unattached test card must itself carry the same exact sandbox metadata; it is never inferred from another customer. Current live Nectar associations and foreign sandbox
  customers are refused in both directions. No key is accepted or returned.
- With that explicit test-only consent, a clock advance issues separate sandbox
  invoices from its immutable engine calculations and confirms test-card
  attempts. Every invoice retains its original PaymentIntent through retries.
  The copied default retry count and window feed the existing decline scheduler.
  Claims and audit precede provider writes; unknown outcomes stop further work.
- `POST /api/nectar/sandbox.billing.reconcile` accepts `customer` and
  `confirm: true`. It reads retained unknown test outcomes without creating or
  confirming an intent. It never treats a provider-list miss as permission to
  write again. Each advance processes at most 64 due attempts; remaining work
  stays visible for a later explicit advance.

Forms use the same action doors. Unbound customers retain preview-only clocks.
Bound customers have isolated test invoices, attempts, retry due times and
invoice-state history. Sandbox inbox entries are notice and receipt previews,
never external deliveries. No sandbox operation issues a live invoice, allocates
live cash, sends external mail or changes production time. Provider timestamps
remain provider facts; retry due times use the native customer's simulated time.
Archives retain test history and test-object identity custody but exclude executable processor consent, so a
restore cannot resume test debits. A restored customer with issued test history
cannot be rebound; create a new sandbox customer for another execution.

These native copies cover the supported pricing slice only. Full configuration
mirroring, other pricing instruments, plan and segment policies, complete
renewal and dunning parity and external notices remain DEV-004 work. A local
installation journey clock is separate from this persisted product sandbox.
Native erasure withdraws incidental personal text in copied labels, saved
previews and sandbox invoice calculations while retaining calendar and cents.

## Scheduled execution observations

An authenticated owner member can read `GET /api/nectar/job-runs`.
Finance, other roles and application credentials cannot read this door.
It returns `runs`, the latest 50 dispatcher invocations, newest first. Each
has an immutable invocation identity, cron expression, scheduled instant,
actual start and finish instants, status, sanitized error category and its
ordered jobs. Timestamps are Unix milliseconds. Repeated or concurrent
invocations of the same scheduled instant retain separate identities.

A job is `not_started` until the dispatcher reaches it, `running` during its
call, then `completed` or `failed`. A thrown failure stops the same downstream
work as before; those job rows retain null start and finish times. A returned
`status: failed` is recorded without changing the job's existing continuation
behavior. Completion means that invocation returned normally: handled
per-item payment, delivery or synchronization failures remain in their
existing source records and are not a claim of settlement or delivery.

The dispatcher renews a heartbeat each minute and between jobs. On a later
normal tick, an invocation with no heartbeat for thirty minutes becomes
`interrupted`; its running job becomes interrupted and downstream jobs stay
unstarted. This reports an expired execution lease, including a stopped Worker,
rather than claiming to distinguish every cause of a lost heartbeat. Neither
this classification nor reading history retries any work. Ordinary future
ticks retain each product job's existing eligibility, authority and once-only
claims; interrupted invoice automation is not automatically recovered.

`scheduled-reports` runs last in the `0 14 * * *` invocation. If only
this job is unfinished, the preceding jobs returned. Check their own
outcomes and each recipient's `report-schedule`. An interruption after
reservation and before the snapshot can leave `preparing`. An interruption
after the snapshot can leave `sending` with an unknown mail outcome.
Neither is retried for that reader and month. Follow the
[partial run guidance](docs/agents-and-access.md#when-a-daily-run-did-not-finish)
without replaying the invocation.

Error categories are only `storage_failure`, `job_failure`,
`job_reported_failure` and `execution_lease_expired`. Observations store no
customer identifiers, request or provider payloads, exception messages,
credentials or new executable authority. They are separate from the business
audit trail so a refused business audit can still be reported. Observation
storage failure stops dispatch rather than silently executing unobserved work;
if a final observation cannot be stored, the running record expires on a later
tick. There is no operational activation, resend or retry action.

Capacity remains unmeasured in `seed.json`. This history does not qualify the
required ten-thousand-subscription billing day or its timing and restart proof.
## Test bank-transfer instructions

An owner with a current local authenticator or passkey factor calls
`transfer.instructions.prepare` with `customer` and `account_ref` for an existing
owner-confirmed Stripe binding. The provider customer must be in test mode and
its cash-balance reconciliation must already be manual. Review the returned
exact basis, then pass its `confirm` object to `transfer.instructions.confirm`
only after explicit owner confirmation. This requests US bank-transfer funding
instructions for USD; it changes no reconciliation policy and authorizes no
collection, application or return. Unknown responses stay unavailable and can
never be resent. The owner can read retained status at
`/api/nectar/customers/{customer}/transfer-instructions`.

Only validated virtual remit-to fields are retained. Newly issued native USD
invoices freeze the instructions for their own processor route. Previously
issued invoices keep their original evidence. The own-customer invoice page,
PDF and portal show the frozen test instructions in the customer's language
until the invoice is paid.
Preparations are installation authority and are excluded from archives; retained
claims prevent repeat requests after restoration. Erasure withdraws remit-to
fields and customer access. No live processor or invoice-email qualification is
claimed by this foundation.

### Link an existing member to enterprise sign-in

An active member in a preset role opens **Sign-in security**, then **Prove provider identity**. The browser must retain that exact Nectar session and the one-use SAML browser binding. A valid signed provider assertion creates a short-lived request; an email match alone grants nothing. Its mapped role must equal the member's existing role. Owner and custom-role provisioning remain unsupported.

The owner reviews **Enterprise sign-in** under Access and confirms a second factor, even when the installation-wide MFA policy is off. `GET /api/nectar/sso-links` lists current owner-visible requests. `POST /api/nectar/sso.link.approve` takes `link` and the exact reviewed `basis` fingerprint. Approval rechecks the connection revision, immutable provider subject, original member session, member and operator state, role and MFA evidence. Binding, audit and termination of prior member sessions and unused sign-in tokens commit together. Member and operator identifiers and historical attribution remain unchanged.

A pending request has an inactive SCIM reservation with its request identifier. SCIM can read or deactivate it; activation cannot grant authority. Deactivation invalidates pending proofs and blocks that subject until fresh owner connection authorization. Removing a linked user ends existing sessions and in-flight sign-ins immediately; reactivation never revives an old session. Configuration changes rotate provisioning credentials and invalidate pending requests. Exported archives retain billing and audit history but contain no connection, binding, enterprise session or pending-link authority. Live provider qualification and OIDC coverage remain separate obligations in GOV-003.

### Declared tax sources

`GET /api/nectar/reports/tax-sources?period=2026-Q3` reads ordinary issued invoice sources and credit notes, in the company's one billing currency (`currency`), issued in the selected business-local quarter. An optional `customer` selects one customer. The default is the current business-local quarter. Each entry links to `GET /api/nectar/reports/tax-sources/<source-id>` with the same selection; a source outside that selection is refused. Both require current report-read authority. The matching signed-in page is `/app/reports/tax-sources`; `/app/exports/reports/tax-sources.csv` additionally requires export authority.

Groups retain each invoice's exact frozen declared jurisdiction, including a separate missing-jurisdiction group. `netTaxableBaseCents` and `netExemptBaseCents` start from the original invoice bases and include signed adjustments in each credit's issue quarter. A full void uses the original frozen lines (`void_frozen_lines`). Cancellation and usage credits use exact saved line evidence when available (`saved_credit_allocation`). An ordinary credit adjusts the base when every line of its invoice has one tax treatment (`uniform_lines`). Credits flagged `credit_not_allocated` contribute zero to the net bases. When their tax is known, their subtotal appears in `unallocatedCreditSubtotalCents`. When tax attribution is unknown, their full amount appears in `unattributedCreditCents`. Known tax uses explicitly saved source-attributed adjustments. CSV `jurisdiction` rows show the page's group totals alongside the quarter total and the individual source rows.

The credit source detail includes `evidence.allocation` with before and after subtotals and sums of lines marked taxable, all in cents. A frozen exemption classifies those lines as exempt. For a cancellation the figures cover only the affected advance lines. For a usage correction they cover the saved before and after replay bases. A credit without allocation evidence has a null allocation.

A write-off of an invoice with VAT or GST is a source of its own (`write_off`) in the quarter it was recorded, and its recovery another (`write_off_recovery`). They change known tax only: the bases stay as invoiced (`baseState: as_invoiced`), and the source detail shows the amount and its tax under `writeOff`.

Policy and exemption edits preserve issued facts. Erased calculation facts remain unknown. The report lists unsupported currencies and prepaid funding invoices as excluded. Imported history, provider transaction reconciliation, complete credit attribution and provider filing formats remain outstanding.

### Economic nexus (TAX-004)

`customer.create` and `customer.update` accept optional `tax_destination_state` for a US state confirmed by the customer. Omission on update keeps the state, and `unknown` clears it. Nectar copies the value to the invoice when it issues. Issued invoice detail, list, CSV and bill-run JSON exports expose the frozen field; earlier invoices without a confirmation have `null`.

`GET /api/nectar/reports/tax-nexus` and `/app/reports/tax-nexus` require report-read authority. The owner can use `POST /api/nectar/tax.nexus.configure` with `state`, inclusive `starts_on` and `ends_on`, a positive USD `sales_threshold` as a decimal string or a positive integer `transaction_threshold`, and a `registered` boolean. Both thresholds may be supplied. Set `entity` to a billing entity returned by the report, or omit it to use the default billing business. Periods cannot overlap within the same entity and state. To edit thresholds or registration, submit the same entity and dates with the rule's current `revision`.

The report sums original USD invoice subtotals, counts each matching issued Nectar invoice once, and shows how many transactions used other currencies. Drafts and unknown destinations are excluded. It records the figures at 80% and 100% of either threshold once per unregistered billing entity, state and period and queues mail to the owner. Registered periods show **Registered**. Registration is owner-entered.

### Pantry invoice and payment sync (BOOK-001)

Finance and owners can open **Pantry sync** from More or from an issued invoice.
Accountants can review the posting history and outstanding balances. Connect
one Pantry book for the installation billing company using private Worker
bindings `PANTRY_ORIGIN` and `PANTRY_INTEGRATION_TOKEN`. For local Nectar, put
these in its private `.dev.vars`. Use the HTTPS origin of the self-hosted Pantry
installation, or a loopback HTTP origin when Nectar runs in local mode. In
Pantry, create an integration credential with `contacts:read`, `invoices:write`,
`payments:write` and `post`. [Pantry sibling integration reference](https://run-pantry.com/docs/integrations)

- `POST pantry.configure` takes `income_account` and `bank_account`, the
  Pantry chart account ID and the existing bank or clearing account ID. The
  optional `tax_code` selects an existing Pantry sales tax code for Nectar’s
  declared sales tax. An empty `tax_code` clears that selection.
- `POST pantry.contact` takes `customer` (the Nectar customer ID) and `contact`
  (the Pantry customer contact ID). Set the mapping before the first posting.
- `POST pantry.sync` takes `invoice` (the Nectar invoice ID). A positive issued
  zero-tax USD invoice posts as one accounting line. For a positive USD invoice
  with a supported declared flat-rate tax basis, Nectar sends a Pantry draft
  with separate taxable and exempt amounts. Review and issue the matching draft
  in Pantry, then sync again. Nectar checks the issued subtotal, tax and total
  before sending payments. Each allocation creates one Pantry payment for its
  allocated amount. A sync processes up to 20 pending allocations for that
  invoice. Run it again if allocations are still pending. Named billing entities
  and prepaid funding invoices are excluded.
- `GET pantry-sync` returns recent source balances and posting results with
  posting errors first. Add `?invoice=ID` for any eligible invoice. The report
  subtracts the last confirmed Pantry open balance from the current Nectar
  balance. Adjustments such as credits and write-offs can produce differences.
  `notSentHere` is 1 when an invoice has a credit, refund, write-off or return,
  which this per-invoice link never posts.

**Send what is new** at `/app/pantry` sends invoices with their credit notes,
payments, refunds, returned payments, write-offs and recoveries. One in another
currency goes at the rate recorded for its day at `/app/reports/currency`, and
its payment at the amount that arrived in the bank. Goodwill credit and a few other records are listed and never sent;
see [What the books do not get](docs/agents-and-access.md#what-the-books-do-not-get).
The month check on the same page names each difference, with its amount in the
record’s own currency. Agents use `nectar.books.send`, `nectar.books.check` and
`nectar.books.entries`. See
[Keep the books in Pantry right](docs/agents-and-access.md#keep-the-books-in-pantry-right).
This needs a Pantry credential with `contacts:write`, `invoices:write`,
`payments:write` and `post`. After the first send, `pantry.sync` is refused
with `pantry_use_send`, so that no payment is recorded twice. Payments it
already posted keep their references, and Pantry recognises them.

Retry a failed posting from the same invoice. Nectar preserves the body and
Pantry idempotency key across retries. Before rotating a credential, resolve
pending writes with the original credential. Install the replacement privately,
then have the owner save the account mapping again. Nectar verifies a previously
synced invoice in the same Pantry book before accepting a replacement for a book
already in use. Account and contact mapping changes apply to new postings. An
invoice's payments use the contact already saved on its Pantry posting. A failed
balance refresh preserves the last confirmed balance and shows the refresh error.
