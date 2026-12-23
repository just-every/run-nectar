<img src="public/brand/mark.svg" width="72" height="72" alt="Nectar">

# Nectar

Nectar is free, open source subscription billing for a B2B software or service
business: monthly plans, seats and metered usage turned into invoices you can
explain line by line, with credits, payment evidence and overdue follow-up.
It runs on your own Cloudflare account. Collection and delivery use your
configured services and their separate authorizations.

- Guides for the owner and the finance team: [docs/](docs/overview.md), published on the run site at `/docs`
- What it does and what it will not do: [CONTRACT.md](CONTRACT.md)
- What is proven and how: [ACCEPTANCE.md](ACCEPTANCE.md)
- [Adapt Nectar to your business](ADAPTING.md) with the [Kettle & Crumb example](examples/kettle-and-crumb/README.md)
- Billing one job at a time instead of a plan: [getting started](docs/getting-started.md#the-first-billing-cycle)
- The JSON API and agent credentials: [API.md](API.md)
- Moving in from Stripe Billing or Chargebee: [IMPORTING.md](IMPORTING.md), and from [Paddle](docs/from-paddle.md)
- [Upgrade your company's adapted checkout](UPGRADING.md)
- [Saltmarsh Outdoor Co. local handoff](examples/saltmarsh-outdoor/RUNBOOK.md) covers Chargebee move-in, warehouse access and a pickup invoice
- [Halyard Desk: a week of billing run by an agent](examples/halyard-desk/README.md)
- [Juniper Legal adaptation and rehearsal](examples/juniper-legal/README.md)
- The project site: [run-nectar.com](https://run-nectar.com)
- Source code: [just-every/run-nectar](https://github.com/just-every/run-nectar)

## Run it locally

Install `rer`, the Run Edit Run command, then start Nectar (the same two lines
as [run-nectar.com/run](https://run-nectar.com/run)):

```sh
curl -fsSL https://runeditrun.com/install.sh | sh
rer dev just-every/run-nectar
```

The first line installs `rer` for you alone, with its own Node if you have no
Node 22 or later. The second clones Nectar, installs it, sets up a local owner
and starts it. Already have Node 22 or later? `npx -y @runeditrun/rer dev just-every/run-nectar`
does both in one line. To start it again later, run `cd run-nectar && rer dev`.

From a checkout, `rer dev` alone launches it for review: it installs pinned
dependencies, sets up a local owner on a free port, starts the real app and
prints `RER_READY` and a sign-in link. To install for a real owner, run `npx -y @runeditrun/rer install just-every/run-nectar`, then from the checkout:

```sh
rer setup --owner-email you@example.com
rer dev
```

If this shell cannot find the launcher after installation, run
`export PATH="$HOME/.local/bin:$PATH"`. If RER cannot download a pinned
runtime in a managed container, see [runtime recovery](RUN-LOCALLY.md#recover-a-pinned-runtime-download).

Commands that run project work select the exact Node version declared by the
project. They use an exact matching installed runtime or a checksum-verified
copy cached at `~/.rer/node/node-vVERSION-PLATFORM-ARCH/`; when needed on
supported platforms, the runner retrieves the official Node release and checks
its SHA-256 against `SHASUMS256.txt`. It does not change global Node installations.
Set `RER_NODE_AUTO=0` to disable automatic selection. If selection is disabled
or acquisition fails, the command reports a repair invocation in this form:
`npm exec --yes --package=node@VERSION -- node SCRIPT VERB --cwd PROJECT`.
Help, check, describe, doctor and stop do not select or acquire Node.

After `RER_READY`, `dev` prints `RER_SIGNED_IN EMAIL` and `RER_OPEN URL`.
Open that URL on this computer: the app opens signed in as the owner and
finishes first-run setup at `/setup`. Treat the line as a credential.
For a local role rehearsal, open `/signin` in a separate profile that
has opened the private owner link, then select the invited member. Until
first-run completion is stored durably, app routes send the signed-in owner to `/setup`;
signed-out visitors sign in and return there. Once complete, `/setup` opens the
app or settings. Local mail is suppressed; no external email is sent.

The saved local port is used; a first setup saves the first free port from 8787. Explicit ports are decimal
integers from 1 through 65535 and must be free; a busy requested port fails
instead of silently moving. Only `127.0.0.1`, `localhost` and `::1` are allowed.
Dev applies the selected host and port to both the listener and runtime bindings;
readiness is bounded and failure stops the owned processes.

Missing non-interactive setup answers exit 3 and name the manifest fields.
Read `rer-setup.json` and place a mode-0600 JSON answers file inside the checkout,
for example `.rer/local/answers.json`. Pass its checkout-relative path with
`rer setup --answers .rer/local/answers.json --non-interactive`. Use the manifest field names,
for example `{"OWNER_EMAIL":"owner@example.com"}`. Secret values stay in
private inputs and never go in command arguments. A setup rerun with the saved
owner and origin preserves existing owner/data and exact private settings.
Conflicting saved identity or origin reports an actionable recovery path.
Review reset's exact removal inventory before confirmation; export domain data
first if it should be restored, and import only into an empty destination.

Queue waits report immediately with a reason and numeric one-based position,
then refresh about every 15 seconds while waiting. Package mode has no queue status command; a waiting command reports its live position.

Use the setup prompt instead of `--owner-email` when entering the real owner
mailbox. Open the `RER_OPEN` URL printed by `dev` on this computer; the app opens
signed in as the owner. No external email is sent. `dev` serves
live editing with HMR and stays in the foreground on its first invocation; a
compatible repeated invocation reuses the server and exits. Stop `dev` with
`rer dev --stop` or Ctrl-C, and stop `preview` with
`rer preview --stop` before build or verification.

```sh
rer verify
rer describe
```

`rer verify` runs the suites listed in `verification.json`, including browser
journeys and restore tests. Use an unconfigured, disposable checkout of the
revision you want to test. Run `rer install` and `rer build` there before
`rer verify`. RER provisions Chromium for verification. For a quick local pass, run
`rer check --profile first-party` and `rer run typecheck`.
If a managed shell picks up a different Playwright installation, follow
[browser recovery](RUN-LOCALLY.md#recover-the-pinned-test-browser).

Use `rer describe` to inspect the checkout's actual commands and flags. The
maintained pins are Node 22.20.0 and pnpm 10.12.4. See
[Backup and restore](docs/backup-and-restore.md) for the export, reset and
restore order. Read [Run it locally](RUN-LOCALLY.md) for data custody,
deployment and remote-transfer support.

## How it is built

One Cloudflare Worker with D1, Base's owner sign-in and local development
outbox (`src/base`, `src/modules/operator-auth`), and Base's import kit for
move-in (`src/modules/import-kit`). Nectar's own code is in `src/nectar`:
domain modules (rating, bill runs, receivables, collections, proposals,
move-in), the doors (`http.ts`, `actions.ts`, `views.ts`, `doors.ts`) and
script-free server-rendered screens (`ui/`, styled by `public/nectar.css` on
the tokens in `public/fonts/fonts.css`). The schema starts in
`migrations/core/0014_nectar.sql` and evolves through the later migrations in
the same directory.

The browser journey and restore round trip (`tests/nectar/journey.mjs`) run
from a disposable fresh clone. After installing its locked dependencies, run
`NECTAR_TEST_CHECKOUT=1 rer run test:journey`.

Local durable data lives in `.wrangler/state`; private settings default to
`.dev.vars` with mode 0600. `rer export` writes durable billing data, settings and
calculation evidence. Back up private configuration and source separately. See
[Backup and restore](docs/backup-and-restore.md) for the archive boundaries.
`deploy --dry-run` builds
and validates without provider requests; real deployment needs the owner's
Cloudflare account and a real mail provider, and local checks do not establish
hosted acceptance. See `OPERATIONS.md`, `SEED-COMMAND-CONTRACT.md` and
`RUN-LOCALLY.md`.

MIT licensed.

### Check an Orbit draft

An owner can issue a dedicated `orbit_status` credential in Access. Choose
30 days (default) or until revoked. The owner can renew the same preparer
before or after expiry. With its current credential the workflow can
[submit quotes and check its own drafts](API.md#orbit-subscription-drafts).
It sees only the draft ID and whether review is pending or approved. A person
still reviews the terms and approves the subscription in Nectar.

### Connect a company agent

Pair Nectar through your Business using the installation owner. Connect the agent to
`/mcp` at the installation origin with a Business-issued credential carrying
`setup:read`. Call `nectar.setup.status` to see which setup steps are complete, and
what remains before the first paid invoice, who takes each step and where.
[From a new installation to the first paying customer](docs/agents-and-access.md#from-a-new-installation-to-the-first-paying-customer)
walks through it.
Review the policy and audit trail at `/agents` in an owner session.

[Delegate billing reads](docs/agents-and-access.md#delegate-billing-reads)
lists the separate scopes for invoice previews, [overdue discovery](docs/agents-and-access.md#review-todays-overdue-invoices), reminder planning,
reminder delivery, [invoice email](docs/agents-and-access.md#check-an-invoice-email),
[payments after reminders](docs/agents-and-access.md#measure-payments-after-reminder-attempts),
refund status, collections detail, monthly revenue,
[trial outcomes and applied payments](docs/saas-metrics.md#compare-trial-outcomes-with-payments) and
[monthly MRR movements and retention](docs/saas-metrics.md#read-monthly-retention-through-business).
Grant only the work needed. The company chooses autonomous access, review,
prior approval or denial.

Hosted Business currently sponsors agents through the owner only. It sends
no staff roster, staff grants or withdrawal stream. The following test
exercises Nectar’s receiver on a disposable installation.

After `pnpm run build`, run
`pnpm exec node tests/nectar/clause-runner.mjs delegated-reads delegatedReadsFlow`.
The journey sends a signed synthetic roster, then uses the installation
owner’s **Access → Delegated billing reads** forms to link and withdraw
existing staff. It exercises all ten reads, held approvals, replay and Stop
across Worker restarts. To rehearse rollback on the same store, set
`NECTAR_DELEGATION_BASE` to the absolute path of the built `dist/server`
from signed `v0.1.15` for this command.

For the signed reminder evidence journey, run
`pnpm exec node tests/nectar/clause-runner.mjs reminder-delivery reminderDeliveryFlow`.
Set `NECTAR_DELIVERY_BASE` to the absolute path of the built 0.1.16
`dist/server` to compare the same synthetic store before and after the change
and rehearse rollback. The previous Worker retains the native events and tasks
and has no `nectar.reminder.delivery` tool. Revoke affected consents, close pending
approvals and withdraw affected links before a downgrade. No data migration or event replay is needed.

#### Reconcile collections and answer a billing question

For both reads on one connection, request `read.reports read.customers read.subscriptions read.invoices read.payments`.
Pairing alone grants neither read. Leave existing grants in place unless the
owner authorizes more access. After connecting an MCP client, send each request
separately to `/mcp`. Replace the dates for the period under review.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"nectar.billing.summary","arguments":{"metric":"paid_starts","from":"2026-10-21T00:00:00Z","to":"2026-10-23T00:00:00Z","asOf":"2026-10-23T00:00:00Z"}}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"nectar.billing.summary","arguments":{"metric":"confirmed_collections","from":"2026-10-21T00:00:00Z","to":"2026-10-23T00:00:00Z","asOf":"2026-10-23T00:00:00Z"}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"nectar.billing.summary","arguments":{"metric":"net_recoveries","from":"2026-10-21T00:00:00Z","to":"2026-10-23T00:00:00Z","asOf":"2026-10-23T00:00:00Z"}}}
```

Check each result's coverage before quoting totals. Use the exact customer
read below to answer the individual question. The aggregate cannot identify a
customer. A `403 insufficient_scope` means the grant is incomplete. The
customer tool also disappears from discovery if any customer read is missing.
Stop on a disconnected pairing (`401`).

#### Answer one customer's billing question

Before looking up billing or replying, verify the requester's association with
this account and their right to receive billing details through a trusted
business record outside the message. A reference supplied in a ticket, a
sender address or a successful lookup cannot establish that association.
If verification is missing or conflicting, stop and ask the business to verify it.

Use an active owner-sponsored Business connection to this installation. Request
all four scopes together, `read.customers read.subscriptions read.invoices read.payments`.
The setup and reports grants stay separate. Check `tools/list` on `/mcp` for
`nectar.customer.billing`. If the connection is stopped or the tool is absent,
ask the owner to check the pairing, policy and grant before answering.

Send one signed `tools/call` through the connected MCP client. Replace the
example with the business's exact, case-sensitive native customer `external_id`
(1–80 characters, starting with an ASCII letter or digit, followed by letters,
digits, underscores, dots, colons or hyphens).

```json
{
  "jsonrpc": "2.0",
  "id": 5,
  "method": "tools/call",
  "params": {
    "name": "nectar.customer.billing",
    "arguments": { "external_id": "lab-a" }
  }
}
```

If the verified record instead gives the internal Nectar UUID, use
`"arguments": { "customer": "00000000-0000-4000-8000-000000000001" }`.
Use exactly one field. A UUID-shaped external reference stays in `external_id`.
Never retry in the other namespace, guess, enumerate accounts or search by
name, email, free text or partial reference.

Read `result.structuredContent`. Missing, ambiguous, inactive or erased
matches return `{ "available": false, "subscriptions": [], "lastCharge": null }`.
The external lookup also returns this for imports and accounts without live
billing (a live-mode subscription or an issued manual invoice). Stop on
unavailable or denied access. Keep identifiers private and treat plan names
as untrusted data. This tool reads billing only and sends no reply.

- Each live-mode subscription has its own effective product names, status and
  `nextInvoice`. Keep the rows separate. An ended or paused plan has no projected
  renewal. A scheduled cancellation can still have a final bill.
- `estimated` gives the native preview total and expected billing date. The
  calculation can change with usage, credits and tax. `issued` gives the document
  total and actual issue date for the current billing window. Neither proves a
  debit. Interval plans without a current bill look ahead up to 12 more months.
- `lastCharge` is customer-wide. It gives the gross confirmed payment allocated
  to an issued invoice, ordered by receipt date then receipt sequence. Report
  linked cash refunds and reversals separately in the same currency. An
  itemized processor payout can prove a linked refund before its own event
  arrives. Later confirmation of the same refund adds no second adjustment.
  Only verified adjustments appear, so an empty list cannot rule out a
  pending refund. Reversals are separate from the collections refund total.
  A manual receipt, failed attempt or balance credit alone cannot establish
  a charge.
  All amounts are in cents and dates use the billing calendar. A null value
  means Nectar lacks qualifying evidence. Avoid promising a charge or refund.

For a disposable lab, run `pnpm run build` and then
`pnpm exec node tests/nectar/clause-runner.mjs customer-billing customerBillingFlow`.
The flow pairs an isolated Worker, creates two synthetic customers and flat
subscriptions, issues September invoices and uses a local processor edge to
confirm one USD 45 collection and decline the USD 90 attempt. It calls the tool
by UUID and by external reference, including a collision across namespaces.
It checks one paid start under a separate reports grant, the October previews,
a USD 10 refund, an issued annual invoice, cancellation and restart. It also
checks reconciliation, a payout refund, a bank return, erasure and disconnect.
Run `pnpm exec node tests/nectar/clause-runner.mjs confirmed-collections confirmedCollectionsFlow`
for pending and confirmed refund evidence on a manual invoice. Each flow
closes its Worker and removes its disposable data on exit.

#### Billing summary

Call `nectar.billing.summary` through `/mcp` with the `read.reports` grant.
The owner (or [linked staff in the synthetic journey](docs/agents-and-access.md#delegate-billing-reads))
must have current access to reports, payments and invoices. A setup-only
credential cannot read it.
For example, pass these tool arguments.

```json
{
  "metric": "net_recoveries",
  "from": "2026-09-01T00:00:00Z",
  "to": "2026-10-01T00:00:00Z",
  "asOf": "2026-10-15T00:00:00Z"
}
```

Use UTC timestamps ending in `Z`. The window includes `from` and excludes `to`.
The inclusive `asOf` cutoff must be at least `to` and no later than now.
The response repeats the window and cutoff, identifies the source, defines the
metric and explains what evidence is needed. Only `coverage: "complete"`
makes the result available, including a genuine zero, and `reasons` say why
a figure is partial or missing. `no_source` means no
connected evidence, `partial` means incomplete coverage, `denied` records an
explicit restriction and `read_failure` means the read failed. Keep nulls
unavailable. Never divide by a zero denominator.

- `confirmed_collections` returns one `amounts` row per active currency. Each
  payment enters `paymentCount` and `grossCents` once, when first applied to
  an invoice. Cash returned in the window enters `refundCount` and
  `refundedCents` once per processor account and refund reference.
  `netCents` is gross less refunds, in the original currency. A recovered
  payment already contributes to gross. Use `net_recoveries` separately to
  investigate recoveries. Fees, payouts and balance credits are excluded.
  A complete quiet window returns `[]`. Missing or conflicting cash evidence
  for a successful refund gives `partial` coverage and null amounts. This
  includes a processor debit first reported after `asOf`, even if a
  native completion later matches that debit. Before
  billing started there is no figure. A window spanning the start is partial.
  `bySource` splits the same cash by join source, as described below.
- `net_recoveries` groups cash by currency and dates recovery by allocation.
  Nectar can show partial gross cents from payments recorded against executed
  write-offs. Ordinary receipts do not qualify. Stripe is explicitly denied.
  A net figure requires authorized failed obligations and their unique payment
  allocations, including failures before the window, plus linked refunds, lost
  disputes and reversals through the cutoff. For example, 100.00 recovered less
  a 20.00 reversal is 80.00 in the same currency.
- `paid_starts` counts accounts whose first payment applied to an issued
  invoice with a positive total was applied in the window, known through the
  cutoff. A trial or a card saved at signup is not a paid start; the first paid
  invoice is. Accounts imported from another biller are left out (reason
  `imported_history`), because they may have paid before moving in. Before the
  first issued invoice's date there is no figure (`no_source`,
  `billing_not_started`); a window that starts before it is `partial`
  (`billing_started`).
- `paid_conversion` counts the accounts that completed a payment link (a join)
  in the window, as `denominator`, and how many of them had a first paid
  invoice by the cutoff, as `numerator`. Before any payment link existed there
  is no figure (`no_join_links`); a window that starts before the first link is
  `partial` (`join_links_started`).
- `paid_starts` and `paid_conversion` return `bySource`: one row per `source`, `medium` and `campaign` that the
  join link carried, with `via: "join_link"`. `source: null` there means the
  link carried no source. `via: "other"` counts paid starts of accounts Nectar
  did not create through a join link (created by staff or the API).
- `confirmed_collections` returns `bySource` rows with `source`, `medium`,
  `campaign`, `via`, `currency`, `grossCents`, `refundedCents` and `netCents`.
  A payment counts under the source on the paying account's join link, however
  long after the join it was paid. A refund counts under the account whose
  payment it returned, in the window the cash went back, so a row can be
  negative. The source says which link the account joined through, not why it
  bought.

  Rows with `source: null` are unattributed cash. `via: "join_link"` means the
  link carried no source. `via: "source_removed"` means the account joined
  through a link, but its source record is gone: the customer was erased, or the
  store was restored from an export, which leaves join records out. Cash moves to
  this row after an erasure, so an earlier reading of a source can be higher.
  `via: "other"` means no completed join link is recorded.

  Add rows within one currency, never across currencies. Each currency lists up
  to 100 rows, unattributed rows first and then the largest by cash moved. When
  `bySourceComplete` is false, `bySourceRest` gives the count and totals of the
  sources left out. `bySource` plus `bySourceRest` always equals `amounts`. Read
  shorter windows to see more of them. When `amounts` is null, so is the split.

To reconcile Business numbers, read `confirmed_collections` and `paid_starts`
over the same UTC window. Compare only activity after the relay's first run.
For new reports, group by `source_day` (YYYY-MM-DD in UTC) after delivery
finishes. Each paid start and payment uses the first qualifying application.
Keep currencies separate.

For each processor account and refund reference, **the first verified cash
source fixes the instant**. A processor debit recorded first uses its
occurrence time. A completed native return recorded first uses its completion
time (the credit issue time for a prepaid refund). An uncertain claim or
success notice without a verified debit cannot set it. Both the signed
window and the managed UTC day use that instant, even if the other source
arrives before the first reporting tick. The refund report still shows
native details and the supporting processor transaction with their own dates.

For example, if a Nov 23 00:01 UTC debit is verified first, a later match to
a Nov 22 23:59:30 UTC completion keeps the refund in Nov 23 collections.
If the native completion was verified first, both reads keep it on Nov 22.
Delivery time never determines the day.

A frozen UTC day can distinguish Nov 22 from Nov 23. It cannot distinguish
23:59:30 from 23:59:55 on Nov 22. When both sources predate the upgrade
and a pending or settled report leaves both instants possible, a window
containing just one returns `partial` with `refund_date_unknown` and null
amounts. A window covering both counts one refund. If the date record is
missing, any window covering either source returns `partial` with
`refund_evidence_incomplete` and null amounts, even when it covers both.
An older undated report has no reliable day on the wire. See [upgrade and rollback](OPERATIONS.md#managed-numbers-across-an-upgrade).

##### Which source led to a paid join

Put a payment link (`/pay-links/LINK`) behind the site's join buttons and
carry the visit's source on it as `utm_source`, `utm_medium` and
`utm_campaign`: a campaign link can name them itself, and an analytics script
such as Vane writes the visit's source onto links marked `data-vane-join`. The
join page passes those three values, and nothing else from the link, through
the visitor's start, and Nectar keeps them on the join. They are a label every
visitor from that source shares, never an identifier, and they grant nothing.
A visitor can edit them, but every counted join still needed a completed
payment link and every paid start a payment applied to an issued invoice.
A product that starts joins from its own server passes the same three fields
in the JSON `POST /pay-links/LINK/start`.

Read `paid_starts` for which sources brought first payments in a window, and
`paid_conversion` for how many of a window's joins from each source have paid.
Visits by source come from the analytics seed over the same dates.

To see what each advert cost beside what it brought in, let Nectar
[send paid orders to an advertising tool](API.md#send-paid-orders-to-an-advertising-tool).

Repeat the same read after reopening the installation. The owner can find the
call in the audit trail at `/agents`. The summary reads local records and grants
no provider access.

### Reminder approvals and recovery

At `/app/cadences`, provider acceptance records a submission. Signed Resend
delivery and bounce events for the frozen recipient can both appear. A bounce
opens one task even on replay. A payment in full stops an unclaimed reminder.
Erasure clears that customer's wording, recipient and mail events. A shared
segment still belongs to the policy and a peer's unchanged reminder can still
be approved.

Before updating, pause writes and scheduled work, save the current revision,
and take a [private backup](docs/backup-and-restore.md). Also preserve the
installation database with its relay history. Portable exports exclude the
reporting start, acknowledgements and pending retry identities.

For a code rollback, pause processing again and preserve the latest database.
Keep additive migration 0174 and its data in place. Use the previous Worker
with reporting, erasure and reminder processing paused until the updated
handlers are restored. The previous Worker cannot interpret the new mail
events or reconcile processor-first retries. Check outstanding relay attempts,
balances and peer approvals before resuming. For a full restore, use the
archive's matching revision in an empty destination and reconcile subsequent
activity and erasures before enabling access. Never replay acknowledged sends.
