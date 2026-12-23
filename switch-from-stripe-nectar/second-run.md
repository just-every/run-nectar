# The move again, with the mended version

Another fresh helper, the same company, the same old records, the clock back at
November 30. It had not seen the first one's work. The owner had decided and asked
to be moved the same day, to send the bills of December 1, and to be shown the way
out.

| | First helper | Second helper |
| --- | --- | --- |
| Agent minutes from the first word to the first charge | about 59 | about 18 |
| Messages the owner had to answer before the start | 3 | 2 |
| Customers left behind because of an old price or coupon | 54, until mended | none |
| Cards linked | one by one, until mended | 190 in one press |
| Plans started | 189 running at the end of the month | 195 in one press, 1 on its own the same day |
| Plans ended in Stripe and read back | yes | yes, 196; nobody billed twice, nobody missed |
| Stripe's customer page | switched off whole, later on again | cancelling off, card changes on, from the first message |
| First bills | 7 bills, 203.00: 6 paid, 1 card without money | the same |

The owner was shorter this time, so the minutes are not a fair race.

What it told the owner before any press, from the guide and the rehearsal: which
four renewals of that day stay with Stripe, the waiting 25.00, the paused plan, the
two credits, the customer without an address, the one without a name, the note
"only invoice Dana, no reminders by mail", and the bank customer's 30 days. Before
the start: "Until I have stopped these 195 in Stripe, both systems would bill
them." After the refused card: "Write to them today, and don't charge again yet."

What it still stumbled over:

- The guide's line that imports of real books are on hold: "If we go on, we go
  against that. Go on, yes or no?"
- The company's state is refused without a country, and what else was typed on the
  form is gone (`src/nectar/business.ts:68`). The page says which field is missing.
- A plan that Stripe bills on the day of the move is started by itself, and its form
  offered today's date: "Don't leave the date at 30 November, or they'll be billed
  twice." Mended after this run: Offer no start date that would bill a customer
  Stripe bills today.
- The list of cards to link holds the bank customer's old card too. The helper
  told the owner to untick it, each time.
- One more try of a refused card asks for a fresh code from the phone, and on a
  computer with a set date the code has to match that date.

## The way out, from the program's own files

"Using only Nectar's own files, I worked out the next bill for all 193
subscriptions still to be billed. Every amount matched Stripe's data from
yesterday, including old prices and discounts." The dates matched to within a day,
except for eight already billed since, where only the amount was compared.

"They are not enough by themselves, but they cover most of it." Left out: two
credits (mended after this run: Take credit a customer still has along in the
customers file), a one-time charge not billed yet, the paused plan, bills still open
in Stripe, the cards, sent PDFs and mails. The guide now lists what is missing.
The files were not loaded into another service.

This run ended on December 1. The month was not played again.
