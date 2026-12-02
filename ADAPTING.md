# Adapt Nectar to your business

For a review, start with `rer dev` from the checkout. For a company installation,
choose the owner and app branding before the first launch. Run `rer install`,
create `.rer/local` with `mkdir -p .rer/local`, and use `install -m 600`
to place your answers at `.rer/local/answers.json` inside the checkout. Run
`rer setup --answers .rer/local/answers.json --non-interactive`, then `rer dev`. [Run it locally](RUN-LOCALLY.md) covers
runtime recovery and local owner sign-in. Read the [Kettle & Crumb example](examples/kettle-and-crumb/README.md)
for a complete set of sample choices.

## Set the brand customers see

Pass a `company` object in the answers file to open customer billing sign-in at
`/` and start the staff workspace with your billing details and products. Use
the legal billing name, billing address and a public billing mailbox for
`name`, `address` and `email`. Supply the billing `timeZone` and one of
Nectar’s workspace currencies (USD, CAD, EUR, GBP or AUD). Use the
same installation origin for the portal. The owner still confirms the
installation identity on first sign-in. Setup leaves existing billing profiles,
customers, catalogs and portal policies in place.

The first run uses the standard INV prefix and 30-day terms. Each `offers`
entry supplies a catalog product name and optional description of up to 500
characters. The customer sign-in page uses the company locale when its
translation is installed. A billing email entered later in staff settings
appears on invoices. To publish it on the sign-in page, also supply it as the
company email in setup. Set each product's
billing interval, price and tax treatment in the catalog before billing it.
Add or import customer records with their actual billing addresses before
they request sign-in links. Those links use the installation’s configured
mail delivery. Review your tax policy before issuing invoices.

- **Installed app and sign-in.** Use `APP_NAME` and `PRIMARY_COLOR` in a private
  setup answers file passed to `rer setup --answers FILE --non-interactive`.
  Setup writes those two values to `src/branding.json` before the build. Keep
  that source file or the two nonsecret answers with your adaptation. The
  project's separate marketing run site has its own edition identity.
- **Invoices.** In **Business and tax** (`/app/settings`), set **Legal name**,
  **Billing address**, and **Billing email**. Under invoice branding, set
  **Invoice color**, **Invoice footer**, and **Remit-to details**. Invoice
  branding is captured on drafts, and issued invoices retain their saved
  presentation. The JSON action is `business.configure`.
- **Customer portal.** The customer portal defaults to the billing legal name
  and a green accent. Set its own name and accent with `portal.configure` and
  `brand_name` and `brand_color`. An issued invoice view uses the saved invoice
  color. See the
  [portal example](examples/portal/README.md) for host and session setup.

## Add a customer category

In **Business and tax**, set **Customer category label**. The optional field
then appears on **Add a customer**, and its value appears in the customer list
and on the customer record. For an existing customer, open **Metadata** on the
record and add or edit the `customer_category` key, preserving the other pairs.

Use **Find a customer** for substring search or click a category in the list
for an exact filter. **Download filtered customer CSV** uses the active search
and filters. The category is in the existing `metadata_json` column. Clear the
search and filters to download the full customer CSV.

The [JSON API](API.md#dev-005-metadata-revisions) uses the same storage and exact filters.
The label belongs to the installation. Renaming or hiding it preserves existing
values and their revisions. Use ordinary metadata for other free-form keys.

For categories already present in a Chargebee customer export, use the
[reviewed category transfer](IMPORTING.md#carry-over-a-chargebee-customer-category).
The [Saltmarsh warehouse runbook](examples/saltmarsh-outdoor/RUNBOOK.md)
uses the same category for moved-in accounts and new customers.

## Change a billing default

Set **Payment terms (days)** in **Business and tax**. The seed starts at 30
calendar days. The effective terms are captured by the draft calculation and
applied to the actual issue date. A customer invoice-terms override takes
precedence over the applicable business or billing-entity default. Reprepare
affected drafts after a change and review them before issuing. Issued invoices
retain their due date.

Set the billing timezone before issuing the first invoice. Choose **Use the
full billing address** to enter a free-form address, or select a supported
country and enter its state or region. Currency options include USD, CAD,
EUR, GBP and AUD, with capabilities varying by currency. The manual tax
declaration covers US states and Australia. The bakery example uses USD
for invoice rehearsal. NZD and New Zealand GST are unavailable.

## Keep an adaptation through an upgrade

1. Keep the adaptation in your Git history, with nonsecret setup choices and
   any new modules or migrations. Keep a fresh local `.rer` backup and the
   private recovery configuration described in [Backup and restore](docs/backup-and-restore.md).
2. Rehearse in a separate checkout of the same source revision. Restore into
   its empty state, set up its local owner and verify a known customer, category,
   export and invoice. Keep the pre-upgrade checkout and archive available.
3. Stop the rehearsal server, integrate the updated seed into your adaptation
   branch and install its pinned dependencies. Preserve the bytes and names of
   applied migrations. Add new numbered migrations under `migrations/core`.
   When adding a new durable table, check the installer portability policy in
   `scripts/installer/local.mjs` and verify its rows in an archive round trip.
4. Run `rer setup` with the same saved owner and origin to apply local migrations,
   then `rer dev`. Verify the adapted settings, record, export and any issued
   invoice again. Test recovery at the matching source revision before replacing
   a working local installation.

An older archive can be rehearsed at its original revision and then upgraded.
That path also works when a direct import to the newer revision refuses a schema
or migration history mismatch. Keep the original archive and its source revision
until recovery is proven.
