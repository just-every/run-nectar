Nectar moves records in from Stripe Billing and compares invoices before
you switch. Card details stay with Stripe. You decide when each service
stops or starts billing.

**Before any change of biller, including a move back**, [check which
accounts must wait](/docs/backup-and-restore#bill-from-another-service).
Keep automatic billing and charging paused on both sides for corrected,
voided or erased usage, a missing original month's calculation after
another customer's erasure, an unsettled import or uncertain relief
for a duplicate. Leave those accounts out of every step that starts a plan, transfers credit or
collects money, including bulk actions. Never bill erased use.

Match original usage, issued lines and tax, numbered notes, pending and
approved adjustments and read-only previews for every billed month.
An export, unbilled total or **Ready** result cannot clear a hold. Check
[unissued debits on every subscription](/docs/bill-runs#review-an-unissued-debit-for-a-voided-reading),
including approved drafts and adjustments waiting for the next bill. Review
[any duplicate and its credits](/docs/bill-runs#check-a-charge-for-usage-already-voided)
with finance. Never give the same credit again by hand. The instructions
below apply only to reconciled accounts.

Leaving Paddle or Lemon Squeezy, which sell in their own name and pay the tax? Read
[Coming from Paddle](/docs/from-paddle) first: you become the seller.

> **No real book has been moved yet.** Every move so far was of an invented company,
> with Stripe, mail and the bank played by stand-ins. Importing writes no
> bill and charges nothing. Review the journal before undoing a move. You
> can undo an untouched move while nothing else uses its records.
> Rehearse on a separate installation of the release you will run and
> compare every first bill. Keep these limits in mind.
>
> - **Not yet run against Stripe itself.** The [one-command rehearsal](#rehearse-the-whole-move-with-one-command)
>   has passed only over an invented company. One run with a key from a real Stripe
>   test account settles the capture, the undo and the comparison with Stripe's own
>   upcoming invoices, with tax.
> - **Size.** The largest move finished in one sitting is 179 customers with 1,929
>   invoices, in 8 parts of up to 250 invoices, on a local installation that we held to
>   1,000 D1 queries a request. One apply request took up to 23 seconds of CPU there,
>   and a part of 492 invoices ran out of memory. These are earlier local
>   measurements. A book of 500 customers, its bill run and reports over it have not been
>   measured.
> - **Cloudflare plan.** Plan for Workers Paid. Check the limits for your account,
>   including 10,000 D1 queries per request, a default 30 seconds of CPU for
>   requests and 15 minutes for the daily run. Workers Free allows
>   [1,000 queries](https://developers.cloudflare.com/d1/platform/limits/) but only
>   [10 milliseconds of CPU](https://developers.cloudflare.com/workers/platform/limits/),
>   too little for a move or for the daily work over a real book. With 150 usage plans the
>   daily run made 1,100 to 1,400 queries on a local installation, before any monthly report.
> - **CPU on Cloudflare has never been measured**, for a move, a bill run or a report.
>   Every time given here is from one computer. Watch the CPU time of your first runs.
> - **Interrupted automatic invoicing** needs a person. Check what was
>   issued and what remains before reviewing outstanding drafts in Billing.
>   Never repeat the whole run.
> - **The monthly report** is reserved once for each reader and month, then made. With 150
>   usage plans it was made and opened whole on a local installation. One that is cut off
>   after its reservation is not tried again.
>   [What to do then](/docs/agents-and-access#when-a-daily-run-did-not-finish).
> - **Who can pay.** Cards stay in Stripe. Before you start anyone here, the owner reads
>   [who has no way to pay](#how-each-customer-pays-the-first-bill) and gives them one.
>
> Revenue from imported history was checked against a year worked out by hand. Close
> months from the first month of that history: what arrives after a close counts in the
> open month. A Stripe refund without a credit note does not lower revenue. An
> installation that closed months on 0.1.30 or earlier has further limits in
> [UPGRADING.md](https://github.com/just-every/run-nectar/blob/main/UPGRADING.md).

## Members who must agree again: PayPal and a sheet

[Check account holds](/docs/backup-and-restore#bill-from-another-service)
before inviting anyone or turning on automatic bills. Only the member
can give another service leave to charge them. Nectar does not read
PayPal's report or your sheet. Each member joins through a link, and
PayPal keeps charging until you cancel that subscription.

1. **List who really pays.** Match the sheet with PayPal's activity report.
   What PayPal last charged is the member's price, and the day it charges next
   is their first day here. The sheet alone can be wrong about both.
   Before the first letter, set **Payment terms (days)** to 0 under **Business and
   tax**; it starts at 30, and then every card would be charged a month late.
   Under **Billing**, the owner can turn on **Automatic clean invoices**: each
   bill is then made on the member's own day, and nobody has to remember it.
2. **Prepare one link for each price**, old prices included, with
   `billing_timing: "advance"` and `start_within_days: 31`
   ([request and fields](https://github.com/just-every/run-nectar/blob/main/API.md#prepare-an-offer-and-its-payment-link)).
   The owner approves each one. Add `automatic_charges: true` if every bill
   should be charged when it is issued, without a list and without a person.
   The page then has one required box for it. Nothing is charged before the
   first day, and the first bill is charged once on it. It also means that
   nobody looks before the charge, so step 4 has to be done by then.
3. **Write to each member** with the link for their price and the day PayPal
   charges next: `LINK?renews=2027-01-20`. When that day has passed, the page
   offers the next monthly day by itself. Nothing is charged for days they
   already paid PayPal for. Without `?renews=` the page starts today. Say that
   both boxes on the page are needed: the second one lets you charge the card for
   later bills. Whoever leaves it empty is asked once more on the page they
   finish on, and only there. Say also that they come back from the card page and
   are done when it says **Your subscription is ready**; if it shows **Verify
   checkout and finish**, they press that first.
4. **Cancel the PayPal subscription as soon as the member has joined**, and in
   any case before their first day here (`start_date`). A signup that is still
   open is not a member yet. Cancel in PayPal; Nectar cannot. Leave the others
   alone: they keep paying as before.
5. **Read who joined** and write again to those who did not. A member who joins
   with another address looks like someone new, so compare names too.
6. **Bill and charge as the days come.** Without `automatic_charges` on the
   link, Nectar takes no money by itself. A bill run drafts only the bills whose day has come. Without automatic clean
   invoices, prepare the month again on each later day; the owner approves and
   finalizes the drafts. Then the owner
   [charges the saved cards](/docs/receivables#charge-saved-cards) from one list.

Before each list, compare it with a new PayPal report. The agent prepares each
of these answers and the owner approves it:

| What happened | What to do |
|---|---|
| PayPal took the month after the member had joined | Pause billing and charging. Stop further PayPal renewals for that signup. Confirm the period and payment in both services and check for existing relief. For a verified double bill with no prior credit, have finance review the unpaid card bill (`invoice_credit`) before the next charge. |
| The second box was empty and the finish page is gone | Close the signup before its first day (`subscription_cancel`, `immediate`): no bill is made. An address that already has a record is refused at the end of a signup, so a person first changes the billing email on the old record. Then send the link again. |
| A member says they joined twice | A second signup with the same address is refused and never charged. With another address it stands: close one of the two. |
| The card was declined | Prepare [a card link](https://github.com/just-every/run-nectar/blob/main/API.md#a-customers-page-for-a-new-card): the member puts in a new card there and can pay that bill with it. [A pay page for that bill](https://github.com/just-every/run-nectar/blob/main/API.md#take-a-one-time-payment-from-an-existing-customer) takes one payment and does not replace the saved card. |
| A member wants to go back to PayPal | Close the signup before its first day: no bill is made. If their PayPal subscription is already cancelled, it cannot be started again, and they have to agree to a new one there. |
| A member never answers | Leave PayPal alone. They keep paying there, and ending it would lose them. |

Past payments, joining dates and notes stay in your files. Free members need no
record here.

## Import Chargebee customers

In Chargebee, open **Customers → Export → Download import-friendly file** with
no filters applied. Extract the customer CSV with the `customer[id]` header
from the ZIP. In Nectar, go to **More → Move in → Chargebee customers** and upload
the CSV. Each upload accepts up to 2,000 customer rows and 2 MB. For a larger
export, split it into CSVs with the same header and keep repeated IDs together.
Review the new customer records, skipped rows and fields kept only in the
original CSV, then choose **Apply this exact move**.

Nectar creates customers with a `chargebee:` prefix on their Customer IDs and
shows any colons inside the original ID as `%3A`.
It imports their names, billing emails and addresses, supported currencies, and
exemptions with a reference. Repeat uploads keep existing customers, including
any edits made in Nectar. The owner can download the retained CSV from the move
journal. If an apply stops midway, the operator who started it can continue
from the journal. Keep the catalog, subscriptions, invoice history, and payment
methods in Chargebee while you arrange their cutover. [Chargebee export guide](https://www.chargebee.com/docs/billing/2.0/data-operations/bulk-operations#export-data)

For a customer custom field such as a warehouse route, set the customer
category label in **Business and tax**, then use the **Move ID** in the
journal. From the running local checkout, preview the retained values with
`python3 scripts/chargebee-categories.py ORIGIN MOVE_ID 'customer[cf_route]'`,
substituting the loopback origin, move ID and exact custom-field header.
Review the proposed IDs and values before repeating with the displayed
`--apply DIGEST`.

To move subscriptions, prices and past invoices as well, follow the [Chargebee capture instructions](https://github.com/just-every/run-nectar/blob/main/IMPORTING.md#chargebee-shadow-import)
and then [the change-over from Chargebee](https://github.com/just-every/run-nectar/blob/main/IMPORTING.md#the-change-over-from-chargebee).

## Before switching from Stripe Billing

**Pause automatic billing and collection for the accounts moving, on both
sides.** Check scheduled bills, automatic charges, retries, top-ups and payments
in flight separately. Turning off automatic invoice issue alone cannot stop
them. A comparison task leaves the schedules in Stripe running. Here it pauses only the
automatic charge of the bills it compares, and only once Stripe's payment has been
reported. If you cannot isolate a held account, keep its shared schedule paused.

Check Stripe's paused subscriptions, paused collection and future schedule
phases. Record when each can resume and which drafts or open invoices could
still be collected. A pause can expire. It does not establish a last bill.

Before starting a plan, charging, refunding or moving credit, compare **both
histories** by customer, service, dates and currency. Match the invoice lines
and tax to payments, bank transfers, pending attempts, credits already granted
or used, refunds and disputes. Confirm the last period paid and the first
uncovered period. Settle uncertain outcomes first, in
[this order](/docs/receivables#before-you-use-money-charge-again-or-send-a-reminder).
Record which side will bill each period and resume only that side after checking the
handover.

## Rehearse the whole move with one command

The command reads your Stripe account, moves it into a Nectar on your own
computer, takes it back, moves it in again, and sets the next invoice Stripe
would raise for each subscription beside the first one Nectar would, with tax.
It changes nothing in Stripe and touches no deployed installation.

1. In Stripe, switch to the test account you want to rehearse. Under
   **Developers → API keys**, choose **Create restricted key**. Give **Read** to
   Customers, Products, Prices, Coupons, Billing meters, Subscriptions, Invoices,
   Credit notes, Charges and refunds, and Disputes. Leave the rest at **None**.
   The key starts with `rk_test_`.
2. Start Nectar with `rer dev` ([Run it locally](https://github.com/just-every/run-nectar/blob/main/RUN-LOCALLY.md)).
   In Settings, enter the company: the currency Stripe bills in, its time zone, and
   the tax it charges, or that it charges none, and confirm that tax policy.
3. In the same folder, run this and paste the key when it asks. Nothing shows
   while you paste.

```sh
node scripts/stripe-move.mjs --save ~/stripe-move
```

| Add | For |
| --- | --- |
| `--save FOLDER` | keep the captured files, to upload to the installation you will use, and `comparison.csv` with every bill |
| `--untaxed "reason"` | why the customers Stripe charges no tax are not taxed, in your words, up to 120 characters |
| `--again` | undo the Stripe moves already on this local installation first |
| `--live` | read your real customers with an `rk_live_` key. It is still read-only |

The key stays in the command's memory: it is never printed, saved or sent to
Nectar. Without a terminal, set `STRIPE_RESTRICTED_KEY` for that one command.
If a permission is missing, the command names every one Stripe refused, before
it writes anything. The saved folder holds your customers' records: delete it
when the move is done, and delete the key in Stripe.

It ends with three lists to read. **Different** names each bill that would
change, by how much and why, for example something Stripe has waiting for the
next invoice, such as a seat added during the period. Stripe still bills that
itself when the subscription ends there, so do not add it here as well.
**Stays in Stripe** gives the reason for each subscription that
cannot move. **Read before you go on** is what the move does not carry. The
command exits with 0 when every bill that would move is the same, 1 when
something differs or no bill could be compared, and 2 when it could not finish.

Stripe leaves customers on a test clock out of its lists, so they are not part of
a rehearsal. To try the command without a Stripe account, run it over an invented
company of 60 customers:

```sh
STRIPE_RESTRICTED_KEY=rk_test_invented node --import ./tests/fixtures/stripe-edge.mjs scripts/stripe-move.mjs --untaxed "No duty to collect tax there"
```

That company moved on 3 November 2026, so first add
`NECTAR_LOCAL_TIME=2026-11-03T14:30:00Z` to `.dev.vars` and restart `rer dev`,
and declare a flat tax rate of 8%.

To capture the lists yourself instead, follow
[What to capture from Stripe](https://github.com/just-every/run-nectar/blob/main/IMPORTING.md#what-to-capture-from-stripe).

## 1. Preview

Open **More → Move in**, choose all the files of the saved folder together and press
**Preview these files**. A larger book is saved in parts: preview and apply one
folder at a time, in order, and undo in the reverse order. The
preview lists the new customers, products, prices, meters and subscriptions,
everything refused and why, what to check afterwards, and the capture's
coverage. It writes nothing.

What moves:

- **Customers** keep the Stripe id as their Customer ID.
- **Prices** become price versions with their Stripe interval: daily, weekly,
  monthly or yearly, and every so many. Fixed and seat prices are billed ahead,
  metered ones after the period, as in Stripe. Tiered and one-time prices are
  refused with a reason.
- **One currency**: the move is in the currency your company is set up with, USD,
  CAD, EUR, GBP, AUD or NZD, so set it before you preview. Prices, coupons,
  invoices and credit notes in another currency stay in Stripe, each with a reason.
  Customers who pay in one are still listed here, without a subscription: Stripe goes
  on billing them.
- **Prices that already include tax** stay in Stripe when the customer is taxed,
  because Nectar adds tax on top. So do past invoices whose amounts include tax.
- **Subscriptions** keep their start date, renewal date (also the 29th to 31st),
  trial end, end date and items. A coupon, percent or fixed amount, becomes an
  approved discount until the date it ends in Stripe. A trial without a payment
  method ends unpaid. Paused subscriptions, and ones whose discount cannot be
  read, are refused with a reason; schedules are listed for you to recreate.
- **What Nectar cannot hold is named, customer by customer**: a credit or debt on
  the customer's balance, metadata, and custom invoice fields such as a purchase
  order number or a request not to be mailed. Read these before you go on, and ask
  who else asked not to be written to: Stripe may not know. Invoice email is on or off
  for everybody. For such a customer, save your own address as the billing email here
  and hand them the bill yourself.
- **Untaxed customers**: when you declare a sales tax rate, say why the customers
  Stripe does not tax are not taxed (`untaxed_reference`). They are imported as
  exempt under your words. This is a tax position: have a person confirm it.
- **Invoices** are kept read-only as the previous biller's history.

## 2. Apply

**Apply this exact move** applies only if the files still match the preview you
reviewed. A large move takes several requests: while the answer says
`applying`, repeat the request in its `next`. Applying the same move again adds nothing. **Undo this move** removes
a batch nobody has edited or billed on; once its records are used, undo lists
what blocks it. Bills Nectar only rated to compare with Stripe do not block it: they
are removed with the batch.

### Undo after an erasure

Open **More → Move in → Move journal** before undoing a move. **Blockers
are reasons to stop.** The check can stop early. For example, it may show
two customers with changes and miss a usage control for a third. Keep
the move and erasure journals. Review all affected accounts with finance,
even those absent from the list. Keep billing and collection paused in
both services until reconciled. If another customer's erasure leaves a
gap in the [original month's calculation](/docs/bill-runs#prepare-a-bill-run),
a replacement draft cannot prove the original usage, base charge or tax.
Never bill erased usage.

An erased customer's retained financial records can still use imported
prices, meters and products. Later moves and work in Nectar can also
depend on them. A blocked **Completed** move stays complete. Nothing
is removed and there is no Finish option.

For a stopped **undo** (`undoing`), open **What stays, and why**. Check
every record to keep and the counts still to remove. The person who applied
the move can check **I have read what stays** and choose **Finish this undo**.
For Recurly the owner can also confirm. Check the journal after each step.
When the state is `undone`, the journal counts the records kept. Erased
information stays erased.

Use the same review for a [new Recurly rollback](#recurly-accounts) only
when the journal offers **Finish this rollback**. For either decision,
read a fresh review if anything changes. Month close waits while a move is
being undone or rolled back.

**Finish is irreversible.** Preserve the database and both journals.
After Finish, never switch back to an older Worker. It cannot safely
handle the decision.

### Confirm an undo or rollback through the API

Read `GET /api/nectar/imports`. Only when the job has a `finish` review,
check `keep` and `remove`, then send `import.job` with `job` set to the move ID,
`action: "finish"`, that review's `fingerprint` and `confirm: true`.
Each confirmation on a new Recurly move covers up to 250 customers to
keep. If `more` is present, that many still need review. Read the journal
after each step and get a fresh review on `undo_changed`. A finished job
shows `kept` when records stayed. Nothing erased comes back.

## 3. Shadow and cutover

Moved-in subscriptions bill nothing. Press **Check what can start here**, or read
`GET /api/nectar/shadow/check`. For every subscription Nectar rates the last
period Stripe billed, compares it with Stripe's own invoice and answers:

- **Ready**: the amounts agree, with the date Nectar starts, which is the renewal
  date, and the first invoice here. Stripe renews at an hour and Nectar on a date, so
  a renewal near midnight can differ by one day. It is still one bill for the period.
  When Nectar starts the day before Stripe's period ends, that one day is on both bills,
  and no follow-up task names it;
- **Held**: why it cannot start yet, such as a different tax rate, a price that
  does not agree, a schedule still to come, seats added during the period, or a
  renewal today, which Stripe still bills. Start such a one on its own from the
  renewal after;
- **Ending in Stripe**: it stops there before it could start here.

It also totals what arrived, and lists the open invoices and disputes that stay in
Stripe. Finish those there: once a subscription ends, Stripe stops trying the card
for the invoices it left open, and Nectar does not collect them. Compare the totals
with Stripe's.

### Last month, as if you had already switched

Press **See last month as if you had already switched** on **Move in**
(`/app/import/switch`). It runs every bill of the last full month in the files
through Nectar's calendar, prices and tax, and shows it beside Stripe's own: who
would have paid more, less, twice or nothing, the tax, failed payments, mails, and
what stays in Stripe. Choose other dates to see another period. A one-cent
difference counts. Nothing is billed, mailed or changed.

An agent with the `read.switch_preview` scope gets the same answer from
`nectar.switch.preview`, with the page's address.

Read **What this cannot show** before you decide:

- each subscription is billed at the price, quantity and discount it had when the
  files were taken, so a later change shows as a difference in an earlier bill;
- a metered bill has no Nectar amount unless its usage is in Nectar;
- a bill the files do not hold is unknown, not proof that Stripe missed it;
- refunds, credit notes and Stripe balances are not in the totals.

### How each customer pays the first bill

The check counts, before the switch, how many customers can pay the first bill
here in each way, and names those with no way and what would give them one:

- **Saved card**: your own Stripe account is connected here, the owner has linked the
  customer to their Stripe customer, and Stripe holds a live default card. **Move in**
  lists the matches the capture brought, and the owner links the ticked ones together.
  Moving a subscription does not authorize automatic charges. Separate customer
  agreements can still trigger a charge when a bill issues. It
  [waits for the owner](/docs/receivables#automatic-charges-that-wait-for-you) when Nectar
  already knows that Stripe took money for the same days.
  For manual collection, **Charge saved cards** (`/app/card-charges`) lists
  each issued bill with its card and amount, and the owner charges the ticked ones
  together. On a long list, check the remaining selection after each press.
- **Pay page**: live pay pages are on, the bill is in US dollars and at least 50 cents,
  and the customer has a billing email. Each issued bill needs its own page.
- **Bank transfer**: your payment details are saved in Settings and the customer has a
  billing email. Record the money when it arrives.
  Payment details are one text on the bills of all customers. If you charge most of them by
  card, say so in that text: that the saved card is charged, and who should transfer. A
  customer who does both has paid twice. Change it before the first bill is issued: a bill
  already issued keeps its words.

Missing payment options alone do not block cutover. After the switch,
`shadow.handover` shows payment options again. An agent
with `read.move_check` can use `nectar.move.check` for one biller's
subscriptions. **Zero held subscriptions cannot clear a move.** Stripe
can show zero while a Recurly rollback still blocks month close. Have
the owner inspect the [Move journal](#undo-after-an-erasure) before cutover.

### The change-over

1. [Pause schedules and compare both histories](#before-switching-from-stripe-billing).
   [Leave held accounts out](/docs/backup-and-restore#bill-from-another-service).
   The owner uses **Start all here** (`subscription.adopt` with the
   check's `plan`) only if every included account is cleared. If anything
   changed since the check, nothing starts. A single cleared subscription
   can still be adopted on its own, with a cutover date: press **Adopt**
   in its row of the table under **3. Shadow and cutover** on Move in. Do that for each
   one when only some customers move, because **Start all here** starts everybody who is
   ready. If Stripe
   has billed it again since the capture, give its next renewal that Stripe has
   not billed, compare the prices yourself and send `acknowledge_unreconciled`.
   A start today or earlier needs it too: send it only if Stripe was stopped before
   that renewal, or both bill it.
2. The same day, in Stripe, set each subscription that was started to cancel at the
   end of its period, before the date shown. Nectar does not do this for you.
   Use `stopInStripe` as a checklist. The owner confirms each stop against the
   renewal and any scheduled changes. Keep automatic charges paused meanwhile.
3. Capture `subscriptions.json` again and give it to **Check who bills whom** on the
   Move in page, or send it to `shadow.handover`. It names every subscription both
   would bill, or neither. Repeat until `clear` is true. This compares stop dates.
   It cannot confirm payment, the outcome of retries or what a paused schedule
   will do when it resumes. It knows what was imported from
   Stripe: a subscription you typed in here yourself is not in its count.
   `node scripts/stripe-move.mjs --subscriptions FILE` takes that list for you.
   A customer can take back a planned cancellation on Stripe's own customer page, and
   Stripe then bills again. Take cancelling off that page, or repeat this step before
   each day's renewals until the last subscription has moved. Leave card changes on
   it, unless your customers replace their card in Nectar's portal. Until the end date
   that page says that the plan is cancelled. Tell your customers before they read it
   that only the billing through Stripe ends.
   Repeat this step too while a customer is past due. When Stripe's retries run out it
   can end the subscription before its cutover date, and Nectar would still bill it.
4. For a verified unused Stripe balance, check for earlier transfers
   and pending requests. Prepare it once with `balance.prepare` for a person
   to approve. Record both references and clear it in Stripe the same day.
   It comes off the next bill only if the owner has pressed **Take credit off the
   next bill by itself** under the customer's **Credit balance**. With manual application, the bill still issues. Unused
   money or goodwill in its currency [pauses requests for payment](/docs/receivables#credit-held).
   Check the old ledger and any pending charges before applying or separating funds.
5. Before the first bill, the owner turns on **Invoice email delivery** under
   **Billing**. It starts off, and a bill issued before that is not emailed later by
   itself. Where your tax office asks for the words "Tax invoice", put them in the
   invoice footer.
6. Before you charge the first card, let Stripe tell Nectar what happens there: add the
   [webhook for payments](https://github.com/just-every/run-nectar/blob/main/API.md#live-payment-links)
   in Stripe. Without it Nectar never hears of a refund you make in Stripe or a card
   dispute, and the bill stays paid here. It hears only what comes after that: for an
   earlier payment, refund or dispute, send its events again from the Stripe Dashboard.
   With it Nectar also puts a follow-up task on Home if Stripe Billing took money for days
   in which the plan runs here too: see [Charged on both sides?](#charged-on-both-sides)
7. After each renewal date passes, prepare the bill run. Compare the first month's
   total with the `firstInvoices` of the check.

To go back, [check each account first](/docs/backup-and-restore#bill-from-another-service).
Use **Undo this move** only before any subscription starts or is
billed and only if no retained record depends on the import. If a cleared plan has
started here but has no bill, coordinate its end here at cutover with
cancelling the scheduled stop in Stripe. After issue, use the first
verified uncovered period. Never have both services collect it.
Once Nectar has billed, or a subscription has ended in Stripe, follow
[Back to Stripe Billing](/docs/backup-and-restore#back-to-stripe-billing).

### Charged on both sides?

The follow-up task says **Possible double charge**. It means that Stripe took money for days
in which the plan also runs here. That alone does not prove that the customer paid twice, and
Nectar ends, charges and refunds nothing for it. Under **Receivables → Follow-up tasks** the task
shows what both sides hold now:

- **A bank disputes a payment**, in Stripe or here: answer it in Stripe. Until the bank has
  decided, give nothing back on either side, or the customer can get the money twice;
- **An unconfirmed charge, refund or credit** needs a check on the bill and in
  Stripe. Do not collect, credit or refund anything until the outcome is known.
- **Nectar has issued no bill**, or only a draft: no payment for those days is recorded here.
  Decide which side bills them before the next bill run;
- **The plan ended here** before those days, as when you take a move back: Stripe alone bills it.
  Let it run there and mark the task done;
- **Nectar's bill is not paid**: do not collect it until you have compared the two.
  **Charge saved cards** does not tick it, also once the task is done. An automatic charge
  [waits until the owner releases it](/docs/receivables#automatic-charges-that-wait-for-you);
- **Both sides hold money**: compare the lines. Stripe's invoice can hold other items, or
  days before the start here. Count every return and credit, including goodwill and
  credit used on a later bill. A refund and its numbered credit note describe one
  return. Give back only the remaining duplicate for the same service and dates,
  once, on one side.
- **Stripe holds no money any more**, because it was refunded or the bank took it back: give
  nothing back here for it.

If you also hold money from the customer on no bill, the task says so. It can be a second payment.
Open **Credit held** on each outstanding invoice. Undecided funds in the bill’s currency pause its email, reminders, pay pages
and new attempts. Keep schedules paused yourself while comparing. Closing a task
does not release the money or an automatic charge. Applying or separating the money can
let queued mail go out even with a task open. A new receipt needs its own review. Keep unrelated deposits
separate and never both use and return the same money.

Then open the subscription in Stripe and see whether it still runs. Leave exactly one side billing.
If the plan already ends here, do not end it in Stripe as well: nobody would bill the customer.
Mark the task done with what you did. If either side changed while you read, Nectar refuses it
once and shows the new amounts.

Closing settles the money both sides held at that moment, and no more. The task opens again when
both sides hold money and some of it came in or came back later:

- a payment here, also the rest of a bill of which you had seen only a part;
- credit used here from an earlier bill that the customer had paid. Goodwill, a write-off or credit from a bill
  nobody paid is no money, so it opens nothing;
- a refund that failed, or a dispute that ended without the money being taken, in Stripe or here.

The closed task says at once what came in. The daily run at 14:00 UTC then opens it, once for
each change. While a bank decides, it stays closed and says that too. Money that only leaves opens
nothing. Every outcome stays on the task with what each side held then. Of a task closed
with an earlier Nectar the amounts were not kept: it can open one time more than needed.

Closing the task does not settle a bill. As long as a bill here asks for days Stripe holds money for,
the task goes on saying so and **Charge saved cards** leaves the bill unticked. Issue the credit, or
charge the bill yourself once you have compared the two.

No task is not proof that nothing was charged twice. Nectar hears nothing without the webhook.
It hears of a payment made before the webhook was added only when you send its events again, and
never connects a new subscription you made in Stripe after the move. It names no overlap of a
single day at the edge of a period. **Check who bills whom** with a fresh `subscriptions.json`
is the check for those that still run.

## Monthly bills from Xero or a spreadsheet

Nectar does not import repeating invoices. [Set aside held accounts](/docs/backup-and-restore#bill-from-another-service)
and leave old bills where they are. Enter verified customers and plans yourself,
or have an agent do it through the
[API](https://github.com/just-every/run-nectar/blob/main/API.md). An agent that enters
them needs its own sign-in with the **Finance operator** role: a credential and the
agent tools prepare bills, but create no customer, price or plan. That role can also
approve, so agree what the agent leaves to you. Finish your own settings before you
invite it: business and tax, how customers pay you, invoice email and automatic issue.
With a second person who may approve, the owner can no longer approve a change to tax,
invoice email or automatic issue alone. If one is still open by then, end the agent's
access, approve the change and invite it again. Try the move first on a separate copy
with the same entries.

1. **List what is billed now.** For each repeating invoice take the customer,
   lines, quantities, prices, discounts, whether they include tax or carry none, the days
   to pay, the next date and the end date. In Xero, `GET /RepeatingInvoices` returns all of these. Write down
   too which days the last bill was for, and whether today's bill has already been made.
   Leave out the ended ones, and ask about a customer whose last bill was voided. Ask the
   owner what no list says: who must get no reminder, and which bills somebody checks
   before they go. In Xero those are often saved as a draft. Nectar reminds nobody by
   itself: a reminder goes out only for a bill that somebody puts on a schedule in
   **Collections cadences**, or that a person or an agent sends. It has no setting for one
   customer, so write a note on the customer and leave those bills out.
2. **Enter each customer** with the ID you use for them. Nectar needs one billing
   email per customer. Name a second reader as a contact. Everyone has the company's
   days to pay; a customer's own can be 15, 30, 45 or 60. Two kinds of bill are no plan:
   - **Due on another day,** such as the 20th of the next month: prepare the coming
     bills at once, each with its exact due date, as
     [bills with a later day](/docs/bill-runs#bills-with-a-later-day). One plan of them
     holds up to 20. Such a bill prints one day, so write the days it covers in its line.
     Until a person approves the plan none of its bills goes out. Note when it ends, and
     prepare the next in time.
   - **Checked by a person each time,** such as hours: with automatic issue on, a plan's
     bill goes out by itself once nothing is missing. Prepare that one bill each month
     instead ([one-off invoice](https://github.com/just-every/run-nectar/blob/main/API.md#propose-a-one-off-invoice));
     it waits until a person approves it.
3. **Enter each price you charge.** Choose **In advance — before service**
   (`billing_timing: "advance"`) when the bill comes before the month; the usual
   setting bills after it. A quarter is `interval_count` 3, a year 12. The bill prints the
   price's name and version after the product, as in "Bookkeeping — Monthly (v1)", so give
   the same prices the same name: it cannot be changed later.
   Nectar adds tax on top, so enter a price that includes
   tax without it, with up to six decimals: 99.00 with 15% GST is 86.087 a seat.
   Compare the whole bill, not the price. A second price of the same product
   waits for approval; two agreed prices can also be two products with one name.
4. **Start each plan** on the first day the old service has not billed. Through
   the API, send quantities as text, such as `"12"`.
   Go by the days the last bill was for, not by its date: a bill prints the days it
   covers, and Nectar dates it on their first day in advance, or on the day after
   their last.
   - **Billed in advance:** that is most often the next date of the repeating invoice. A
     bill that is made earlier, such as on 25 February for March, starts on 1 March and is
     then dated 1 March. If the customer wants it on the earlier day, prepare the coming
     bills as [bills with a later day](/docs/bill-runs#bills-with-a-later-day) instead.
   - **Billed after the period:** that is the day after the last billed day. If the bill of
     31 December was for December, start on 1 January; the next bill is for January and
     is dated 1 February. If it was for the month up to 30 December, start on
     31 December. Starting on the next date of the repeating invoice leaves a period
     unbilled.
   - **Periods that start on the 29th, 30th or 31st:** also give an earlier date with that
     day, such as 2026-08-31, as **Full billing anchor date** (`billing_anchor_date`).
     Without it, a plan that starts on 28 February stays on the 28th. A bill dated on
     the last day of the month for that month needs none: its periods start on the 1st.
   - **A fee in advance and usage after the month on one bill:** these have two first
     days. Start the plan with the usage price on the first day whose usage is not billed.
     Then add the fee under **Attach an add-on** (`subscription.addon`) from its own first
     day. With one common day, a month of usage is never billed.
   - **An end date:** enter it as **End the subscription on** (`subscription.end`), the
     first day that is no longer billed.
   - **A single bill with a later date** is no plan: enter it as a
     [bill with a later day](/docs/bill-runs#bills-with-a-later-day).
   - **A setup fee or extra charge for the first bill:** date it on the plan's first day,
     not earlier. On a plan with both a fee in advance and usage, a charge dated on the
     day of the bill waits a month: date it the day before.
5. **Confirm the tax policy.** The owner does this in **Business and tax**.
   Use `balance.prepare` once for a verified unused balance after checking
   pending and applied credits. It comes off the next bill by itself only
   if `balance_application` is `automatic`. Otherwise a person applies it.
   It lowers what the customer owes, not the tax on the bill. If the bill itself must be
   lower, tax included, propose a **Contract exception** on the plan instead (kind
   `fixed_credit`, the amount without tax). The bill prints its note, so write there only
   what the customer may read. A person approves it before the day of the bill: the bill
   does not wait for it and goes out without the credit. When the bill after it is more
   than a quarter higher, automatic issue leaves that one for a person: open the month's
   bill run under **Billing** that morning, read it and approve it.
6. **Compare before the first day.** Each subscription shows its **Upcoming invoice**
   for the month you choose (`nectar.invoice.preview`). A plain monthly plan billed after
   the month shows under the month its period begins, every other plan under the month of
   its bill. Put its bill date, period and total with tax beside the repeating invoice it
   replaces. A bill run drafts nothing before that date. Then send yourself a bill over a
   small amount and cancel it with a credit note. Its mail shows what customers will read,
   which address it comes from and where an answer goes; whoever installed Nectar sets that
   address. Tell your customers that the bills will look different and that your bank
   account stays the same.
7. **Stop each repeating invoice before its next date**, as soon as the preview agrees. If its
   bills here still wait for a person's yes, stop it right after the yes. In
   Xero's API that is `POST /RepeatingInvoices/{id}` with `Status` `DELETED`; keep a copy of
   the list first. Do not wait for the draft here: the old service makes its bill by itself
   early that day. If it has already billed a period, leave that bill there
   and verify the first uncovered period before you start here. Otherwise customers get both.
8. **Prepare the bill run** on each day something is due. A monthly plan billed after
   the month is in the run of the month its period began, so prepare last month as well
   as this one. **Home** names the months that still have a bill nobody prepared.
9. **Finish the old bills where they are.** Bank money for them arrives beside money
   for the new ones, often for the same amount. When a bank line names an old
   number or month, Nectar asks. **When it names only the customer, Nectar takes it for
   the new bill.** So while a customer still owes an old bill, read the statement with
   `nectar.statement.match` before you record it, and answer that customer's line with
   `notCustomerMoney` if it pays the old one. Record that payment in the old service. If
   it is already on the new bill, `nectar.payment.move` takes it off. During a move some
   customers pay twice, or pay too much. With `balance_application` on
   `manual`, the next bill still issues on schedule. If money is held, its
   email, reminders, pay page and new collection attempts wait. Open **Credit held**
   on the invoice and [check what the money was for](/docs/receivables#credit-held)
   before you ask for payment. With `automatic`, the existing policy applies
   eligible credit at issue. Check that policy before moving any deposits.
10. **If the old service stays your ledger,** enter each bill, credit and payment there too,
    under Nectar's bill number, and do not mail it from there. An agent lists them with
    `nectar.books.entries`. Turn off that service's own invoice reminders, or its customers
    can be reminded from there.

To go back, follow [Bill from another service](/docs/backup-and-restore#bill-from-another-service)
before any repeating invoice bills again. It gives the order (enter and compare
first, stop here last) and says what each file holds. For each cleared plan enter a
new repeating invoice from the first verified day Nectar has not billed: one that
you deleted in Xero cannot be started again, and it has the old amount and days to
pay. Customers with approved bills for later days are in `planned_bills_json` of
`nectar-customers.csv`, not among the subscriptions, with the due day of each.
Check your tax rate, tax number and
payment wording in the bill run JSON. The customer and subscription files
alone do not carry them.

## Recurly accounts

In Recurly, open **Analytics → Exports → Accounts**. Choose version 9 and
the account status and date range for the customers you want to move, generate the export,
and download it. Unzip it and keep the Accounts CSV. In Nectar, open
**More → Move in → Recurly accounts** as the owner or a finance operator.
Upload the UTF-8 CSV (up to 6 MB and 10,000 data rows), preview the row results,
then choose the same file again and select **Apply this exact move**. In
**Move journal**, the importing operator or owner can resume a move in
progress or roll back its untouched records. After completion they can undo
an untouched move. Large moves can take several resume requests.

Wait for the move to finish before using its customers. Rollback takes back
a partially applied move. For a completed move, follow [Undo after an erasure](#undo-after-an-erasure).

- **New Recurly rollback with a review** (`rolling_back`). If a customer
  has since been used, open **What stays, and why**. Check the customers
  listed and the count still to remove. Only the importing operator or
  owner can choose **Finish this rollback** or
  [confirm through the API](#confirm-an-undo-or-rollback-through-the-api).
  Check the journal after each step. A later use can require another
  review. At `rolled_back` the journal shows how many records stayed.
  Erased customers remain anonymous. After Finish, never switch back to
  an older Worker.
- **Earlier strict rollback with blockers and no Finish** (`rolling_back`).
  This includes moves started on 0.1.48 before this update. Stop.
  Preserve the database, move and erasure journals and move ID. Give only
  the ID to the maintainer for shared import-kit support. Month close must
  wait. Do not retry, reimport, erase records, edit the journal or force a close.

See [Recurly’s export instructions](https://docs.recurly.com/recurly-subscriptions/docs/export-overview)
and [Accounts CSV columns](https://docs.recurly.com/recurly-subscriptions/docs/accounts-export).

Nectar uses the Recurly account code as `recurly:<account_code>`. It previews
the customer name, primary account email and combined address for each
accepted row. It lists omitted columns from the uploaded CSV, including any
custom columns, additional emails and payment method references. Recurly's
tax exemption flag is reported for review. Verify the certificate and record
its reference in Nectar before billing an exempt customer.

Rows with a closure date or a parent payer require manual review in Recurly.
For accounts with a parent in older exports, use version 9 to confirm who pays.
Rows with the same account code and matching mapped values collapse.
Conflicting rows and IDs already used by another Nectar customer appear in
the preview. The journal keeps the CSV digest and mapped customer data.
Keep the original CSV in your own records. Subscriptions, catalog, invoices,
account history and payment details stay in Recurly.
