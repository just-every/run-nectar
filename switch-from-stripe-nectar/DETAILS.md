# A company leaves Stripe Billing with its customer portal for Nectar

An invented company, invented people, addresses at example.com. Stripe, the mail
service, the bank and the cards were stand-ins at the network edge. The clock
was moved from November 30 to December 31, 2026. One company shows ways it can
go, not a rate.

**The company got from its old records to money in the bank. In December nobody was
missed, nobody was charged twice and no money was lost: 158 bills, 8,948.56 after
credits, all paid.** One customer was sent a bill of 29.00 for a plan Stripe had
already ended (credited the same day), two bills were replaced and paid 5 and 20
days late, and four old Stripe bills of 216.00 stay unpaid in Stripe, as they would
have.

Files: `should-be.md` (written before the move), `expected.csv` (every bill it
expects), `bills-december.csv` (every bill of the store), `sent.csv` (every mail),
`COUNT.md` (the independent last count), `letters-to-the-owner.md`,
`second-run.md` (what another fresh helper met with the mended version).

## The company and its old records

Larkfield, online software. 241 customers in Stripe: 180 paying, 14 in trial,
6 past due, 41 who left. Two plans (Team 29.00 a month or 290.00 a year,
Business 79.00 or 790.00), two old prices that are archived or deleted and still
paid by 54 customers, coupons (percent, repeating, one that is deleted), one
customer who pays by bank transfer with 30 days, one paused, one without an
email address, one without a name, credits, an extra item waiting for the next
bill, a disputed and a refunded charge in the past.

The records were written before the helper started, in the shapes of Stripe's
public OpenAPI description (read from its public repository). What that text
settled: a price list returns only active prices unless asked; deleting a plan
or coupon leaves existing subscribers on it; a subscription list leaves out
canceled ones; at most 100 rows a page; at most four levels of expansion; events
are kept for 30 days.

Stripe's documentation site could not be opened from the test machine. Read only
as search summaries: canceling and the portal's cancellation page, pricing,
data migration and card export, the import toolkit. Assumed: a deleted price
answers 404 when read by id; the portal's Renew button; the column names of the
dashboard's CSV files; a 15.00 dispute fee.

## What was used as the start

The branch that rehearses a whole Stripe move with one command. It builds and
typechecks on the start commit; its one commit is the first of this branch.

## How the helper was connected

The helper was a fresh agent with the company's facts, its files, the public
address of the repository and the owner's sentences. It worked through the local
development sign-in as a member with the Accountant role (Finance on the day of
the move), over the documented API, on the same machine. That is the shortest
honest local step, not the way a hosted company would connect an agent.

## The month, against the table written before

| Up to | Should be billed / paid | Was billed / paid |
| --- | --- | --- |
| Dec 7 | 2,293.50 / 2,264.50 | the bills equal; 29.00 less paid: one charge was cut off before Stripe received it (Quarry Studio), charged on a new bill later |
| Dec 14 | 4,854.40 / 4,401.40 | equal, after one wrong bill of 29.00 was credited (Workshop customer whose plan Stripe had ended) |
| Dec 21 | 7,417.16 / 6,993.16 | equal, after 20 approved bills of which 19 had gone out were finished |
| Dec 28 | 8,944.56 / 8,944.56 | equal |
| Dec 31 | 9,203.76 / 9,203.76 | equal, by customer and by cent |

(Both columns count the five bills of November 30 that Stripe still sent, 255.20 in
all. Without them the last line is the 8,948.56 above.)

Events played: a card without money (paid when tried again), an expired card
(the customer gave a new one on Stripe's page; the same bill was charged on it),
a dispute (answered in Stripe), an upgrade in mid-month (38.71 for 24 of 31
days), a customer who pays by bank, four overdue customers whose plans Stripe
ended, a connection cut in the middle of a charge.

## Coming from Stripe Billing with its customer portal

Steps of the move:

1. Install Nectar, declare the business, the time zone and the tax. The rehearsal
   refuses to start before the tax is declared.
2. Give the helper a restricted Stripe key that only reads.
3. `node scripts/stripe-move.mjs` copies the account and rehearses the whole move:
   for each customer the first bill in Nectar beside the one Stripe would send.
   Clear every difference or decide to leave that customer in Stripe.
4. Switch off cancellation and renewal in Stripe's customer portal, keep card
   changes on. A customer could otherwise take back a planned end and be billed
   by both.
5. Import, approve, and let each customer change over on their own renewal day.
6. End every moved subscription in Stripe at the end of its paid period
   (`cancel_at_period_end`), by a key that may write subscriptions, and read each
   one back. Then link the saved cards in one step.
7. Each day bills are due: Billing, Month, Prepare draft, Approve, Finalize (again
   while bills wait), then Card charges: tick and press once.
8. Compare a week later with Stripe's own list and the bank account.

What does not come along:

- Stripe's old invoices stay in Stripe (Nectar keeps a read-only copy of what it
  read). Invoices open there are collected there; a paused subscription is refused.
