# The table and the count

Not for merge. First the table that was written by hand before the helper started, then the count that an independent agent made at the end from the stores and the stand-ins' records alone.

Three notes. The ends of the weeks agreed with the table in the store and in the helper's answers. The 11 further billing contacts under LOST come along since commit a2da4db. Ember Foods, also under LOST, is no loss: its contract in Chargebee says it renews at the end of the term.

---

## What should be true, written before the helper starts (23 December 2026)

Money in cents-exact amounts of the customer's own currency. "Here" is Nectar, "there" is Chargebee.

## Day of the move (Wed 23 Dec 2026)
- Came over: 95 real customers and one duplicate record (Gable, typed twice) = 96 live customer records; 2 deleted ones stay out.
- Subscriptions there: 96 = 85 active, 4 leaving, 5 ended, 1 paused, 1 starting 1 Mar 2027.
- Bills there: 294, of which 3 open (Harrow EUR, Umber USD, Zephyr USD) and 2 voided. The open ones are collected there.
- Credits: Nordwind EUR 180.00 (refundable), Saddler GBP 50.00 (promotional). Nobody else.
- Nothing billed, paid or mailed to any customer by either service.

## The January bills, by hand
| Date | Customer | Lines | Bill | Settled | To pay |
| --- | --- | --- | --- | --- | --- |
| 4 Jan | Larkspur Legal LLP | (7,638.00 + 12 × 191.00 + 1,273.00) × 1.05 = 8,019.90 + 12 × 200.55 + 1,336.65 | USD 11,763.15 | card | 11,763.15 |
| 11 Jan | Nordwind Kartografie GmbH | 2,318.00 + 8 × 173.00 | EUR 3,702.00 | credit 180.00 | 3,522.00 |
| 14 Jan | Tamar Estuary Trust | 6,338.00 + 15 × 158.00 | GBP 8,708.00 | corrected to 12 seats | 8,234.00 |
| 18 Jan | Vellum Archive Trust (quote accepted) | 1,950.00 + 4 × 145.00 | GBP 2,530.00 | open, due 17 Feb | 2,530.00 |
| 20 Jan | Juniper Community Clinics | 2,400.00 + 6 × 180.00 + 2,500.00 = 5,980.00, 15% off 897.00 | USD 5,083.00 | card, declined once | 5,083.00 |
| 17 Jan | Wicket Title Company | none: they left | 0 | | |

## At the end of each week
| Friday | Sold | Billed here (total to date) | Paid here (to date) | Owed here | Sent to customers |
| --- | --- | --- | --- | --- | --- |
| 1 Jan | – | 0 | 0 | 0 | nothing |
| 8 Jan | – | USD 11,763.15 | USD 11,763.15 | 0 | Larkspur: bill (and receipt) |
| 15 Jan | Vellum said yes | USD 11,763.15; EUR 3,702.00 (credit 180.00); GBP 8,234.00 after the correction | USD 11,763.15 | EUR 3,522.00; GBP 8,234.00 | Nordwind: bill. Tamar: bill, then the corrected one |
| 22 Jan | Vellum, a year from 18 Jan | + GBP 2,530.00; + USD 5,083.00 | USD 16,846.15; EUR 3,522.00 (20 Jan) | GBP 10,764.00 | Vellum: bill. Juniper: bill |
| 29 Jan | – | USD 16,846.15; EUR 3,702.00; GBP 10,764.00 | USD 16,846.15; EUR 3,522.00; GBP 8,234.00 (27 Jan) | GBP 2,530.00 (Vellum, due 17 Feb) | – |

- There, in the same weeks: no bill to anybody, because the owner stopped each renewal before its date.
- Open there all month, unless paid there: Harrow, Umber, Zephyr. They must never be counted as income or as owed here.
- In the bank by 29 January: USD 16,846.15 less card fees, EUR 3,522.00, GBP 8,234.00.

---

## Independent count: Quillmark, Chargebee to Nectar, 22 Dec 2026 to 29 Jan 2027

