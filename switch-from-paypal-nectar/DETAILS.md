# From PayPal subscriptions and a members list in a sheet to Nectar

**Yes, the company got to money in the bank, after two mends and with a person
pressing for every list of cards: of 247 payments due ($11,073.00), 246 were paid
once and right to the cent, one ($39.00, a declined card) is still open, and
nothing was doubled or lost.** Nine payouts, $4,735.07, reached the bank and agree
with the charges less fees.

On the start version the helper advised against the move. It went ahead when card
payments could start on each member's own day (a179161) and be confirmed from a
list (f7b4c6c).

One invented company, one month (4 January to 3 February 2027, on a moved
clock). It shows ways this can go, not a rate. PayPal, Stripe, mail and bank were
stand-ins at the network edge; no real card was ever charged.

The other files here: `COUNT.md` (what should be true, and what was),
`MESSAGES.md` (what the helper told the owner), `SENT.md` (what went to members),
`OLD-SERVICE.md` (what was read about PayPal and what was assumed).

## Facts for "Coming from PayPal subscriptions and a members list in a sheet"

### The steps of the move

1. **Compare the sheet with PayPal's payments.** Save PayPal's activity report
   for the last two months. The report, not the sheet, says who pays, how much
   and on which day. In our company 22 of 277 lines needed an answer from the
   owner. One paying member was not in the sheet at all.
2. **Set Nectar up.** Business address, payment terms 0 days, tax policy,
   sign-in code, automatic invoices, a credential for the agent that may only
   prepare, the Stripe key.
3. **One signup page for each price**, old prices too, with "may start within 31
   days". The agent prepares them, the owner approves them.
4. **The owner pays $1 on a page of their own first**, and looks for it in Stripe.
5. **One letter to every member**, with the address of their price's page and
   `?renews=` and the day PayPal charges next. Card payments then start on the
   day the PayPal month runs out. Leave members whom PayPal charges within the
   next few days for one more PayPal month.
6. **Every working day: who has signed up?** Cancel exactly those in PayPal, the
   same day. PayPal goes on for everybody else, so silence loses nobody.
7. **Charge from the list** at Receivables → Saved cards, after comparing the
   newest PayPal report with it. If PayPal took the same month, credit that bill
   before charging.
8. **Remind twice** (after a week and after two), then leave the silent ones on
   PayPal and ask them in person.

### What does not come along

- The PayPal agreements. Every member has to agree again and type a card.
- Paying with a PayPal balance. Members pay by card.
- Past PayPal payments and refunds. Keep the report files.
- Notes, joining dates and free members. They stay in the sheet.
- A person who does not answer. They stay on PayPal until somebody decides.

### What only the owner can do

- Approve prices and pages, switch live links on, and type the code from the
  phone (it lasts 15 minutes).
- Put the Stripe key in. Cancel in PayPal. Send the letters.
- Press for every list of cards. The agent cannot charge.
- Decide about refunds, about members who want to stop, and about wrong prices.

### Minutes

| | Counted | Time (estimate) |
|---|---|---|
| Owner, set-up | 20 presses on 4 and 5 January, one phone code app, one key | 45 to 60 minutes |
| Owner, moving | 222 cancellations in PayPal, 505 letters from 14 files | 4 to 5 hours, nearly all of it PayPal |
| Owner, month | 13 visits, 137 presses in Nectar in all, 37 lists charged | 10 to 15 minutes a visit |
| Owner, later months | at least 43 lists of 5, about 13 visits | about 2 hours a month |
| Agent | 22 messages in this month | about 3 hours of work in all |

The presses, lists, letters and cancellations are counted. The minutes are not
measured, only estimated from them.

### The way back

1. Ask the agent for everything in files: people with price, next payment day and
   card reference; all payments; prices; what members agreed to; the full backup.
2. Choose the next service. If it can use the same Stripe account, no member has
   to type a card again. Back to PayPal, everybody has to agree again.
3. Tell the members a week before. They allowed charges "a person there confirms";
   a service that charges by itself needs their word first.
4. On the day, charge what is due in Nectar, then switch off automatic invoices
   and the signup pages. Never let two tools charge at once.
5. Load the members with their next payment day. Number and sum must agree with
   the files.
6. Compare the first charges with the files before anything is taken. Keep the
   folder for the taxes.

This was tried once. The folder held 275 people, 3,126 payments and 164 invoices,
all readable in a spreadsheet. The backup went into an empty Nectar with all
12,095 records the same. Nothing was loaded into a third service.

## Where PayPal is better, and who should stay

- **PayPal charges by itself.** In Nectar a person confirms every list, about 13
  visits a month at this size. For a company that wants to forget about billing,
  this alone is a reason to stay.
- **PayPal retries a failed payment and lets the payer change the card** (known from
  use, not read in its pages here). In Nectar the same card is not tried again for a bill, and a member cannot replace
  a saved card.
- **PayPal writes to the payer.** Nectar on one's own computer sends no mail:
  receipts, notices and reminders went out by hand.