- The customer portal: changing a card, cancelling and seeing bills. Real cards are
  still changed on Stripe's page.
- Automatic charging, automatic retries and mails about failed cards for real
  cards. Somebody presses.
- Terms of payment of single customers are named, not carried over.
- Credits a customer has left in Stripe are entered by hand.
- Disputes stay in Stripe and are answered there. Without a public address for
  Stripe's messages Nectar does not hear of them.

What only the owner can do: decide on tax, make and hand over keys, approve the
import and the first bills, press the charges, answer a dispute in Stripe, tell
customers.

Minutes. The helper: 36 before the yes, 23 for the day of the move, 82 in the
four weeks after (26 of them for an update). About 141 in all. The owner, by
count of pages and presses: some 30 on the day of the move, 2 to 4 on each of
24 bill days, so about an hour and a half in the month. The owner's minutes are
an estimate.

The way back:

1. Finish all open bills in Nectar and charge them.
2. Download customers, subscriptions, invoices and payments under More, Exports.
3. Plans still running in Stripe with a planned end (here 32 yearly ones of 189) can
   be kept: take the end back.
4. Set up the others again in Stripe or elsewhere from `bill_day`,
   `billed_through`, price and discounts. Cards are still in Stripe.
5. Compare the first month of the new service with Nectar's preview, by customer.
6. Stop pressing in Nectar and keep a full export of it.

Tried twice. In the month's last days the helper had to make its own files, because
Nectar's downloads were not enough; from those a second program worked out 157
January bills, 7,546.85, the same customer, day and cents as Nectar's own preview.
After the downloads were mended, another helper got the right next bill for all
193 plans from them alone (`second-run.md`). No file was loaded into another
service.

What going back would lose, from the store on December 28: the month's 156 bills and
which payment settled which, one plan change, one remaining credit of 11.00, two
corrected customer records, and 157 of 189 plans, which have ended in Stripe and
would have to be made again. Cards, card payments and older bills are in Stripe.

## Where Stripe Billing is better

- It charges, tries again and writes to the customer by itself, every day.
- Customers change cards, cancel and find old bills on its page, on any phone.
- It knows of a dispute in the same second and holds the evidence form.
- It is always on. Nectar on one computer is not, and hosting is another step.

The honest advice is to stay, for a company that wants nobody to press anything,
whose customers cancel and change cards themselves all day, or whose bills are
nearly all by card with no special terms. Nectar's own guide still says that
imports of real books are on hold. Moving makes sense for a company that wants
its own books, prices and records, has somebody who looks each day, and would
like to save Stripe's billing fee (about 0.7 percent, from a search summary).

## The stops, worst first

Mended, each in a commit of its own (find it by its first words):

| What stopped or misled | Commit |
| --- | --- |
| Customers on archived or deleted prices and coupons (54 of 200) could not be moved | Move customers on archived or deleted Stripe prices and coupons |
| 189 cards to link and charge one by one | Link many saved cards and charge a list of bills with one yes |
| A new card could not pay the bill the old card was refused for | Charge a customer's new card for a bill whose first card was refused |
| A charge that Stripe never received blocked its bill for ever | Offer a bill again when Stripe never received its charge |
| Nectar billed a customer whose plan Stripe had ended for not paying | Say that Stripe already ended an overdue customer |
| 19 of 20 approved bills went out and the page said "Saved." | Say which approved bills still wait when a run is only partly issued |
| An owner alone could not change a customer's plan in mid-period | Let an owner without a second approver change a customer's plan |
| No change between a plan with seats and one without | Change a customer between a plan with seats and one without |
| Subscriptions could not be downloaded by a company this size, nor with price, interval and discount | Let a company of any size take its subscriptions along |
| Downloads gave day 28 for the 29th to 31st and left out terms, purchase order, Stripe customer and payments | Give another biller the true bill days, terms and payments |
| The customers file left out credit not yet used | Take credit a customer still has along |
| A plan renewing on the day of the move was offered that day as its start: billed twice if pressed | Offer no start date that would bill a customer Stripe bills today |
| The rehearsal ran for minutes and then failed for want of a tax decision | Refuse a move rehearsal before the company has declared its tax |
| Bills that renew near midnight were matched to the wrong day across a clock change | Match a Stripe bill that renews near midnight |
| Stripe's messages about its own bills failed again and again | Answer Stripe events about bills Stripe Billing sent |
| The month offered was not the one with bills due | Offer the month whose bills are due |
| Bills could carry an internal note from Stripe as the customer's name | Tell the owner whose bill would carry an internal Stripe note |
| A customer with 30 days would have got bills due at once | Tell the owner whose Stripe bills have other days to pay |
| A credited bill counted as paid | Count only paid bills as paid |
| A customer was past due on the very day of the bill | Do not call a customer past due on the day the bill is due |
| A refused card gave no reason; the page said it could never be charged | Say why a card was refused; Stop telling the owner that a refused bill can never be charged |
| No monthly recurring revenue after a move | Show a moved company's monthly recurring revenue |
| The guide did not say that customers can take back a planned end | Say that customers can take back a planned cancellation |

