# Changelog

## 0.1.4 — 2026-12-02

The hosted deployment specification (`management/integration/deployment-spec.json`) now lists 0136_regional_billing.sql. v0.1.3 added that migration but shipped a specification that stopped at 0135, so `pnpm check:deployment-spec` failed on the tag and a hosted installation would not apply it. Verify now runs `pnpm check:deployment-spec` after the build, so a stale specification fails CI. No new migrations.

Back up the installation, update to the tagged source and run rer setup or rer deploy; an installation set up from v0.1.3 gets 0136_regional_billing.sql if it does not have it yet.

## 0.1.3 — 2026-12-02

Set up an Australian workspace: country and region, AUD as the workspace currency, and one owner-reviewed declaration of Australian GST (a single rate on taxable lines) or no tax. Invoices, credit notes and manually recorded payments are in AUD. Receivables and ageing total in the workspace's own currency, so an Australian company reads and issues its invoices with no US tax policy or USD rate. A US workspace behaves exactly as before. Add 0136_regional_billing.sql.

The RPT-003 reports journey (`tests/nectar/reports.mjs`) now runs on its own against a fresh installation: it keeps its reviewed California declaration when the installation had none to restore.

Nectar pins rer 0.2.158, which fixes process identity checks for builds in workspace sandboxes.

Back up the installation, update to the tagged source and apply the new migration with rer setup or rer deploy.

## 0.1.2 — 2026-11-30

Pair Nectar to a Business and inspect native setup readiness with its owner-authorized MCP door. Add 0131_business_settings.sql, 0132_business_people.sql, 0133_agent_door.sql, 0134_agent_door_relay_upgrade.sql, 0135_business_retired.sql.

Back up the installation, update to the tagged source and apply all new migrations with rer setup or rer deploy. Pair through the Business using the installation owner. Apply setup changes through the existing native screens.

## 0.1.1 — 2026-11-26

The first published release since the v0.1.0 tag. Nectar is subscription billing for a B2B software or service business, and it runs in your own Cloudflare account; it never collects payments or sends anything for you.

Prepare Nectar for hosted installation with a generated deployment specification, dispatch-only Managed delivery, traceable Base packaging source and configured mail relay support. Billing and move-in obligations remain unchanged.

### What a billing team gets

- **Prices, meters and contract terms.** Versioned prices and metric meters, renewal and contract terms, amendments and approved exceptions.
- **Invoices you can explain.** Approved, numbered invoices with manual invoices, credit notes and corrections, partial payments and payment schedules.
- **Payment evidence and recovery.** Payment links, card lifecycle and expiry notices, retries and dunning sequences, voids, refunds, processor events and remittances, all recorded as evidence.
- **Collections with evidence.** Cadences, diagnoses and proposals bound to exact payment evidence; contact is held for unallocated disputed payments.
- **Customer financial privacy.** Ledgers, balances and entitlement evidence are read only with the matching financial capabilities, and withdrawn after erasure.
- **Tax quarters and exports.** Frozen quarter tax sources and scoped CSV exports.
- **Mail optional.** A Business can run Nectar with mail off, or configure a mail relay before enabling outbound delivery.

### Not in this release

Nectar does not collect payments, send mail on its own, or give tax or accounting advice.

### Upgrading

Install the updated source and retain existing migration names and bytes; every migration added since v0.1.0 is listed in RELEASE.json. Configure the selected mail provider before enabling outbound delivery.

## 0.1.0 — 2026-10-15

First tagged version of Nectar: customers, versioned prices and meters, subscriptions with approved contract exceptions, usage with stable ids, deterministic rating, approved and numbered invoices, credit notes, payment evidence, ageing and reminders, agent proposals that a person approves, and a Stripe Billing move-in kit.
