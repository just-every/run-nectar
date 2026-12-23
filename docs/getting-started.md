Nectar runs on your own computer with one line. Your data stays in your
installation.

## Run it

Copy this line into a terminal and press Enter:

```sh
{{run.startLine}}
```

{{run.requirements}}

Already have Node 22 or later? `{{run.clone}}` does the same.

The line installs `rer`, the Run Edit Run command, for you alone, then gets
Nectar into `run-nectar`, installs everything, sets up a local owner on a free
port, starts the app and prints a link that opens Nectar signed in. Open that
link on the same computer and treat it like a password: it signs the browser in
as the owner. For future terminals, you can optionally add `$HOME/.local/bin` to your
shell’s PATH; the one-line launch already finds rer for this run. To start it again later, run the same line from the same folder,
or `cd run-nectar && rer dev`.

To install for a real owner mailbox, run `npx -y @runeditrun/rer install just-every/run-nectar`, then from the checkout:

```sh
rer setup
rer dev
```

`rer setup` asks for the owner's email. Stop the app with `rer dev --stop`.

## Finish setup

The first page asks you to confirm the owner of this installation. Tick
**I confirm this owner account is ready to use.** and press **Finish setup**.

## Enter the business

Before anything else, Nectar opens **Business and tax**:

- **Billing identity:** the legal name, billing address, the billing email
  shown on invoices, the billing timezone, the invoice number prefix and the
  payment terms in days. Press **Save and continue**.
- **How customers pay you:** the payment details to print on every bill, such
  as the bank account to transfer to and what to quote. Only the owner can save
  them. Customers send money to exactly what you type, so check it. Leave it
  blank if customers pay in cash or already know how to pay. A bill keeps the
  details it was issued with.
- **Billing timezone:** billing periods start and end at midnight in this
  timezone. It cannot change once an invoice is issued.
- **Tax policy:** choose your country, your state in the United States, and
  either **No tax applies** or the tax you charge with its one rate, and the
  basis for the declaration (for example, who advised it and when). Press
  **Prepare tax policy**. It then waits under **Policy changes** on the same
  page. If you are the only owner or finance member, tick **I have reviewed
  this exact tax policy and confirm it as the single approver** and press
  **Confirm single-approver change**. Otherwise another owner or finance
  member presses **Approve policy change**, and you press **I have reviewed
  this tax policy**.
- **Customer portal:** press **Turn on the customer portal** so customers can
  sign in at `/portal` with their billing email, see their bills and replace a
  card. It is off until you do, and needs a security check at
  **Sign-in security** within the last 15 minutes.

Payment terms can be 0 days: a bill is then due on the day it is issued.

Nectar applies the policy you declare; it does not work out where you owe tax
or file returns. Invoices cannot be finalized until the owner has reviewed the
declaration, and any change needs a new review.

## The first billing cycle

Home lists the steps that remain:

1. Enter the business billing details.
2. Declare the tax policy and have the owner review it.
3. Add a product and its price ([Prices, customers and subscriptions](/docs/catalog-and-customers)).
4. Add a customer, or move in from Stripe ([Moving in](/docs/move-in)).
5. Start a subscription.
6. Prepare, approve and finalize a bill run ([Bill runs and invoices](/docs/bill-runs)).

Until the first invoice is issued, Home also asks a company without payment
details or a Stripe key to say how customers pay. That step is optional.

**If you bill single jobs, not monthly plans,** leave out steps 3 to 6. Your agent
prepares a [one-off invoice](https://github.com/just-every/run-nectar/blob/main/API.md#propose-a-one-off-invoice),
you approve it on its own page and Nectar issues it that day. If Nectar sends no
email, open the bill, press **Download the bill (PDF)** and send the file to
the customer yourself. When the money arrives, record it under
[Payments](/docs/receivables#payments).

To sell to a new customer through a link instead, with an agent preparing the
offer, follow
[From a new installation to the first paying customer](/docs/agents-and-access#from-a-new-installation-to-the-first-paying-customer).

Once they are done, Home shows **Your work**: draft bill runs to review,
proposals waiting for a decision and overdue invoices.
