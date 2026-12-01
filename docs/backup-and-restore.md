## Downloads

**More → Exports** downloads, for your records or your accountant:

- issued invoices, usage events and subscriptions as CSV,
- customers as CSV, including their current category in `metadata_json`,
- any bill run as one JSON document with every invoice's lines, calculation
  inputs, fingerprint, approval and issue events.

## Save the whole installation

Stop the app and export its durable data from the folder Nectar runs in.

```sh
rer dev --stop
rer export --output exports/nectar.rer
```

The archive holds billing data, business settings (including default terms,
invoice branding and the category label), customer metadata revisions,
approvals, calculations and the billing audit trail. See
`scripts/installer/local.mjs` for the archive policy, including excluded
ephemeral authorities. Store it privately away from the app.

Keep the exact source revision and any adapted source, including
`src/branding.json` or its two nonsecret setup answers. The archive also
excludes private settings, sign-in sessions and the local outbox. Retain
recovery keys and provider configuration separately in private storage.

## Restore

In a separate checkout of the source revision that wrote the archive, install
the locked dependencies and place the archive in `exports/`. Then restore it.

```sh
rer install
rer import --input exports/nectar.rer --yes
rer setup --owner-email you@example.com
rer dev
```

Import refuses a damaged archive or a destination that already holds data.
When restoring in place, verify your backup before stopping the app and using
`rer reset --yes` to empty the destination. After restore, compare a known
customer, invoice calculation and settings, and download a new customer CSV.
An archive and a customer CSV serve different purposes. CSV downloads contain
the current reporting view, and `rer import` accepts the `.rer` archive.

Authenticator-app secrets travel only sealed under `MFA_KEY` (in `.dev.vars`
locally, a Worker secret when deployed). Keep that key with the archive; a
restore under another key or none puts members back at enrollment with the
reason shown; passkeys keep working.

If you are moving to a newer version too, restore at the archive's revision
first. Stop the restored app, update the adapted checkout, and run setup with
the same owner and origin to apply pending migrations. Check its data again
before replacing a working installation.
