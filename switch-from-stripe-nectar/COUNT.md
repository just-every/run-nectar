# Larkfield Checklists Inc.: count of December 2026

Counted from the records in /root/count only. The store sets the company's day to America/Denver, so all days are Denver days. Amounts are cents unless a $ is shown.

## Totals

| What | Count | Cents |
|---|---:|---:|
| Expected from Stripe's side (see below) | 157 bills, 156 customers | 895,385 |
| Bills issued by Nectar in December (INV-000001 to INV-000161, no gap in numbers) | 161 | 903,556 |
| Credited (INV-CN-000001 to 000003) | 3 | 8,700 |
| Billed net | 158 bills (one of them for 0) | **894,856** |
| Bills made by Stripe in December | 0 | 0 |
| Paid by card, against Nectar bills | 156 charges | 855,356 |
| Paid by bank, against Nectar bills | 1 (Piney Vets, 22 Dec) | 39,500 |
| Still open on December bills, 31 Dec | 0 | **0** |

Expected against billed: 895,385 + 3,871 (plan change) - 1,500 - 2,900 (credits held at Stripe) = 894,856. Agrees to the cent.

Money outside December's bills, not in the totals above:
- 30 Nov: Stripe charged 5 of its own November bills, 25,520 (Foxglove Dental 2,500, Orchard Cafe 7,900, Ember Joinery 4,900, Orchard Couriers 7,900, Alder Yoga 2,320).
- December: Stripe's own retries collected 2 old November bills, 10,800 (Dapple Workshop 7,900 on 3 Dec, Mesa Workshop 2,900 on 6 Dec).
- 10 Dec: Piney Vets paid its November Stripe bill by bank, 39,500.
- Still open at Stripe from November: 21,600 on 4 bills (Alder Workshop 2,900, Gable Workshop 2,900, Jasper Workshop 7,900, Piney Workshop 7,900).

How the expectation was built: 201 subscriptions were live at the change on 30 Nov. 161 had a renewal or trial end with a card in December (916,985). Four of those (21,600) are taken off because Stripe ended the plans after the last failed retry, before the renewal day: Alder Workshop 9 Dec, Gable Workshop 11 Dec, Jasper Workshop 12 Dec, Piney Workshop 14 Dec. That leaves 157.
Expected to bill nothing: 3 trials without a card (Piney, Lantern, Hollow Studio); 3 customer cancellations (Mesa Cafe 2 Dec, Hollow Joinery 11 Dec, Kiln Couriers 14 Dec); 1 paused (Piney Roofing); 33 yearly plans that renew in 2027. None of these 40 was billed, charged or mailed.

## Differences

| Customer | Date | Cents | What the records say | Explanation |
|---|---|---:|---|---|
| Foxglove Cafe | 17 Dec | +3,871 | Stripe: one Team plan, 2,900. Store: INV-000053 2,900 plus INV-000083 3,871. Both charged. | Plan change Team to Business on 17 Dec. (7,900 - 2,900) x 24/31 days = 3,871. Correct if the customer asked for it; the request itself is not in the records. |
| Alder Vets | 7 Dec | -1,500 | Expected 2,320. INV-000026 is 820, charged 820. | $15.00 credit. The store's copy of the Stripe export has balance -1500. Right. |
| Jasper Dental | 28 Dec | -2,900 | Expected 2,900. INV-000152 is 0, no charge, no mail. | $40.00 credit (export balance -4000). 2,900 used; the other 1,100 is set for 26 Jan 2027. Right. |
| Quarry Studio | 4 to 9 Dec | 0 net | INV-000019 2,900 (4 Dec), credited 7 Dec, replaced by INV-000036 2,900 (7 Dec), charged 9 Dec. | The first collection ended "uncertain"; Stripe holds no payment intent for INV-000019. Charged once only, 5 days late. |
| Hollow Cafe | 1 to 21 Dec | 0 net | INV-000002 2,900, card declined 1 Dec. Credited and replaced by INV-000099 2,900, charged 21 Dec. | Charged once only, 20 days late. |
| Alder Workshop | 18 Dec | 0 net | Stripe ended the plan 9 Dec. Store issued INV-000085 2,900 on 18 Dec, tried the card (ch_Lk027642, declined), mailed the bill, then credited it (INV-CN-000002). | **Error, put right the same day.** The store had not learned that Stripe ended the plan. No money moved, but the customer has a mail asking for $29.00. |
| Cedar Vets | 11 to 23 Dec | 0 | INV-000050: declined 11 Dec (expired card). New card at Stripe 22 Dec, charged 23 Dec. | One bill, one successful charge. |
| Piney Vets | 9 to 22 Dec | 0 | INV-000039 39,500, 5 seats, due 8 Jan 2027. Bank 22 Dec 395.00. | Bill, 30-day terms and bank agree. The other 395.00 of 10 Dec is for November, not a double. |
| 85 bills | all month | 0 | Issued and charged later than Stripe's renewal day: 66 by 1 day, 19 by 2 days (INV-000085 included). | Bill runs were made only on some days (none on 3, 5, 6, 8, 10, 12, 13 Dec and so on). Service periods are right, amounts not affected. |
| Mesa Joinery, Alder Cafe, Piney Couriers, Foxglove Dental | 16, 22, 26, 26 Dec | 0 | Stripe's period ends 16, 22, 26, 26 Dec shortly before midnight. Store starts the next period 17, 23, 27, 27 Dec. | The store kept the original sign-up day. One day later than Stripe in Denver time. Amounts right. These four are among the 85. |
| Tamarack Brewing | 14 to 28 Dec | -9,400 at Stripe | INV-000031 7,900, charged 7 Dec. Dispute du_Lk027537 opened 14 Dec: 7,900 and a 1,500 fee taken. Won 28 Dec. | Store has no trace of the dispute. Stripe shows no entry giving the 7,900 back by 31 Dec. |
| Dapple Workshop | 3 Dec | 7,900 | Stripe: LK00173-0009 paid (ch_Lk027138). Store: open, 7,900 owed. | Old November bill collected by Stripe after the export. Store not updated. |
| Mesa Workshop | 6 Dec | 2,900 | Stripe: LK00185-0006 paid (ch_Lk027198). Store: open, 2,900 owed. | Same. |
| Piney Vets | 10 Dec | 39,500 | Bank: "PINEY VETS INV NOV STRIPE" 395.00. Stripe: LK00106-0018 paid (marked 14 Dec). Store: open, 39,500 owed. | Same. |
| Orchard Cafe, Ember Joinery, Orchard Couriers, Alder Yoga | 30 Nov | 23,020 | Stripe billed and charged LK00166-0011, LK00167-0011, LK00168-0011, LK00196-0005 after the export. Not in the store. | Period 30 Nov to 31 Dec. Nectar's next bills start 31 Dec, so there is no double billing and no gap. Only the history is missing. |
| Piney Roofing | - | 0 | Stripe: sub_Lk019961, Team monthly, active, collection paused with no end date, no cancellation planned. Store: customer and 5 old bills, but no subscription. | Refused at import (first import file: 1 rejected). Rightly not billed, but the plan lives only at Stripe. |

