# A company moves from Paddle to Nectar and lives on it for a month

**The company got from its old records to money in the bank: 24 bills for 7,603.20 USD, 6,667.20 received, 996.00 owed and
not yet due. Nothing was missed or doubled among the customers it moved, and nothing was lost, to the cent.** At the start
commit it could not have done so: there was no way in from Paddle. One company shows ways it can go, not a rate.

Files here: `TABLE.md` (what should be true, written by hand before the helper began), `COUNT.md` (the last count, made from
the records alone by someone who saw no expected answer), `MESSAGES*.md` (the helper to the owner), `SENT.md` (every mail
that left), `WAY-OUT.txt` (another service's start, read from the downloaded files only).

## The trial

- Fernleaf LLC, invented: one owner in Portland, Oregon; a Mac and web app; 420 customers in 30 countries, 367
  subscriptions, 5,630 old transactions, 31 refunds and credits. All addresses at example.com. 23 December 2026 to
  20 January 2027 on a moved clock.
- Stand-ins, at the network edge only: Paddle's API, the mail service, the bank's statement files, the clock. No card was
  charged and no card service was connected: everyone who moved pays by bank transfer.
- Paddle's and Lemon Squeezy's own documentation sites could not be reached. The shapes come from their published software
  packages (`@paddle/paddle-node-sdk` 3.13.0, `@lemonsqueezy/lemonsqueezy.js` 4.0.0) and from search extracts. Assumed:
  no zero transaction is written when a trial starts; a list without a status holds active subscriptions only. The fee of
  5% + 0.50 comes from a third party.
- Lemon Squeezy was not tried, and has no import. Third parties report that it closes to new sellers and ends payment
  processing in March 2027, so "stay" may not be an answer there. No page of its own could be read to confirm it.

### How the helper was connected, and what is not a fair picture

- Agent access at `/mcp` needs a pairing with another service. The shortest honest local step was a sign-in of its own as a
  finance member. So the bank-statement reader, which exists only at `/mcp`, was not used: each bank line was entered as a
  payment and set against its bill.
- The local runner sends mail only to its own outbox. That check was lifted in the installed runner alone, to stand for a
  hosted installation.
- The helper did the advice, the preparation, the start and the stopping at Paddle. It ended before the first bill. From
  then on the weekly question, the bank entries, Eastmoor's seats, the new customer, the refund and the question about going
  back were done and answered from the store by the trial's keeper, not by a fresh helper. Whether a fresh helper would have
  answered the weekly question as well is not known.
- A first fresh helper was stopped by the missing way in. A second one, with `6b154b4`, repeated the move and got through.
  The other cures are shown right by tests and in this company's installation; no fresh helper repeated them.
- The installation was updated to each cure during the month (about 35 seconds without service each time).

## What was true at the end of each week

| Week ends | Bills, in all | Billed | Received | Owed | Agrees with the hand-made table |
| --- | ---: | ---: | ---: | ---: | --- |
| 30 Dec | 4 | 360.00 | 48.00 | 312.00 | to the cent |
| 6 Jan | 11 | 5,659.20 | 180.00 | 5,479.20 | to the cent |
| 13 Jan | 17 | 6,967.20 | 612.00 | 6,415.20 | to the cent (60.00 of it held) |
| 20 Jan | 24 | 7,603.20 | 6,667.20 | 996.00 | to the cent (60.00 of it held) |

By customer and month: `COUNT.md`. All 23 subscriptions stopped at Paddle on the day their first bill came from Fernleaf;
Paddle billed none of them again. `TABLE.md` calls the new customer Zephyr Rowing Club; it was entered as Zephyr Freight.

### What the count raised, and what lies behind it

- **Millrace Books** is billed by neither since 11 January. It had cancelled at Paddle before the move and was left out for
  that reason; so had the one private customer that ended on 4 January. The helper named Millrace to the owner without
  saying this, so an owner could not have known.
- **Kestrel's refund of 48.00 has no bank line.** The bank stand-in left the outgoing line out: a gap of the trial. Nectar
  itself says that a person recorded the return and that the bank had not confirmed it.
- **Two credit requests of 35.61 for Kestrel stay "pending"** after two rejected cancellations. They cannot be paid out
  (`src/nectar/credit-policy.ts:91` refuses them outside their cancellation). See the stops.
- Two mail times 3.5 hours apart from the store's come from the moved clock.
- Seven more US businesses with personal-looking addresses stayed at Paddle: the owner had not answered the question.

## Facts for a page "Coming from Paddle or Lemon Squeezy"

### The steps of the move

1. Read what changes: you become the seller and the tax is yours. Ask your accountant where you owe tax, before deciding.
2. Choose who moves. Business customers who can pay a bill by bank transfer; leave private customers abroad where they are.
3. Phone those customers: a new sender, new bank details, no card on file any more.
4. Make a Paddle key that can only read; save customers, addresses, businesses, subscriptions, transactions and discounts.
5. Set up the company, mail, bank details and the tax policy, and review the policy. A start is held until that is done.
6. Preview the move, apply exactly that preview, and compare the check's first bills with Paddle's last ones. Undo works.
7. The owner presses "Start all here". The same day, stop each of those at Paddle at the end of its period.
8. Fetch the subscriptions again and check the handover until nobody is billed twice or by nobody. Look at the first bill.

Moving in batches works. Imports of real books are still on hold (docs/move-in.md): this was a rehearsal with invented data.

### What does not come along

Cards, PayPal and wallets. Tax work: working out, registering, filing, paying. Checkout, licence keys, chargebacks. Ended and
paused subscriptions, one-time purchases, fixed-amount discounts, other currencies. Bills still open at Paddle: they are
paid there. Order numbers and payment terms are named, then entered by hand. Street addresses, where Paddle has none (19 of
23). Old bills come along to read only.

### What only the owner can do

Decide who moves; get the accountant's word on tax; phone the customers; give the bank details; confirm the tax policy;
press "Start all here"; send a refund from the bank; allow a key that can stop subscriptions at Paddle.

### Minutes

Helper: 12 for the advice, 22 for the preparation and a rehearsal, under 1 for confirmations, 12 for the start check and
stopping 23 at Paddle: 47 in all. Owner: not measured. The helper reckoned 10 minutes for the settings; the start is one
press; the 23 phone calls and the accountant come on top and will be most of it.

### The way back

1. Before a customer's first bill here: take back the stop at Paddle and end the subscription here on its start date.
2. After it: Paddle's subscription is closed for good. The customer must buy again through a Paddle checkout.
3. Stop automatic bills here. Note each customer's last bill.
4. Download customers, subscriptions, invoices and payments under More, Exports; save each bill's PDF from its page.
5. Set the next service up from them: who, plan, seats, price, discount, next day, terms, order number, what is owed or held.
6. Keep the whole archive (`rer export`) for your records. Only Nectar can open it.

### "If we had to go back, what would we lose?"

Answered from the store on 20 January. Lost: the 23 subscriptions at Paddle, the customers' patience for a second change, and
for a new buyer at Paddle a new card entry. Kept, in files: all 24 customers and 24 bills, 996.00 owed with who owes it,
60.00 held for Granary, 48.00 sent back to Kestrel, 380 old Paddle bills. Tried once: a small reader that saw only the four
files found 23 live subscriptions, the right next day and amount for each (2,035.20 a month, and two yearly ones), and the
same 996.00. It checked six of the next days against Nectar's own plan. The archive wrote without error (12 MB); restoring it
was not tried. Not in the files: links to bills, customers' sign-ins, the PDFs as one download.

## Where the old service is better, and who should stay

- Paddle sells in its own name, works out, collects, files and pays sales tax and VAT in every country. Nectar adds one flat
  rate or none, and does nothing else about tax. A seller from outside the EU or the UK owes VAT there from the first
  sale to a private person.
- Paddle charges cards again by itself, chases failed ones, shows a checkout and deals with chargebacks. Cards in
  Nectar need a card service of your own; that was not tried here.
- Paddle is a service. A local Nectar is a computer that must be on each morning.
- **Stay** if you sell small amounts to private people in many countries. Fernleaf left 344 of its 367 subscriptions there (many had ended). The honest
  gain was about 790 USD a year in fees for its four largest bank payers, and one tax registration would eat it.
- What is still worth using then: bills to businesses that pay by bank transfer on an order number.

## The stops, worst first

| What stopped, misled or cost | Place | Now | What a real owner still stumbles over |
| --- | --- | --- | --- |
| No way in from Paddle; nothing said the maker becomes the seller | `movein/paddle*.ts`, `docs/from-paddle.md` | mended `6b154b4` | capturing the files needs an agent or a developer |
| A start was offered before the tax policy was reviewed, and then no bill could be issued | `movein/cutover.ts` | mended `5ea8bb4` | |
| "Start all" said nothing more about stopping at Paddle: both would bill | `movein/stop-list.ts`, `ui/stop-list.ts` | mended `1ba07e2` | Nectar does not stop them itself |
| A cancellation still waiting for approval was called "Saved." and shown nowhere; billing went on | `http.ts`, `ui/home.ts` | mended `f458499`, `c9067e0` | |
| A second batch of the move was refused as a conflict | `movein/paddle-prices.ts` | mended `8408c31` | |
| Money paid twice: "Unapplied bank transfers: Nothing here yet" while 60.00 was held | `held-payments.ts`, `ui/receivables.ts` | mended `f0e35be` | the home page does not mention it |
| Leaving: no payments file; no interval, currency or discount; no terms, order number or plan name; no word on money sent back | `exports.ts`, `payments-export.ts` | mended `cbf7cc6`, `a19035f`, `f80b5a3`, `f52eb02`, `a4affc7` | PDFs one by one |
| Prices with tax inside were found only after the move | `movein/paddle.ts` | mended `3af24b6` | |
| A wrong field name in the business settings was dropped in silence | `business.ts` | mended `72a31ad` | |
| No PDF without a mail service | `invoice-file.ts` | mended `651fc63` | |
| "1 draft bill run to review" every month with nothing in it | `ui/home.ts` | mended `5a62a7b` | |
| A passkey offered where no browser accepts one | `ui/security.ts` | mended `5f0e17d` | |
| Gaps in the install and access guides | `RUN-LOCALLY.md`, `ADAPTING.md`, `docs/agents-and-access.md` | mended `2b1738e` | |

### Written down, not mended

- **The PDF has no address of seller or customer and no billing period.** `invoice-pdf.ts`, `portal-data.ts`. Around it: put
  the seller's address in the invoice footer. Others are changing the bill now; add the three lines there.
- **"Collected in January 6,619.20" does not take off or mention the 48.00 sent back.** `receivables.ts`, `receivablesDesk`,
  the `collected` query. Refunds are a report of their own. Smallest cure: subtract `collectionRefunds` by its date, or say
  "before money sent back". On the same page Kestrel's bill reads "Paid" with no sign of the return.
- **A rejected cancellation leaves its credit request pending for ever**, and `invoice-partial-payments.ts:53` then refuses
  part payments on that bill. `interval-cancel.ts`, the rejected branch. Needs a third status, so a migration.
- **Two returns recorded in the same instant**: one is refused, rightly, but at times as `precondition_failed` and not
  `return_reference_exists`. `balance.ts:91-103`. The journey customer-balance failed on this in 5 of 6 runs side by side at
  the start commit too, so continuous integration may meet it. No money is recorded twice.
- **More, Move in opens on Stripe**; Paddle is one more press.
- Order numbers entered before the start block the undo of the whole batch; enter them after it.
- Automatic bills switched on before the start leave drafts for past periods. Nothing is issued.
- A bill's web link opens only on the owner's computer when Nectar runs locally. The PDF is attached.
- The guides speak of a second person who approves; whether an agent's own sign-in may be that person is not said.
- `CONTRACT.md` line 504 still says that an existing merchant of record stays in place.

## What was told to the owner that was not true

1. "Saved." for changes that only waited for approval. The product's words; mended. The helper then told the owner that
   "Saved." was the right answer.
2. "Nothing here yet" under unapplied transfers while 60.00 was held. The product's words; mended.
3. "Everyone else at Paddle is untouched, including the seven and Millrace Books", without saying that Millrace had cancelled.
4. The customer letter says price and seats stay the same. Eastmoor's seats changed on 2 January.
5. "Probably opens only on your computer", of the bill link. It certainly does.
6. Told as if four bills had their customer's address on them. No bill has.
7. The helper's twelve-month sums for Paddle (62,403 charged, 4,213 fees, 4,108 tax) could be repeated only to within 2%.

## What an agent can now do that it could not

Bring customers, plans, seats, discounts and old bills over from Paddle; tell the owner first, with names, what stays and
which prices have tax inside; move in batches; see which subscriptions both sides would bill; hand another service everything
it needs to go on.

Undo: each cure is one commit and can be taken on its own, except that `8408c31`, `1ba07e2` and `5ea8bb4` build on
`6b154b4`, `f52eb02` on `cbf7cc6`, `f80b5a3` on `a19035f`, and `a4affc7` describes the last four.

## Not tried

Lemon Squeezy. A real Paddle account. Card payments and taking cards over. Reminders (nothing fell due). Another currency.
A tax rate above zero. A hosted installation. A second month's bills. Restoring the archive.