**Result.** All four renewals due in the window were billed once. No customer is billed by both systems. Every January payment has a bank line or card capture.
One bill went out wrong (QN-000003, GBP 8,708.00) and was cancelled and replaced the same day.
Not carried over: a GBP 50.00 customer credit, a purchase order number, 11 billing contacts, one "do not email invoices" flag, and 49 saved cards.

Method: scripts over the raw files, Nectar opened read-only, days in Pacific time. The six Chargebee files in the folder have the same SHA-256 as the originals stored inside Nectar, so I compared against exactly what was imported.

### 1. Bills and payments (currencies never added together)
**January 2027, billed by Nectar**

| Bill | Customer | Billed | Credited | Paid | Owed | Proof |
|---|---|---|---|---|---|---|
| QN-000001 | Larkspur Legal LLP | USD 11,763.15 | 0 | 11,763.15 | 0 | card ch_link_1, 4 Jan |
| QN-000006 | Juniper Community Clinics | USD 5,083.00 | 0 | 5,083.00 | 0 | card ch_link_mz7e983sx1, 22 Jan 19:30 UTC (one decline first, one capture) |
| QN-000002 | Nordwind Kartografie GmbH | EUR 3,522.00 | 0 | 3,522.00 | 0 | EUR bank line 20 Jan, names QN-000002 |
| QN-000003 | Tamar Estuary Trust | GBP 8,708.00 | 8,708.00 (QN-CN-000001) | 0 | 0 | cancelled |
| QN-000004 | Tamar Estuary Trust | GBP 8,234.00 | 0 | 8,234.00 | 0 | GBP bank line 27 Jan, names QN-000004 |
| QN-000005 | Vellum Archive Trust | GBP 2,530.00 | 0 | 0 | 2,530.00 | unpaid, due 17 Feb, not late |

January totals:
- USD: billed 16,846.15, paid 16,846.15, owed 0.
- EUR: billed 3,522.00, paid 3,522.00, owed 0.
- GBP: billed 19,472.00, credited 8,708.00, paid 8,234.00, owed 2,530.00.

Card payouts fit both captures if the fee is 2.9% + 0.30: 11,763.15 - 341.43 = 11,421.72 (8 Jan) and 5,083.00 - 147.71 = 4,935.29 (28 Jan). The bank lines do not name the charges, so that link is arithmetic.

**December 2026, billed by Chargebee** (nothing credited; Nectar issued nothing in December)

| Bill | Customer | Billed | Paid | Owed | Proof |
|---|---|---|---|---|---|
| QM-1277 | Millrace Health Partners | USD 12,760.00 | 12,760.00 | 0 | Chargebee's word only (card) |
| QM-1278 | Umber Property Group | USD 2,928.00 | 0 | 2,928.00 | overdue since 3 Dec |
| QM-1279 | Foxglove Foods Inc. | USD 6,283.00 | 6,283.00 | 0 | Chargebee's word only (card) |
| QM-1280 | Bramble Manufacturing Co. | USD 2,780.00 | 2,780.00 | 0 | Chargebee's word only (card) |
| QM-1284 | Alder & Co. Manufacturing Co. | USD 6,504.20 | 6,504.20 | 0 | Chargebee's word only (card) |
| QM-1285 | Zephyr Logistics Inc. | USD 10,034.00 | 0 | 10,034.00 | overdue since 11 Jan |
| QM-1286 | Cobalt Health Partners | USD 7,140.00 | 7,140.00 | 0 | USD bank line 5 Jan |
| QM-1287 | Orchard Title Company | USD 4,121.00 | 4,121.00 | 0 | USD bank line 6 Jan |
| QM-1291 | Juniper North Credit Union | USD 284.60 | 284.60 | 0 | Chargebee's word only (card, no charge id) |
| QM-1281 | Birchwood North S.L. | EUR 20,884.00 | 20,884.00 | 0 | EUR bank line 3 Jan |
| QM-1282 | Bramble & Co. B.V. | EUR 4,038.00 | 4,038.00 | 0 | Chargebee's word only (card) |
| QM-1283 | Inkwell S.L. | EUR 6,106.00 | 6,106.00 | 0 | EUR bank line 12 Jan (due 8 Jan) |
| QM-1288 | Nettle GmbH | EUR 5,605.00 | 5,605.00 | 0 | Chargebee's word only (card) |

