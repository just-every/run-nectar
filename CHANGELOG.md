# Changelog

## 0.1.52 — 2026-12-28

**What did paid and free jobs cost?** With the owner's explicit `read.job_cost` grant, a Business agent can ask `nectar.jobs.cost` for job counts, cost per job, earnings after refunds and card fees, and what remains after running all the jobs. Unused credit stays separate. No price changes. Existing grants gain no access.

**Bring your own readings.** Even if you sell elsewhere, supply your product counts, income and costs for completed billing days in one currency. An average gives an estimate. A bill needs matching dates and counts. The answer shows cost coverage and when you last checked it, flags an old sample and identifies missing figures.

**Check bills still to issue.** If all paid work uses purchased credit in Nectar, check recorded draws and pending events. One event can cover many jobs. Pending usage in the period leaves earnings and remainder unknown. Earlier pending usage affects unused credit. A metered charge beyond credit prevents an earnings total even after issue. For mixed payments or chargebacks, supply a reconciled outside reading. After corrections, check the original service days with fresh counts and costs.

**For time-weighted meters, bring outside earnings.** If a customer with purchased credit has a time-weighted price in this currency during the period, earnings, earnings after fees, remainder and unused credit stay unknown (`time_weighted_meter`) even after issue. An earlier price alone affects only unused credit. Omit `useNectarPrepaid` and supply reconciled earnings and credit for all the work.

**Upgrade and undo.** From 0.1.51 there is no migration or new setting. Resolve waiting requests, pause agents and billing, drain calls and back up privately. Switch the whole Worker on the current stores and list tools again. To go back, resolve holds, withdraw the grant, pause and drain again, then run signed 0.1.51 with its own lock on the same stores. Keep work paused while reconciling. Never rewind data or replay work. This switch was rehearsed locally with fictional records only.

