## Downloads

**More → Exports** downloads, for your records or your accountant:

- issued invoices, usage events and subscriptions as CSV,
- customers as CSV, including their payment terms, their Stripe customer and
  their current category in `metadata_json`,
- payments as CSV, with the invoices each one settled and what was returned,
- current metadata for six record types as CSV, with an optional exact key and value filter,
- any bill run as one JSON document with every invoice's lines, calculation
  inputs, fingerprint, approval and issue events.

## Leave for another billing service

Another service can bill from the CSV files. Take them after the last bills you
issue in Nectar, and compare its first month with **Billing → Month → Prepare
draft** before you change over.

- **Subscriptions.** `bill_day` is the day of the month a customer pays;
  `anchor_day` stops at 28. `billed_through` is the first day not yet billed, so
  the new service starts there; when it is empty, start at `cutover_start`.
  `discounts_json` lists what is taken off and until when. A row whose
  `end_date` or `item_to` has passed is history. So is a trial whose `trial_end`
  has passed with `none` in `trial_payment`: no card was ever given for it.
- **Customers.** `payment_terms_days`, `purchase_order` and `language` go with
  each customer. `goodwill_credit` is credit not yet used: take it off the next
  bill. `stripe_customers_json` names the Stripe account and customer
  Nectar charges.
- **Cards** stay in your Stripe account. A service that charges through the same
  account can use them; with any other, ask Stripe to transfer them first.
- **Not in these files:** one-time charges not billed yet, paused Stripe
  subscriptions that the import refused, bills still open in Stripe, sent PDFs
  and mail texts. Keep the restore package below as the full record.

## Save the whole installation

Stop the app and export its durable data from the folder Nectar runs in.

```sh
rer dev --stop
rer export --output exports/nectar.rer
```

In Linux containers where PID 1 leaves exited helpers behind, run the
export under the [process reaper](https://github.com/just-every/run-nectar/blob/main/RUN-LOCALLY.md#recover-on-linux-when-the-container-leaves-zombies).
Check for a successful exit and the requested archive before continuing.

The archive holds portable billing records, approval and calculation evidence,
the audit trail, business identity, invoice and portal branding, payment
defaults, the customer category label, customer metadata history and configured Nectar roles. Its manifest
lists excluded tables and columns. Keep the archive private because it contains
customer and financial records. Keep your company Git commit and private
configuration separately. Keep `src/branding.json` or its two nonsecret
setup answers with your company source.

Native sign-in identities and sessions, portal sessions, the local outbox,
private settings, live provider authorizations and webhook destinations are excluded. Plan to sign in
again, reauthorize integrations as needed, and verify the restored team access
before returning to work. Enterprise SSO and SCIM configuration is excluded.
An owner should plan enterprise identity recovery separately. On a different
origin, review the approved portal origins before issuing customer links.

Billing links stay on this installation. The archive can retain signed
settings, policy and audit evidence. Restoring that evidence does not link
staff. Check current authority with the issuer before allowing agent traffic.

Nectar agent credentials retain their verifiers and revocation history.
Credentials with the `prepare` and `usage` scopes remain valid in a restored
copy until revoked. Orbit intake, status access and permission to renew
a preparer stay with the original installation. This includes grants marked
**Until revoked**. After restore, issue [new Orbit credentials](https://github.com/just-every/run-nectar/blob/main/API.md#orbit-subscription-drafts)
for future submissions. Signed-in reviewers can still check restored drafts.
Use the archive to restore the same company. For a different company, start
with an empty checkout and apply its own settings.

## Restore

Make a fresh clone of the recorded company commit. Install and import
before creating an owner.

```sh
rer install
rer import --input /absolute/path/to/nectar.rer --yes
rer export --output exports/restored.rer
rer run --script ./scripts/compare-archives.mjs /absolute/path/to/nectar.rer exports/restored.rer
rer setup
rer dev
```

Import refuses a damaged archive or a destination with existing data.
Compare exports before setup. Once the owner signs in, visit **More → Access**
and use **Restore sign-in** for intended members. Then confirm a known record
and the member's read and download access in the running app.

Authenticator-app secrets travel only sealed under `MFA_KEY` (in `.dev.vars`
locally, a Worker secret when deployed). Keep that key with the archive; a
restore under another key or none puts members back at enrollment with the
reason shown. Passkeys still depend on the relying-party host they were enrolled for.

If you are moving to a newer version too, restore at the archive's revision
first. Stop the restored app, update the adapted checkout, and run setup with
the same owner and origin to apply pending migrations. Check its data again
before replacing a working installation.

Use the same procedure on another computer, with your adapted source and
private configuration available there.