- **Moving loses people.** Of 248, 9 stopped and 27 had not answered after two
  reminders. Nobody can say how many of the 9 left because of the move. These
  numbers are ours, not a forecast.
- **The saving is small.** On 212 members at $9,418 a month, Stripe's usual fees
  are about $96 a month less than PayPal's. The members who left cost $381 a month.

**The honest advice is to stay** if members are happy with PayPal and the only
reason is the fee; if nobody can look in on two or three days a week; or if many
members have no card. A company that wants cards charged without a person can use
Stripe's own subscriptions. **Moving is worth it** for a company that wants its
bills, prices, members and payments in one place of its own, wants to answer "who
owes what" at any time, and can live with confirming the lists.

## The stops, worst first

| # | What stopped the company | Place | Mended |
|---|---|---|---|
| 1 | **Every charge by hand, one invoice at a time.** The helper first advised against moving: 248 confirmations a month. | `src/nectar/payments/`, now also `collection-batch.ts` | Partly, f7b4c6c: one list of up to 5 with one confirmation |
| 2 | **Card payments could only start on the day of signup.** Either members paid twice or got up to a month free: $2,100 to $3,600, letters over nine dates, first card money on 5 February. | `src/nectar/payment-links-state.ts` | a179161: a link may start on the member's own day |
| 3 | **A declined, lost or expired card.** The member cannot replace a saved card in live mode. There is a page for one bill, but it does not save the card. A new card needs a new signup, and that is refused for a known address (4). | `src/nectar/hosted-setup.ts`, `portal-method-actions.ts`: test mode only | No, too large. Cure below |
| 3a | **A bill run told the owner to wait a month.** For a bill due the next day it said "Not yet ended, so not drafted: Birdie Falk (ends Mar 4, 2027)". Whoever believes it gives that month away. | `ui/billing.ts` | 8a602cc: it names the due day |
| 3b | **Payment terms start at 30 days**, so each card would be charged a month late, and the guide for moving members did not say so. | `docs/move-in.md` | cc8167b, in the guide. The start value is unchanged |
| 3c | **The signup is not finished when the card is saved.** The member must press "Verify checkout and finish" on the page they come back to. One closed it and stayed half joined. | `payment-links-http.ts` | The guide says it now (cc8167b), and the last page repeats the first day (423a235). The extra press is still there |
| 4 | **A second signup with the same address is refused after the card is typed.** Two members joined twice and read that an outcome was unknown. | `payment-links-complete.ts:15`, `payment-links-provider.ts` | The page's words: d34f824. The refusal is right; the way round it is in the guide (a2ba311) |
| 5 | **The optional box.** Nine members left it empty. Their cards were saved but could never be charged. | `payment-links-allow.ts` (new) | b444f9c: the finish page asks once more, for 24 hours in the same browser. After that a new signup is needed |
| 6 | **Ending a signup before its first day made a one-day bill** of about $1. | `lifecycle-cancel.ts` | 34726f0 |
| 7 | **"Bill runs to review" every day**, with nothing in them. | `ui/home.ts` | bff6dcc |
| 8 | **No way in for a members sheet with PayPal payments.** | `movein/sources.ts`, `import.ts` | The guide now has a way with signup pages (a179161, a2ba311). A member moved like this is a new customer: past payments stay outside |
| 9 | **On one's own computer: no mail, and members cannot open the pages.** Payouts are not known either, because Stripe cannot reach the computer. | setup | No. It needs an address on the internet. In the trial the members' browsers ran on the same computer |

### What a real owner would still stumble over

- Stop 9 comes first in real life: without an address on the internet no member
  can sign up. The helper said so in its first message. The trial went on only
  because our members sat at the same computer.
- After a decline: a one-bill page, a letter, a question about next month's card,
  and for another card a new signup. Four members met a decline in this month.
- Approving a pay page wants a fresh code from the phone. Charging a saved card does
  not, neither one invoice nor the list: the second helper's owner charged two cards
  three days after the last code. The list keeps the rule the single charge had
  (`payments/collection.ts`; compare `requireFreshFactor` in `mfa.ts`). Whether it
  should ask is a decision for the product.
- The signup page speaks of "Full monthly total before promotion" when there is no
  promotion, and "Renews for 1 months with 0% uplift". Three keys in
  `src/nectar/locales/en.json` (`paymentLink.monthlyTotal`, `.renews`, `.terms`).
- The page for one bill says "Your signup is awaiting confirmation" and wants one
  more press, "Verify checkout and finish".
- The box the move needs is called "Optional" on the signup page.
- A member's own finish page is gone after 24 hours, and with it the button "Manage
  or cancel renewal". On one's own computer they then have to write to the owner.
- Home says "Nothing is waiting for you" on a day when a bill is due but no run was
  prepared. Automatic clean invoices avoid this; the guide now says so.
- A link with `max_uses` counts closed signups too. After one was closed, the link
  was full and needed a new offer (`payment-links.ts`, `used_count`). Leave the limit
  out for a move.
- The customer page previews the next month of a renewing subscription as
  "Unavailable … Outside service dates".