See [examples and limits](https://run-nectar.com/docs/agents-and-access#check-job-costs-and-earnings) and [upgrade and rollback steps](https://github.com/just-every/run-nectar/blob/v0.1.52/UPGRADING.md#moving-from-0151-to-0152).

## 0.1.51 — 2026-12-25

**Nectar says when a mail or a charge may already have gone.** When the mail service or Stripe took a request but Nectar could not save the result, it could answer "internal error", "refused" or "declined". An agent or a person who then tried again could mail a customer twice. Now the answer says that it may have gone and what to check. This was found in tests with invented data and no live case is known. No card was charged twice in those tests.

**No second mail by mistake.**

- A copy of a bill whose outcome is unclear, however old, stops the next copy by an agent (`invoice_copy_unclear`). A person decides on the invoice.
- After an unclear erasure mail, a new erasure request by the owner waits a day.
- A note, proposal or alert stays saved when its mail has a problem. Before, it could read as an error, and a repeat made a second note and a second mail.

**A late card payment is recorded.** When Stripe gives no answer to a retry or a recovery, the charge stays `uncertain` for ten minutes before it can count as not taken. Before, a retry could read as refused although Stripe took the money a little later, and the bill stayed owed. When several cards are charged together, one result that could not be saved no longer hides the others.

**Look once, after the update.** Open the bills whose card retry was refused or declined without a clear reason, and compare them with Stripe before you ask for the money again.

**What agents do.** With `uncertain: true`, `execution_failed` or `approval_uncertain`, do not repeat the call, also not with a new key. Look at the record and at the mail service or Stripe, and tell the owner.

**Known limits.** When a customer says that a bill never came, an agent can still send one copy after an unclear bill. A new key on a note still adds a second note and mails the team member again. A person can still press **Send it again**. The real Stripe and a real mail service were not used in the tests.

**Upgrade and undo.** There is no migration, setting or new permission after 0.1.50. Back up and switch the whole Worker on the same stores. Coming from 0.1.49 or earlier, do every step for 0.1.50 first: they decide whether a customer is charged by two billers. To go back, run 0.1.50 on the same stores. Its unclear answers and the possible second mails come back. Going back was not rehearsed.

See [the upgrade checks](UPGRADING.md#moving-from-0150-to-0151).

## 0.1.50 — 2026-12-24

**Nectar asks before it charges a bill that may be paid already.** When Stripe Billing took money for the same days, or the customer has unused money, the automatic charge and its retries now wait for the owner. The owner compares both histories and releases that one bill and amount, or leaves it. A changed amount or a new payment makes it wait again. A bill email, reminder or payment page waits too while the customer's money is undecided. A person uses the money on the bill or chooses **Ask for this bill in full**.

**Money stays where a person put it.** Money kept apart from a bill is not used on it by a later credit, transfer or bank match. It comes back only when a person decides again. Money of whoever pays the bill, a transfer advice nobody confirmed and cash waiting in Stripe hold the bill as well. **Automatic charges stay off** until a customer agrees and the owner turns them on.

**Double charges are named.** If Stripe Billing still charges a plan that is billed here, a follow-up task names the customer, the days and what each side took, refunded or disputed. If money comes in later, or a refund fails, a task marked done opens again. **Charge saved cards** shows such bills unticked and gives the reason.

**Corrected usage is not billed twice.** A debit that adds a voided reading again is held before it is issued, and finance can retire it. Retiring it gives no credit and takes none back. Some cases have no way out yet and stay on hold: see [the review](docs/bill-runs.md#review-an-unissued-debit-for-a-voided-reading).

**Cards in Australian and New Zealand dollars.** The owner can charge a saved card for these bills. A bill refused in any currency Nectar bills can be paid with the customer's new card.

**What came in between two days.** The new read `nectar.money.received` lists payments by the day they arrived, with money given back beside them. It needs the new grant `read.money_received`. A report of a whole month now refuses a range of days.

**Moving in and leaving.** The guides for Stripe and Xero say what to compare, when to stop the old service and what the customer sees. The file you leave with names used credits and approved bills with a later day.

**A lasting yes that was taken back** also ends a yes that was given before it and had not started. The agent's answer says what decides the next request: company policy, a newer lasting yes or the owner.

**Known limits.** A transfer or credit waits while the card payment of its bill has no answer: [ask Stripe first](docs/receivables.md#before-you-use-money-charge-again-or-send-a-reminder). The list of overdue bills does not leave such a bill out. Nothing here was tried against the real Stripe.

**Upgrade and undo.** Pause both billers. Apply migration 0203 before the new Worker starts. **Before the minute schedule runs again, send Stripe's events for moved plans again:** 0.1.49 kept no record of payments that Stripe Billing took, and charges already agreed go on. Return to 0.1.49 only to look, with jobs and writes off. It has none of these holds.

See [the upgrade and recovery checks](UPGRADING.md#moving-from-0149-to-0150).

## 0.1.49 — 2026-12-24

**Check the books before resuming billing.** A monthly report can now span several database rows. Open the saved report to compare its nine totals, supporting records and CSV. An erasure removes private details while the saved figures stay fixed. Live unbilled usage includes approved debits waiting for the next invoice and shows erased usage separately without a price. A missing mail is no reason to repeat a daily run.

**Finish overdue removals.** A plan change linked to its credit note or an imported bill used for numbering could stop removal. Nectar now removes the expired records together and keeps the numbering evidence, counters and audit. The seven-year rule is unchanged. Check every due receipt before letting the daily sweep run.

**Check a duplicate before giving credit.** If an older correction billed a voided reading again, finance can now match numbered credits to the charge and check the outstanding subtotal and tax. Nothing is credited by the upgrade. If a later bill caught up an earlier month's usage, check for just the missing base fee before approving a fresh draft. Hold any account whose original figures cannot be verified.

**Review a stopped move.** The move journal shows what an undo would keep and remove. A person can finish a stopped undo or a new Recurly rollback when the journal offers a review. A blocked completed move stays intact. An older strict rollback with blockers has no Finish option. Keep the database, journal and job ID and escalate. Month close must wait.

**Upgrade and undo.** From 0.1.48, stop writes and jobs, back up privately and apply migrations 0200, 0201 and 0202 in order before starting the whole new Worker. No new access is needed. Only before any new writes or Finish can you return to the matching 0.1.48 backup in an empty destination. After either, keep the latest data and repair forward.

See [the upgrade and recovery checks](UPGRADING.md#moving-from-0148-to-0149).

## 0.1.48 — 2026-12-24

**Removing expired bills keeps the business settings.** When a customer had corrected usage, an earlier removal could mistake a correction number for the number of a settings row. That could stop the next erasure, lose the choice of who sends prepaid refund notices or interfere with payment retries.

Nectar now checks the kind of record and the customer before removing a bill, payment or credit note. It follows the links to the billed usage, approved corrections and purchased prepaid credit. Other customers keep their records. The removal receipt lists the kinds and counts removed.

**The seven-year rule stays the same.** The whole group expires on the seventh anniversary of the latest recorded issue or payment date, in the business timezone. A February 29 anniversary falls on February 28 in a shorter year. Nectar checks the saved dates before acting on an older receipt that says February 29 in such a year.

**If any records have already expired**, check the removal receipts and settings before resuming work. The update prevents another mistaken removal. It cannot recover a missing setting or reconstruct what an earlier removal left behind. Keep a private backup and all later erasure records. Never put an old database back over the current one or guess a missing value.

**Upgrade and undo.** There is no migration or change of access. Switch the whole Worker on the same stores. A local rehearsal with invented records went back to 0.1.47 for reads and forward again. Removed documents stayed gone. The old version can still remove settings. Use it only in isolation with writes and scheduled jobs stopped. If you cannot block both automatic and manual removal, stay on the fixed version.

See [the upgrade and recovery checks](UPGRADING.md#moving-from-0147-to-0148).

## 0.1.47 — 2026-12-24

Your credit limits now hold for a whole day and not for each piece, and Nectar tells you when a payment was taken back: a card dispute you lost, or a refund made in Stripe. **Nothing here was tried against the real Stripe:** disputes, refunds and top-ups were played with a stand-in.

**One new agent tool, one new grant.** The owner gives the grant to the agents that should have it. **No existing grant gains it.** Clients should list the tools again.

| Grant | What it opens |
| --- | --- |
| `read.money_taken_back` | `nectar.money.taken_back`: each bill whose payment a lost dispute or a refund in Stripe took back and that waits for a person, with the sum and the choices. Without names |

**Limits hold for 24 hours.** The limit for support staff and the amount above which a second person approves now count what one person or agent gave the same customer in the last 24 hours, in credits, goodwill and write-offs together, in the bill's currency. A refusal says the sum so far. What an agent prepared counts for that agent, and for the person who approved it alone. What two people decided counts for neither. Voids, refunds and returned payments are still measured one by one. **A company that set no limit sees no change.** See [credit limits hold for a day](API.md#credit-limits-hold-for-a-day).

**A payment that was taken back comes before the owner.** A lost card dispute, or a refund made in Stripe that has no credit note, does not end access and charges nobody. Each affected bill is one item on Home for everybody who may approve. It names the bill, the customer and the sum, and opens the bill, where that person chooses:

- **Collect again**: the customer owes the sum on that bill once more. No card is charged and no email goes out then. Your reminders include the bill again.
- **End access**: the subscription ends on the day the person names.
- **Leave as it is**: closes the item, for a refund meant as a favor. The credit note of a refund closes its item too.

An agent with the new grant reads the same list and can tell the owner. It cannot decide. See [bills whose money went back](API.md#bills-whose-money-went-back).

**A one-time purchase holds up no signup.** A customer whose address was used for an earlier one-time purchase can sign up, and gets the sign-in mail for the portal. Both records stay.

**Automatic top-ups** are accepted only on your customer's own portal page. A portal inside another site shows the terms and lets the customer end them, but not accept them.

**An invoice goes out whatever letters the buyer's name has.** When the PDF's font cannot print the name or address, the PDF leaves it off and says that it is in full on the invoice's own page.

**The monthly report mail** reads each report once for each person who gets it, and not again for every line. For 14 bills and 14 plans with usage it needed about 1,500 reads of the database instead of 7,400, with the same figures.

**What changed for a company that already uses Nectar.**

- Where a limit is set, a credit, goodwill or write-off that passed on its own can now need the second person, because of what was given to the same customer that day. The error codes stay. Their `detail` names the sum so far, the piece and the limit.
- Reports, reminders and the customer's own pages take a bill that was opened again as owed.
- Accepting a top-up in an embedded portal answers `403 hosted_session_required`.

**Look once, after the update.**

- **Home lists old cases at once**: every dispute lost before and every Stripe refund without a credit note, however old. Decide each one, or leave it as it is.
- **If you set a limit**, read the credits, goodwill and write-offs of each customer who got several in one day.
- **Automatic top-ups** that customers agreed to before the update go on. If you show the portal inside another site, ask those customers whether they meant it, and end the ones they did not.
- **Invoices whose mail never went out** because of the buyer's name: look at the mails that failed, and send them again.

**What a person still does.**

- Decide each payment that was taken back, and collect or write off what is owed again.
- Approve what is above a limit.
- Issue the credit note of a refund.

**Known money faults, and what to do about each.**

- **A dispute that you win, or a refund that fails, after you opened its bill again** leaves the bill owed although the customer paid. Write off what the bill still asks for, so the customer is not asked twice.
- **A lost dispute that you left as it is, or answered by ending access**, stays a paid bill in the reports although the money is gone. Open the bill again and write it off to show the loss.
- **A dispute of money that paid no bill** gives no item. Compare the disputes in Stripe with Nectar.
- **A bill that was charged by itself once** cannot be charged that way again after you open it. The customer pays on the bill's page or by transfer.
- **While a customer has another lost dispute** whose bill was not opened again, that customer gets no reminder, also not for a bill that was. Ask the customer yourself.
- **A credit placed on a draft bill** by a cancellation is checked against the limit, but does not count for later credits of that day.
- A refund or dispute smaller than the credit that is left still does not hold that credit back. Compare those with Stripe.
- The other faults listed under the versions before are still there, except the sign-in of a customer after a one-time purchase, which works now, and the bill after a Stripe refund or a lost dispute, which now comes before a person.

**Other limits.** A second signup for a subscription under the same address still needs a person. A buyer's name that the font lacks cannot be put on a bill as a correction, and a line or memo with such letters is still refused.

**Upgrade and undo.** There is no migration. Switch the whole Worker on the same stores. Follow [the upgrade steps](UPGRADING.md#moving-from-0146-to-0147).

An undo was tried there and back once, from this version to 0.1.46, on invented stores: bills opened again after a lost dispute and after a refund, a refund with its credit note, one left as it is, an item still open, a dispute lost while the older version ran, and a signup beside a one-time purchase. What each customer owed was the same on both versions, and nothing was charged. No real deployment was put back.

**Before the undo, on 0.1.47:**

1. Decide the open items on Home, because the older version does not show them.
2. Write down the reference of each refund whose bill you opened again.

**On the older version:** a bill that was opened again stays owed. The list, its item on Home and the agent's tool are not there.

- **Issue no credit note there for a refund whose bill you opened again.** The older version still offers it. The credit then counts in the reports although the customer goes on owing the sum.
- Limits hold for each piece again.
- The sign-in mail of a customer who signed up beside an earlier one-time purchase opens the record of that purchase. Send that customer a portal link yourself.
- An invoice whose buyer's name the font lacks is not mailed.
- If you show the portal inside another site, do not offer automatic top-ups there.

**After moving forward again:** what was decided stays decided. Items that were open come back, and a dispute that was lost in the meantime is on Home too.

## 0.1.46 — 2026-12-23

A customer whose card was declined, lost or has expired puts in a new one alone and pays the refused bill with it, once. Money given back counts in the month it left. **Nothing here was tried against the real Stripe:** new cards, refused charges and lost answers were played with a stand-in, and so were the automatic charges of customers who joined by a payment link. Try your first new card with a customer you know.

**One new agent tool, one new grant.** The owner gives the grant to the agents that should have it. **No existing grant gains it.** Clients should list the tools again: several descriptions, fields and answers changed too.

| Grant | What it opens |
| --- | --- |
| `read.card_attention` | `nectar.cards.attention`: whose card was declined, has expired or expires this month or next, and who had a new one put in use in the last 90 days. Without names |

**An existing `prepare` credential can also prepare a card link** (`proposal.create` with `card_link`): the address of one customer's card page. The owner or a finance person approves it, with a fresh second factor where the owner requires one. Nectar sends nothing: the agent or a person sends the address. It ends when a new card is in use, after 7 days, when a newer link is approved, or with `card_link.end`. Whoever holds the address can open the page, so send it to the customer's own address only.

**A new card.** Under **Payment methods** in the portal, or by a card link, the customer agrees to the words shown, enters the card at Stripe and comes back. Then the new card is the one charged. The page names each subscription it is for. Somebody who left the box about later charges empty at signup can agree to it there. How the customer joined does not matter, but a Stripe customer has to be linked. See [a customer's page for a new card](API.md#a-customers-page-for-a-new-card).

**The refused bill.** A bill that a person charged and the bank refused in the last 14 days is offered beside the new card. The customer ticks it and it is charged once. Each refused bill has one such second charge, whether the customer or the owner asks for it. Whoever is first makes it, the other is refused, and the page tells the customer how the bill stands either way. An answer from Stripe that got lost shows as not confirmed yet, and nothing is charged again until the owner has asked Stripe with `collection.reconcile`.

**Money given back** counts on the day it left, also when it is typed after the month's end or approved later by a second person. The credit note, the tax report, the statement and the entry for the books carry the same day. When that month is closed in Nectar, it counts in the first open one, and the reason names the day it left. The credit note of a refund in another currency waits and goes to the books with its refund. A bank line for a return that is already recorded is recognised, and for one that is not, the answer names the page, the form, the amount and the day for a person to type.

**A stop said again.** Somebody who said stop, said yes to another tool and then said stop again reaches that tool with the later time. `nectar.stops.take` counts it as `taken` and lists it again after every mark given out so far, and the mail relay is told again. The same time or an earlier one stays `already`. An erased person stays a one-way mark.

**A move from Stripe that was only compared** can be undone and imported again. The bills Nectar rated only for the comparison go with it.

**Erasing one customer** leaves the card and link words of all others alone. Before, a common word such as the make of a card could also be blanked in another customer's records.

**Members who come from PayPal** can agree to automatic charges on the same link that takes their first day (`automatic_charges` with `start_within_days`). Played with a stand-in for Stripe: nothing was charged before the first day, and the first bill was charged once on that day. The signup page now says that billing starts on the first day of service, not today. [How to move them](docs/move-in.md#members-who-must-agree-again-paypal-and-a-sheet).

**A correction to the notes of 0.1.44.** Days to pay and order numbers do not come over from Chargebee. The check after the move names them for each customer, and the owner enters them on the customer by hand, before the first bill.

**The upgrade page** now begins with going over [several versions at once](UPGRADING.md#several-versions-at-once), with one table of what to do before and after. The homepage shows an overdue bill, a card that fails and a correction as they look today, and says that Pantry and Purse are separate tools you connect.

**What changed for a company that already uses Nectar.**

- A second return under the same `reference` for the same customer and amount answers `409 return_reference_exists`, also when the first was recorded on a bill and the second out of the balance.
- An approver who gives another `returned_on` than the one the return was prepared with gets `409 returned_on_already_given`.
- Money given back that was recorded before this version keeps its day.
- A signup page that was open during the update shows its terms once more before the buyer goes on.

**Look once at money given back before this version.** One transfer typed both on a bill and out of the customer's balance at the same moment could count twice. Compare the returns of the same customer, amount and bank reference with your bank statement. If one is there twice, tell your accountant before you change anything.

**What a person still does.**

- Approve each card link, and send its address or let the agent send it.
- Ask Stripe about each charge that is not confirmed.
- Record and approve money given back, and close and lock months.
- Give the bank amount of a refund in another currency.

**Known money faults, and what to do about each.**

- **An old subscription in Stripe can be charged to the new card.** Nectar never charges the old service. But the new card becomes the customer's default in Stripe, and Stripe itself uses it for a subscription still running there or an invoice still open there. Stop those before you send a card link. The approval page says so. The customer's own page in the portal gives you no such warning.
- **A customer without a linked Stripe customer** has no card page. Those are customers from Chargebee, Paddle, PayPal or Xero who were not linked or did not join by a signup link. The page tells them to contact the business. Send them the bill's own pay page, which takes one payment and saves no card.
- **A bank that wants the customer to confirm** a charge refuses the new card's charge, and the page cannot ask for that confirmation. Send the bill's pay page.
- **A parent account that pays for its divisions** was not tried with a new card. Send the pay page of the bill.
- **A charge that Stripe never received** leaves the bill owed after `collection.reconcile`, and it is not charged again by itself. Send its pay page.
- **A bill refused more than 14 days ago**, one whose retry rules allow a single attempt, or one whose first charge was confirmed by somebody who is no longer an owner is not offered beside the new card. Send its pay page.
- A card changed in Stripe itself shows in `nectar.cards.attention` only after the next charge.
- One bank transfer that covers two equal returns, one on a bill and one out of the balance, needs a reference of its own for each.
- A return prepared with a wrong day cannot be changed. Prepare another one and leave the first undecided.
- A month that is locked in Pantry but open in Nectar takes the return late there, and the check of each month names it.
- A move from Chargebee or Paddle that was already compared still cannot be undone. Rehearse on a separate installation.
- The other faults listed under the versions before are still there, except that a customer without automatic charges now has a page for a new card.

**Upgrade and undo.** Apply `0198_mail_stops_said_again.sql` and `0199_undo_compared_move.sql` once, in that order. They replace three triggers and change no record. Follow [the upgrade steps](UPGRADING.md#moving-from-0145-to-0146).

An undo was tried there and back once, from this version to 0.1.45, on one invented store with a record of each new kind. No bill was charged twice, and what each customer owed and the sums of October and November were the same on both versions. No real deployment was put back.

**Before the undo, on 0.1.46:**

1. Decide or reject every proposal for a card link, and end the open links with `card_link.end`.
2. Ask Stripe about each charge that is not confirmed. The older version can do this too, but its pages tell the customer nothing about it.
3. Approve the returns that wait for a second person, or prepare them again on the older version.
4. Give the later stops to the other tools, or let the relay take them.

**The undo:** copy the two migration files unchanged into `migrations/core` of the signed older version and deploy that on the same stores. Without them `rer deploy` refuses with `changed-or-uncertain-migration-history`. Never edit the table of migrations.

**On the older version:** money given back keeps its day, and a new card stays the one charged. A bill that was paid or is not confirmed cannot be charged again there, and the owner can still charge a refused one once. A card link does not open, the page of a proposal for one answers 500 while the list of proposals works, and one that waits cannot be approved. A return that waits answers `balance_request_stale`. A stop said again is answered with `already` and keeps the time it had.

**After moving forward again:** a link that was not ended opens again within its 7 days, and the page shows how each bill stands. Give the stops that were said again in the meantime once more.

## 0.1.45 — 2026-12-23

- **Update today.** This version only mends: it closes faults in who may act in Nectar, and in money and credit when messages from Stripe come late, twice or in another order. There is no migration and nothing new to grant.
- **Look once, after the update:**
  - the member list, for owners and finance members you do not know;
  - payments that an agent moved from one customer to another;
  - charges and automatic top-ups still shown as uncertain or claimed: the daily job settles top-ups, compare the rest with Stripe;
  - bought credit whose purchase was refunded, returned or disputed;
  - bills for cancellation offers that customers accepted, credit given for unused days on refunded bills, and bank debits owed again;
  - limited payment links that look sold out: a place that nobody finished comes free by itself within a day;
  - if you ever erased a customer: open each payment link once and make a broken one again;
  - write-offs of customers who share a name.
- If a copy of your database ever went to somebody else, change the keys and webhook secrets made in Nectar, and whatever else a program had Nectar make and show once: authenticator secrets, recovery codes and cancellation links.
- **What honest users notice:** where you require the second factor, the account pages ask for it too. A cancellation offer begins with the next billing period, or today when one begins today. A limited link gives one hour to pay.

**What is now right.**

- **Access.** A required second factor counts for the account pages and their calls as it does everywhere else. A call with a bearer key that Nectar did not issue is refused. Ending somebody's access lists the credentials and webhooks they set up, which keep running until you revoke them. One client that starts many company sign-ins holds up nobody else.
- **Approvals.** Words from outside are printed as text, and stand in quotation marks on an approval page. An agent's limit counts the whole payment when it goes to another customer.
- **Card and bank.** A charge is recorded once, whichever of Stripe's answers comes first, also after a second yes. A bank debit that failed once and was then paid leaves its bill paid. A finished refund, dispute or payout stays finished.
- **Bought credit** pays for usage only while its purchase is paid. The daily top-up records the payment and gives the credit in one step, and looks up a charge whose answer was lost.
- **Credit for unused days** is not given again for money that already went back.
- **Payment links.** A place on a limited link is free again at once when Stripe refuses the buyer's details, and soon after an unpaid page ends.
- **Erasing a customer** removes that customer's words everywhere, also from the records of a move and of card charges, and changes nobody else's.
- **The customer portal** answers only about the customer who asks, and a later signup with the same address changes nobody's sign-in. One address holds at most three unused sign-in links. A privacy request sent again the same day, or the same credit request sent again, is the one that already waits, with one mail.
- **Secrets shown once** and cancellation links are not kept readable.
- **Usage** dated before the year 2000 is refused in its own row. One that is already stored no longer holds up any bill.
- **Write-offs.** When a later customer has the name of an earlier one, the write-off is recorded and its posting to the ledger waits until the names differ.

**Known limits.** The faults listed under 0.1.44 and earlier are still there. These too:

- When Stripe refunds a card payment, or the customer wins a dispute about it, the bill stays paid in Nectar. Compare refunds and disputes with Stripe, and correct the bill yourself.
- A bank debit that was disputed and won can leave its bill owed. A refund or dispute smaller than the credit that is left does not hold that credit back.
- A customer whose address was used for an earlier one-time purchase may get no sign-in mail for the portal. Give that customer a portal link yourself.
- Erasing a customer also clears the address and the words of a stop to letters, also when another customer has that address. The stop itself stays.

**Upgrade and undo.** Switch the whole Worker on the same stores. Follow [the upgrade steps](UPGRADING.md#moving-from-0144-to-0145). To undo, restore the signed v0.1.44 on the same stores. The way there and back was tried once on an invented store with planned bills, open bills, bought credit and a customer who had moved in: every planned bill came out on its day with the same sum, and no balance changed. No real deployment was put back. On 0.1.44 the faults above are open again, and bought credit that waits can be used there: decide such credit before the undo.

## 0.1.44 — 2026-12-23

A company that bills with another service can bring its customers, plans, prices and open bills over: from Stripe Billing, Chargebee and Paddle by a move, from PayPal by a link for each member, and from Xero or a sheet by hand. On the day of the change each period is billed by one side only, a check names every subscription that both or neither would bill, and the files to go back are written down. **No real book has been moved yet:** every move so far was of an invented company, with Stripe, mail and the bank played by stand-ins. Rehearse on a separate installation first. See [the move](docs/move-in.md).

**Two new agent tools, two new grants.** The owner gives each grant to the agents that should have it. **No existing grant gains either.** Clients should list the tools again: several descriptions, fields and answers changed too.

| Grant | What it opens |
| --- | --- |
| `stops:read` | `nectar.stops.read`: who told the company not to write to them, when and where |
| `stops:write` | `nectar.stops.take`: gives Nectar the stops that were said to another tool or on the phone. A stop is only ever added |

**An existing `prepare` credential can also take back what it prepared** (`proposal.withdraw`), as long as nobody has decided it. It still approves nothing.

**From Stripe Billing.** One page, **Receivables → Charge saved cards**, lists every issued bill with its card and amount. The owner charges the ticked ones together, and a bill that an automatic charge or its retry has is never offered there. Linking imported customers to their cards takes one press for all. After the start the page keeps naming what must still be stopped in Stripe, and by when.

**From Chargebee.** Monthly and yearly subscriptions come over at their agreed price, each in its own currency, with discounts, the people who get a copy of the bills, days to pay and order numbers. Each is compared with its last whole Chargebee bill, and the owner starts everything that agrees with one decision. The ones still unpaid there are named beside what is owed here.

**From Paddle.** Paddle sells in its own name and pays the tax; here the company is the seller. [The guide](docs/from-paddle.md) says when to stay. Customers, prices, renewal days, trials, planned cancellations and past transactions come over, also in batches. What cannot is named with its reason.

**From PayPal, or any service that keeps the right to charge.** Each member agrees again by a link that starts on the day the old payment runs out (`start_within_days`, `?renews=`), so nobody pays twice for the same days. The guide has an answer for each thing that went differently on the way.

**From Xero or a sheet.** Repeating invoices are entered by hand, step by step. The guide says which first day to give each kind of plan, so that no day is billed twice or missed, and to stop each repeating invoice **before** its next date. A bank line that names an old invoice is asked about.

**To go back**, the exports now carry what another service needs: each price with its currency, period and discounts, the first day nobody has billed, terms, contacts, credit left, charges not billed yet, every payment, and the invoices of the earlier biller. See [bill from another service](docs/backup-and-restore.md#bill-from-another-service).

**A bill looks like a bill.** The PDF names itself an invoice, carries the company's address, the period each line pays for, the rate of GST or VAT and how to pay, writes dates as its country does and prints Māori vowels. The owner and finance download it from the invoice page, and an agent with a billing read at `invoices/ID/pdf`. Bills already issued are not changed.

**The books.** Taxed US bills go to Pantry under its sales tax code at the billed rate. Stripe money goes to Pantry's Stripe account until its payout. A payment typed in late settles its bill on the day the money came, and a send names each bill in another currency it left out.

**Paid orders for an advertising tool.** An outbound webhook endpoint can ask for paid orders and refunds alone, with the campaign the buyer came from and nothing else about the buyer. A campaign that is added later is sent as a second `order.paid` with the same `orderId`: the receiver must keep one of them.

**Nobody is forgotten.** Home and `nectar.setup.status` say how many subscriptions had a bill due that nobody issued. Home also names decisions that wait and money that no bill has taken. A bill tried while mail was off counts as not sent.

**What changed for a company that already uses Nectar.**

- A bill is past due from the day **after** its due date, in the company's time zone. An access rule for unpaid bills is as before: with 0 days of grace access ends on the due date itself, and with 1 that day is left.
- The list of cards at `/app/collect` and its actions `collection.batch.prepare` and `collection.batch.confirm` are gone. Use `/app/card-charges` and `collection.charge`.
- Starting one moved subscription on a renewal of today or earlier is refused until the owner says that the earlier service was stopped before it (`acknowledge_unreconciled`).
- `business.configure` refuses a field it does not know, and an address that is left out of `customer.update` stays.
- `customers.csv`, `subscriptions.csv` and the answers above have new columns and fields. Read files by column name.

**Look once at bills already made.** Two faults of earlier versions could cost money:

- **An added charge that was never billed.** Where a subscription is paid in advance, a charge added to it could wait for ever, or be closed as invoiced by a bill that has no line for it. Download `customers.csv` and read `charges_not_billed_json`. A charge without `not_on_invoice` is still open: it joins the next bill of its subscription, or a bill you make for it. One with `not_on_invoice` names the bill that closed it: add that charge again, once, if the customer still owes it, and keep a note, because the old one stays in the file. Prepare a draft that was approved before the update and holds such a charge again.
- **A payment of an old bill that paid a new one.** After a move, a bank line that named an old invoice number or month could be recorded on the new bill for the same amount. Look at the payments recorded from statements since the move. If the bank's words name another month or an old number, the new bill may still be unpaid. **Move payment** on that bill puts the money on the right bill in Nectar. If the right bill is in the old service, an agent takes the money off the new bill with `nectar.payment.move` and only the customer in it. Then **Record return of balance** with the old bill's number, so that it pays nothing here, and record it where the old bill is. A payment that was already sent to the books cannot be moved: tell whoever keeps the books.

**Payments sent to the books before this version** keep the day they were matched as the day they settled their bill. Nectar does not change or resend them, and nothing is owed twice. Only a list of open bills, or a month end, between the day the money came and the day it was matched still shows the bill as unpaid. Compare such a list with the payment's own day in Nectar, and tell your accountant if you already gave one to somebody. Do not delete the payment in Pantry or record it again.

**Known money faults, and what to do about each.**

- **Replacing a card** still has gaps. A customer without automatic charges has no page of their own for a new card: the owner sees to it that the new card is the default in Stripe, and links it here. A declined bill older than 14 days is not charged by itself after a change of card: send its pay page.
- **A transfer that names only the customer** is taken for the bill here, because Nectar cannot see a bill the customer still owes in the old service. While somebody owes one, read the statement with `nectar.statement.match` first and answer that line.
- A bill imported from Stripe keeps the state it had when the files were read. If it is paid there afterwards, Nectar still shows it as open. Look in Stripe before you write to the customer.
- A credit request that is still valid and that nobody issues blocks part payments of its bill, because it cannot be rejected. Issue the credit, or take the whole payment. While a cancellation waits for its approval, **Approve and issue credit** on the bill is refused: decide the cancellation first.
- A charge added in the last period of a plan paid ahead that is ending joins no later bill. Bill it by itself with `invoice.manual`.
- A bill whose card charge Stripe turned away stays on the list of cards. If the card, the customer or the balance changed since, each new charge of it is refused, and no reminder goes out by itself. Send its pay page, record a transfer, or void it and issue it again.
- A division on a plan paid in advance cannot be billed on its parent's bill (`billing_component_source`). Set that division to its own bill and prepare the run again.
- When you leave with a plan change that waits for the next invoice, the files count the period as billed and do not name the difference. Bill it by hand.
- A second batch of a move that names many products and prices of a large first one can answer 500. Nothing is written and nobody is billed wrongly. Put those customers into the first batch, or make the second one smaller.
- The notice about bills nobody issued looks back twelve months.
- The monthly report mail works out all open usage again for each line of it. With 36 open plans the daily run took over seven minutes on a busy test machine. A deployment can stop such a run, and then the work after it waits for the next day: the receivables export, notices of corrections and prepaid refunds, and the daily checks. Bills go out before it. With many open usage plans turn the monthly mail off under **Reports** and read the reports there.
- `nectar.books.check` refuses a period that ends after today. Check up to today.
- The other faults listed under 0.1.43, 0.1.42, 0.1.41 and 0.1.40 are still there, except two: a rejected cancellation, plan change or correction no longer blocks part payments, and the card, reminder and invoice preview reads now take customers that came from another service.

**Letters and stops.** Without a mail relay a letter can still leave between two of the agent's rounds: call `nectar.stops.take` before letters go out. With a relay, somebody who later wants letters again cannot be given them back by Nectar. A letter that was held is not sent again. Mail still writes dates the American way, also where the PDF does not.

**Upgrade and undo.** Apply `0196_webhook_orders.sql` and `0197_mail_stops.sql` once, in that order. No bill, payment or endpoint changes. Follow [the upgrade steps](UPGRADING.md#moving-from-0143-to-0144).

An undo was tried there and back once, on four invented stores over seven weeks of billing, with customers from Stripe, Chargebee, Paddle and PayPal, bills entered by hand, saved cards, a half-read import and stops. With the steps below every bill and card charge matched a table made by hand: nobody was billed or charged twice. No real deployment was put back.

**Before the undo, on 0.1.44:**

1. Issue every approved bill, and bill each waiting added charge on its own. 0.1.43 closes such a charge on a plan paid in advance without a line for it.
2. Close every link that lets a member choose the first day. This also ends pages that are open. 0.1.43 ignores the day and bills from today.
3. At **Charge saved cards**, charge each bill again that says Stripe was too busy.
4. Decide the waiting plan changes, and let the waiting webhook deliveries finish.
5. Turn off reminders and receipts in your own words, and other letters. 0.1.43 does not know who said stop. A mail relay refuses only the stops it was already told.

**The undo:** copy the two migration files unchanged into `migrations/core` of the signed 0.1.43 and deploy that on the same stores. Without them `rer deploy` refuses with `changed-or-uncertain-migration-history`. Never edit the table of migrations.

**On 0.1.43:** customers who were started here are billed on their day, and a declined automatic charge is tried again once, on time. Start no moved customer there, leave a half-read import alone, add no charge to a plan paid in advance, and do not press **Check existing payment** on a charge that was never sent: it closes that bill for cards for good. For customers from Paddle its pages say Stripe. The pages and files that are new in 0.1.44 are not there, and the normalized MRR and ARR reports do not open with a moved book.

**After moving forward again:** bill what `charges_not_billed_json` in `customers.csv` names. Finish the import. For customers you had not started, choose a renewal that the old service has not billed, and run the check of who bills whom. Ask Stripe about each uncertain charge, then charge the list. Send failed webhook deliveries again, and make new links.

## 0.1.43 — 2026-12-23

A small software company can sell monthly and yearly plans per person by a link, and its customers' cards pay each bill without anybody confirming it. It can rehearse a whole move from Stripe Billing with one command, and its owner sees beforehand what the switch would have changed. **Imports of real books stay on hold.**

**Two new agent tools, two new grants.** The owner gives each grant to the agents that should have it, and the person behind the agent needs full read. **No existing grant gains either.** Clients should list the tools again: several descriptions and answers changed too.

| Grant | What it opens |
| --- | --- |
| `read.switch_preview` | `nectar.switch.preview`: what a past month would have been had the company already left Stripe Billing |
| `read.move_check` | `nectar.move.check`: what can start here, how each customer can pay the first bill, and who has no way |

**An existing `prepare` credential can propose more.** An offer can now add a yearly price to a product, let the buyer choose the number of people, and ask for automatic charges. The owner still approves the exact words, and nothing is sold before that.

**Sell by a link, and be paid each month without a person.** With `automatic_charges` the owner approves one rule with the link: each issued invoice is charged to the card the buyer saves at signup, once, with a fixed number of tries. Each buyer agrees to it in the words shown. Issue the invoices by hand, or turn on the company's own automatic invoicing. A customer who cancels in the trial is never billed, and one who cancels later is not billed after the paid period. **Automatic charges have met only a simulated Stripe, and take US dollar invoices only.** Buy once through a test link on your own Stripe account first. See [automatic charges](API.md#automatic-charges-from-signup).

**Customers replace their own card.** Under **Payment methods** in the portal they agree to the same terms for a new card, enter it on Stripe and confirm. Charges go on with it, and it pays an unpaid bill of the last 14 days that the old card did not. The owner turns the portal on under **Business and tax**. Before, there was no such page for a live card, and automatic charges stopped for good after a change of card.

**Mail that says what will happen.** A buyer gets one email after signup with what they agreed to, one a week before a longer trial ends, and one when the card is declined, with the next try and where to change the card. The approver of the link reads these words first. The bill says when the saved card pays it. Every cancel link already mailed keeps working.

**After a trial the first bill is for a whole period**, from the day the trial ends, monthly or yearly.

**An automatic charge can be refunded** to the card through the same prepared refund as any other card payment. The next bill of a plan that renews by itself is now shown past the end of its term. A change a person approved no longer holds the next automatic invoice back.

**Rehearse a move from Stripe.** `node scripts/stripe-move.mjs` reads every Stripe list with a restricted key, moves it into a Nectar on your own machine, takes it back, moves it again, and sets Stripe's next invoices beside the first ones here. A large book moves in by parts. The owner reads last month as if already switched at `/app/import/switch`: who would have paid more, less, twice or nothing. See [the move](docs/move-in.md).

**What still holds back a real Stripe book.** The command has met only an invented company: run it first with a key from a Stripe test account. The largest move finished is 179 customers with 1,929 invoices, in 8 parts; 500 customers with two years were not reached. One request took up to 23 seconds of CPU, and Cloudflare's paid plan stops at 30 unless you raise it. The free plan is too small. Automatic invoicing of a large book can run out of queries in one run and does not continue by itself. The owner links each imported customer's card one by one.

**Money in another currency.** A bank line can pay a bill in another currency: the bill's own amount is recorded and the money that arrived is kept beside it. A payment settles its bill on the day the money came. Bills in another currency go to a Pantry that takes them, at a recorded or published rate you give with the send, and an entry without one says what is missing.

**Books that start after the first bills.** A payment, refund or credit of an invoice from before the books start is no longer sent and no longer waits. It is listed with what a person records in Pantry. If Stripe payouts are kept as a second bank account in Pantry, mark that account as the clearing account.

**Retention figures say why they are missing.** A month with seat prices in tiers or a second currency names what is not supported and what to do next.

**Setup answers more.** `nectar.setup.status` names the address of the installation, whether bills are emailed and which button changes that, and whether the customer portal is on.

**Known money faults, and what to do about each.**

- An invoice the automatic invoicing leaves as a draft is not charged, and only **Billing** shows it. Look there after each billing day.
- Nectar does not charge an invoice by itself more than 14 days after it was issued, also when the customer has put in a new card. Collect it, or send a reminder.
- Unused credit makes an automatic charge wait. Use it on the invoice, or set the credit policy to automatic; otherwise the invoice passes the 14 days.
- When a charge's answer is late and other money pays the invoice first, the charged money becomes the customer's credit. Use it or return it.
- A card refund through Nectar needs an invoice without tax that one card charge paid in full. Refund a taxed one in Stripe, then credit it here.
- A customer who signed up by a link cannot change the number of people or the plan in the portal. A sole owner cannot approve a change dated inside a yearly term. Agree on the change for the next billing day.
- One email address holds one signup. A second plan for the same buyer needs a person.
- A customer who does not pay keeps access until a person ends the plan. Nectar has no grace period of its own.
- A Stripe refund without a credit note does not lower the revenue of an imported invoice. Record the credit in Stripe before you take the files.
- The card, reminder and invoice preview reads refuse customers that came from Stripe. Read those customers in Nectar.
- Goodwill credit in the books' own currency can keep later months of the books check from agreeing. Compare those months by hand.
- The other faults listed under 0.1.42, 0.1.41 and 0.1.40 are still there.

**Other limits.** An offer made with a test key is made again for the live key. The switch preview bills each subscription at its present price and people, gives usage bills no amount and leaves refunds, credits and Stripe balances out of its totals. A customer's tax number is printed on an ordinary invoice only as an invoice field. The mail relay and Stripe were stand-ins in our tests, no real card was charged and no real mail was sent.

**Upgrade and undo.** There is no migration. The deployment now asks for `PORTAL_KEY`, which the customer portal signs its sessions with: keep the one you have, or add a random value of at least 32 characters. Follow [the upgrade steps](UPGRADING.md#moving-from-0142-to-0143). To undo, **close first every signup link with automatic charges, a choice of people or a yearly price**: 0.1.42 keeps the monthly one open, sells it for one person and asks for no permission to charge. Wait until no automatic charge is still in progress. Then restore the signed 0.1.42 on the same stores. It was tried there and back once on one store, over two weeks of billing, with a declined charge waiting for its next try, a replaced card, plans per person, a yearly plan and an imported book. No bill was issued twice and no card was charged twice.

- **A running automatic charge** pauses: 0.1.42 issues and mails the bills on their day and charges nothing, also not the next try of a declined one. Do not stop the charges on each subscription before an undo, because a stop is final. After moving forward each open bill of the last 14 days is charged once; collect older ones yourself.
- **A plan per person and a yearly plan** go on with the same people, price and dates. A yearly link does not open there.
- **An imported book** reads the same. Subscriptions that were started here are billed there on their day, and one that was held stays held.
- **A replaced card** stays saved. Nobody can replace a live card there.
- **Links in mail**: only the newest cancel link of each customer opens there. All open again after moving forward.
- **A refund of an automatic charge** cannot be prepared there.
- **The books** were not part of the trial. Do not send them from 0.1.42 once this version sent bills in another currency.

## 0.1.42 — 2026-12-23

An agent bills a taxed sale to the cent, mails the bill and a reminder after one yes from the owner for each kind, and brings in card money taken elsewhere. **Imports of real books stay on hold.**

**Five new agent tools, five new grants.** The owner gives each grant to the agents that should have it. **No existing grant gains any of the five.** Clients should list the tools again.

| Grant | What it opens |
| --- | --- |
| `send.bills` | `nectar.invoice.send`: mail an issued bill, or a copy that says so |
| `send.reminders` | `nectar.reminder.send`: mail a reminder 1, 7 or 15 days after the due date |
| `prepare.card_payments` | `nectar.card_payments.propose`, and `card_payment` on a new bill |
| `read.bills` | `nectar.bills.read`: what became of the bills made from signed offers |
| `read.open_bills` | The same tool with `open: true`: who owes what and whose money is held. It needs `read.bills` as well |

Two existing grants reach further than before. `prepare.bills` also opens the new `nectar.bill.correct`, which prepares another name for an issued bill and changes nothing until a person approves it. `record.payments` lets `nectar.payment.move` put a customer's own held transfer money on that same customer's open bill.

**One yes from the owner for each kind of mail.** Bills are one kind, reminders the other. The first of each waits until the owner has read the exact words and addresses. The owner allows that one mail, or later ones of the kind too, and can take a lasting yes back on **Agents**. **A rule of the company's own agent policy that names customer sends (`external`) is already the yes**, or the no. If you have such a rule, read it before you give an agent these grants. A lasting yes to bills does not cover reminders.

**Requests waiting at the update.** Settle them before the update. One that still waits never reaches the owner's Today in Business: the owner answers it on **Agents** in Nectar, and one that no longer fits has to be asked again.

**Taxed sales.** A bill whose signed GST or VAT does not match the company's tax policy is refused before anyone approves it, and the answer says what differs. `tax_note` prints what the customer signed about tax on the approval page, the bill and its PDF. **This is the first version that takes `tax_note`. For a GST or VAT sale from Platter, update Nectar first.**

**Card money taken outside Nectar.** An agent brings what it was told, with the bill or as a list of up to 40. A person answers each line with yes, no or not now, and **Proposals** shows up to 20 waiting items on one page. A second payment of a paid bill, and money above a bill, become that customer's credit after a yes that shows the amount. Held credit pays another bill only when a person uses it, unless the owner set the credit policy to automatic. Held transfer money can also be put on a bill with `nectar.payment.move`.

**One bank file for billing and books.** Each payment goes to the books under the bank's or Stripe's own reference, so the books find it on the bank line or inside the card payout. Card payouts in a statement are not counted as customer money again.

**Bills and mail say what is true.** Mail for a part-paid bill names what is paid and what is still owed. An agent's reminder also names credit the company holds for the customer. A bill paid by card says paid and asks for nothing. The private link in a bill's mail works while money is owed, also after the customer's name, address, phone or language changed. A corrected billing email closes the links sent to the old one.

**A customer who left the newsletter still gets the bill.** The Business relay stops a company's mail to a person who opted out, except mail about something they bought. Nectar now marks that mail: bills, agents' reminders, receipts, failed payments, refunds, card failed or expiring, renewals and changed terms, and the sign-in link. Win-backs, trial endings, usage alerts and every text the company writes itself carry no mark and do not reach them. That includes reminder schedules and rewritten notices. The yes, Stop, the switch for outside mail and usage limits apply as before. Keep offers out of the memo and payment details on a bill. The [full list](API.md#mail-to-someone-who-opted-out) is in the API guide.

**At the relay's sending limit nothing is lost.** Bills, agents' reminders, receipts, renewals, refunds and changed terms wait and go once when the relay allows it, if they are still true. Failed card, expiring card and sign-in mail holds links that end within minutes, so it is recorded as refused instead. A person who said they did not ask for the mail gets nothing more from Nectar, bills included: the bill stays open and a follow-up task says so.

**Mail to your own team.** Approving later bills now turns on the bill exceptions mail for a person who never saved a mail choice, so they hear when a bill did not go out. A saved "off" stays off, and the page says so. Bills approved before the update are covered too.

**Also changed.** Cancel and Move work on the pages of planned bills. When an agreement changes, the answer and the approval page name the earlier bills that will still go out. `nectar.customer.billing` lists open bills and what is owed. `nectar.setup.status` shows the tax policy and whether bills go out by mail. `nectar.bills.planned` says when a plan waits for a person, and gives the ID that `nectar.invoice.send` takes.

**Known money faults, and what to do about each.**

- A payment recorded with the wrong method or day cannot be edited, and a card payment cannot be moved to another bill. Use **Record return** on the bill, which makes the credit note too, then bring the payment again.
- An amount that is billed under two references goes out twice. Keep one reference for each amount, and look at Planned bills before you bill a customer who has a plan.
- A person can still type a payment, credit note or write-off on a bill while its pay page is taking the money. The card money is recorded once, and what the bill no longer owes stays on the customer, unallocated. Look for a signup in progress at `proposals/ID` first, and afterwards refund the extra in Stripe.
- Confirming an uploaded remittance does not check for the same money typed in or recorded from a statement, and can record it twice. Look at the customer's payments before you confirm.
- A statement recognises a payment somebody typed only within five days of the bank's date. Type the bank's date, or record that money from the statement only.
- Typing a payment that a statement already recorded is refused only when the bank's words, the amount and the day are all the same. Look at the customer's payments before you type one.
- When a bill was already paid by hand or from a statement, a charge of a saved card for more than is still owed is not recorded; it shows as a failed processor event. Check the card company for a second charge and refund it.
- A written-off bill from a signed offer reads back as issued with nothing owed and no payment. Check write-offs in Nectar before you tell a buyer it is paid.
- A credit note issued before 0.1.38 saved no tax, so that month's tax report is too high by that note's tax. Adjust the filing by hand.
- Customers and prices that contract setup made before 0.1.38 are still in US dollars. In a company that bills in another currency, end their plans, void or credit the wrong invoices, and set them up again under a new customer ID.
- The books get a write-off and its recovery with VAT or GST inside the amount. File from Nectar's tax report, or post the relief in your books by hand.
- If the processor fails a refund that is already in the books and you then refund a different amount, the books show both. Reverse the failed one there.
- A usage correction on an unpaid invoice that already has a manual credit note can give credit for money never paid. Collect the invoice, or check the carried credit, before you correct it.
- The paid-without-access check treats any payment as paying all the unused service. Compare the amount with what was paid before you grant goodwill.
- The other faults listed under 0.1.41 and 0.1.40 are still there, except that mail for a part-paid bill now names what is left.

**Other limits.** A signed bill takes one tax rate. A deposit that prepays many months can differ from the monthly sums by a few cents and is then refused. A card payout is recognised by the name of a known card company or by its settlement days; one with neither stays a question for a person. The mail relay and Stripe were stand-ins in our tests, and no real mail was sent.

**Upgrade and undo.** Apply `0194_agent_mail.sql` and `0195_waiting_mail.sql` once, in that order. Follow [the upgrade steps](UPGRADING.md#moving-from-0141-to-0142). To undo, **turn off mail to customers first**: with **Invoice email delivery** on, 0.1.41 mails each bill it issues without a first yes. Then restore the signed 0.1.41 on the same stores and keep both migrations. It was tried there and back once on one store. Bills, payments, tax and balances read the same, and nothing was issued, paid or mailed twice.

- **The owner's lasting yes** stays in the store. 0.1.41 has none of the five new tools and never reads it. After moving forward it works again.
- **A plan half issued** goes on: 0.1.41 issues each bill on its day.
- **A bill with `tax_note`** still prints it. New bills with one are refused there.
- **A customer's credit** reads the same.
- **A list of card payments still waiting** opens an error page there and cannot be approved (`proposal_stale`). Leave it. What was already answered stays recorded, and the rest can be answered after moving forward.
- **A plan still waiting for approval** with a tax note cannot be approved there either. Leave it too.
- **A bill waiting at the sending limit** is closed there as not sent. After moving forward send it again.
- **A link in a mailed bill** stops opening there once the customer's record changed. It opens again after moving forward.

## 0.1.41 — 2026-12-22

From a signed sale an agent can set up the first bill and every later one in one call. A person approves once, and Nectar issues each bill on its day. **Imports of real books stay on hold.**

**Two new agent tools, two new grants.** `nectar.bills.propose` needs `prepare.bills`, and the person behind the agent needs the `records` permission and can read customers and invoices. `nectar.bills.planned` needs `read.planned_bills`, and the person needs to read customers and invoices. **No existing grant gains either.** The owner gives them to the agents that should have them. Lists of tools and several descriptions changed: clients should list the tools again. Over HTTP nothing new is granted, and a `prepare` credential that could propose bills can now give them a later day too.

**One approval covers every bill of a plan.** Send every amount of the sale in one call: the first bill and up to 19 in `later`, or up to 20 `bills` over HTTP. A person sees every day, amount, tax, total and recipient and approves once. Nectar then issues each bill on its day, and emails it if issued-invoice email is on. Nobody is asked again. A bill dated today is issued at once. Approval gives no permission to charge a card. A person can move or cancel what is not issued yet under **Billing tools → Planned bills**. See [plan the later bills of a sale](API.md#plan-the-later-bills-of-a-sale).

**What makes a planned bill wait.** It goes out on its day in the company's calendar, from the hour set for automatic invoices (06:00 unless changed). If the schedule was down, it goes out once at the next run with that day's date. It is held, not dropped, when the company's tax now gives another total, the tax policy waits for the owner's review, a required fact such as a purchase order number is missing, the customer is archived, is now billed with a parent or is billed in another currency, or a person discarded the invoice prepared for it. Planned bills shows the reason and the next step, and Home counts them. Nectar tries again every minute. Only another amount, currency or customer needs a new approval. A planned bill is in no balance, ageing or revenue figure until it is issued.

**How the customer can pay.** The owner saves payment details in Settings under **How customers pay you**. Setup status says when bills would not show them, `nectar.bills.propose` answers with `payment_note`, and the approval page shows the exact text to be printed or says there is none. A planned bill prints the details saved on the day it goes out, so adding, changing or removing them needs no new approval. Adding them while a one-off bill waits no longer makes it stale.

**Ageing with more than one currency.** Ageing and the Receivables page show each currency by itself instead of refusing. When more than one currency is owed, `currency` and `totals` are `null`: read `byCurrency`, and never add them.

**Also changed.** Billing now starts at midnight in the company's timezone, not at midnight UTC. A proposal and its approval page name the currency and say when it is not the company's own. A read with no figure gives its reason and the next step. An owner who is the only approver reviews and confirms the tax policy in one press.

**Known money faults, and what to do about each.**

- A planned amount that is also billed by hand, by another tool or under another reference goes out twice. Keep one reference for each amount, and look at Planned bills before you bill a customer who has a plan. If later amounts are on a follow-up task or a calendar, send them as a plan and delete the task.
- A person can still type a payment, credit note or write-off on a bill while its pay page is taking the money. The card money is recorded once, and what the bill no longer owes stays on the customer, unallocated. Look for a signup in progress at `proposals/ID` first, and afterwards refund the extra in Stripe.
- Confirming an uploaded remittance does not check for the same money typed in or recorded from a statement, and can record it twice. Look at the customer's payments before you confirm.
- A statement recognises a payment somebody typed only within five days of the bank's date. Type the bank's date, or record that money from the statement only.
- Typing a payment that a statement already recorded is refused only when the bank's words, the amount and the day are all the same. Look at the customer's payments before you type one.
- When a bill was already paid by hand or from a statement, a charge of a saved card for more than is still owed is not recorded; it shows as a failed processor event. Check the card company for a second charge and refund it.
- A written-off bill reads back to the offer tool as issued with nothing owed and no payment. Check write-offs in Nectar before you tell a buyer it is paid.
- A credit note issued before 0.1.38 saved no tax, so that month's tax report is too high by that note's tax. Adjust the filing by hand.
- Customers and prices that contract setup made before 0.1.38 are still in US dollars. In a company that bills in another currency, end their plans, void or credit the wrong invoices, and set them up again under a new customer ID.
- The books get a write-off and its recovery with VAT or GST inside the amount. File from Nectar's tax report, or post the relief in your books by hand.
- If the processor fails a refund that is already in the books and you then refund a different amount, the books show both. Reverse the failed one there.
- A usage correction on an unpaid invoice that already has a manual credit note can give credit for money never paid. Collect the invoice, or check the carried credit, before you correct it.
- The paid-without-access check treats any payment as paying all the unused service. Compare the amount with what was paid before you grant goodwill.
- The email for an invoice that held money partly paid names the total, not what is left. The attached PDF shows what is owed.
- The earlier faults listed under 0.1.40, from the 0.1.37 notes, are still there.

**Other limits.** A plan holds up to 20 bills in one currency. Up to ten planned bills go out each minute. The payment details are one text for every currency: if you sell in another currency, check that the account can take it, or say in the text how to pay in each. The pay page still takes US dollars only. Once a bill in a second currency is issued, the AR, recurring, unbilled, credit-balance and revenue reports are refused, as before. A Business Stop with planned bills waiting was not tried, and neither was a full run of ten bills against Cloudflare's database limits.

**Upgrade and undo.** The only new migration is `0193_planned_bills.sql`. Follow [the upgrade steps](UPGRADING.md#moving-from-0140-to-0141). To undo, restore the signed 0.1.40 on the same stores and keep the migration. It was tried there and back once with a plan half issued, a held bill, a cancelled bill, a plan waiting for approval and changed payment details:

- **Planned bills silently stop.** Nothing is issued there, held bills stay held, and no screen, warning or read shows them: `planned-bills` answers not found, and `billed` leaves out approved bills that are not issued yet and cancelled ones.
- Invoices already issued, balances and ageing read the same.
- Proposing a planned or cancelled amount again under its reference answers `approved`, though no invoice exists. It does not bill it.
- **Before you undo, look at Planned bills.** For each amount you must bill while on 0.1.40, cancel it first, then bill it there under a new reference. Leave the others planned, and bill nothing for them there. Settle other waiting agent requests too.
- A plan still waiting for approval reads **Stale** there and could not be approved. Do not approve or reject it; leave it waiting.
- After moving forward again, the held bill went out at the first run because its cause was gone, and each bill whose day had passed went out once, dated that day, with the payment details then saved. The waiting plan could be approved. The cancelled bill stayed cancelled.

## 0.1.40 — 2026-12-22

An agent can check whether a customer's card may be charged before it promises a charge, and an existing customer can pay one bill on a page. **Imports of real books stay on hold.**

**One new agent tool, one new grant.** `nectar.customer.card` asks Stripe now whether the customer's card may be charged and names the step that works. It needs the new `read.customer_card` grant, and the person behind the agent needs to read customers and payments. **No existing grant gains it.** The owner gives it to the agents that should have it. The same read is `GET /api/nectar/customers/{id}/saved-card`. It charges nothing. Lists of tools and several descriptions changed: clients should list the tools again.

**A pay page for one bill.** `proposal.create` with `payload.payment_link: true` and `payload.invoice` prepares a page for an invoice already issued to a customer; the owner approves it with a fresh second factor. **It takes US dollars and one payment only.** **Nectar does not send the address: the agent, or a person, sends it to the customer.** The invoice email does not contain it, and anyone who has the address can pay. The payment goes on that invoice and that customer, with no second customer and no second bill. The page closes when the bill is paid, part paid, credited, voided or otherwise changed. There is no page for a bill that is disputed, part paid, being collected another way, issued by a separate billing entity or paid by a parent account. While the page is taking the money, a bank statement line for that bill is held as a question, a card charge of it is refused with `invoice_payment_in_progress`, and it cannot be voided. A voided or fully credited bill's link reads `terms_changed`, not `paid`. See [take a one-time payment from an existing customer](API.md#take-a-one-time-payment-from-an-existing-customer).

**The open one-time link still makes a new customer.** A one-time payment link that is not for one bill creates a new customer even when the mail address is already known, and the public page does not say so. The agent that prepares one is warned: "This link always creates a new customer. Do not send it to a customer you already bill." Each such signup then names the existing customer at `proposals/ID`. For a customer you already bill, use the bill's pay page, or prepare a one-off invoice and then its page.

**Cards chosen under the older words.** Until this version the box on a payment link signup said that making the card the default "does not authorize a debit", and the saved-method pages said it "does not authorize a charge". A charge that a person confirmed still went through, and it still does: this version does not block it. The boxes now say that the business may charge the card for later invoices and that a person confirms each charge. For a card last chosen through Nectar under the older words, `nectar.customer.card` answers `chosen_older_words` and quotes them. **Owner: decide whether that older choice covers a later charge.** Until you decide, ask for no charge of those cards and send a pay page instead. Before you charge one, we suggest the customer's written agreement to the new words, kept with the account; Nectar has no page that records it for a live customer, so the tool keeps answering `chosen_older_words`. The charge approval page does not show this and there is no list of the customers concerned, so read the card of each customer before you confirm a charge. A default set in Stripe itself has no words here and reads `chosen`.

**Known money faults, and what to do about each.**

- A person can still type a payment, credit note or write-off on a bill while its pay page is taking the money. The card money is recorded once, and what the bill no longer owes stays on the customer, unallocated. Look for a signup in progress at `proposals/ID` first, and afterwards refund the extra in Stripe.
- Confirming an uploaded remittance does not check for the same money typed in or recorded from a statement, and can record it twice. Look at the customer's payments before you confirm.
- A statement recognises a payment somebody typed only within five days of the bank's date. Type the bank's date, or record that money from the statement only.
- Typing a payment that a statement already recorded is refused only when the bank's words, the amount and the day are all the same. Look at the customer's payments before you type one.
- When a bill was already paid by hand or from a statement, a charge of a saved card for more than is still owed is not recorded; it shows as a failed processor event. Check the card company for a second charge and refund it.
- A written-off bill reads back to the offer tool as issued with nothing owed and no payment. Check write-offs in Nectar before you tell a buyer it is paid.
- A credit note issued before 0.1.38 saved no tax, so that month's tax report is too high by that note's tax. Adjust the filing by hand.
- Customers and prices that contract setup made before 0.1.38 are still in US dollars. In a company that bills in another currency, end their plans, void or credit the wrong invoices, and set them up again under a new customer ID.
- The books get a write-off and its recovery with VAT or GST inside the amount. File from Nectar's tax report, or post the relief in your books by hand.
- If the processor fails a refund that is already in the books and you then refund a different amount, the books show both. Reverse the failed one there.
- A usage correction on an unpaid invoice that already has a manual credit note can give credit for money never paid. Collect the invoice, or check the carried credit, before you correct it.
- The paid-without-access check treats any payment as paying all the unused service. Compare the amount with what was paid before you grant goodwill.
- The email for an invoice that held money partly paid names the total, not what is left. The attached PDF shows what is owed.

**Other limits.** The pay page was tested against a simulated Stripe only. A live customer has no page for choosing a card that is already saved. A customer with cards in more than one Stripe account reads `unknown`. A division's card read answers for the parent's card, which is the one that pays. One statement is read against one currency's bills. A signed bill takes one tax rate. A bill you reject in Nectar still stops Platter from making its own QuickBooks invoice for it. Erasing any customer deletes every saved call, approval and review of the three statement tools.

**Upgrade and undo.** There is no new migration. Follow [the upgrade steps](UPGRADING.md#moving-from-0139-to-0140). To undo, first open `/app/payment-links` and **deactivate every link that reads "One payment of invoice …", paid ones too**. Deactivating first takes any card already given. Then restore the signed 0.1.39 on the same stores. It was tried there and back once with open pages, a paid page and a chosen card:

- Deactivated pages answer not found there and add or change nothing; balances and payments read the same. A confirmed charge takes the chosen card as before. `nectar.customer.card` and the saved-card read do not exist.
- **A pay page left active takes money again there, even for a paid bill.** The older version reads it as an ordinary one-time link: it asks for a name and creates a new customer and a new bill. A card given there but not yet taken is taken and left unallocated on a new customer with no email, the old bill stays owed, and moving forward again does not repair it. Refund it in Stripe.
- A waiting pay page proposal cannot be approved there (`proposal_stale`). Leave it or reject it.
- After moving forward again the data was intact. Deactivated pages stay off.

**Also to know before you update**

- **Waiting requests.** A request waits 30 days, or as long as the company's own policy says. Requests already waiting at the update keep their short deadline (this is the move from 0.1.36 or earlier): answered in time they run, and an expired one stays expired, so the agent asks again. A policy that was saved with a shorter wait keeps it until the owner changes it. To get 30 days, set the wait to `P30D` where the policy is managed and save it.
- **After an undo, owners must not answer old requests.** On v0.1.39, do not answer requests an agent made on 0.1.40; have the agent ask again. A waiting pay page proposal is covered above: it cannot be approved there.
- **Imports of real books stay paused, and the finance hold stays.**

**Earlier known money faults, listed in the 0.1.37 notes, that this release does not fix:**

- Payment links treat another email address as another buyer, and refuse a second subscription signup only after the buyer saved a card.
- Live payment links have been proven only against a simulated Stripe. No real card has been charged.
- Nectar sees a refund or dispute made in Stripe only when Stripe reports it, so add the live-mode webhook. A refund credit already issued stays if Stripe later fails the refund.
- A page opened by 0.1.35 or earlier still charges at once until it expires, within 24 hours.
- Revenue figures can be wrong for months closed on 0.1.30 or earlier, and changes to invoices or credits issued after the latest close are not detected. Keep imports paused and keep the finance hold.

## 0.1.39 — 2026-12-22

An agent can read a bank statement and mark the right bills paid, move a payment off the wrong one, turn signed offers into bills and read back what became of them. Seat changes can start on the renewal day. **Imports of real books stay on hold.**

**Three new agent tools, two new grants.** `nectar.statement.match` needs `read.bank_matches`. `nectar.statement.record` and `nectar.payment.move` need `record.payments`, and the person behind the agent needs `receivables`. **No existing grant gains either.** The owner gives them to the agents that should have them. The bank's CSV or OFX export goes in as it is, at most 60 lines are recorded in one call, and each line is recorded once however often it is sent. A bank often repeats a reference every month, so a recorded payment's reference is the bank's words followed by a short line code. Lists of tools and several descriptions changed: clients should list the tools again.

**Which lines always go to a person.** A line where only the amount matches. Words that fit more than one customer or bill. Several named bills that the amount falls short of. A line that names only bills already paid in full. A named bill with a partial or scheduled online payment under way. Money that may already be in: the same amount from the same customer entered against another bill, moved since, or recorded from an export that worded the line differently and dated it within three days. A part payment or overpayment of a named bill is recorded without asking, and so is a part payment from a customer with one open bill. Money paid out is never recorded; a person records a return. A file that states another currency than the one asked for is refused, so it never pays a dollar bill. A file that states none is read in the currency you give, or the company's, so name it for a foreign account.

**Which payments cannot be moved.** A card payment. A payment recorded by a processor, a payment link or a remittance file. One that was partly returned or applied from the customer's credit balance. One that recovered a write-off. One already sent to the company's books, or that may have been. A move to a customer who already has a payment with the same reference. **If you sent to the books with 0.1.38, no payment recorded before your last send can be moved.** Correct wrong bills before you send to the books.

**Bills for what a buyer signed elsewhere.** `bills.propose`, with a `prepare` credential, takes 1 to 20 bills from a tool that holds signed offers. Each is billed once under its reference, has its own approval, and keeps the signed total and currency: if Nectar's own tax gives another total, no bill is made. The one exception is an offer that states no tax and is sent with `tax_on_top`: the approver is told the buyer is asked for more than the signed figure. `GET /api/nectar/billed` gives back what was issued, paid, credited and refunded, with what is still owed; after a move the payment shows on the right bill and the other is owed again. See [bill what was signed](API.md#bill-what-was-signed-in-another-tool).

**Seats from the renewal day.** A subscription that renews by itself takes a plan or seat change, or signed terms, dated on its renewal day or later, and the figures for approval include the renewal's uplift. **A seat or plan change dated after a renewal day (not on it) starts from the catalogue price and loses an earlier uplift.** The preview shows the true amount, so read it before you approve. A proposal that was waiting in the last month before a renewal may show as stale once: prepare it again.

**Desk card refunds in every currency.** `payment.return` records money already sent back for a card payment a person recorded on an ordinary bill, once it is refunded at the card company, and counts it once if the card company reports it too.

**Invoice prefixes.** `LL-` and `LL` now give the same single dash. A company already numbering with a doubled dash keeps it.

**Known money faults, and what to do about each.**

- Confirming an uploaded remittance does not check for the same money typed in or recorded from a statement, and can record it twice. Look at the customer's payments before you confirm.
- A statement recognises a payment somebody typed only within five days of the bank's date. Type the bank's date, or record that money from the statement only.
- Typing a payment that a statement already recorded is refused only when the bank's words, the amount and the day are all the same. Look at the customer's payments before you type one.
- When a bill was already paid by hand or from a statement, a card company's charge for more than is still owed is not recorded; it shows as a failed processor event. Check the card company for a second charge and refund it.
- A credit note issued before 0.1.38 saved no tax, so that month's tax report is too high by that note's tax. Adjust the filing by hand.
- A written-off bill reads back to the offer tool as issued with nothing owed and no payment. Check write-offs in Nectar before you tell a buyer it is paid.
- Customers and prices that contract setup made before 0.1.38 are still in US dollars. In a company that bills in another currency, end their plans, void or credit the wrong invoices, and set them up again under a new customer ID.
- The books get a write-off and its recovery with VAT or GST inside the amount. File from Nectar's tax report, or post the relief in your books by hand.
- If the processor fails a refund that is already in the books and you then refund a different amount, the books show both. Reverse the failed one there.
- A usage correction on an unpaid invoice that already has a manual credit note can give credit for money never paid. Collect the invoice, or check the carried credit, before you correct it.
- The paid-without-access check treats any payment as paying all the unused service. Compare the amount with what was paid before you grant goodwill.
- The email for an invoice that held money partly paid names the total, not what is left. The attached PDF shows what is owed.

**Other limits.** One statement is read against one currency's bills. A signed bill takes one tax rate. A bill you reject in Nectar still stops Platter from making its own QuickBooks invoice for it. Erasing any customer deletes every saved call, approval and review of the three statement tools.

**Upgrade and undo.** The only new migration is `0192_payment_moves.sql`. Follow [the upgrade steps](UPGRADING.md#moving-from-0138-to-0139). To undo, restore the signed 0.1.38 on the same stores and keep the migration. It was tried there and back once with a moved payment, a recorded statement and bills from an offer:

- Balances and payments read the same there. The move history is hidden, and `payment.move`, the statement tools, `bills.propose` and `billed` do not exist.
- **Do not type a bank transfer there that a statement already recorded.** It is accepted, and a send then puts that money in the books a second time.
- An approved bill from an offer can be paid and sent to the books. **A waiting one cannot be approved there** (`proposal_stale`). Leave it waiting; do not reject it.
- After moving forward again the data was intact and the same statement recorded nothing new.

## 0.1.38 — 2026-12-22

A company keeps its books in Pantry with one send and one check, handles write-offs, balances and plan changes in its own currency, and can send a paid customer a copy of their invoice. It can move in from Stripe Billing in its own currency. **Imports of real books stay on hold.**

**Keeping the books.** `nectar.books.send`, or **Send what is new** at `/app/pantry`, records every bill, credit note, payment, refund, write-off and recovery that Pantry does not hold yet, once, in the currency of the books, with its own date, tax and customer. `nectar.books.check` compares a period and names every difference. `nectar.books.entries` lists the same records for any other books. This needs a Pantry with the sales ledger. An older one is refused and nothing is recorded. After the first send, `pantry.sync` is refused with `pantry_use_send`. Payments the older link already posted are recognised.

**Listed but never sent.** A send names these under `other`, with the reason: goodwill credit; a prepaid purchase; invoices, payments and refunds of a separate billing entity; an invoice below zero, or whose tax cannot be stated as sales lines; credit notes, write-offs and recoveries on those invoices; a refund with no credit note by the end of the period, or a credit for money that had not gone back; a refund the processor later failed; and a record of a customer erased before it was sent. An entry in another currency than the books is named under `attention`. Enter them by hand where your books need them. A payment on an invoice from before the books started needs that invoice in Pantry's opening balances.

**Write-offs, balances, plan changes and corrections in the customer's currency.** A company that bills in GBP, EUR, CAD, AUD or NZD can write off and recover an invoice, return an overpayment, grant goodwill, change a plan mid-period, correct past usage, void an invoice, credit a refund and bill a parent account. A write-off of an invoice with VAT or GST lowers that month's tax report, and a recovery raises it in its own month. US sales tax is unchanged. A parent and a division in different currencies are refused. Prepare again any write-off that was waiting for approval: one on an invoice with VAT or GST is refused as stale.

**A copy of a paid invoice.** An agent can propose it and one person approves it. It says the invoice is paid, asks for no money and carries no way to pay. **It cannot be recalled.** Void, written-off, disputed, fully credited and zero invoices are never sent. The customer portal also says a paid invoice is paid, without bank details.

**Ending a plan after a full refund.** It can now be ended the same day with no further refund or credit, so the next period is not billed. A plan cannot be ended on the day it starts. Reactivating it later bills the refunded service again from the restart.

**A payment reference used before.** Nectar still keeps one payment for each customer and reference. The refusal now names the earlier payment and says whether the amount, currency and day match. Record different money with the date added to the reference.

**Money faults fixed.** Ending a plan, moving to a cheaper one or correcting usage on a written-off invoice gave the customer credit they could spend for money they never paid. It is now refused; end the plan or change it at the end of the term. A write-off is also refused while a correction credit carried from that invoice is unused; the refusal says how to use it up first. A returned transfer could be recorded twice under one reference and is now refused with `return_reference_exists`. A refund the processor failed is no longer sent to the books as money paid out. A difference in the books check is shown in its own currency. Pages, notices and the retention read that showed other money with a dollar sign now name it. A ledger journal in a second currency is held for you to enter by hand instead of being posted as a bare number. A price change that creates a price for a customer billed in another currency than US dollars can now be approved. Contract setup made a new customer and new prices in US dollars whatever the company billed in, so a GBP 100 contract billed USD 100; it now uses the customer's currency and refuses a price in another.

**Waiting requests.** A request an agent holds for a person still waits 30 days, or as long as the company's policy says, as in 0.1.37. A held `nectar.books.send` names the dates and a reference for the exact entries, and is refused if a different set of entries is due when the yes comes. A monthly retention or trial outcome report no longer ends only because the company adopted a newer policy: the policy in force at the yes decides. A staff-sponsored trial report still does. One of these reports already waiting at the update is refused once with `approval_evidence_changed`; ask again.

**Moving in from Stripe Billing.** Daily, weekly, monthly and yearly prices keep their interval, renewal date, trial, coupon and quantity. `shadow/check` compares the last bill Stripe sent for each subscription with what Nectar would bill, and says what is ready, what is held and why, and what ends in Stripe. The owner starts everything that is ready with one decision. `shadow.handover` then names every subscription that both sides would bill, or neither. The move is in the currency the company is set up with. Records in another currency stay in Stripe, and nothing is converted.

**The hold on real books.** The move was tested with invented Stripe companies, not with a real account. The hold can be lifted when all five of these are true:

1. The revenue-history limits in the 0.1.31 notes are closed, or Finance has reconciled the full history independently.
2. A capture from a real Stripe test account has gone through preview, apply, check, undo and apply again.
3. One full month there equals Stripe's own upcoming invoices, customer by customer, with tax.
4. The largest book you expect fits the limits of your Cloudflare plan.
5. The owner has decided how each customer pays the first invoice here.

**What stays in Stripe.** Cards stay in Stripe. So do paused, scheduled, tiered and one-time records, and prices or past invoices that already include tax. Nectar has one tax rate, so customers taxed at a second rate are held, and a trial that Stripe will tax at another rate stays there. A subscription with a fixed-amount coupon on a daily or weekly price stays too, unless the coupon applies once. A subscription cancelled on the day it started is not imported. One that renews on the day of the check is held, because Stripe may already have billed it. Purchase order numbers, requests not to be mailed and customer balances are listed, not carried.

**Books imported before this version.** Undo that import, then import again before you start anything in it. Earlier versions billed its fixed prices after the period instead of before it.

**Credits, refunds and returns in every currency.** A credit note saves the tax it gives back, and the tax report of its month falls by that amount. This now covers returned payments and refunds made in Stripe, in any currency. Credits issued earlier keep their unknown tax and lower no tax figure. The owner's limit for a second approver is a US dollar amount and is never compared with other money. While it is set, a second person decides every credit, refund and return in another currency. Version 0.1.36 refused them.

**Reports and reminders in the company's own currency.** A company that bills in one currency reads its reports, revenue, tax and overdue invoices in it. With several currencies a report converts at the daily rates you recorded, or refuses and says why. It never adds two currencies.

**What a customer reads when you correct a bill.** The mail for a credit note, a contract amendment or a usage correction now holds only what concerns the customer, in the invoice's currency. A credit note mail names the invoice, the amount, the tax given back, the reason and what is still owed. Earlier versions named US dollars for every customer and added the revenue schedule, the recurring revenue effect and internal references. That text and its sources stay on the approval page and in the record. Corrections already waiting from 0.1.36 can still be decided, and send the new text. Read the page again before you approve one: the customer now reads the reason the preparer wrote, and the credit gives back its tax. Mail approved before the update keeps its old text.

**Still US dollars only.** Prepaid credit and top-ups. A card saved during a trial and its first automatic charge. Automatic collection, partial and scheduled payments, payment links, bank transfer instructions and ACH, and test-mode billing. Remittance file upload and matching, applying bank-transfer cash from the processor, and a customer's repeat confirmation of a card payment. Collecting an imported open invoice and Chargebee history captures. The older one-invoice Pantry link, credits by the Support role and tax nexus thresholds. A currency conversion report converts to US dollars only. The owner's credit limit is written in US dollars, so a second person decides every amount in another currency while it is set. Australian and New Zealand dollars have no card collection. Nectar sends a card refund only for an invoice without tax.

**Known money faults, and what to do about each.**

- Customers and prices that contract setup made before this version are still in US dollars. In a company that bills in another currency, look for them now, end their plans, void or credit the wrong invoices, and set them up again under a new customer ID.
- The books get a write-off and its recovery with VAT or GST inside the amount, so their tax on sales leaves out the relief. File from Nectar's tax report, or post the relief in your books by hand.
- If the processor fails a refund that is already in the books and you then refund a different amount, the books show both. Reverse the failed one there.
- A usage correction on an unpaid invoice that already has a manual credit note can give credit for money never paid. Collect the invoice, or check the carried credit, before you correct it.
- The paid-without-access check treats any payment as paying all the unused service, so it can suggest too much goodwill. Compare the amount with what was paid before you grant it.
- The email for an invoice that held money partly paid names the total, not what is left. The attached PDF shows what is owed. Say so if the customer asks.

**A card saved with the default box left empty.** Nectar still does not charge it, because the signup page tells the buyer that saving a card authorizes no charge. The refusal is now `stripe_saved_card_required` and gives the next step. It was `invalid_processor_reference`.

**Agents.** A held call drops its arguments and personal summary fields once it can no longer run, and a scheduled job clears them on a quiet installation. An import file that is too large is refused with its name, its size and the limit. New tools send, check and list the books. Clients should list the tools again, because several descriptions changed.

Keep rer 0.2.262 and frozen dependencies. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy. On signed v0.1.36 or v0.1.37 with migrations through 0183, apply 0188_imported_price_intervals.sql and 0191_own_currency.sql once, in that order, then switch the whole Worker. They are the only migrations; the other numbers between 0183 and 0191 are not used. From v0.1.36, also follow the 0.1.37 notes: check the wait in the company's policy, and if you delete old `agent_door_events` rows keep the first `policy.adopted` event of the current sequence. 0188 replaces one trigger, so that undoing an import can remove the interval of an imported price. 0191 adds empty columns and replaces six insert rules. Neither changes a record. List the tools again after the switch. Give an agent the `books:send`, `books:check` or `books:entries` grant only if it should use that tool. If an import from an earlier version is waiting, undo it and import again before anything in it starts. Prepare waiting write-offs again, and reject and prepare again any contract setup, price simulation or notice in another currency than US dollars. Do not import real books, start subscriptions, change the credit limit or ask for the Stripe key yourself.

Before an undo, settle every open refund, return, credit request and proposed correction, write-off, plan change and held books send, reject every proposed paid copy, and undo any import that has not started. Then restore only signed v0.1.37 with its original bindings on the same stores, and keep migrations 0188 and 0191. The older version keeps the records: a written-off invoice keeps its balance and an ended plan stays ended. It was rehearsed once, there and back on signed v0.1.37 and the same store, with a pound write-off and recovery, a month sent to the books and an ended plan. There, `nectar.books.send` and `nectar.books.check` do not exist, and a held books send that is answered there closes as `sponsor_unavailable`: nothing is sent, and the agent must ask again. A retention or trial report left waiting across the change of version is refused as `approval_evidence_changed`. **Do not press Sync invoice and payments or call `pantry.sync` for a company that has sent to the books.** It shows sent invoices as waiting and can post a US dollar invoice and payment a second time; reverse such an entry in Pantry. It refuses a new write-off, goodwill credit, recovery or plan change in another currency than US dollars. Its pages show pound write-offs, recoveries and ended plan prices with a dollar sign. For a company with VAT or GST its tax reports are refused or miss the write-off relief and the recovery, so do not file from it. A credit issued there on a bill with VAT saves no tax and lowers no later tax report, so do not issue one. Its proposal page for a paid copy fails; reject the proposal before the undo. After the next upgrade the books and reports are right again, apart from anything posted or credited by the older version. Never rewind, backfill, reissue, replay or rewrite a packet.

## 0.1.37 — 2026-12-22

When an agent asks a person for a yes, the person now has 30 days to answer, or as long as the company's own policy says. Before this release the request ended with the agent's key, after about five minutes.

**What changes for the owner.**

- A request waits for the time the signed policy sets. Nectar's starting policy and policy editor use 30 days. A shorter wait that the company chose still wins.
- A policy saved before this release keeps the wait written in it, and Nectar's policy form wrote one day. To get 30 days, set the wait to `P30D` where the company's policy is managed, in Business or in Nectar, and save it.
- The policy in force when the person answers decides. If it now blocks the request, the yes is refused.
- Rejecting a request, pausing or stopping agents, ending a person's billing link, revoking a key, an agent or its consent, and unpairing still end it at once, also after the key that asked has expired. A key can now be revoked for 31 days after it expired.
- After the yes the agent collects the result with a newer key for the same person, agent and client that has the same permissions.
- Nectar now accepts a Business key that lasts up to 24 hours and says so in its sign-in details. A key that lasts longer than 15 minutes ends when the company adopts a newer policy.

Requests an agent makes through Nectar's MCP door are reads, and those are what wait for this time. Proposals that move money or send mail already waited for a person and are unchanged.

**Requests already waiting at the update** keep their short deadline. Answered in time, they run. One that has expired stays expired: the agent asks again and then has the full wait.

**What still ends early.** A read whose records changed after the request answers `approval_evidence_changed`, so answer soon when the result matters. A staff-sponsored trial report still ends when the company adopts a newer policy. While a page after the first of an overdue-invoice list waits, a check with a newer key can answer `cursor_stale`; the request stays and can be collected after the yes.

**After an undo, do not answer old requests.** Version 0.1.36 lists requests made on this version, but a yes given after the asking key ended closes the request as `approval_authority_lost`. Nothing runs, and it stays closed after the next upgrade, so the agent must ask again. Requests nobody answered during the undo can be answered again after the upgrade.

**Known money faults, unchanged by this release.**

- Payment links treat another email address as another buyer, and refuse a second subscription signup only after the buyer saved a card.
- Live payment links have been proven only against a simulated Stripe. No real card has been charged.
- Nectar sees a refund or dispute made in Stripe only when Stripe reports it, so add the live-mode webhook. A refund credit already issued stays if Stripe later fails the refund.
- A page opened by 0.1.35 or earlier still charges at once until it expires, within 24 hours.
- Revenue figures can be wrong for months closed on 0.1.30 or earlier, and changes to invoices or credits issued after the latest close are not detected. Keep imports paused and keep the Finance hold.

The limits in the 0.1.36, 0.1.35 and 0.1.31 notes stand.

Keep rer 0.2.262, frozen dependencies and migrations through 0183. This update needs no migration, setting, binding or new permission. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy. If you delete old `agent_door_events` rows, keep the first `policy.adopted` event of the current sequence. The paired Business reads the sign-in details again to issue longer keys.

For an undo, restore only signed v0.1.36 with its original bindings on the same stores, and keep migration 0183. There is nothing to undo in the database. Version 0.1.36 accepts keys of at most 15 minutes, so the Business must issue short ones again. It collects an approved read only with the consent that asked. Never rewind, backfill, reissue, replay or rewrite a packet.

## 0.1.36 — 2026-12-22

A payment link now takes a buyer's money once, whatever is retried, closed or late. Money sent back by hand can be recorded in any currency.

**One payment for each purchase.** Stripe's page now places a hold on the buyer's card. Nectar takes the money once, when the buyer returns, when Stripe reports it or within a minute. It releases the hold when the same email address already paid for that link within a day, or when the link or the live switch was off at the time of payment. The buyer's page then says the card was not charged, and an agent reads the reason as `notCharged`. A buyer who wants a second one ticks a box on the page or sends `repeat`.

**Refunds count what Stripe already sent back.** `invoice.refund.preview` reads the charge at Stripe, and shows refunds made there that no webhook reported. Before this release, a credit to the customer balance could be recorded for money that Stripe had already refunded. That is now refused as `exceeds_refundable_amount`.

**Returned money in any currency.** `payment.return` now covers every currency Nectar bills in, and card payments taken on a desk terminal in AUD or NZD. Nectar records the return and its credit. It never sends the money. The refunds report is in US dollars at the rate recorded for that day. The owner's limit for a second approver is a US dollar amount, so while it is set, a return in any other currency is refused as `currency_credit_policy_not_supported`.

**Four limits of 0.1.34.** The notes for 0.1.34 left these out, and 0.1.35 still has them. All four are fixed here:

- Double charge within a minute: two pages open for one buyer could both be charged. Now one is charged and the other hold is released.
- The open page of a deactivated link could still charge a card. Now the page closes at once, and a later payment is released.
- For 24 hours after a key change, a page left open could still charge a card, and Nectar did not record it. Now the page only holds the amount. Nectar takes nothing without the old key, and the hold lapses after about seven days.
- An event for a Stripe customer Nectar does not know was answered with 409. It now gets 200, is not recorded and raises no alert.

**What still stands.** Another email address counts as another buyer. A second subscription signup is refused only after the buyer saved a card. A page opened by 0.1.35 or earlier still charges at once until it expires, within 24 hours. `nectar.refund.status` covers US dollar invoices only, so read the invoice to see a return in another currency. The limits on invoice email and refund credits in the 0.1.35 notes and the finance limits in the 0.1.31 notes stand, unchanged. Keep imports paused and keep the Finance hold.

**Live links have been proven only against a simulated Stripe. No real card has been charged.** First buy once through a test link on real Stripe with a test-mode key. Then the owner makes one small live purchase and checks that Stripe authorized and captured it once for the exact amount, that Nectar shows one paid invoice with mode `live`, that a second purchase with the same email address is released, and that a refund appears once in both. Add a live-mode Stripe webhook first.

Keep rer 0.2.262, frozen dependencies and migrations through 0183. This update needs no migration and no new permission. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy. If live payment links are on, a page already open at Stripe still charges at once until it expires. To avoid that, the owner turns live links off and waits until `unfinishedCheckouts` is 0 before the switch, then turns them on and activates each link again. List the tools again after the switch. Do not turn on live payment links, change the credit limit or ask for the Stripe key yourself.

Before an undo, turn live payment links off while their key is saved, and wait until `unfinishedCheckouts` is 0. Settle every open refund and return. Then restore only signed v0.1.35 with its original bindings on the same stores, and keep migration 0183. Version 0.1.35 cannot take or release a hold: the buyer sees the payment as pending, nothing is charged, and the hold lapses after about seven days. Finished link purchases stay paid and recorded once. A return in another currency stays on its invoice with its credit, but the 0.1.35 refunds report shows it as the same number of US dollars, so do not use that total. Version 0.1.35 also refuses new returns in other currencies and has the four limits above again. After the next upgrade Nectar takes or releases the holds that remain, once each, and the report is right again. Never rewind, backfill, reissue, replay or rewrite a packet.

## 0.1.35 — 2026-12-22

A refund made in Stripe can now be credited once in Nectar, an invoice can be emailed by private link through the Business relay, and an agent can see what happened to that email.

**Refunds made in Stripe.** Nectar shows the money leaving as soon as Stripe reports it. The refund stays marked as not credited until a person issues its credit, and until then the revenue for that month says it is not final. `revenue-journal` and `revenue` give the exact request to send. Only whole US dollar refunds of one invoice can be credited this way. The credit takes its share of the tax, is made once, never exceeds what the invoice charged and sends no money. While such a refund waits, Nectar refuses to send another refund on that invoice as `processor_refund_not_credited`.

**Invoices sent by link.** The Business relay takes no attachments, so each recipient gets a private link to the invoice and its PDF for 30 days. The relay sends nothing to customers until the owner turns that on; those invoices stay not sent, and finance can send them afterwards. Finance can also send to a corrected address. A person who said stop, or did not ask for the mail, is never sent another invoice and gets no resend. Sent means the mail service accepted the message. It does not mean the customer received it. If the service's answer is lost, the result stays unknown and Nectar never sends to that address again.

**What an agent can check.** `nectar.invoice.delivery` says whether an invoice email was accepted, refused, waiting or unknown, with the reason and next step. It names roles, never addresses, and cannot send. An agent limited to named reads needs the new `read.invoice_delivery` permission. Refused requests now name the wrong argument, and a read says which arguments it did not use. Clients should list the tools again.

**Stop.** The signed policy must match the paired Business settings. If they name different installations, Nectar counts as stopped until they are reconciled. Stop and a mismatch both hold invoice mail through the relay.

**What was not proven.** The relay was tested only as a fake, and no real mail, card or Stripe refund was used. A refund that covers several invoices, or that belongs to an imported, prepaid, usage-correction or plan-change invoice, cannot be credited this way. A credit already issued stays if Stripe later fails the refund. Nectar cannot see a refund until Stripe reports it, so add the live-mode Stripe webhook.

The live payment limits in the 0.1.34 notes and the finance limits in the 0.1.31 notes still stand, unchanged. Keep imports paused and keep the Finance hold.

Keep rer 0.2.262, frozen dependencies and migrations through 0183. This update needs no migration. Before replacing the Worker, confirm Stop is adopted, check that the signed policy and the paired Business settings name the same installation, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy. List the tools again after the switch. Ask the person who grants access to add `read.invoice_delivery` for agents limited to named reads; do not add it yourself. Invoices issued while invoice email was off are not sent later.

Before an undo, issue every prepared credit for a Stripe refund, let queued invoices send, turn invoice email off, and remove `read.invoice_delivery` from grants. Then restore only signed v0.1.34 with its original bindings on the same stores, and keep migration 0183. A credit already issued stays, once, with its refund completed and sent. An invoice already mailed keeps its record and its link still opens. Version 0.1.34 has no `nectar.invoice.delivery` and does not mark uncredited refunds, so its revenue looks final when it is not. It shows a prepared credit for a Stripe refund as `not_sent` although the money went back, cannot approve it, and does not stop a second refund of that money: send no refund there on an invoice already refunded in Stripe. It cannot send invoice mail through the relay and marks a queued invoice blocked. After the next upgrade the unfinished credits can be issued, and a blocked invoice needs a person to review a resend. Never rewind, backfill, reissue, replay or rewrite a packet.

## 0.1.34 — 2026-12-22

An agent can now bill something sold once, see what changed and match a payment to its invoices. The owner can also let payment links take real cards.

**One-off invoices.** An agent with a `prepare` credential can propose an invoice for a new or existing customer. One approval adds the customer, issues the numbered invoice and sends it. Every request carries a lasting `reference`, such as a deal ID, so a repeat makes no second invoice.

**What changed.** `changes` returns new subscriptions, plan and seat changes, cancellations, failed payments and recovered payments in one read, and says where to continue. `subscriptions` lists every subscription. `payments` and `nectar.customer.billing` show which invoices a wire, check or card payment paid, with its amount before tax and its tax. These reads and refund requests show `mode`: `live`, `test`, or null where Nectar verified no card.

**Returned wires and checks.** A person can record money already sent back with `payment.return`. Nectar sends nothing. The invoice stays settled, so if the customer still owes, bill again under a new reference.

**Live payment links are off until the owner turns them on.** The owner saves the live Stripe key, confirms a second factor and opens **Payment links**, **Live payments**. That page names the Stripe account that receives the money. No agent, credential or finance member can turn them on. A test link never becomes live.

**This has been proven only against a simulated Stripe. No real card has been charged.** Before sharing a live link, the owner should buy one small item through one, check it in Stripe and in Nectar, and refund it.

**Before you change the key or undo.** Turn live links off first. That refuses new payments at once and closes the Stripe pages still open. With the old key gone, Nectar cannot close them, and a buyer can still pay on one. A database rewind can bring the switch back, so remove `STRIPE_BILLING_SECRET` before a rewind.

**Add a live-mode Stripe webhook.** Without it, Nectar does not see disputes or refunds made in Stripe.

**What stays in test mode.** Automatic collection, card changes by customers, part payments and bank transfers. The switch covers payment links only. A live subscription link saves a real card. If someone then separately confirms a collection, trial charge or prepaid top-up on that card, it takes real money, even with live links off. Refunds cover only untaxed US dollar invoices paid in full by one verified card payment.

The limits on revenue reads and closed books in the 0.1.31 notes still stand, unchanged. Keep imports paused and keep the Finance hold.

Keep rer 0.2.262 and frozen dependencies. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy. On signed v0.1.33 with migrations through 0182, apply 0183_live_payment_links.sql once, then switch the whole Worker. The migration adds one empty table and changes no existing record. No new permission is needed. Do not turn on live payment links for the owner or ask for the Stripe key.

Before an undo, turn live payment links off while their key is still saved, and wait until `unfinishedCheckouts` is 0. Decide every open one-off invoice proposal, and settle every open refund and pending payment return. Then restore only signed v0.1.33 with its original bindings on the same stores, and keep migration 0183. Version 0.1.33 refuses live links, does not record a live payment made on a page left open, and ignores the switch, so a switch left on is on again after the next upgrade. It can reject one-off invoice proposals through the API but cannot approve them or open their pages, even decided ones. Invoices, payment returns and payments already recorded stay as ordinary records, and money already taken or sent stays so. Never rewind, backfill, reissue, replay or rewrite a packet.

## 0.1.33 — 2026-12-22

An agent can now get a refund, a plan or seat change and a cancellation decided with one approval each, and can report what happened to the money.

**Subscription changes.** An agent with a `prepare` credential can propose a plan change, a seat change or a cancellation. Nectar works out the effect. Nothing changes until an owner or finance member approves, and that approval applies exactly what was shown, once.

**Refunds.** Up to the owner's second-approver limit, one approval now sends a proposed refund. Above the limit one person still prepares it and a different person approves. An identical request returns the proposal that is already waiting. Refund reads add `delivery`: `not_sent`, `unconfirmed`, `sent`, `credited` or `failed`. When the processor's answer is lost, **Check existing refund** on the proposal page reads the refund and never sends another.

**Clearer requests.** Pending proposals name their invoice, and `invoices?search=` finds an invoice by its number. Each proposal asks for one thing. A request flag that is not exactly `true`, or two flags together, is refused. Refusals say which proposal to send instead.

**What still needs a person.** Every approval. A failed refund: someone must arrange another way to pay the customer, and the credit note and cash record stay as first recorded. A cancellation that would credit service already invoiced: a member starts it from the subscription.

**What is still refused.** Payment links refuse a live Stripe key. Refunds cover only untaxed US dollar invoices paid in full by one test-mode card payment.

The limits on revenue reads and closed books in the 0.1.31 notes still stand, unchanged. Keep imports paused and keep the Finance hold.

Keep rer 0.2.262, frozen dependencies and migrations through 0182. This update needs no migration or new permission. Integrations that send a request flag such as `invoice_refund` with a value other than `true` or `false` are now refused. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy.

Before an undo, decide every open plan, seat and cancellation proposal and settle every open refund. Then restore only signed v0.1.32 with its original bindings on the same stores. Version 0.1.32 can reject these subscription proposals through the API but cannot approve them, and it cannot open their pages, even decided ones. It asks a person to prepare every proposed refund, whatever the amount, and has no page button to check an unconfirmed one; use `invoice.refund.reconcile`. Changes, cancellations and refunds already approved stay as ordinary records, and money already sent stays sent. Never rewind, backfill, reissue, replay or rewrite a packet.

## 0.1.32 — 2026-12-22

An agent can now take a new installation to its first paid invoice in Stripe test mode, and can see what each ad or other source has earned.

**First customer.** `nectar.setup.status` lists the remaining steps in order, who takes each one and where. An agent with a `prepare` credential can propose a new product with its first monthly price, existing prices or a one-time amount, together with the payment link a buyer opens. Nothing is created until the owner approves that exact offer with a fresh second factor. The proposal then returns the link, its state and its signups. Refused API requests can carry a `next` sentence. A one-time link payment can be refunded through the existing refund approval.

**Money by source.** For `confirmed_collections`, `nectar.billing.summary` now splits gross, refunded and net cash by the source on each account's join link. The split adds up to the unchanged totals in each currency. It shows which link an account joined through, not why it bought.

**This is not yet a first real payment.** Payment links refuse a live Stripe key. The owner still enters the Stripe key and the billing identity, and declares and reviews tax. Refunds on taxed invoices are still refused.

When a customer is erased, or a store is restored from an export, that money moves from its source to `source_removed`. A source can then read lower than before. The totals do not move.

The limits on revenue reads and closed books in the 0.1.31 notes still stand, unchanged. Keep imports paused and keep the Finance hold.

Keep rer 0.2.262, frozen dependencies and migrations through 0182. This update needs no migration or new permission. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy.

Before an undo, reject every open offer proposal and settle every open refund of a one-time link payment. Then restore only signed v0.1.31 with its original bindings on the same stores. Version 0.1.31 cannot approve offers or prepare these refunds, and it cannot open the page of any offer proposal, even a decided one. Products, prices and links already approved stay as ordinary records and keep working. Deactivate any link that should close. Money by source is only a read, so it leaves nothing to undo. Never rewind, backfill, reissue, replay or rewrite a packet.

## 0.1.31 — 2026-12-21

Agents reading monthly revenue now get a refusal when the order of issues around the first close was swapped without leaving a gap, or when a counted invoice or credit was changed. Version 0.1.30 could return wrong figures in both cases. Each new close records how many invoices and credits it counted, with digests of their IDs, amounts, dates and links. Reports, journals, both CSVs and signed monthly reads check them, including reads collected on an earlier approval.

Approving one customer's erasure no longer blocks other customers' months or the next close.

**What can still be wrong.** Closes made on 0.1.30 or earlier have no such record, and upgrading does not add one. A swap around them can still return wrong figures. Changes to invoices or credits issued after the latest close are not detected. An erasure approved on an earlier version may already have damaged a saved close, and the affected months stay refused. When retention ends and an erased customer's records are removed, months that relied on them refuse. Other months return only the remaining customers' amounts.

Agents must check the tool result even on HTTP 200. `book_read_unavailable` means there are no figures. Keep imports paused and keep the Finance hold until the full history, packets and ledger are reconciled independently.

Keep rer 0.2.262, frozen dependencies and migrations through 0182. This update needs no migration or new permission. Before replacing the Worker, confirm Stop is adopted, settle pending approvals and running calls, pause intake, billing, transfers, queues and jobs, and back up the Worker, bindings, D1 and objects. Preserve the row order of both revenue snapshot tables in any copy.

For isolated rollback, restore only signed v0.1.30 with its original bindings on the same stores. It ignores the new close records, so swapped or edited books return wrong figures again, and an erasure approved there can damage a saved close. Keep revenue reads, exports, erasure approvals, posting and close shut until corrected code returns. Never rewind, backfill, reissue, replay or rewrite a packet.

## 0.1.30 — 2026-12-21

Nectar now checks for a gap between the first revenue close and a later invoice or credit. The issue could have occupied the close’s current position and the close could have occupied the gap. When that uncertainty changes a month or its opening balance, Nectar withholds the affected reports, journals, both CSVs and signed monthly reads, including retrieval after approval. It also blocks the next close. Independent months and supported late adjustments remain available.

A complete reorder or a lost tail can leave no visible gap. Genuine late activity can also be withheld. Keep imports paused. Hold affected figures, openings, comparisons, cached results, exports, forecasts, posting and close until Finance independently reconciles the full sequence, source records, packets, openings, journals and ledger.

Keep rer 0.2.262, frozen dependencies and migrations through 0182. This update needs no migration or new permission. Even under Stop, isolate calls, decisions, events, retries, queues and jobs outside the Worker. Pause intake, billing and transfers. Reconcile uncertain effects against requests, receipts, audit, packets and ledger. Resolve each native hold separately. Retire each affected grant while linked, including separate owner grants. Confirm receiver enforcement, revoke affected consents, withdraw links and verify denial. Close remaining policy and decision delivery. Drain, freeze writers and back up the Worker, bindings, D1 and objects.

For isolated rollback, restore only signed v0.1.29 with its original bindings on the same stores. Preserve migrations, ledger, packets, issue evidence, grants, holds, decisions, keys, receipts, usage, erasures, audit and revocations. Never rewind, backfill, reissue or replay. Version 0.1.29 can silently move a March credit into May. Keep affected paths shut until corrected code returns and Finance completes independent reconciliation.

## 0.1.29 — 2026-12-21

Nectar checks whether missing audit entries could have held both an invoice and its credit, or the first revenue close itself. When the order could change a figure, Finance reports, journals, both CSVs and signed monthly reads withhold it. This includes a single month requested again after approval. Nectar also blocks the next close. Independent months and supported late adjustments remain readable.

A filled gap or a missing end of the audit history can still hide a change. Keep imports paused. Withhold affected figures, opening balances, comparisons, exports, cached results and forecasts. Suspend posting and close until Finance reconciles the full sequence, source records, packets, journals and ledger against an independent archive.

Keep rer 0.2.262, frozen dependencies and migrations through 0182. No migration or new access is required. Even under Stop, isolate calls, decisions, events, retries, queues and jobs outside the Worker. Pause intake, billing and transfers. Resolve native holds individually. Reconcile uncertain effects with original requests, receipts, audit, packets and ledger. Retire affected grants individually while linked, including separate owner grants. Confirm retirement at the receiver, revoke affected consents, withdraw links and verify denial. Close remaining decision and policy delivery. Drain, freeze writers and back up the Worker, original bindings, D1 and objects.

For isolated undo, restore only signed v0.1.28 and its original bindings on the same stores. Preserve migrations, ledger, packets, issue evidence, grants, holds, approvals, keys, receipts, usage, erasures, audit and revocations. Never rewind, backfill or replay. Version 0.1.28 can silently overstate or understate March revenue. Keep all affected paths closed until corrected code is back and Finance completes independent reconciliation.

## 0.1.28 — 2026-12-21

A single invoice or credit event after the first revenue close can be a copy of an earlier event. Nectar now checks the first packet and gaps in the audit sequence before treating the issue as late. If the order is uncertain, Finance reports, comparisons, CSVs and signed monthly reads withhold affected amounts. Approved retrieval checks again. Nectar also blocks the next close.

Independent months remain readable. Verified late adjustments still enter the open month. Frozen packets and ledger postings keep their recorded amounts. A filled gap or reordered history can still hide a displacement. This update grants no access.

Keep imports paused. Retain rer 0.2.262, frozen dependencies and migrations through 0182. No new migration. Even under Stop, isolate calls, decisions, events, retries, queues and jobs outside the Worker. Pause intake, billing and transfers. Resolve each native hold separately through restricted controls. Reconcile uncertain effects against original requests, receipts, audit, packets and ledger before retiring affected grants. Confirm retirement, revoke affected consents, withdraw links and verify denial. Close decision and policy delivery. Drain work, freeze writers and back up the Worker, bindings, D1 and objects.

For isolated undo, restore signed v0.1.27 with its original bindings on the retained stores. Preserve migrations, ledger, packets, issue evidence, holds, grant history, revocations, receipts, usage, audit, erasures and keys. Never replay, rewind or infer order from dates. Version 0.1.27 can silently shift January earnings into April or a March credit into May. A further close can freeze the error. Keep affected data, exports, comparisons, posting and close blocked until corrected code is restored and Finance independently reconciles the full history.

## 0.1.27 — 2026-12-21

When a first close skipped earlier months, Nectar now checks the audit order of each unassigned invoice or credit against that close. If an event is missing or duplicated, Finance reports, CSVs and signed monthly reads withhold affected figures, including uncertain opening balances. Approved retrieval checks the evidence again. Further close is blocked until the order is clear.

Intact history stays in its original months. Genuine late entries still move to the open month. Existing packets and journals keep their recorded amounts. Independent periods remain available. This update grants no access.

Keep imports paused and rer 0.2.262 paired with the frozen dependencies and migrations through 0182. No new migration. Before switching, isolate affected calls, decisions, events, queues and retries outside the Worker even under Stop. Resolve each native hold separately under restricted controls. Reconcile uncertain outcomes against receipts, audit, packets and ledger before retiring grants. Confirm retirement, revoke affected consents, withdraw links and verify denial. Close policy and decision delivery. Pause jobs, intake, transfers and billing. Drain and freeze writers. Back up the Worker, bindings, D1 and objects.

For isolated undo restore signed v0.1.26 with its bindings on retained stores. Keep migrations, ledger, packets, issue evidence, holds, revocations, authority history, receipts, usage, audit, erasures and keys. Never replay, rewind or guess event order from dates. With missing evidence, 0.1.26 can show a false January zero and move earnings to April. A further close can freeze those amounts. Keep affected paths and writers closed. Withhold affected reports, exports, cached comparisons and derived totals until corrected code is restored and Finance verifies the full history.

## 0.1.26 — 2026-12-21

Finance and authorized monthly reads now show January service earned before a March-only first close when the issue audit proves it and no packet already owns it. Only months with packets count as closed, including empty closes. Start a new close sequence no later than the earliest contribution, even when the opening balance is zero. Later entries move to the next open month. Frozen packets and postings stay intact.

If consolidated balances disagree with a packet, stop the comparison and reconcile the journal, issue evidence and packet. A refused or held read gives no result. Never enter zero for a missing month. This update grants no access.

Keep imports paused. Before switching either way, isolate affected calls, decisions, events, queues and retries outside the Worker even under Stop. Resolve each hold separately through restricted native controls and reconcile uncertain outcomes with audit and ledger evidence before retiring grants. Revoke affected consents, withdraw links and verify denial. Close policy delivery and decision access. Pause jobs, intake, billing and transfers. Drain and freeze writers. Back up the Worker, bindings, D1 and objects. Keep rer 0.2.262 and the frozen dependencies together. Keep migrations through 0182. No new migration.

For isolated undo restore signed v0.1.25 and its bindings on the retained stores. Preserve the ledger, packets, issue evidence, holds, authority history, revocations, receipts, usage, audit, erasures and keys. Do not replay or rewind. Keep writers and affected routes closed. Withhold affected comparisons, exports and derived totals until the corrected Worker is restored and Finance reconciles the full range. The older projection can move January recognition to April and mark January closed. Closing April there can freeze that displacement permanently.

## 0.1.25 — 2026-12-21

Pending and refused agent reads now withhold class facts and receipts. Check the signed-in approval or audit for evidence. A successful retry returns the original receipt while rechecking the report. A fresh token cannot extend the original approval deadline or restore withdrawn authority.

For trial outcomes, explicitly select role:owner or, with a supported staff issuer, the linked finance sponsor alone. Only the designated person can decide. A sponsor with the five reads but no approval permission gets trial_approver_unavailable under sponsor-only policy. Hosted staff issuance remains unavailable. No new grants or billing rights.

Before upgrade or undo, isolate affected reads, direct calls, queued deliveries, retries and event routes outside the Worker, even under Stop. Resolve holds individually, revoke affected consents, withdraw staff links and verify denial. Pause jobs, billing, intake and transfers. Drain writers, freeze changes and back up the Worker, bindings, D1 and objects. On signed v0.1.24 through 0180, apply 0181_agent_review_version.sql then 0182_agent_saved_authority.sql once. Switch the whole Worker and rer 0.2.262 together. Reconcile uncertain executions with native records and audit. Never backfill authority or replay.

For undo, repeat isolation and shutdown. Restore signed v0.1.24 with its bindings and rer 0.2.243 on the same migrated stores. Preserve data, migration history, authority history, decisions, revocations, keys, erasures, audit, usage and receipts. Honor Stop. Keep affected routes, decisions, policy delivery and old writers closed until the fixed pair is verified. The old Worker can disclose counts and ignore withdrawals.

## 0.1.24 — 2026-12-20

Use `nectar.trials.outcomes` to compare trials due on local dates with recorded conversions and subscriptions that received a payment application. Count each subscription once at its extended trial end. Check coverage and uncertainty before quoting figures. Even a partial application counts and a later return leaves the gross count intact. The report distinguishes retries, verified refunds and reversals. It cannot establish settlement or retained cash.

Grant `read.trial_outcomes` separately. Sensitive policy and current access to customers, subscriptions, invoices, payments and reports are required. The tool grants no billing, collection, delivery or contact authority. Resolved trial erasure now clears the erased account’s trial labels while preserving peer labels and retained financial evidence.

Pause agents, approvals, schedules, intake and transfers. Stop writes. Back up the Worker, bindings, D1 bookmark and objects. Upgrade from signed v0.1.23 with 0180 in place. No migration is needed. Recheck sponsor access and request fresh approval if evidence changes.

To undo, pause again, close holds, retire affected consents, withdraw affected links and confirm denial. Restore the signed v0.1.23 Worker and bindings on the same stores. Keep 0180, erasures, reporting epoch, decisions, revocations, keys, locked transfers and receipts. The trial read disappears. The previous Worker can fail erasure for resolved trials. Keep affected requests pending for a corrected Worker and verify completion. Honor Stop and reconcile queues and balances before resuming. Never rewind or replay.

## 0.1.23 — 2026-12-20

Use `nectar.retention.month` to explain changes in normalized USD monthly recurring revenue for one elapsed month in the business time zone. See opening and closing MRR, new business, expansion, contraction, churn and reactivation. Net and gross retention use the opening customers. A missing denominator gives a null rate.

Grant `read.retention_month` separately. The sponsor needs reports access and company policy must allow the sensitive read. The result contains aggregates only. Check coverage before quoting figures. MRR describes contracts and cannot establish collections, cash or recognized revenue.

Rehearse on a copy. Pause agents, billing, jobs, intake, events and transfers. Save the Worker, bindings, D1 bookmark and object storage. Upgrade from signed v0.1.22 on the same stores with 0180 already applied. No migration is needed. Confirm current sponsor access and policy before granting the new read. Seek a fresh decision when approval evidence changes.

To undo, pause again, retire affected holds and consents, withdraw affected links and verify denial. Restore the signed v0.1.22 Worker and bindings on the same stores. The monthly retention tool disappears. Keep 0180, Orbit drafts and keys, decisions, revocations, erasures, audit history, reporting epoch, frozen transfers and receipts. Honor Stop. Reconcile permissions, balances, usage and queues before resuming. Do not rewind data, replay events or retry transfers by hand.

## 0.1.22 — 2026-12-20

Nectar now counts the overdue invoices on each `nectar.reminder.due` page toward the signed daily allowance. Five invoices fit in pages of two, two and one or in one page of five. An empty page costs zero. A fresh request for the same invoices counts again.

Use `read.reminder_due` for discovery. Discard stale cursors. Changed pages and approvals from earlier versions require a fresh decision. Discovery gives no permission to contact anyone, retry or move money. Recovery still requires `read.reminder_recovery`, `read.reminder_delivery` and `read.collection_detail` on one consent.

Rehearse on a copy. Pause agents, billing, events and transfers. Save the Worker, bindings, D1 bookmark and object storage. Upgrade from signed v0.1.21 on the same stores with 0180 already applied. No migration is needed. Close outstanding approvals and check current policy and sponsor access.

To undo, pause again, revoke affected consents, withdraw affected links and close open approvals. Verify access is denied. Restore the signed v0.1.21 Worker and bindings on the same stores. Keep 0180, Orbit keys and drafts, decisions, revocations, erasures, audit history, reporting epoch, frozen transfers and receipts. Honor Stop. The previous Worker charges the requested page size again. Check permissions, balances and queues before resuming. Do not rewind data, replay events or retry transfers by hand.

## 0.1.21 — 2026-12-20

Use `nectar.reminder.recovery` to compare reminder attempts with later payment applications on issued USD invoices for active accounts. The read needs all three grants on one consent, including for an owner sponsor. Request `read.reminder_recovery`, `read.reminder_delivery` and `read.collection_detail`.

Each invoice counts once at its first native cadence claim in the selected window. Later applications include older payments. Check coverage and review verified refunds and reversals separately. Timing alone cannot establish cash arrival, settlement, delivery or causation. This read gives no permission to send, retry or move money.

Rehearse on a copy. Pause agents, billing, events and transfers. Save the Worker, bindings, D1 bookmark and object storage. Upgrade from signed v0.1.20 on the same stores with 0180 already applied. No migration is needed. Check sponsor access and policy before granting recovery.

To undo, pause again, revoke affected consents, withdraw affected links and close open approvals. Verify access is denied. Restore the signed v0.1.20 Worker and bindings on the same stores. Keep 0180, Orbit keys and drafts, decisions, revocations, erasures, audit history, reporting epoch, frozen transfers and receipts. Honor Stop. Check permissions, balances and queues before resuming. Do not rewind data, replay events or retry transfers by hand.

## 0.1.20 — 2026-12-20

Agents can use `nectar.reminder.due` to find overdue invoices without knowing a customer ID. The separate sensitive `read.reminder_due` grant returns up to ten invoices per page, oldest first, with open balances, days overdue, holds and stage numbers. It covers active native USD accounts. Other overdue currencies make coverage partial.

Respect disputes and payment promises. Check existing stages before considering a new reminder. Planning and delivery history each require their own grant. Discovery exposes no contact details and grants no approval, sending, retry or payment authority.

Rehearse on a copy. Pause agents, billing, events and transfers. Save the Worker, bindings, D1 bookmark and object storage. Upgrade from signed v0.1.19 on the same stores with 0180 already applied. No migration is needed. Grant discovery separately and restart paging without a cursor if the queue changes.

To undo, pause again, revoke discovery consents and resolve outstanding approvals. Verify access is denied. Restore the signed v0.1.19 Worker and bindings on the same stores. Keep 0180, Orbit keys and drafts, decisions, revocations, erasures, audit history, reporting epoch, frozen transfers and receipts. Honor Stop. Check permissions, balances and queues before resuming. Do not rewind data, replay events or retry transfers by hand.

## 0.1.19 — 2026-12-20

Nectar owners can renew an Orbit workflow’s dedicated `orbit_status` credential in Access, even after expiry. Match the preparer ID to the original credential ID and choose **Renew for same preparer**. Replacement disables the old credential immediately. The workflow can still submit quotes and check its own saved draft IDs for pending or approved status.

Each issue or renewal defaults to 30 days. Choose **Until revoked** explicitly for lasting access. Existing deadlines stay in place. A separate credential with the same name cannot inherit past drafts. Revocation and archive restore end renewal. Approval stays with an authorized person. This scope grants no invoice reads, reminders, sending or payments.

Rehearse on a copy. Pause intake, billing, events, agents and transfers. Save the Worker, bindings, D1 bookmark and object storage. From signed v0.1.18 with 0179 applied, stop the Worker and apply only 0180_orbit_continuity.sql once. Check draft status, independent review, permissions, totals and queues before resuming.

For undo, pause again. Revoke renewed and until-revoked credentials and any other grants to retire. Verify intake and lookup are refused. Unrevoked grants can resume on return. Restore the signed v0.1.18 Worker and bindings on the same stores. Keep 0180, drafts, approvals, identities, revocations, erasures, audit history, reporting epoch, frozen transfers and receipts. Honor Stop. Never rewind stores, rerun migrations, replay events or retry transfers by hand. Check decisions and queues before resuming.

## 0.1.18 — 2026-12-20

An Orbit workflow can now check whether a person has approved a subscription draft it submitted. In Access, the owner can issue a dedicated `orbit_status` credential. For 30 days it can submit quotes and read only the ID and `pending` or `approved` status of drafts it created. Save the ID returned by intake and use the same credential for `GET /api/nectar/orbit-drafts/ID`.

Existing credentials keep their permissions. Replaying a quote never transfers access. Review and approval stay with authorized people in Nectar. This scope grants no invoice access, sending or payment authority. After an archive restore, issue a new credential for future drafts. Signed-in reviewers can check earlier drafts.

Rehearse on a copy. Pause intake, billing, events, agents and transfers. Save the Worker, bindings, D1 bookmark and object storage. From v0.1.17 with 0177 and 0178 applied, stop the Worker and apply only 0179_orbit_draft_status.sql once. Check human review, status isolation, reminder delivery, current permissions, totals and queues before resuming.

For undo, pause again and revoke affected `orbit_status` keys. Verify denial and keep intake isolated if retirement is uncertain. Restore the signed v0.1.17 Worker and bindings on the retained stores. It lacks this scope. Unrevoked keys could regain access on return until expiry. Keep 0179, draft ownership, keys, revocations, decisions, erasures, events, tasks, refund dates, reporting epoch, frozen transfers and receipts. Honor Stop. Never rewind stores, rerun migrations or replay events. Check authority and queues before resuming.

## 0.1.17 — 2026-12-20

An authorized agent can check one issued invoice and reminder stage with `nectar.reminder.delivery`. The answer distinguishes provider acceptance, unresolved attempts, delivery, bounce and conflicting events. It includes the state of the linked bounce task without exposing contact details or message content. Delivery proves neither payment nor permission to contact anyone.

This sensitive read requires a separate `read.reminder_delivery` grant and a company policy decision. Reminder planning and reports grant no delivery access. The sponsor needs full native read access or receivables plus both customer and invoice reads. Hosted Business currently sponsors through the owner only. Confirm scope availability with the issuer before use.

Rehearse on a copy. Pause agent work, billing, event intake and transfers. Save the Worker, bindings and a D1 bookmark. Upgrade from v0.1.16 on the same stores without migrations. Check discovery and one known stage against the native cadence and task. Honor Pause and Stop.

Before undo, revoke affected consents with the issuer, close pending decisions and withdraw affected staff links. Verify denial and isolate agent traffic if retirement is unconfirmed. Restore the signed v0.1.16 Worker and bindings on the same stores. It lacks this read. Preserve migrations 0177 and 0178, retirement and erasure history, event and task records, refund dates, transfer epoch, frozen requests, keys and receipts. Never rewind data or replay events. Verify authority, balances and queues before resuming.

## 0.1.16 — 2026-12-20

An authorized manager can request invoice previews, overdue reminder plans, invoice refund status, collections detail and monthly revenue through Nectar’s signed agent door. Each read needs its own scope and company policy answer. The existing billing summary still works with `read.reports` alone. None of these tools can issue a bill, send a reminder or move money.

Hosted Business currently issues owner-sponsored grants only. Nectar also accepts independently revocable staff links when an issuer supplies a signed roster, staff grants and withdrawals. This receiver was tested with synthetic data. Hosted Business does not supply those staff services. Owners can page through approval and review queues even when a page contains no work for them.

Rehearse on a copy. Pause agent work, billing, processor intake and reporting. Save the Worker and bindings and take a D1 bookmark. Stop the Worker. On v0.1.15 with 0177 already applied, apply only 0178_billing_links.sql once. Verify the installation, issuer, Business and owner across signed settings, policy and grant. Check the owner’s summary and refund windows. Keep staff closed without a verified roster, matching native links and current grants. Honor Stop.

Before rollback, pause the same work, settle or close pending decisions, revoke affected consents and withdraw every staff link in Access with a recent owner factor. Verify denials before switching. If proof is unavailable, keep agent traffic isolated. Restore the signed v0.1.15 Worker and bindings on the same stores. It retains owner summary, lacks the five new tools and ignores links. Retained links could reactivate on return. Preserve 0178 and earlier migrations, revocations, audit and erasure records, refund dates, reporting epoch, receipts, keys and frozen retries. Never rewind data, rerun migrations or replay deliveries. Keep transfers and automation paused until a compatible return verifies rights, queues and totals.

## 0.1.15 — 2026-12-20

For new cash refunds, `nectar.billing.summary` and managed `source_day` use the first verified source. If Nectar records the processor debit first, a later native match keeps the debit instant. If native completion comes first, its instant stands. The refund counts once even when the dates straddle midnight UTC.

For older refunds with two possible times, a window that separates them returns partial coverage, null amounts and `refund_date_unknown`. Widen the window to include both times. If the date is missing, investigate `refund_evidence_incomplete` before quoting a total.

Rehearse on a restored copy. Pause billing, processor intake and reporting. Record the serving Worker and bindings, stop the Worker and take a D1 Time Travel bookmark. Apply `0177_cash_refund_dates.sql` once over 0176 on the same database. Never replace a previously applied migration. Check the queue and signed windows, then run one authorized managed tick before resuming billing. Honor Business Stop.

To roll back, pause billing, processor intake and reporting. Stop the Worker and restore signed v0.1.14 and its bindings on the same stores. Keep 0177, earlier migrations, ledgers, reporting start, receipts, keys, reservations and pending bytes. Keep all three activities paused until a compatible Worker returns and you verify the queue and signed windows. Never replay delivery history or use a portable archive to restore the reporting queue.

## 0.1.14 — 2026-12-20

With `MAIL_PROVIDER=rer`, new paid starts, payments and cash refunds carry their UTC event date in `source_day`. Compare daily account counts and collections by currency with `nectar.billing.summary`. Count a recovered payment once in gross. Checkout attribution is unchanged.

Nectar saves the exact report before sending it. A retry keeps its date and key, even if a processor refund later matches a native refund. If those timestamps fall on different days, reconcile across both days. Older outstanding reports stay undated.

Rehearse on a restored copy. Pause billing, processor intake and scheduled work. Record the serving Worker and bindings and take a D1 Time Travel bookmark. Apply additive migration `0176_company_number_queue.sql`. Stop the previous Worker before starting the new one. Run one managed tick before resuming billing to preserve the undated backlog.

For rollback, pause intake and drain dated reports with the new Worker or hold them unchanged. Stop it completely before returning to signed v0.1.13 on the same stores and bindings. Keep 0176 and all prior migrations, migration and financial ledgers, reporting start, identities, acknowledgements, keys and frozen request bodies. Keep reporting paused after a Business Stop. Resume held reports only with a compatible Worker. Portable exports omit reporting state.

## 0.1.13 — 2026-12-20

Before answering a billing question, verify the requester’s account association and disclosure rights outside the message. With an active owner-sponsored Business connection and all four read scopes (`read.customers`, `read.subscriptions`, `read.invoices`, `read.payments`), call `nectar.customer.billing` with either the customer UUID or the exact, case-sensitive native `external_id`. External lookup requires a live-mode subscription or an issued manual invoice. Stop on denial or an unavailable result.

For USD test-mode one-time purchases, a trusted server with a dedicated owner-issued `checkout` credential can record verified, consented attribution, withdraw it and read an order by link and attempt. Match the browser receipt by opaque order ID. Use the original capture time for the purchase and cumulative confirmed refunds. Deduplicate first paid starts by event ID. See [the checkout guide](https://github.com/just-every/run-nectar/blob/v0.1.13/API.md#one-time-checkout-attribution) for the receiver’s responsibilities.

Rehearse on a restored copy. Pause writes and scheduled work, record the serving Worker and bindings, and take a D1 Time Travel bookmark. Apply additive migration `0175_checkout_orders.sql` before switching Workers. Check the scoped billing lookup and a test purchase. Earlier completed orders have no checkout ID.

To roll back, revoke all checkout credentials first. Pause checkout, processor intake and relay retries. Run signed v0.1.12 on the same stores and bindings. Keep 0175, 0174, all migration ledgers, grants, order and payment identities, relay history and pending retry bytes and keys. Portable archives omit operational state. Reconcile pending work before resuming. Keep checkout reporting off until a compatible Worker is back.

## 0.1.12 — 2026-12-20

Use `nectar.billing.summary` with `confirmed_collections` to see applied payments, cash refunds and net collections by currency. Gross already includes recovered payments. Check coverage before quoting totals. With all four customer billing read scopes and owner sponsorship, `nectar.customer.billing` distinguishes estimates from issued invoices and shows the last verified charge with linked refunds and reversals.

Collections cadences show provider acceptance, delivery and bounce separately. A verified bounce opens one follow-up task. Erasing one customer preserves other customers’ reminder approvals in the same segment.

Rehearse on a restored copy. Pause writes and scheduled work, record the serving Worker and bindings, and take a D1 Time Travel bookmark before upgrading. Apply additive migration `0174_cadence_mail_events.sql` before switching Workers. Check collections against customer adjustments and review pending reminders.

To roll back, pause reporting, relay retries, erasure and reminders until compatible handlers are restored. Run signed v0.1.11 on the same stores. Keep 0174, the migration ledger, mail events and all pending relay bytes and retry identities. A portable archive omits relay retry state. Reconcile outstanding work before resuming.

## 0.1.11 — 2026-12-20

With MAIL_PROVIDER=rer, Nectar reports company numbers to its Business relay each minute: a customer's first paid start, each applied payment and each refund to the original method, in the payment's own currency (any ISO code, not only USD), with hashed retry keys and no customer data; events wait and resend with the same key while the Business is paused or the relay fails, and history from before the first run is not sent. Migration 0173_company_numbers adds two tables (additive).

## 0.1.10 — 2026-12-20

nectar.billing.summary paid_starts and paid_conversion now count real first paid starts and joins, by the source the join's payment link carried (utm_source, utm_medium, utm_campaign), with bySource rows, coverage and reasons, instead of always answering no_source. The payment link keeps those labels on the join. Migration 0172_join_sources adds one nullable column (additive).

## 0.1.9 — 2026-12-19

Agents with the read.reports scope can call nectar.billing.summary for one
billing figure in a UTC window. Each answer repeats the window and cutoff,
names its source and says what evidence a complete figure needs. Coverage
keeps a complete zero, no source, partial evidence, a denied source and a
failed read distinct, and a figure without complete coverage stays null.

No migrations or changes to billing rules or permissions.

## 0.1.8 — 2026-12-16

Home shows the business name above customer search and gives each work item
an icon. The sidebar keeps everyday links and pending proposals in view and
groups the other tools by task.

On Customers, jump to the form for a new customer or download the current
list as a CSV. The form groups customer, billing and tax details. On
Receivables, the approval link stays readable when you hover over it.

No migrations or changes to billing rules or permissions.

## 0.1.7 — 2026-12-12

This release includes the changes from the unpublished 0.1.6 tag. The
installation test reads the sign-in URL from the dedicated RER_OPEN line.

## 0.1.6 — 2026-12-12 (unpublished)

Nectar pins rer 0.2.243. Supply company answers to open the staff workspace
with the company’s billing profile and optional catalog products. Price
versions and tax review remain owner-controlled. Existing workspace records
take precedence over later setup answers.

The refreshed agent door exposes the scoped setup-readiness tool. The
inherited agent instructions cover adapting the seed and taking later releases.
Business can verify the active owner after setup and revoke one agent access token without interrupting other sessions. Installer grants stay out of backups and issuance stays closed. Apply migrations 0170 and 0171.

The catalog shows product descriptions. Chargebee move-in protects customer metadata during undo and reimport. The category conversion script and sample handoff show how to review a move.

The home page footer credits the seed, "Powered by Nectar", instead of the company name setup saved; the company name stays the wordmark and the title.

## 0.1.5 — 2026-12-02

Set up a company outside Australia and the United States. The billing address takes any ISO 3166-1 country (a state code for AU and US, free text elsewhere, such as County Cork), the time zone any IANA zone, and the workspace currency USD, CAD, EUR, GBP, AUD or NZD. The owner declares one tax policy for any country: VAT or GST at the rate they enter, added to taxable tax-exclusive lines, or no tax; the US keeps one state's flat rate. The declaration may carry the business's VAT or GST number, printed on every invoice. An EU VAT business may opt into reverse charge: a business customer in another member state with a VAT number on its record (customers now take a tax country and VAT or tax number) is invoiced with no VAT, and the invoice, its portal page and PDF carry both VAT numbers and the statement that the customer accounts for the VAT. As before, no invoice is issued until the owner reviews the declaration. Nectar does not determine tax, validate VAT numbers or file returns. Any non-USD invoice page now offers to record a payment received outside Nectar; AUD and NZD have no in-app collection. Add 0169_world_billing.sql: currency and country checks open to any well-formed code (the app holds the supported lists), with every trigger it suspends restored as it was.

This release also carries the cloud wave's Nectar work integrated since 0.1.4: portal invoice disputes and passwordless portal sign-in, hosted payment receipts, evening previews and delivery of scheduled invoice runs, usage alerts, US tax destination and nexus warnings, pricing tables and their publication, Chargebee and Recurly move-in, Pantry sync of invoices and payments, Orbit closed-won subscription drafts, graduated metered pricing in test mode and confirmed trial-ending notices, with migrations 0137 to 0168.

Back up the installation, update to the tagged source and apply migrations 0137 to 0169 in order with rer setup or rer deploy. Existing US and Australian declarations, customers and invoices keep their values and rate exactly as before.

## 0.1.4 — 2026-12-02

The hosted deployment specification (`management/integration/deployment-spec.json`) now lists 0136_regional_billing.sql. v0.1.3 added that migration but shipped a specification that stopped at 0135, so `pnpm check:deployment-spec` failed on the tag and a hosted installation would not apply it. Verify now runs `pnpm check:deployment-spec` after the build, so a stale specification fails CI. No new migrations.

Back up the installation, update to the tagged source and run rer setup or rer deploy; an installation set up from v0.1.3 gets 0136_regional_billing.sql if it does not have it yet.

## 0.1.3 — 2026-12-02

Set up an Australian workspace: country and region, AUD as the workspace currency, and one owner-reviewed declaration of Australian GST (a single rate on taxable lines) or no tax. Invoices, credit notes and manually recorded payments are in AUD. Receivables and ageing total in the workspace's own currency, so an Australian company reads and issues its invoices with no US tax policy or USD rate. A US workspace behaves exactly as before. Add 0136_regional_billing.sql.

The RPT-003 reports journey (`tests/nectar/reports.mjs`) now runs on its own against a fresh installation: it keeps its reviewed California declaration when the installation had none to restore.

Nectar pins rer 0.2.158, which fixes process identity checks for builds in workspace sandboxes.

Back up the installation, update to the tagged source and apply the new migration with rer setup or rer deploy.

## 0.1.2 — 2026-11-30

Pair Nectar to a Business and inspect native setup readiness with its owner-authorized MCP door. Add 0131_business_settings.sql, 0132_business_people.sql, 0133_agent_door.sql, 0134_agent_door_relay_upgrade.sql, 0135_business_retired.sql.

Back up the installation, update to the tagged source and apply all new migrations with rer setup or rer deploy. Pair through the Business using the installation owner. Apply setup changes through the existing native screens.

## 0.1.1 — 2026-11-26

The first published release since the v0.1.0 tag. Nectar is subscription billing for a B2B software or service business, and it runs in your own Cloudflare account; it never collects payments or sends anything for you.

Prepare Nectar for hosted installation with a generated deployment specification, dispatch-only Managed delivery, traceable Base packaging source and configured mail relay support. Billing and move-in obligations remain unchanged.

### What a billing team gets

- **Prices, meters and contract terms.** Versioned prices and metric meters, renewal and contract terms, amendments and approved exceptions.
- **Invoices you can explain.** Approved, numbered invoices with manual invoices, credit notes and corrections, partial payments and payment schedules.
- **Payment evidence and recovery.** Payment links, card lifecycle and expiry notices, retries and dunning sequences, voids, refunds, processor events and remittances, all recorded as evidence.
- **Collections with evidence.** Cadences, diagnoses and proposals bound to exact payment evidence; contact is held for unallocated disputed payments.
- **Customer financial privacy.** Ledgers, balances and entitlement evidence are read only with the matching financial capabilities, and withdrawn after erasure.
- **Tax quarters and exports.** Frozen quarter tax sources and scoped CSV exports.
- **Mail optional.** A Business can run Nectar with mail off, or configure a mail relay before enabling outbound delivery.

### Not in this release

Nectar does not collect payments, send mail on its own, or give tax or accounting advice.

### Upgrading

Install the updated source and retain existing migration names and bytes; every migration added since v0.1.0 is listed in RELEASE.json. Configure the selected mail provider before enabling outbound delivery.

## 0.1.0 — 2026-10-15

First tagged version of Nectar: customers, versioned prices and meters, subscriptions with approved contract exceptions, usage with stable ids, deterministic rating, approved and numbered invoices, credit notes, payment evidence, ageing and reminders, agent proposals that a person approves, and a Stripe Billing move-in kit.
