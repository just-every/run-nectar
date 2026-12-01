# Brightpath Physio

Brightpath is an invented Leeds physiotherapy group with 30 practitioners.
They work across City Centre (10), Headingley (8), Chapel Allerton (7) and
Roundhay (5). The group bills employers monthly for contracted physiotherapy services. Its finance
team assigns every employer account to the clinic responsible for invoice queries.
The examples use employer billing records. Keep patient and treatment records in
the clinic's clinical system.

## Try the example locally

1. In an unconfigured checkout, copy the app identity to the seed's branding
   file. This sets the installed app name, including the sign-in screen.

   ```sh
   cp examples/brightpath-physio/branding.json src/branding.json
   ```

2. Copy the `NECTAR_CUSTOMER_FIELDS` string from `vars` in [profile.json](profile.json)
   into the existing `vars.NECTAR_CUSTOMER_FIELDS` in `wrangler.jsonc`. Run
   `rer dev` from the checkout root and finish the owner confirmation at `/setup`.
   See the [launch instructions](../../README.md#run-it-locally) for prerequisites.

3. Under **Business and tax → Billing identity** (`/app/settings`), enter the
   legal name, address, billing email, `Europe/London` timezone and `BP` prefix
   from `business` in the profile. Set **Payment terms (days)** to **14** and
   enter the profile's color and footer under **Invoice branding**. Save the
   details. The shorter terms keep employer invoices within Brightpath's
   fortnightly reconciliation cycle. New drafts use those terms unless the
   customer has an override. The same settings can be entered with the
   `business.configure` action using the `business` object as its body. For an
   existing business, include the current `revision` from `GET /api/nectar/business`.

4. For the customer portal, use the profile's `portal` object as the body of
   `POST /api/nectar/portal.configure` in an owner session. Add `hosts` with the
   exact `RER_READY` origin and `parents: []` for a standalone local portal.
   Follow the [portal API](../../API.md#port-005-customer-sessions)
   for re-verification when required and for issuing a customer session. The
   portal header shows the merchant name and teal accent. New invoice documents
   use the saved invoice color and footer, including the invoice view in the portal.

5. In **Customers**, add `BP-EMP-001`, Northgate Works, with billing email
   `accounts@northgate-works.example`, currency `GBP` and billing clinic
   `Headingley`. Add a second fictitious employer account assigned to `Roundhay`.
   The **Billing clinic** column and customer detail show the saved value. In
   **Find a customer**, search `headingley`. Under **More → Exports**, download
   **Customers and notes (CSV)** and check the `metadata.billing_clinic` column.
   To run the exact Headingley export, open
   `/app/exports/customers.csv?metadata_key=billing_clinic&metadata_value=Headingley`.

This example uses the UK timezone and GBP customer records to demonstrate the
settings and customer workflow locally. Nectar's tax declaration and parts of
reporting and collections are US- or USD-specific. There is no UK VAT policy
in the seed. Leave tax undeclared for this example. Live UK billing would need
an approved UK tax policy and verification of the required GBP workflows.

## Verify the example

Run `rer build`, then `node tests/nectar/brightpath-adaptation.mjs` from the
checkout root. The test reads this profile directly and uses an isolated
database. It exercises Net 14 and portal output with the seed's synthetic test
tax policy. No production account or provider is required.