- `notice_days: 0` is refused as `invalid_notice_days` without the allowed range.
- An agent that may prepare cannot withdraw its own proposal. The owner had to
  reject five that were out of date.
- A first much higher bill waits for the owner's OK. That is right, but it is not
  said when the price change is approved.
- Greta Garner's ended subscription shows an end on 9 February although the member
  left on 18 January. No bill came, but it reads wrong.

### Larger things, with the smallest cure

- **Charging without a person.** Other work under way (3c644fe) builds automatic
  charges for signup links with the buyer's authorisation. That removes most of
  stop 1. Nothing was done here.
- **A new card for an existing member.** Offer the same saved-card page in live mode
  from the customer's own page, with the same consent text and the same evidence as
  the signup. Place: `hosted-setup.ts` and `portal-method-actions.ts`, where
  `livemode===false` is required. It would end stops 3, 4 and the second half of 5.
- **Not met here, found on the way.** `payment-links-renewals.ts`,
  `renewalPolicyGuard`, wants the finance approver to have the operator role `owner`
  or `operator`. `access.ts` invites with the role `member`, and
  `payment-links-approval.ts` accepts every active approver. If an invited finance
  person approves a link, each signup would then fail with `precondition_failed`
  after the card is saved. This is from reading the source, not from a run. Smallest
  cure: drop the role condition for finance in that guard.

## What was told to the owner that was not true

None of it moved money. The first two were about the product, the rest were slips.

| Said | Where | True |
|---|---|---|
| Nectar can mail the bills from the owner's address, with a Resend key | message 1 | Not from one's own computer. Corrected in message 2, after the owner had been asked for the key |
| Payment days 29 to 31 become the 28th | message 1 | They stay. Corrected in message 2 |
| Members with the empty box "must sign up again" | message 7 | The same address is refused. Corrected in message 8, before any letter went |
| The old signup leaves a bill of about $1 | message 8 | True that day; mended the next day (34726f0) |
| 24 new signups since yesterday | message 16 | 25 |
| "The next PayPal charges are on 21 January" | message 18 | Only for the 43 names on that list. Three others were charged on the 19th and 20th |
| 212 members "over to card", $9,418 a month | messages 20 and 21 | $9,388 until Cleo Page's higher price starts on 10 February |

One thing the owner was **not** told: 21 members whose first card payment falls
between 8 and 21 February get no notice, because the promise covers renewals only.
To watch in February: Blythe Rhodes, Niko Quill and Ines Beck paid January on a
one-bill page, so the card on file is still the one that was declined.

The owner told the helper wrong things too: a third returned letter that had not
come back, and two wrong names among those who stop. The names were put right, and
the helper asked about the one that does not exist, before anything was cancelled.

## What an agent can do now that it could not

- Prepare a signup page that lets card payments start on the day an old payment runs
  out, as far ahead as the owner approves, and put that day into each member's link.
- Read which saved cards are due, and which have been tried already
  (`native-collections/due`), and tell the owner the exact sum of each list.
- See that a card is saved but may not be charged, and send the member to the page
  where they can allow it.
- End a signup that has not begun, without a bill.
- Follow the guide for "paid elsewhere until now" (`docs/move-in.md`), with a table
  for what goes differently.

## The second helper

A second fresh helper repeated the steps that had stopped the first one, with 14
other members, from 3 to 16 February 2027, on the version with the first six cures
(a2ba311). It had only the public pages. All nine payments that fell due were taken
once, on one side and to the cent; the other five members' days were still to come.
It found by itself the start day in the link, the one list of cards, the question on
the finish page, closing a signup without a bill, and the page for one bill after a
decline.

It still met stops 3a, 3b, 3c and 4. 3a, 3b, the words of 3c and the page of 4 were
mended after that and are shown by the tests, but no third helper has seen them.
Two members were charged one and two days late, because the clock was moved in jumps.

## Undo

Each cure is one commit and none needs a migration. In the order a179161, f7b4c6c,
b444f9c, bff6dcc, 34726f0, a2ba311, d34f824, 8a602cc, 423a235, cc8167b they apply
cleanly; refresh the source lock after them. The first seven were tried one by one on
the start commit, a179161 applies cleanly. f7b4c6c, bff6dcc, 34726f0 and d34f824
meet a conflict only in a guide page or a test file that an earlier one wrote, not
in the product. b444f9c needs a179161 first (`payment-links-http.ts`). a2ba311 is
text only and speaks of a179161 and b444f9c.
Links with a start day that are already in use keep their agreed day if a179161 is
taken back, but the older version would not show or offer it.

## What was not tried

- A real card, a real PayPal or Stripe account, a real mailbox, a real bank.
- Nectar with an address on the internet, and everything that needs one: mail from
  Nectar, Stripe's messages about payouts and disputes, the members' own page.
- A second month for most members: only the first renewals fell into the trial.
- A disputed payment, an expired card, a member in another currency or with tax.
- Loading the way-out folder into another service.
- PayPal's own help pages: the network here refused them. See `OLD-SERVICE.md`.
- Whether anybody really stops because of such a letter.
