# Adapt Nectar to a business

Start from the checkout path in [README.md](README.md#run-it-locally). Run the
generic seed once to see its first-run flow. Put an adaptation's business data,
branding and setup instructions together under `examples/` so a normal checkout
still starts as Nectar. [Brightpath Physio](examples/brightpath-physio/README.md)
works through the steps below.

## Choose the branding surface

| Surface | Where to change it |
| --- | --- |
| Installed app name, sign-in and owner setup | `src/branding.json` is the default input for `APP_NAME` and `PRIMARY_COLOR` when a fresh checkout starts. Explicit `rer setup --answers` can supply those fields. The product logo and shell CSS live in `public/brand/`, `public/rer-theme.css` and `public/fonts/fonts.css`. The run site is a separate surface. |
| Merchant name, number prefix, invoice color, footer and remittance wording | Open **Business and tax → Billing identity → Invoice branding** (`/app/settings`) or call `business.configure`. New drafts snapshot these values. Issued invoices retain their saved presentation. |
| Customer portal header and accent | Use `portal.configure` in an owner session. See the [portal API](API.md#port-005-customer-sessions) for origin and sign-in requirements. The invoice page uses the invoice snapshot's accent and footer. |
| Customer-facing interface translations | Use the complete catalogues in `src/nectar/locales/`. For business-specific wording on invoices, use the invoice footer or customer invoice memo rather than changing a translation. |

## Add a customer field

Set `vars.NECTAR_CUSTOMER_FIELDS` in `wrangler.jsonc` to a JSON string containing
an array of field definitions, then restart `rer dev`. The delivery tooling
expects public bindings to be strings. The same setting lives in `deploy.json`
for owner-account hosting.

```json
"NECTAR_CUSTOMER_FIELDS": "[{\"key\":\"cost_centre\",\"label\":\"Cost centre\",\"hint\":\"Optional help text\"}]"
```

Use `"[]"` for the seed defaults. Keys are unique, start with a
lowercase letter, and may contain lowercase letters, digits and underscores,
up to 40 characters. Up to 50 fields are supported. Each is optional text with
a 160-character limit when entered at customer creation.

- **Create** opens in **Customers → Add a customer**. The initial values are
  saved with the customer as the first metadata revision. A signed-in member
  can also pass the relevant `metadata_<key>` string to `customer.create`.
- **List** shows the configured column and the customer detail shows the
  same value. Existing and imported customers can be assigned a value from
  their **Metadata** page, which also records later edits.
- **Search** uses the existing **Find a customer** lookup and matches the
  current metadata values. For an exact match, add both `metadata_key` and
  `metadata_value` to the Customers URL or the Customers API list URL.
- **Export** opens under **More → Exports → Customers and notes (CSV)**. The
  same exact-match query parameters work there. Configured keys add columns
  named `metadata.<key>`. The full map stays in `metadata_json`.

The values use native customer metadata, including its record permissions,
history, export and restore. Use a stable key when relabeling a field. Removing
its declaration stops showing the column while the stored metadata stays with
the customer. Keep sensitive data out of metadata and billing exports.

## Change an existing workflow default

Check **Business and tax** before editing a billing rule in code. Its **Payment
terms (days)** setting applies when the customer's invoice settings leave
payment terms blank. An issued invoice's due date is the issue date plus the
snapshotted number of calendar days. After a settings change, re-prepare any
affected draft. A new timezone can be selected before the first issue. See
[the currency API](API.md#currency-and-composed-customer-sources) for the
supported paths before adapting the seed to a market outside the US.

## Check the result

Run `rer dev --stop` before building or verifying. Run `rer build` to emit the
Worker used by the runtime tests. If you changed a public Worker binding, run
`rer run delivery:spec` after building. Stage new files, then regenerate the
edition source lock and run its check as described in
[AGENTS.md](AGENTS.md#lander-regenerate). The lock covers branding and Worker
configuration as well as source.

Run `rer check`, `rer run typecheck` and the journeys that cover the settings
and data paths you changed. `rer verify` runs the full push and nightly plan.
In a Linux container that needs the init wrapper for launch, use
`docker-init -s -- rer verify` as well.
