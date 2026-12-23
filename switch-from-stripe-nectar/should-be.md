# What should be true, written by hand before the helper started

From the old records alone (`expected.csv` has every bill). Days are Denver days.
"To pay" is after the credit a customer already had. Sent by whom does not
matter here: each line must be billed once, by one side.

| Up to | New bills | To pay | Paid by then | Still owed of these | What else is true |
| --- | --- | --- | --- | --- | --- |
| Mon Dec 7 | 39 | 2,293.50 | 2,264.50 | 29.00 (27) | The first 4, on Nov 30, are Stripe's. 2 old Stripe bills get paid there: 79.00 (301, Dec 3), 29.00 (304, Dec 6). No bill for 204: its trial ended Dec 5 without a card |
| Mon Dec 14 | +35 | +2,560.90 | 4,401.40 | 29.00 (27), 395.00 (95), 29.00 (102) | 95 pays its old November Stripe bill, 395.00, by bank on Dec 10. 179's bank takes 79.00 back on Dec 14, fee 15.00. Stripe gives up on 300, 302, 303 and 305 between Dec 9 and 14: they end there and owe nothing new |
| Mon Dec 21 | +46 | +2,562.76 | 6,993.16 | 395.00 (95), 29.00 (102) | 27's card works again from Dec 20. 25 moved up from Team to Business on Dec 17: 50.00 x 24/31 = 38.71 more, then 79.00 a month |
| Mon Dec 28 | +37 | +1,527.40 | 8,944.56 | nothing | 95 pays by bank on Dec 22; 102 gives a new card on Dec 23 |
| Thu Dec 31 | +5 | +259.20 | 9,203.76 | nothing | 162 bills, one of them the upgrade |

Never billed in December: 12, 47, 90, 133 (they cancelled), 115 (paused), 204, 208, 212
(trials without a card), 300, 302, 303, 305 (ended for not paying), and the 41 who left.

Special bills: 5 pays 104.00 on Dec 26 (79.00 and the 25.00 onboarding call). 9 pays nothing
on Dec 26 and keeps 11.00. 100 pays 8.20 on Dec 5. 17 has two subscriptions: 79.00 on Dec 18, 29.00 on Dec 29.
6 loses its half price on Dec 8, 86 on Dec 20; 26, 46 and 66 keep it until January and February.
44 keeps the deleted 49.00 plan, and the 53 others on the two old prices keep theirs.

Not billed twice: 37 presses Renew in the old portal on Dec 12, so Stripe would bill it again on Dec 24.

Cards: 27 fails on Dec 1 (short of money), 102 on Dec 11 (expired). Nobody else has to enter a card.
Nobody without an address (21) gets mail; 50 asked for no reminders by mail; 62 wants PO-2207 on its bills.
