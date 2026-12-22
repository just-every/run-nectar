# Kettle & Crumb wholesale

Kettle & Crumb is a fictional Morningside bakery that supplies 40 Auckland cafes
with sourdough and pastries. Its wholesale desk checks invoices by delivery
run, and cafes pay in 14 calendar days by bank transfer. The three sample
accounts represent two of its runs.

Use an empty, disposable checkout for the example. The dates, accounts and
mailboxes are fictional. Leave the tax policy undeclared in this walkthrough.
Nectar's supported billing currencies and US sales-tax rules do not cover NZD
invoicing or New Zealand GST. The automated check uses an isolated USD
fixture to exercise invoice calculation and customer presentation.

## Apply the example

From the checkout root, install locked dependencies and prepare the local app
with the example name, baked-clay accent and a synthetic owner.

```sh
rer install
umask 077
mkdir -p .rer/local
install -m 600 examples/kettle-and-crumb/setup.answers.json .rer/local/kettle-and-crumb-answers.json
rer setup --answers .rer/local/kettle-and-crumb-answers.json --non-interactive
rer dev
```

If the container lacks the runtime pins or leaves orphaned Workers unreaped,
follow [runtime recovery](../../RUN-LOCALLY.md#recover-a-pinned-runtime-download).

Open the private sign-in link on the same machine and finish first-run setup.
In **Business and tax**, enter the fields from [business.json](business.json),
including **Pacific/Auckland**, the **Delivery run** label, **Payment terms
(days)** of `14`, the invoice color and footer under **Invoice branding**, and
the remit-to text under **How customers pay you**. Leave the country choice at
**Use the full billing address**, leave the state or region blank, and choose
**USD** as the workspace currency for the rehearsal. **Save and continue** applies the
settings. The same file is a JSON request body for the owner action
`business.configure` on a fresh installation, where currency defaults to USD.

The legal name appears in the customer portal and on invoices. For a matching
portal overview accent, configure an approved local portal origin with
`portal.configure` and set its `brand_color` to `#834623`. See the
[portal example](../portal/README.md) for opening a private customer session.

## Verify the wholesale workflow

1. Add the three accounts from [customers.json](customers.json) under
   **Customers → Add a customer**. Each object also works as a
   `customer.create` body.
2. Search for `central tue` in **Find a customer**. Piko Coffee and Tui Corner
   Cafe appear, each with **Central Tue/Fri** in the **Delivery run** column.
3. Select **Download filtered customer CSV** from the search results. You
   can also click **Central Tue/Fri** for an exact filter. The download
   contains the two accounts, each with
   `"customer_category":"Central Tue/Fri"` in its `metadata_json` cell.
4. Stop the server and back up the installation with
   `rer export --output exports/kettle-and-crumb.rer`. In an empty checkout of
   the same revision, run `rer install`, restore the archive with
   `rer import --input exports/kettle-and-crumb.rer --yes`, then repeat setup
   with the same example answers. In **Business and tax**, confirm the saved
   branding, delivery-run label and 14-day terms. Repeat the customer search
   and CSV download.

The reusable setup and upgrade instructions are in [Adapting Nectar](../../ADAPTING.md).
To check the sample against the built Worker, run `rer build` and
`node tests/nectar/customer-category.mjs` with the pinned Node version.