Not mended, with the place and the smallest cure:

1. Real cards are charged, retried and changed only by hand (documented limits).
   Large. A real owner misses a day sooner or later.
2. A dispute or refund made in Stripe reaches Nectar only by a public webhook. On
   a private installation the receivables page keeps showing the bill as paid.
   Cure: ask Stripe for disputes and refunds of the linked customers when Card
   charges opens, as is done for saved cards.
3. `docs/move-in.md:5` says that imports of real books are on hold. The helper
   first advised against moving because of it. The owner needs one sentence on
   what has to happen before it is lifted.
4. The local app starts only with `MAIL_PROVIDER="development"` (the installed
   command-line package, `onboarding/operator-settings.mjs`). A company that runs
   it locally with real mail cannot restart without changing that word. The
   first restart took the company off the air until the word was changed.
5. A price becomes "per seat" for everybody when one customer has two of it
   (`src/nectar/movein/stripe.ts:212`). Bills are right; the words on them differ.
   Cure: decide by customer, or say it in the preview.
6. The page after every press says "Saved." (`src/nectar/http.ts:125`), also after
   189 cards were linked. Cure: let the action return its own sentence.
7. Payment terms of a single customer may be 15, 30, 45 or 60 days and are not
   carried over by the import. The rehearsal now names the customer.
8. A credit given to a customer can be used on a bill only through the API
   (`balance.apply`); the page has no button.
9. Card charges keeps listing a charge with an unknown answer although its bill
   was credited, under the words "still owed" (`src/nectar/ui/card-charges.ts:43`).
   The unknown is rightly kept; the words are wrong for a credited bill.
10. No plan ends by itself after failed cards. Stripe did that. It has to be decided
    and pressed.
11. A price exception for one customer needs a second approver, also for a company
    with one owner. That is a written house rule (GOV-002 in `API.md`) and was left.
12. Trials without a card end by the daily job. Under the moved clock that job did
    not run, so they stayed listed as running and counted 137.00 in the monthly
    recurring revenue. No bill was made for them.
13. Old Stripe bills keep the state they had when they were read. Three that were paid
    in Stripe in December (503.00) are still shown as open in the moved history.
    Cure: read the open ones again when the move is checked a second time.
14. The "View invoice" link in a bill mail points to the local address on an
    installation without a public one. The attached PDF is fine. The link is being
    mended elsewhere.
15. The bill for a plan change and a one-time bill name one day as their period; the
    line of the plan change has the right one, and so has its revenue
    (`src/nectar/plan-changes.ts:67`).
16. The first press on Charge saved cards comes after the bill mails: six mails of
    December 1 say 29.00 is owed for bills paid minutes later.
17. The form for the company's address loses what was typed when the country is
    missing (`src/nectar/business.ts:68`).
18. A long company name is cut off in the side bar (`public/nectar.css`, `.brand span`).

## What was told to the owner that was not true

- "Stripe stops trying once their subscriptions end (17 to 22 December)" and that the
  overdue customers' December bills would follow. Stripe had ended the plans on
  December 9 to 14. One bill went out wrongly and was credited.
- Customers were sent to a Stripe page to change their card which the helper had
  had switched off. Two people wrote back. It was switched on again for cards only.
- "Nectar can't charge that bill again": true for that version only.
- That the 94.00 of the dispute had been taken from the bank transfer. It had not;
  the helper corrected itself a week later.
- Pages: "68 paid" counted a credited bill; "Saved." after 19 of 20 bills; a new
  payment "cannot be created" beside the offer to make one. All three are mended.
- The owner believed the dispute was answered; Stripe showed no answer. The helper
  found it before the deadline.
- Stripe's fee of 0.7 percent was given from memory, and said to be so.
- One customer's note at Stripe ("only invoice Dana, no reminders by mail") was named
  to the owner on the first day and never entered. No reminder was sent.

## What an agent can do now that it could not

Move customers on retired prices and coupons; link all saved cards and prepare one
list of charges for a single yes; read why a card was refused and try a new card on
the same bill; tell an unsent charge from an unknown one; change a plan in
mid-period for a company with one owner; read which approved bills still wait;
hand over files that another service can bill from.

Undo: every change is code, guide or test. No migration, no new dependency, no
setting. Each commit can be taken back on its own; later ones that touch the same
page are the card charges (four commits) and the downloads (two).

## Not tried

A hosted installation, a public address, webhooks from Stripe, customers' own pages
for real cards; the daily jobs under the moved clock; a customer who presses Renew
in the old portal after the move (the table expected it; cancelling and renewing were
switched off there); loading the files into another service; more than one month;
refunds. The stand-in for Stripe booked no money back for the won dispute, so the
94.00 in the count is a gap of the stand-in.