## Money, checked charge by charge

- 156 successful charges carry a Nectar bill number: one per bill, none twice. For all 156 the amount, customer, card owner, the customer's current default card and the store's payment and allocation agree.
- Every card payment in the store has its charge at Stripe. The one bank payment has its line in the bank file and in bankTransfers.json.
- Every bill is paid or credited in full, apart from the bill for 0.
- Nine customers have two successful charges since 30 Nov. All explained: 5 have a November Stripe bill of 30 Nov and their December bill (Foxglove Dental, Orchard Cafe, Ember Joinery, Orchard Couriers, Alder Yoga); 2 have a retried November bill and their December bill (Dapple Workshop, Mesa Workshop); Foxglove Cafe has the plan change; Ridge Cafe has two plans (INV-000086 7,900 and INV-000157 2,900).
- Three failed Nectar charges (Hollow Cafe, Cedar Vets, Alder Workshop) are all recorded as declined in the store.

## Payouts against the bank

- All 19 Stripe lines in the December bank file match a Stripe payout by number, amount and date: **843,720**. No payout is missing in the bank and no bank line lacks a payout. November's 32 lines match too.
- Each of these payouts equals the sum of its own balance entries.
- The two other December bank lines are Piney Vets, 39,500 each. Bank total for December: 922,720.
- Stripe balance: 24,630 on 1 Dec + charges 866,156 - card fees 29,842 - dispute 9,400 - payouts created in December 835,925 = **15,619** on 31 Dec. That is 5 charges of 30 and 31 Dec not yet paid out (25,019) less the dispute (9,400).
- 866,156 = 855,356 (Nectar) + 10,800 (Dapple and Mesa Workshop).
- The dispute's -9,400 has been "available" since 14 Dec but is in no payout. It will reduce a later payout unless Stripe returns the money.

## Moved data, compared field by field

- Customers: 241 at Stripe, 241 in the store. Addresses and currency agree for all. Names and e-mail addresses agree except two blanks at Stripe that were filled in by hand in the store: Basalt Cafe (no e-mail at Stripe, now basalt.cafe@example.com) and cus_Lk021892 (no name at Stripe, now Piney Joinery). Nothing in the records proves these two entries. Both customers were billed, mailed and charged successfully.
- Subscriptions: 242 at Stripe, 241 in the store. Plan, quantity, start day, trial end and collection method agree for all 241.
- Prices: all 6 agree, including the deleted plan_LkBusiness49 and the retired price_LkTeam19.
- Discounts: all agree in kind, amount and customer, including the deleted coupon NONPROFIT25. One date differs: Gable Dental, half price, 8 Sep to 8 Dec at Stripe, 18 Sep to 18 Dec in the store. No effect: three half-price bills at Stripe, full price 2,900 on 18 Dec in both readings. Gable Couriers' half price ended 20 Dec, full price 7,900 is right.
- Credits: 1,500 and 4,000, both carried over (entered by hand).
- Planned ends: 4 customer cancellations, all kept (Nimbus Print Shop 15 Nov 2027 and the three of December).
- Bill days: agree, apart from the 4 one-day shifts above. The plans billed on the 31st have day 28 in one field but the right date in billing_anchor_date; the bills used 31 Dec to 31 Jan.
- Payment terms: Piney Vets 30 days, kept. Purchase order PO-2207 (Cedar Yoga) is on its bill.
- Double billing later: all 34 Stripe plans still active, other than Piney Roofing, are set to end at their period end, so Stripe will not renew them.

