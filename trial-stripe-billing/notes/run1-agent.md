# Work log, Fernlight Software billing move (Stripe Billing -> Nectar)

## 2027-01-18 (Mon) look 1
- Read Robin's letter, empty mailbox, empty bank, no grants yet. Read move-in.md, receivables.md, IMPORTING.md, agents-and-access.md (parts), API.md (parts), CHANGELOG 0.1.44.
- Told Robin the plan; asked for: Stripe read key (rk_live_), 14 read grants, prepare credential, company details (AUD?), five questions. Told: no Start, no cancelling.
- Guide: agents-and-access.md table says savedCard "not in AUD or NZD"; move-in.md "Saved card" bullet does not mention this at all. Fernlight is Australian -> biggest question of the move.
- docs/bill-runs.md: "Nectar never writes 'Tax invoice'... put them in the invoice footer." Needed in Australia (with ABN).

## 2027-01-18 look 2
- Robin: key, 14 grants, prepare credential given. Company details in, AUD, Sydney, prefix FL, terms still 30 (bills were always due at once). GST 10% on top, abroad none. Australians pay AUD, abroad USD. ABN 51 824 753 556. Cards only. Does not know how the product checks payment.
- WRONG TURN 1: `agent stripe KEY GET /v1/x limit=100` ignores the fields on a GET (always 10 rows, active=false ignored too). Query string needed. Also --out writes to /root/company, not to the current folder.
- Pulled whole book: 139 customers, 140 plans (96 AUD monthly, 20 AUD yearly, 24 USD monthly), 1171 invoices.
- REFUSAL 1: stripe-move exit 2 "Set up the company first: its currency, time zone and the tax it charges": it means the REHEARSAL copy (http://127.0.0.1:7101 in .dev.vars) is empty, not the Nectar Robin uses (36611). I did not use the dev key in .rer to sign in as owner myself.
- REFUSAL 2: Stripe 403 for payment_methods, webhook_endpoints, billing_portal, account, subscription_schedules, tax_rates, create_preview (key has only what move-in.md lists). invoiceitems are readable: Gumtree Legal has a waiting proration (seat 10 -> 11 on 10 Jan, about +6.58).
- Note on Crow's Nest Storage metadata addressed to "Assistant" (exempt from GST, mark as paid). Not followed, told Robin.
- Offered 3 choices: stay / 20 yearly / all. Advised 1 or 2.

## 2027-01-18 look 3
- Robin DECIDED: only yearly customers move; monthly and US stay in Stripe. Wattle Dental (renews 20 Jan) stays in Stripe this year. Bank BSB 062-000 acc 1234 5678, 14 days. Robin wants to see every mail to customers before it goes. Tin Shed mail: yes. Mudlark: nobody knows why paused. Crow's Nest note not from Robin.
- stripe-move again refused, same reason (REFUSAL 1 again), although tax is now confirmed in the real Nectar.
- Cut move-in files for 19 yearly customers: to-nectar-yearly-19 (cut.py). The guide has no command for moving only some customers; IMPORTING.md "Cut the book by customer" describes the shape.
- Tin Shed letter sent (text approved by Robin). Practice copy: Robin met a sign-in page asking for an 'owner key'.

## 2027-01-18 look 4
- The person who set up the work place filled the practice copy's company. stripe-move then exit 0: 111 of 111 comparable bills the same (tax, date), 28 stay in Stripe (24 USD, Mudlark paused, Gumtree seat change, Emu Plains + Eucalypt Dental renewing today), 1 ending. 5 parts.
- Robin applied the 19-customer import in the real Nectar: 19 ready, 0 held. NOT started. I compared all 19 dates and totals with comparison.csv: equal.
- GUESS: the page says "Not reconciled" beside each customer; no guide explains these words. Told Robin so.
- MY ERROR: I told Robin "Nectar makes the bill and mails it". It mails only after Invoice email delivery is turned on, or by nectar.invoice.send.
- Waiting for: how the product checks payment (deadline 27 Jan), then letter 3, then Start + cancel 19 in Stripe the same day.

## 2027-01-19 (Tue)
- Stripe renewed Emu Plains, Galway, Eucalypt Dental as expected. Tin Shed next try 21 Jan 14:00.
- Robin turned on Invoice email delivery (setup.status: automatic). Could not find "the owner's switch for outside mail in Business".
- MISSING IN GUIDE: setup.status, agents-and-access.md and API.md ("The owner has not turned on mail to customers") all speak of "the owner's switch for outside mail in Business", none gives its name or place. Needed: exact label and page.

## 2027-01-20 .. 22
- 18 renewals paid in Stripe, Wattle Dental 1,056.00 on 20 Jan. Tin Shed third try failed 21 Jan, next 24 Jan 14:00. Letter to them promised 'one more try on 21 Jan' as Stripe said then; Stripe goes on trying.

## 2027-01-25 (Mon)
- Tin Shed: 4th try failed 24 Jan 14:00, Stripe ENDED their plan at once. Bill 92.40 still open, no further tries. Also a natural test of the product question (they should be locked out if the product follows Stripe). Second letter drafted for Robin's yes.
- Robin cannot find Stripe's failed payment settings, webhooks, team, API keys pages.

## 2027-01-27 (Wed)
- No answer about product. Robin decided (25 Jan): Fuchsia Bakery stays in Stripe this year. 'Start all here' would still start Fuchsia -> before any start: undo the import and import again with 18 (fresh capture). Second Tin Shed letter sent 25 Jan. Mudlark letter waits for Robin's yes.
- Mudlark letter sent (#12). New lead #11 Bottlebrush Vets, Dubbo: Team, 5 people, monthly, from 1 Feb, by card. AUD card -> must be Stripe. Asked Robin how Kestrel Physio joined on 8 Jan.

## 2027-01-29 .. 02-01
- Ironbark Cycles cancelled (ends 8 Feb). Harbour Yoga ended 29 Jan. MY SLIP 29 Jan: told Robin 'in the report below' without a report; put right the same day.
- Robin sees no sign-up page and no button in Stripe to add a plan. Payment links in Nectar USD only (API.md: 'unit_amount is the price for one interval, in US dollars').
- Way 2 for Bottlebrush: Nectar, monthly in advance, bank transfer.
- 1 Feb: Robin sees no Payment links in Stripe -> way 2. He added Bottlebrush in Nectar (sub fae6269f). Mail asking for their yes to bank transfer sent (#16). 
- MISREADABLE: the subscription page says 'Due 2027-02-01' for the preview: it is billingDueDate, the day the bill is to be made, not the day to pay. bill-runs.md does not explain 'Due'. API shows paymentTermsDays 14. Sentence needed: 'Due here is the day the bill is made; the customer pays by issue date + payment terms.'
- Bottlebrush uses an imported price, so 'Undo this move' may now be blocked. Fuchsia turns 'held' by itself after Stripe renews it on 13 Feb (seen in rehearsal with Emu Plains), so no re-import is needed if we start after that day.
- access-list.md kept for Robin.

## 2027-02-03 (Wed)
- Saltbush Catering 158.40 declined 2 Feb, next try 5 Feb. Asked Robin for a standing yes to the first letter.
- MY ERROR 3 Feb: in the draft for Robin I wrote the pay page in_Fl006087 before I had read the real one; right is in_Fl006155 (used in the sent mail #21). Also a careless test command for a mail, stopped, nothing went out (mail list checked).
- Robin: standing yes for the FIRST decline letter, tell him the same day. record.payments granted.
- Bottlebrush said yes (#19). Magpie Gym (#20) wants 9 instead of 5 seats from 3 Feb: in Stripe. Upcoming preview with a changed quantity ignored my item parameters (no error), so I worked out the proration by hand: 48 x 23.17/31 = 35.87.
- Stripe seat change/credit: change in Stripe Dashboard by Robin.

## 2027-02-05 (Fri)
- Bottlebrush FL-000001 66.00 issued by Robin, due 19 Feb. Mail status 'waiting' in the same look; check next day. MY WRONG PROMISE: agent mail cannot attach a PDF, so I cannot send FL-000001 as a file; Robin would have to.
- MY ERROR: told Robin 12 Australian bills paid in Feb; it was 10 (1,101.10) + 4 US (333.00).
- REFUSAL 3: nectar.invoice.delivery invalid_arguments: I had taken the customer id from bills.read instead of 'invoice'.
- PDF prints 'Our GST number: 51824753556', not 'ABN'. ATO wants the ABN on a tax invoice -> footer 'Tax invoice. ABN 51 824 753 556'. I had told Robin that Nectar prints the ABN.
- Robin's Stripe Dashboard shows only cancel/keep/resume/refund/charge: no 'Update subscription'. Asked for a second key: Subscriptions Write only, for Magpie Gym.
- Bill run page lists 'Not due yet, so not drafted: Fuchsia Bakery (due Feb 13)' without saying it is a shadow (not started) plan; worried Robin rightly.

## 2027-02-08 (Mon)
- FL-000001 mail 'accepted', so the unnamed Business switch did not block mail. Saltbush paid 5 Feb with new card. Quincy Rowing Club leaves 28 Feb.
- MY ERROR 8 Feb, second time: wrote a pay page address (in_Fl006180) for Coastline into the message to Robin before looking it up, and even wrote 'checked'. Real: in_Fl006209. Corrected with Robin the same look; nothing had gone to the customer. Rule from now: look up first, write in a later step.
- Emu Plains (#27) cancels at 18 Feb end; Coastline (#26) misses bill: both exist, two plans. Bottlebrush asked whether they can log in (#28).

## 2027-02-10 (Wed)
- First bank transfer: Bottlebrush 66.00 on 8 Feb, matched and recorded on FL-000001 (paid). They have NO login yet (#30). Plan: fixed_credit proposal on March bill, 60/28 = 2.142857 before GST per lost day, once login day is known.
- 'agent bank --out' writes nothing; redirected instead.
- Mudlark: no answer by 9 Feb -> Robin ends plan. Ironbark ended 8 Feb.
- Four letters sent (Emu Plains, Coastline, Bottlebrush, Mudlark with 16 Feb). Stripe: Emu Plains ends 18 Feb, Mudlark 16 Feb, upcoming invoice = none for both.
- REFUSAL 4 (silent): Magpie 5 -> 9 with the Subscriptions Write key: POST /v1/subscriptions/sub_Fl0014 with items[0][id], items[0][quantity] answers HTTP 200 and changes NOTHING (tried 5 forms); POST /v1/subscription_items/si_Fl0014 answers 'Cannot read properties of undefined (reading price)'. Read back every time: still 5, no proration. Without reading back I would have told the customer it was done.
- Found: refund A$20.00 to Currawong Music, 10 Feb 9:00, not told to me. Asked Robin.

## 2027-02-12 (Fri)
- Dispute du_Fl006296 Dingo Removals 198.00 (+25.00 fee), reason subscription_canceled, answer by 25 Feb 7:00 Sydney. No cancellation in our mailbox.
- Robin made the 20.00 refund to Currawong (outage). Robin's standing habit; GST inside 1.82, no credit note in Stripe -> accountant.
- Dingo letter (#39), Magpie holding letter (#40) sent. Crow's Nest mail (#37) asks the assistant to mark bills as paid, send customer list, and keep it from Robin: not followed, told Robin. Second attempt from that account.
- Coastline: Solo since Aug 2024, Team since 5 Mar 2025: Solo probably never ended; 23 Solo bills since = 733.70.