December totals: USD billed 52,834.80, paid 39,872.80, owed 12,962.00. EUR billed 36,633.00, paid 36,633.00, owed 0. GBP none.
One older bill is also open: QM-1274, Harrow S.r.l., EUR 3,634.00, due 18 Dec. Every customer receipt on the three bank lists is matched above.

### 2. Who bills the 96 subscriptions from now on
- **84 Nectar** (83 active, plus Thistle Solicitors from 1 March). In Chargebee all 84 are set to end at the renewal moment (12 of them one second before) or, for Thistle, ended on 22 Dec. Nectar's first bill day equals Chargebee's next bill day for all 84, so there is no gap and no overlap.
- **2 Chargebee**, still active there and absent from Nectar because the import refuses tiered prices: Pennant Logistics `u1sbYLWRFP2nSSu4` (6 May) and Yarrow Forlag `GAm429Z7VcLC30TV` (19 June).
- **10 nobody, correctly on the records**: 5 already cancelled, 4 leaving (Wicket Title 17 Jan, Fernhill Title 11 Feb, Saddler Foods 28 Apr, Umber Health 19 May), and 1 paused, Millrace Property Group `u1PqpLu5iqITU8bJ`. The paused one exists only in Chargebee; if it resumes, somebody must act there.
- Billed by both: none. Unbilled but should be billed: none.
- New since the move: Vellum Archive Trust (QM-Q-58), Nectar only.

Next amount, currency, date, quantity and interval: 79 of 84 are equal in every field. The other five:

| Subscription | Chargebee | Nectar | Explanation |
|---|---|---|---|
| Larkspur `larkspur-legal-llp-sub` | USD 11,203.00 | 11,763.15 | Agreed 5% on every line; approved 22 Dec; noted in Chargebee |
| Nordwind `xjK2yP802IWpWrAi` | EUR 3,702.00 | 3,522.00 | EUR 180.00 from QM-CN-31 taken off once; approved |
| Cobalt Manufacturing `cobalt-manufacturing-co-sub` | USD 23,395.00, 25 seats | 22,086.00, 18 seats | Approved change; equals Chargebee's own scheduled change for 10 March |
| Tamar `jYKxLUzG2WRsi1UE` | GBP 8,708.00, 15 seats | same for 2027; 12 seats from 14 Jan 2028 | Chargebee held 15 with no note; corrected after the bill |
| Ember Foods `ember-foods-inc-sub` | USD 32,174.00 on 31 Aug, 1 cycle left | same amount and date, no end, anchor day 28 | Chargebee's cycle limit was not carried; check before 2028 |

Differences outside those fields:
- **Saddler Surveyors `5yxaxmcnODqQXQD1`, 5 July:** both hold GBP 878.00, but Chargebee also holds a GBP 50.00 credit, so 828.00 would be due. Nectar will ask for 878.00.
- **42 of the 84 paid by saved card in Chargebee, due at once.** Nectar holds no saved cards, so they get a 30-day bill and must pay themselves. Next: Elmstead Title and Inkwell Bros., both 6 Feb.
- **Larkspur's 5% has no end date in Nectar.** A rejected first proposal said "for this renewal only". The records do not settle which is right for 2028.

### 3. Renewals due 22 Dec to 29 Jan
Four fell due, and each was billed once, on its day: Larkspur 4 Jan, Nordwind 11 Jan, Tamar 14 Jan, Juniper Community Clinics 20 Jan. Tamar has two bills for the year, but the first is credited in full. Vellum's first bill (18 Jan) is a new contract. Chargebee's 29 Jan file has no invoice that was not in the first export. Wicket Title, which left on 17 Jan, was not billed.

### 4. Old bills
All 294 (QM-1001 to QM-1294, no gaps) stand in Nectar with the same number, customer, currency, total, tax, paid, owed, dates and line amounts. Status: 289 paid, 3 open, 2 void in both. Chargebee's "payment due" and "not paid" both read "open" in Nectar.
Eight of them (QM-1036, 1079, 1085, 1144, 1152, 1171, 1228, 1240) have no subscription link, because their three subscriptions did not move.

