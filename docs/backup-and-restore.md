## Downloads

**More → Exports** downloads, for your records or your accountant:

- issued invoices, usage events, subscriptions and customer billing records as CSV,
- current metadata for six record types as CSV, with an optional exact key and value filter,
- any bill run as one JSON document with every invoice's lines, calculation
  inputs, fingerprint, approval and issue events.

## Save the whole installation

From the folder Nectar runs in, stop the app and export everything:

```sh
rer dev --stop
rer export --output exports/nectar.rer
```

The archive holds portable billing records, approval and calculation evidence,
the audit trail, business identity, invoice and portal branding, payment
defaults, customer metadata history and configured Nectar roles. Its manifest
lists excluded tables and columns. Keep the archive private because it contains
customer and financial records. Keep your company Git commit and private
configuration separately.

Native sign-in identities and sessions, portal sessions, the local outbox,
private settings, live provider authorizations and webhook destinations are excluded. Plan to sign in
again, reauthorize integrations as needed, and verify the restored team access
before returning to work. Enterprise SSO and SCIM configuration is excluded.
An owner should plan enterprise identity recovery separately. On a different
origin, review the approved portal origins before issuing customer links.

Scoped Nectar agent credentials retain their verifiers and revocation history.
An existing credential remains valid in the restored copy unless it was already
revoked or the owner revokes it there. Use the archive to restore the same
company. For a different company, start with an empty checkout and apply its
own settings.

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

Use the same procedure on another computer, with your adapted source and
private configuration available there.
