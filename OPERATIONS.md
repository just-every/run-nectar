# Nectar operations

Run all first-party operations from the composed, runnable edition checkout
with `rer`. To get a runnable checkout, run `npx -y @runeditrun/rer dev just-every/run-nectar` (set up only: `npx -y @runeditrun/rer setup just-every/run-nectar`; without Node: `curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-nectar`). Inside that checkout, `rer dev` alone launches it for review. The detailed flags and effects are in
`RUN-LOCALLY.md` and `SEED-COMMAND-CONTRACT.md`.

```sh
rer install
rer setup --owner-email you@example.com
rer dev
```

Use the setup prompt instead of the owner-email flag when entering the real
mailbox. Open the `RER_OPEN` URL printed by `dev` on this computer; the app
opens signed in as the owner and no external email is sent. Stop `dev` with
`rer dev --stop` or Ctrl-C, and stop `preview` with
`rer preview --stop` before build or verification.

```sh
rer verify
rer describe
```

Use `rer describe` to inspect the checkout's actual
capabilities. `rer check --profile first-party` validates the
declared command contract; it does not run application journeys or contact a
provider.

## Local data and recovery

Setup and development use explicit owner identity and real local migrations.
Dev and preview use the same owner and canonical `.wrangler/state`; dev identity
answers only on loopback to a holder of the checkout's dev key, and local mail
is suppressed. Private settings are
kept in `.dev.vars` with mode 0600 and are not copied into build output.