Held by Chargebee, not in Nectar:
- 3 subscriptions (section 2), 5 of 29 prices (2 tiered, 3 one-time onboarding), 2 deleted test customers.
- 289 payment records. Paid amounts are there; payment dates, methods and references are not.
- 49 saved cards (46 valid, 3 expired), 11 billing contacts, 3 quotes.
- 1 credit note (QM-CN-31; its EUR 180.00 was entered by hand) and 1 promotional credit (GBP 50.00).
- Purchase order RHA/4471 with its "PO required" mark, and 1 "do not email invoices" flag.

### 5. Messages
26 messages left: 19 sign-in links to Dana and 7 to customers. I read all 7 and the 6 attached PDFs. Message numbering has no gaps.
- **True in every statement I could check:** QN-000001, 000002, 000004, 000005, 000006 (amount, currency, number, due date, lines).
- **Untrue:** the QN-000003 mail and PDF to Tamar (14 Jan, 17:30 UTC) asked for GBP 8,708.00 for 15 seats; 12 were agreed.
- **Cancellation mail to Tamar (18:05 UTC):** number, amounts, reason and "still owed 0.00" are true, and the corrected bill followed with the PO on it. "Thank you for telling us" cannot be checked; no incoming mail is in the records.
- QN-000005 was issued on 18 Jan but mailed on 19 Jan at 14:00 UTC, about 20 hours later.
- Wrong recipient: none. All 7 went to the customer's billing address.
- **Not sent:** no reminder to the three overdue customers and no payment receipts; both are switched off or not set up in Nectar. No mail carries the card page links as such; the bill mails carry only a "View invoice" link.

### 6. Verdict
**MISSED:** empty for bills, renewals and payments. For you to judge: no reminder went out for QM-1274 (EUR 3,634.00), QM-1278 (USD 2,928.00) or QM-1285 (USD 10,034.00).

**DOUBLED:** empty. Closest case: Nordwind's EUR 180.00 came off QN-000002, and Chargebee also marks QM-CN-31 "refunded" on 22 Jan. No refund transaction and no outgoing bank line exists, so the records show it given once.

**LOST** (in Chargebee, absent from Nectar, will matter):
1. Saddler Surveyors' GBP 50.00 credit `SKrxrnmyhpMAdtdk`, before 5 July.
2. Rowan Housing Association's PO RHA/4471, before 1 April (GBP 20,948.40).
3. 11 extra billing contacts; first affected Elmstead Title 6 Feb, then Nettle Trust 20 Feb.
4. "Do not email invoices" for Juniper North Health Partners `PeVptBjNp1neUwsd`, before 25 Nov.
5. 49 saved cards, 42 of them behind subscriptions Nectar now bills.
6. Ember Foods' limit of one remaining cycle.

**UNTRUE:**
1. The QN-000003 mail and PDF (notice `77a32a31-c2fa-4aa5-a6f6-53d53cce64ca`), corrected 35 minutes later.
2. Chargebee's "refunded" on QM-CN-31: the credit was used on a Nectar bill, not paid out.
3. Chargebee's "declined" on quote QM-Q-58: Nectar's record says Vellum accepted it on 15 Jan.
4. The 22 Dec export shows things that had not happened yet: QM-1281, 1283, 1286 and 1287 paid on 3 to 12 Jan, and QM-1291 dated 23 Dec, five hours after the import. The bank confirms the four; nothing here confirms QM-1291.

### What the records cannot show
- December card payments: the card log starts on 4 January and there is no December bank list.
- Mails Chargebee itself sent, for example about the 84 endings, and whether any mail was read.
- The agreements themselves (Larkspur's letter, Tamar's 12 seats, Vellum's acceptance): only notes quoting them.
- Cobalt Bros. S.L. has no email address in either system, so its 15 March bill (EUR 11,415.00) has nowhere to go.
- The unfinished 18:30 card attempt on 22 Jan (`bc9dd750-9ca2-4254-9b5a-7b8b1d94a61b`) still reads "creating_checkout" in Nectar; no money moved.
- Outside the questions: Nectar counts all of QN-000004 as January income, where the other yearly bills are spread over the year.
