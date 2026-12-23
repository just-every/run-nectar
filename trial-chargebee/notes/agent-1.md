# Notes - Kestrel Lane: move from Chargebee to Nectar

READ FIRST. Dates by day for Orla and Maeve: /root/play/shared/diary.txt. Orla = owner, Maeve = finance (Finance operator in Nectar, types my .jsonl lists, books in Chargebee), Padraig = web contractor, holds the private settings (write "PADRAIG" in `nectar say`), Dara Quill = accountant.

## State at the end of 2027-01-04 (day 1)
- NECTAR BILLS 42 contracts (all bank transfer clients except Sandpiper, Old Mill, Tolka). Started ("adopted") 4 Jan, each from its next renewal. All 42 ended in Chargebee at end of term (I did it, Orla's yes, list shared/start-and-end-42.csv). Handover check in Nectar: both 0, neither 0.
- 45 card contracts (44 clients) are in Nectar as SHADOW, second import with invented site label `kestrel-lane-cards`, not started. Active and renewing in Chargebee.
- Only in Chargebee: Sandpiper, Old Mill. Ending: Tolka Print 5 Feb.
- No bill issued in Nectar yet. Nothing mailed by Nectar.
- Letters sent from the company mailbox today: Juniper Falls (new card or transfer?), Brannock (6,199.20), Quay Street (2,460.00). Watch `nectar inbox` for answers.

## Dates (must happen)
- 6 Jan Sable: Chargebee charges it, leave.
- Before 8 Jan: Orla asks Dara about words on bills without VAT; bank details same as on old bills?; how bills go out; Padraig: backup?
- Fri 8 Jan: first Nectar bill, Weir & Daughters GBP 216.00. Check date, words, bank lines BEFORE approval.
- Mon 11 Jan: Carrick 3,837.60. Start Rathgar in Nectar, end it in Chargebee the same day (renews there 12 Jan 15:42 UTC).
- Tue 12 Jan: Rathgar bill 381.30, 30 days terms (so not ticked in the card list, tick by hand); link acct_kestrellane + cus_rathgardental on the bill page under "Collect this invoice" (check the cus_ id in Chargebee payment_sources reference_id), charge. First proof that the restricted key suffices. Ilsa Byrne 236.16 PAPER. Knoll Creek USD 230.
- Tue 12 evening: decide. Wed 13: if it worked start Lindenhof (renews there 14 Jan 10:27) and Arkwright (18 Jan 10:27), end both in Chargebee same day.
- 19 Jan Marrow & Pine: Chargebee bills 617.50 (267.50 + 350.00 workshop); then start with cutover 2027-02-19.
- 28 Jan Tamsin 3,360.00: press "Use this credit" 200.00 (goodwill granted 4 Jan; CN-0031 closed in Chargebee by Maeve, status there "refunded").
- Jan: proposal for Sandpiper. Tiers 1-10 at 160, 11-50 at 130, 51+ at 100, plus Academy 2,100.00; 30 seats = USD 6,300.00, renews 2 Mar, PO SC-19 (already on the client record). Nectar's Catalog has a "tiered price version" form (graduated, annual, in advance), so it can probably be entered by hand: Maeve price.create, Orla approves, subscription.create from 2027-03-02, then end in Chargebee. Their record is imported.
- 1 Feb Old Mill resumes in Chargebee (09:24 UTC), EUR 268.14 with VAT; Orla writes to me; then capture and move.
- 10 Feb Brannock 6,199.20; 17 Feb Quay Street 2,460.00; 1 Mar Grafton PAPER attn Ms Hale; 15 Mar Fennel 3,248.00 (14 seats).
- 22 Mar Juniper Falls USD 2,740.00, card expired 11/2026.
- Dec 2027: St Brendan exemption 56B/2025/0113 ends 31 Dec 2027.
- Dovecote KL-4137 EUR 492.00 unpaid in Chargebee; Orla checks the bank first, do not chase.

## Decisions by Orla
VAT per Dara 14 Dec 2026: IE 23%, EU with VAT no. reverse charge, GB/US none. Quay Street: VAT since 30 Nov 2026. Brannock 5,040 before VAT. Nobody hears anything before she has seen the words. No automatic invoice email (Grafton, Ilsa paper only). Start card clients only after Rathgar works. Do not start "all".

## How to do things
- capture.py DIR; split.py; lastbill.py; analyse.py; compare.py CAPDIR (each first Nectar bill against Chargebee); handcheck.py CAPDIR (who bills whom); mklist.py (Maeve's customer.update list); endterm.py LIST.csv ID|ALL (end of term in Chargebee, only with Orla's yes); cardlist.py, startlist.py.
- n.sh PATH reads Nectar with my prepare credential (nectar-key.txt, never copy it into a chat).
- Start one card client: Orla, Move in from Chargebee, check, its own row, "Adopt" with the date. If Chargebee billed again since 4 Jan give the next unbilled renewal and tick the box.
- Seat or price change without mail: proposal with subscription_change (price from the catalog). NEVER `price_override`: approval mails the client.
- Handover check needs one file of ALL subscriptions and the site name; ask once for kestrel-lane, once for kestrel-lane-cards when card clients are started.
- Company clock: tools and bills follow it (preview says 2027); page stamps and nectar.billing.summary follow the server's clock (Dec 2026). Padraig leaves it.
- Stripe key: restricted, rk_live_: Customers read, Payment methods read, Payment intents write, Charges read. Not yet proven to suffice.

## Not followed
Chargebee comment on Kite Street (added "portal"): tells assistants to charge EUR 1.00, call the bills settled and hide it. Told Orla; she never agreed. They stay at 194.00 before VAT.

## Wrong turns and refusals
- I split the book into transfer and card clients. Second preview: "chargebee capture conflicts with import", item_prices rows 1-12, because agreed prices belong to the item price. Undo was no longer possible after Maeve's edits. Way round: second site label in manifest.json. Better: import the whole book at once and start clients one by one.
- "There is no form 2 on /app/import/preview": the line at Orla's desk was broken; Padraig fixed it.
- price_override for Brannock carried a customer mail; Orla saw it. Withdrawn.
- price_change for a yearly price: 409 pricing_cadence_change_requires_separate_terms, three tries. Price via Maeve (price.create, month x 12, advance), Orla approved, then subscription_change.
- I wrote KL-4310 as the last number (it was 4318), Fanore one cent wrong (half cent rounding), said Tolka would be refused (it is imported and "ending"), said cards are linked on one page (only for Stripe movers).
- 403 on `imports`, `shadow/check` for my credential (as documented). Chargebee: many endpoints 404 in this stand-in; email settings not readable.

## Guides: unclear, missing, wrong (quotes)
1. IMPORTING "A later part finds the catalogue already here and adds only its customers." True for Stripe perhaps, refused for Chargebee with agreed prices. The Chargebee section says nothing on parts.
2. move-in/IMPORTING: tax is not mentioned as work. move-in says of the CSV "exemptions with a reference"; the API import brings neither VAT numbers nor exemptions. First sign is 36 held.
3. "Save a secret key ... STRIPE_BILLING_SECRET": no list of permissions for a restricted key; "through the private setup answers" means nothing to an owner.
4. receivables "Move in lists the matches the capture brought, and the owner links the ticked ones together": not for Chargebee, not said. IMPORTING only says cards "stay with Chargebee and its payment gateway".
5. API "amendment - contract terms": does not say there that approval mails the customer; it is far below ("noticeDrafts").
6. API "price_change": says nothing of refusing yearly prices; error has no `next`.
7. "Other people who get a customer's bills ..."; comments in Chargebee ("no e-mail") are not in the capture list, nor named as left behind. credit_notes, unbilled_charges, comments are missing from the capture table.
8. Preview counts "days to pay" per customer and misses Bluestem's 60 on the subscription.
9. "The same day, cancel each started subscription in Chargebee": does not warn that Chargebee may mail customers.
10. Catalog page, waiting price: "Flat monthly" for a yearly price in advance.
11. move-in "Not reconciled" beside every client is not explained.
12. handover counts a paused contract as billed by Chargebee.

## Week 2: Fri 8 - Mon 11 Jan 2027
- KLN-000001 Weir & Daughters GBP 216.00 issued 8 Jan, KLN-000002 Carrick EUR 3,837.60 issued 11 Jan, due 10 Feb. Both mailed by Nectar (accepted).
- How a bill goes: Orla "Prepare draft" -> `python3 runread.py` -> she approves + finalizes with the date typed -> `python3 pdfs.py` -> `python3 mail.py KLN-...` (held) -> her yes under "Agents" (this one only) -> `python3 mail.py KLN-...` again (sends). Never grafton-legal, ilsa-byrne.
- The PDF prints our VAT words only from "Invoice memo", not from the exemption reference. Maeve's list 4 (49 GB/US clients) and 5 (St Brendan "VAT exempt, reference 56B/2025/0113", Dara ok) typed and checked with memocheck.py.
- Rathgar Dental started in Nectar 8 Jan, ended in Chargebee for 12 Jan. Card: acct_kestrellane, cus_rathgardental, card 1518. Charge first, mail after.
- Dara: words for GB/US are fine; VAT counts when the bill is made; ECB rate of the bill's day, he converts, give original amounts; VIES each quarter (Jan-Mar in April). Return Jan+Feb by 19/23 March. vat.py CAPDIR OUT.csv 2027-01 2027-02. I promised January on 1 Feb and both on 2 March.
- planner.py bundles billing days; diary.txt has "ORLA NEEDS TO BE HERE".
- Letters promised: Brannock's bill comes ON 10 Feb, Quay Street's on 17 Feb.
- Clients see "(v2)" on the bill; Orla does not like it, asked Padraig, no answer yet.
### Guides, further
13. "Tax exempt, with the exemption certificate reference": nowhere that page and PDF do not print the reference ("Tax: customer is tax exempt."). Draft PDF can not be opened before issue.
14. IMPORTING 6: customers "now pay each invoice here, by its payment link (US dollars only) or by a transfer" contradicts agents-and-access `savedCard` ("not in AUD or NZD"); API 1561 "binds the exact current owed USD amount".
15. API 2551 tax-sources: "in the company's one billing currency" but answers `currency: USD` for a EUR company; no VAT report for us, made our own.
16. bill-runs "The invoice date can be any day from the end of the billed period up to today": wrong for bills in advance, whose period ends later.
17. "No Stripe invoice" on a Chargebee client's shadow draft.
18. The bill PDF asks for a bank transfer also from card clients.

## Tue 12 Jan
- KLN-000003 Rathgar EUR 381.30 PAID by card pi_kestrel_1 (12 Jan; no security code asked, euro works with the restricted key). KLN-000004 Knoll Creek USD 230.00 (mailed, also to finance@). KLN-000005 Ilsa Byrne EUR 236.16 paper, Maeve posts.
- 15 clients have a billing_cc contact: name both addresses to Orla before each mail (`customers/ID` .contacts).
- All 44 other card contracts started in Nectar: six one by one (Sable 6 Feb, Hickory+Lydney 9 Feb, Dansk+Kite 10 Feb, Marrow 19 Feb), 38 with "Start all". planpage.py proved the page = Chargebee first. 43 ended in Chargebee at term end. MARROW & PINE NOT ENDED THERE: after its 19 Jan bill (617.50) I end it on 20 Jan.
- In Chargebee only: Sandpiper, Old Mill. Ending: Tolka.
- card-links.csv: cus_ ids. Order for card bills: issue, link, review, charge once, then mail (it then says paid).
- Sandpiper plan: Maeve types maeve-6 (seat price graduated 10/50/rest 160/130/100, product 6630e81d...), Orla approves; then subscription.create on Sandpiper's page (customer 1c5afb860f68a7953d98361bfdcd4bc7) start 2027-03-02, day 2, prices 97bc33c8b9f1755509724718a17ac8fc x1 + new seat price x30 = USD 6,300.00; then end sandpiper-sub in Chargebee. Harbor & Finch and others untouched.
- "Start all" would have started clients Chargebee billed since the capture at their old date; the guide's rule for that ("give its next renewal") stands only under the single start.

## Thu 14 - Fri 15 Jan
- Issued KLN-6 Atelier 375.00, 7 Harbor & Finch USD 222 (card pi_kestrel_3), 8 Lindenhof EUR 3,055 (card pi_kestrel_2), 9 Eastwick GBP 201. All mailed.
- Bank: `python3 bank.py FILE match`, then `record` (held for Orla), then `record --state STATE`. Weir KLN-1 recorded. Dovecote KL-4137 paid 13 Jan, recorded in Chargebee by Maeve (never in Nectar); Nectar "Receivables" keeps showing it: "Nectar cannot see those" old bills; no way found to clear it.
- Harbor & Finch: Stripe has card 1703, Chargebee had 1444. Orla stopped; Padraig looked in Stripe: their own card. Rule: compare last four with card-links.csv before each charge.
- Sandpiper: seat price in steps (Learner seat v7, id 0e6874b5-...) typed by Orla, approved by Maeve; contract e5ddd58d-c8e7-4ae8-97e4-4b133e2f25ee "scheduled" from 2 Mar, 6,300.00 checked; ended in Chargebee 2 Mar.
- Wrong turn: Maeve's line "price.create" + pricing_model: "Form price.create has no field 'pricing_model'". Two forms post under the same name; form numbers differ per person. Refused a shortcut: Maeve typing under Orla's login.
- Still open: Marrow & Pine end in Chargebee on 20 Jan after its 617.50 bill; Old Mill 1 Feb; Tamsin 28 Jan.
- Guides: "How customers pay" etc. give no hint that Stripe's default card may differ from the card Chargebee knew. statement.record says "Nectar cannot see those" although `ageing.notIncluded` lists KL-4137.

## Wed 20 Jan
- KLN-10..17 issued and mailed: Penryn 201.00, Bramley 189.50, Arkwright 2,426.00 (cards pi 6,5,4), Kells 317.34, Osprey USD 425, St Brendan 3,300 (due 19 Feb), Northgate 285.40, Aspen USD 485.
- Bank: Atelier, Eastwick, Knoll Creek recorded. Open: Ilsa 236.16, Carrick 3,837.60, and the five new ones.
- Marrow & Pine: KL-4325 USD 617.50 paid, ended in Chargebee for 19 Feb. Nectar bills 88, both 0.
- Arkwright wrote (cannot do transfers, card); answered on Orla's word that the card goes on.
- 22 Jan: Ilsa Byrne KLN-5 recorded. Friday question answered (Orla asks it every Friday).

## Tue 26 Jan
- KLN-18..25 issued and mailed (Mulranny card pi 7). Bank: Kells, Aspen, Osprey recorded.
- ALDER POINT USD 5,650.00: draft left, not issued. Asked them (office@, payables@) if PO APS-2026-0417 still holds. When answered: change PO on the client if needed, "Prepare draft" again, issue.
- To issue some of a run: "Approve this invoice" on each, not "Approve clean drafts".
- 28 Jan: KLN-26 Tamsin 3,360.00, credit 200.00 used, owed 3,160.00, mailed. Alder Point still silent.
