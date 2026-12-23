# Nectar: agent instructions

Nectar is a Run Edit Run seed at just-every/run-nectar with the run site run-nectar.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Work on Nectar

Read [CONTRACT.md](CONTRACT.md) for billing rules and [ADAPTING.md](ADAPTING.md)
for company answers. Use `company.name`, `company.timeZone`, a supported
`company.currency` (USD, CAD, EUR, GBP, AUD or NZD), and optional
`company.offers` with a name and description. The first setup puts products in
`/app/catalog`. The owner adds price versions and reviews tax before billing.
Keep customer and financial data in the installation. Setup writes approved
company details to source, so restrict access to an adapted company's checkout.

Use the native owner/operator session for staff handlers. A signed Business
agent uses the paired door, its own grant and current company policy. Check
role and individual read capabilities at the data boundary. Keep customer
portal sessions and agent grants scoped to their installation and subject.
Pair as the owner and keep the MCP scope and tool names in `agent-surface.json`
aligned with the runtime. See [delegated billing reads](docs/agents-and-access.md#delegate-billing-reads)
for the separate permissions. Use the native preview, planning and report
services. A read never authorizes a bill, contact, checkout or money movement.
Before you update a deployed copy, [save its database](docs/backup-and-restore.md#save-a-deployed-copy-before-an-update).
Use [Backup and restore](docs/backup-and-restore.md)
before upgrades and preserve all applied migrations under `migrations/core`.
To update a company, also over several versions, start at
[Several versions at once](UPGRADING.md#several-versions-at-once) in the new release.
It says what to do in which order, what only the owner decides and how to go back.

Lander-Regenerate: node scripts/contract-docs.mjs write
