## Products and prices

Open **More → Catalog**.

- **Meters** name the usage you bill, with a code (the meter name in usage
  files), a name and a unit, for example `events`.
- **Products** have a code and a name, and can grant named features.
- **Prices** belong to a product and are one of three kinds: **Flat monthly**,
  **Per seat monthly** or **Per unit** of a meter. Unit prices are exact
  decimals, such as `499.00` or `0.0004`.

A price never changes once written. A new price is the next version (v2, v3 …),
and subscriptions keep the version they use until a change moves them. Retire a
version to stop new subscriptions using it.

## Customers

Open **Customers** and fill in **Add a customer**:

- **Customer ID:** the id your CRM or previous biller uses. Usage files refer to
  customers by it, and it must be unique.
- **Name**, **Billing email** and **Billing address**.
- **Tax exempt**, with the exemption certificate reference.

A customer's page shows what they owe now, unallocated payments, their
subscriptions, invoices and payments, extra billing contacts, and an
explanation of each feature they hold.

The owner can add an optional **Customer category label** in **Business and
tax**. Enter a value when adding a customer or edit the `customer_category` key
on the existing customer's **Metadata** page. Search for the value using
**Find a customer**, or click a category in the table to filter by that exact
value. Download the filtered customer CSV from those results. The category
appears in `metadata_json`.

## Subscriptions

On a customer's page, **Start a subscription**:

- **Start date** and **Billing day of the month (1–28)**: each period starts on
  that day.
- **Trial ends** (optional): fixed and seat charges start on this date; usage
  during a trial is recorded and not charged.
- One or more prices, with the number of seats for per-seat prices.

One customer cannot have two live subscriptions rating the same meter.

## Contract exceptions

A subscription can carry a **discount** on fixed and seat charges, a
**one-time credit** or a **contract price** for one plan price, each with dates,
a note and the contract clause quoted. An exception is recorded as proposed and
bills only once a person approves it. An exception that would start inside a
period already invoiced is refused: record a credit note instead.

## Plan and seat changes

On the subscription, **Preview change** shows the affected period as it is and
with the change (prorated by days), and the next full period. **Approve this
preview** commits exactly that; the bill run charges what the preview showed. A
change dated inside a period already invoiced is refused.

## Coupons, promotion codes and trials

Under **Catalog → Coupons and promotion codes**, a person with approval creates
reusable **coupons**: a percentage or an amount, once, for a number of months or
forever, optionally restricted to products (percentage coupons only; an amount
coupon is a run of one-time credits). A **promotion code** redeems a coupon with
an optional redemption limit, an expiry date and a first-time-customer rule (a
customer with a paid invoice is refused). Type the code in **Promotion code**
when starting a subscription: Nectar checks it and records the redemption in the
same transaction, then bills the discount on the covered fixed and seat lines for
the coupon's duration, counted from the first billed day (the trial end date when
there is a trial). A coupon restricted to a product discounts only that product's
lines on a mixed invoice.

A trial records whether a payment method is on file. An operator can **Extend
trial**, which moves the first charge to the new end date. At the end date a
trial with a payment method converts to paid, and one without ends unpaid with no
charge; a trial with no recorded payment method is never resolved automatically.
Nectar does not charge the card by itself: collect the first invoice through the
owner-confirmed card collection.

## Review an automatic renewal

When a customer instruction was missed, open **Customers**, choose the
customer and subscription, then select **Review automatic renewal**. An owner
or finance operator must verify the instruction against the actual account,
paid invoice, receipt number, term, cycle and next renewal date. If the details
disagree or the action is unavailable, reconcile the records before making
any assurance. A person or agent interprets the message. Nectar never acts on
the words alone.

Use **Hold renewal for review**. Preserve the customer's exact instruction in
the private field and confirm the match. Reopen the subscription and verify
**Renewal on hold**, the receipt, cycle and date. **Private instruction and
review history** shows the saved text, reviewer, time and any later decision.
Keep that text out of notes, exports and customer communications. Protect
whole-installation backups as private records.

The hold stops the next automatic renewal of this subscription. Paid access
continues to the original end date, exclusive in the business timezone.
It leaves the receipt and payment intact. A service pause requires a resume
date and can still allow a term to roll. The customer can still cancel renewal
online during the term or use their existing cancellation link. Cancellation
is recorded separately and always rules out restoration.

The hold has no timeout. Record supporting evidence and choose **Confirm
nonrenewal** to keep the original end date. The next due renewal job records
the end. Only a new, verified request from the customer for this exact
renewal can support **Restore automatic renewal**. That option closes at the
start of the notice window, or sooner if the records change. Silence, a
payment method on file or a resolved complaint provide no such instruction.

Nectar records which staff member confirmed the request and the evidence
they entered. It cannot verify the sender, their authority to bind the
customer or what they agreed to. Check those facts independently and record
how you verified them. The portal allows cancellation during a hold and has
no way to approve restoration. If in doubt, keep the hold. Restoring can
restart scheduled invoicing without another staff decision.
There is no catch-up billing. Later new service requires a separate agreement.

An unissued recurring invoice extending past the paid end blocks restoration,
even if someone already approved it. Leave the hold in place and reconcile
that bill run and any separate collection instructions. Repreparing a run can
replace other customers' drafts too. Review its full scope first. Read the
renewal again after reconciliation. Never use an old approval as evidence
that the customer wants to renew.

A hold leaves other subscriptions, collection of existing debts, payment
authority, disputes and contact permissions alone. It sends no message or
refund. See [the manager calls and eligibility limits](https://github.com/just-every/run-nectar/blob/main/API.md#review-one-upcoming-renewal)
and [how to preserve a hold during recovery](/docs/backup-and-restore#preserve-renewal-holds-during-recovery).

## Customer payment methods

From a customer's saved payment methods, an owner with a fresh authenticator or passkey verification prepares a card or ACH setup. The customer opens the hosted portal, explicitly accepts saving the method, and separately chooses whether it becomes the default. Stripe owns the financial fields and ACH verification. Setup grants no debit authority.

To change an existing default or remove a completed hosted method, open “Manage a saved method,” prepare the exact choice, and have the customer confirm it in the portal. Choose a replacement before removing the current default. Pending collection authority prevents removal. An uncertain result offers reconciliation of the original request; it never repeats the processor write. Existing financial approvals keep their original method.

The same section shows verified card updater observations and methods prohibited after a hard decline. An owner can reconcile an actual processor updater event by reference. A hard decline stays prohibited even when another updater event arrives; a replacement needs its own collection approval.

Card expiry notices currently require owner review and a separate send confirmation exactly fourteen local calendar days before renewal. The prepared warning freezes its recipient and localized wording. The private setup link expires at the displayed time, within fifteen minutes. Acceptance by the mail provider is recorded separately from mailbox delivery. Unattended notices, long-lived update access and the complete renewal journey remain unproved under PAY-005.

For verified card updater intake, configure the optional Stripe card event signing secret and point the matching Stripe endpoint at `./api/nectar/stripe/card-events`. Intake denies requests until configured. It observes current card facts only; it does not send mail or authorize payment. The owner can also reconcile a genuine event reference from the customer record.