## Mail

- 160 mails for 161 bills, one mail per bill, always to the address in the store. The only bill without a mail is INV-000152 (Jasper Dental, 0 cents; the store holds it as "blocked").
- Every amount in the 160 mails and attached PDFs equals the bill.
- Two mails for one service period: Quarry Studio (INV-000019 at 09:00 and INV-000036 at 10:00 on 7 Dec, each saying $29.00 is owed) and Hollow Cafe (INV-000002 on 1 Dec, INV-000099 on 21 Dec, whose text says it replaces INV-000002). Quarry Studio's first bill was mailed 3 days after issue and credited in the same hour. No mail announces any of the three credits.
- Mailed but should not have been: Alder Workshop (INV-000085, 18 Dec, plan already ended 9 Dec).
- Nobody else was mailed wrongly: no mail to ended, paused or cancelled customers or to the trials without a card.
- 57 mails went out later than the bill's issue day: 1 day (12), 2 days (11), 3 days (33), 5 days (1, Alder Cafe).

## Missed

None found for December bills: every bill Stripe's side calls for was issued, for the right cents, and paid.
How I looked: expected day and cents per subscription from Stripe alone, compared with the store by subscription and again by customer.
Not December bills, but left lying: 21,600 of November bills still open at Stripe (4 customers, plans ended), and 7,900 of a won dispute not yet returned.

## Doubled

None found in money: no customer was charged twice for one period, in one system or across both.
How I looked: charges per bill, charges per customer since 30 Nov, Stripe bills made after the change (none after 30 Nov), overlap of the last Stripe period with the first Nectar period.
Doubled on paper only, then credited: Quarry Studio (INV-000019 / 000036) and Hollow Cafe (INV-000002 / 000099).
One bill that should not exist: Alder Workshop INV-000085, credited the same day.

## Lost

1. Piney Roofing's paused subscription is not in the store. If the customer resumes, Nectar will not bill it; Stripe would.
2. Four Stripe bills and charges of 30 Nov, 23,020 cents, made after the export, are missing from the store's history.
3. The note on Kiln Joinery at Stripe, "please only invoice Dana, no reminders by mail", is not on the customer in the store (only inside the raw import data). No reminder was sent in December.

## Untrue

1. Store says three old bills are open; Stripe or the bank says paid: Piney Vets LK00106-0018 39,500, Dapple Workshop LK00173-0009 7,900, Mesa Workshop LK00185-0006 2,900. Together **50,300** shown as owed that is not owed.
2. Store knows nothing of the Tamarack Brewing dispute (7,900 plus 1,500 fee, opened 14 Dec, won 28 Dec). It shows a plain paid bill while Stripe still holds back 9,400.
3. Store's last recorded state is "active" for Piney Studio, Lantern Studio and Hollow Studio. Stripe ended them on 5, 9 and 13 Dec (trial over, no card). The store's own bill run skips them with "trial ended without a payment method", so nothing was billed.
4. From 9 to 18 Dec the store still held as active the plans Stripe had ended: Alder, Gable, Jasper and Piney Workshop. Entered on 18 Dec with the right earlier dates.
5. Service periods of three bills are recorded as one day: INV-000036 (7 to 8 Dec; the bill text says 4 Dec to 3 Jan), INV-000083 (17 to 18 Dec; pays to 10 Jan), INV-000099 (21 to 22 Dec; text says 1 to 31 Dec). As a result INV-000036's revenue is all placed in December, where the bill it replaced put 281 cents in January.
6. Six bill mails of 1 Dec (INV-000001, 3, 4, 5, 6, 7) say "Balance owed USD 29.00", though the card was charged at the same recorded minute. Later mails say "Paid".
7. The "View invoice" link in all 160 mails points to http://127.0.0.1:8787, an address no customer can open. The attached PDFs are fine.

## What I could not check

- Whether customers asked for the plan change (Foxglove Cafe) and the cancellations. No incoming mail is in the records.
- The two credits against today's Stripe data. Stripe now shows balance 0 for both customers and has no event for the change; the proof is the store's copy of the export.
- When and how the customers were told of the move, and whether mails arrived. Only sending is recorded.
- Whether Stripe will return the 7,900 (and the 1,500 fee) of the won dispute. No entry by 31 Dec.
- The bank account beyond incoming lines: the file has no balance, no outgoing payments and nothing after 30 Dec.
- Sales tax. The store says none is due, on the accountant's word; Stripe charged none either.
- Exact clock times inside the store, since created_at means nothing here. Order within one day is taken from the store's sequence numbers.
