# Juniper Legal

Juniper Legal is a fictional 25-lawyer employment firm in Toronto. It bills
employer clients in CAD for advisory engagements. Maya Chen, the firm's
accountant, needs read and export access for reconciliation. The owner keeps
control of billing policy and access.

## Apply the example

[profile.json](profile.json) holds the synthetic fixtures and reusable
settings. Finish owner setup in a disposable local checkout. Make these
changes through the native operator API or the corresponding settings screens.
To brand the app itself, set `APP_NAME` to `Juniper Legal Billing` and
`PRIMARY_COLOR` to `#24564C` in the private first-time setup answers. The
invoice and customer portal have their own settings below.

1. In **More → Business and tax**, set the legal name to **Juniper Legal**, the
   workspace currency to CAD, the invoice prefix to `JL`, and the invoice
   accent and footer to the values in the profile. Use the `business.configure`
   action to enter the full Canadian address in `address` and set
   `timezone` to `America/Toronto`. Omit the optional structured country
   and region. The settings form retains a timezone saved through the API.
   Configure the customer portal with `portal.configure`, the profile's
   portal name and accent, and the installation's approved origin.
2. Create the synthetic customer and set `engagement_category` in the
   customer's **Metadata**. Keep this field to an internal billing category.
   The Customers search finds its current value. In **More → Exports → Browse, filter and export object metadata**, choose customer, filter on the exact key and value, and
   download the matching CSV. An API integration creates the customer with
   `customer.create`, then sets the category with `metadata.write` at revision
   zero. It can filter through `objects/customer` with `metadata_key` and
   `metadata_value`.
3. Use **Payment terms (days)** of **15**. Juniper invoices advisory work
   on delivery with a 15-day remittance window. The business default
   applies to the invoice calculation when a customer has no override.
4. Give Maya **Accountant** access and test her access in a separate browser
   profile. [Local member sign-in](../../docs/agents-and-access.md#rehearse-locally-with-the-invited-member)

These changes use saved settings, native records and existing metadata.
The workspace uses a single address line because the structured picker
has no Canadian address option. Nectar can prepare the CAD draft. The
rehearsal keeps tax undeclared and checks that finalization is blocked.
The example requires Ontario HST support and a reviewed tax policy before
it can issue invoices for the firm.

## Run the rehearsal

Start `rer dev` in an empty, disposable checkout. Run these commands from
the example's source checkout with the actual loopback origin.

```sh
node examples/juniper-legal/rehearse.mjs populate http://127.0.0.1:8787
node examples/juniper-legal/rehearse.mjs check http://127.0.0.1:8787
```

The check signs in as each person in a separate local session. It verifies the
company setting and invoice inputs, portal name and served accent, category
search and CSV, and refusal of business changes, customer creation, metadata
writes and invitations as the accountant. It issues a short-lived local portal
session for the check. After a fresh restore, use `restore-access` once to
check that the owner can reissue the member's invitation with the same role.
Use `end-access` at the end to verify revocation of her current session.

Follow the [upgrade](../../UPGRADING.md) and [fresh checkout restore
procedure](../../RUN-LOCALLY.md#restore-into-a-fresh-checkout). The helper takes
an optional checkout path as its third argument. Use `--v0.1.2` as the fourth
argument with that tag. The tag supports CAD customers but requires USD as the
workspace default. After upgrading, `check` with `--v0.1.2` confirms that the
old default and CAD records survived. Use `set-cad` to switch the workspace
default to CAD, and run `check` without the flag. Stop the original before
starting a restore at the same origin so the restored portal origin matches.
If you use a different origin, approve it in the restored portal settings.

## What merged

The company directory merged cleanly from `v0.1.2` into the next Nectar
source at `48153c0`. Setup applied the new `0136_regional_billing.sql`
migration and kept the CAD draft, category and role. Direct import of the
`v0.1.2` archive into the newer source refused with
`schema_mismatch:migration_data`. In a separate rehearsal, adding Toronto directly to the old settings
picker conflicted with the upstream change to that same line. Keep the
upstream picker and save the timezone through `business.configure`.