Local export creates a private archive with an integrity receipt and explicit
exclusions. Nectar's archive includes supported billing records, business
settings, customer metadata and calculation evidence. A customised checkout
also needs its source revision and private configuration to recover. Follow
[Backup and restore](docs/backup-and-restore.md) for the commands and
[Adapting Nectar](ADAPTING.md#keep-an-adaptation-through-an-upgrade) to rehearse
an upgrade. Nectar's archive commands work on local data.

Preserve ambiguous state and applied migration history. Never place a remote
credential, owner secret or local resource ID in source. A schema change needs
a forward migration and verified transition/recovery.

## Deployment

`rer deploy --dry-run` validates the real owner-account
deployment declaration and builds locally without provider requests. Real
deployment requires privately supplied `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN` and the declared owner/session/setup inputs.
For a Business using no mail provider, run `MAIL_PROVIDER=none rer deploy --dry-run`
and then use the same setting for deployment. No sender or mail key is required.
After the owner is claimed, run `rer signin` from the same checkout with the
deployment's Cloudflare credentials and confirm the one-time link. Pass the same
`--environment` if the deployment uses a named environment. For email delivery,
supply a verified `MAIL_FROM` and its `MAIL_API_KEY` through private deploy inputs.
Follow the owner-account deploy-kit
instructions under `node_modules/@runeditrun/rer/modules/deploy-kit`; account scope,
resource ownership, migrations, receipt and health checks are defined there.
Local validation does not prove hosted acceptance, provider delivery or remote
health.

### Invoice email

In Billing, the owner can prepare invoice email settings for new issues after a
recent security check. Approve the saved change under Business and tax → Policy
changes. The usual separate-approver and explicit sole-owner rules apply. Add billing contacts on the customer record and use the
`billing_cc` role for copies. Set the optional archive BCC on the Billing form.
Use a verified sender on Resend, SendGrid or Cloudflare, or the Business relay
(`MAIL_PROVIDER=rer`). The relay takes no attachments, so its mail carries private
links to the invoice and its PDF and the payment details printed on the invoice.
Fill in the remit-to details before you turn it on. With Resend, configure
`POST /api/nectar/mail/resend-events` for `email.delivered`, `email.bounced` and
`email.opened` (when open tracking is enabled), and supply that endpoint’s signing
secret as the private `MAIL_RESEND_WEBHOOK_SECRET` binding. For SendGrid,
Cloudflare and the relay, invoice history reports the submission result. Finance can review
the delivery history and approve a resend from the invoice, to a corrected address
or to one the service refused. The relay sends nothing to customers until the
owner turns that on; such an invoice stays not sent and can be sent afterwards. A
person who opted out gets no news and no offers, but the relay still takes a bill
they owe. A person who said they did not ask for the mail gets nothing more: the
bill stays open and Follow-up tasks says to find who else should receive it. The
invoice shows the reason and the next step. At the relay's sending limit, bills,
reminders, receipts and renewal notices wait and go once by themselves.
Use the remit-to, transfer and memo text for payment details only. An offer there
would travel inside a bill, to people who asked for no offers.
A Business Stop holds relay invoices, and so does a signed policy that does not
match the paired Business settings.
Bounces appear in Receivables → Follow-up tasks. After an archive restore, the
invoice screen keeps the message history and recorded outcomes. Old links expire
with their source installation, and restored queued or reviewed messages need a
fresh corrected-address review and approval to send.

## Hosted delivery

The seed-owned `packaging.json` declares the existing Worker, D1 migrations, private configuration and recovery procedure. Build with `pnpm run build`, refresh the import projection with `pnpm delivery:spec`, and check its freshness with `pnpm check:deployment-spec`. Package with `node scripts/delivery/base/cli.mjs package --config packaging.json --output rer-package`. Generated delivery output stays outside source control.

Managed mail uses the assigned relay URL and private installation credential. Assisted installs configure the chosen provider, sender and private API key; Cloudflare also needs its account ID. Provider acceptance does not prove mailbox delivery. Local development suppresses outbound mail.

With `MAIL_PROVIDER=rer`, Nectar also reports company numbers to the relay's events URL (`events` beside `MAIL_RELAY_URL`, same key) each minute: a customer's first paid start, each applied payment and each refund to the original method, as amounts in the payment's currency with hashed retry keys and no names, addresses or ids. It reports what happens after its first run, never earlier history. A paused Business, a rate limit or a failed call leaves the exact request body for retry. A signed Business Stop blocks delivery. Any other provider sends nothing.

### Live payment links

Turn live links off at `/app/payment-links/live` before you replace
`STRIPE_BILLING_SECRET`, roll the Worker back or erase the installation. Nectar
then closes the Stripe pages that are still open. If the key was replaced first,
a page can still accept a card for up to 24 hours, but it only places a hold:
without the old key Nectar takes no money on it, and the hold lapses after about
seven days. Save the old key again until the page shows no unfinished checkouts
to close the pages, record what was paid while links were on and release the
other holds. Pages opened by v0.1.35 or earlier charge at once instead, until
they expire. A Worker from before migration 0183 ignores the
switch and refuses live links. It records no payment made on a live page left open.

Portable archives leave the switch out, so a restored installation starts with
live links off. A D1 Time Travel rewind restores the database as it was,
including the switch. Remove `STRIPE_BILLING_SECRET` before a rewind, and after
it turn live links off before saving the key again.

Live links have been proven only against a simulated Stripe. Before sharing the
first live link:

1. Save the company's `sk_test_` key and buy once through a test link with a
   Stripe test card. Check that Stripe shows one captured payment and Nectar one
   paid invoice.
2. Save the live key, turn live links on and add a live-mode webhook to
   `/api/nectar/stripe/payment-events` for
   [these events](API.md#live-payment-links). Without it Nectar does not see
   disputes and refunds made in Stripe.
3. Buy one small item through a live link. Check in Stripe that the payment was
   authorized, then captured once for the exact amount. Check in Nectar that the
   invoice is paid once and the payment's `mode` is `live`.
4. Pay for it once more with the same email address. Stripe must show the second
   authorization canceled, and the buyer's page must say the card was not charged.
5. Refund the first payment from Nectar. Check that Stripe shows one refund and
   the invoice one credit.

### Managed numbers across an upgrade

New reports carry `type`, `idempotency_key` and the UTC event date in
`source_day`. Payments and cash refunds also carry `amount_minor` and
`currency`. A 201 records a new event. An identical retry returns 200.
Changing a body under the same key causes a conflict. Never add a date
to a pending undated report.

Pause billing, processor intake and scheduled work. Record the serving
Worker and bindings, take a D1 Time Travel bookmark and rehearse on a
restored copy. Stop the old Worker before switching. Keep migration 0176
and apply the additive `0177_cash_refund_dates.sql` on the same database.
Run one managed tick on the upgraded Worker before resuming billing.

Workers predating 0176 left no pending marker for
starts, payments or native refunds when it lost a reply. The first upgraded
tick conservatively preserves the undated format for that entire outstanding
backlog. A processor-only reservation keeps its original key even when a
native refund has since matched it.

Migration 0177 records the first verified cash instant per processor account
and refund reference in the same transaction as the evidence. It leaves
the reporting start, settled identities and pending bytes intact. It takes
the existing signed selection for retained data, preferring evidence that
matches a frozen UTC day when one is available. A settled 0176 report
has discarded its body. A pending body may still identify a day, but
cannot resolve two different times on that day. If both sources are
present at upgrade and either instant could explain the report, 0177
retains both possibilities even after delivery. Windows separating them
return `refund_date_unknown`. Compare a period covering both to count
the refund once. If the date record itself is missing, investigate
`refund_evidence_incomplete` for any window containing a source instant.
Never infer a date from a retry, receipt or acknowledgement.

For rollback, pause intake, billing and schedules again. If reporting is
authorized, drain existing reports with the upgraded Worker or hold them
unchanged. Stop it completely before restoring the saved 0.1.14 Worker
and bindings on the same stores. Keep 0177, all prior migrations and the
whole queue. The 0176 Worker can drain frozen bodies but still prefers the
native date on a match. Keep reporting and reconciliation paused and avoid
using its split windows until the upgraded Worker returns. After
re-upgrade, verify the retained queue and compare both UTC days before
resuming. Always honor Business Stop. Never clear acknowledgements, replay
history or change a retry key.

Refund dates travel with financial evidence in a portable archive. The
reporting start and queue are installation-local, so a portable export
alone cannot restore delivery state. Run `node tests/nectar/refund-dates.mjs`
against the current build. Pass the saved 0.1.14 `dist/server` directory as
its argument to rehearse replacement on 0176. For a pre-0176 build, use
`node tests/nectar/company-numbers-upgrade.mjs PATH`.
