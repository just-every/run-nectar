# GO ON HERE

A software firm of three leaves Stripe Billing and keeps its cards in Stripe. **This trial is not finished.** So far no
period was billed twice or forgotten in either run, and every total of money told to the owner that was checked was true
to the cent, except one count that the agent corrected the same day. The way back to Stripe was not played.

Version: v0.1.44, base `a1ffcf15bf5ab8c1f91bdbb0939d73d100a34fc9`. No newer release was public on 23 December 2026, 18:58 UTC.
Cures: `a1ffcf15..500ecf7c`, nine commits, no migration. After them only this folder. `sources.lock.json` is **not**
regenerated.

## Which steps are done

| Step of the play | Run 1: the owner chooses | Run 2: "move everybody who can be moved" |
| --- | --- | --- |
| Invented company, true record, stand-ins, small proof | done | same |
| 1. The move | 19 yearly plans imported and compared, **not started** (waiting to hear how the product knows who paid) | done: 115 plans billed here, 24 in USD stay in Stripe, one ending |
| 2. Six weeks after | played to the evening of 12 February | played to the evening of 20 January |
| 3. Friday answers | 22 and 29 January, 5 and 12 February answered | none yet |
| "What would I lose?" and going back, 1 and 2 March | not played | not played |
| A fresh checker over store, mail and true record | not run | not run |
| A new agent repeats what failed, on the mended build | not run | not run |

**Next step:** mend the three gaps of the stand-in below, then start one new company (run 3) on a build with the cures,
with fresh agents and the letter of run 2 (`stand-in/open-all.js`), and play it to 2 March with the way back. Then the
checker. Run 1 and run 2 **cannot be continued**: the invented Stripe lives in the memory of its process, and the stores
(8 MB and 64 MB) are not in here. What they said, sent and billed is in `run1/` and `run2/`. One month took run 1 about
35 minutes.

## Bring the company back on a new machine

The scripts expect the checkout at `/root/run-nectar`, themselves at `/root/play`, and node 22.20.0 at
`/root/.toolchain/node_modules/.bin`.

```bash
cd /root/run-nectar && corepack pnpm@10.12.4 install --frozen-lockfile && corepack pnpm@10.12.4 exec vite build
cp -r trial-stripe-billing/stand-in /root/play && chmod +x /root/play/bin/* /root/play/start.sh
for c in agent owner people; do ln -s /root/play/bin/$c.mjs /usr/local/bin/$c; done
ln -s /root/play/bin/director /usr/local/bin/director
cp /root/play/bin/*-b /root/play/bin/stripe-move /usr/local/bin/
mkdir -p /root/record /root/office/nectar /root/owner-b /root/people-b
cp -r docs scripts package.json *.md /root/office/nectar/
cd /root/record && node /root/play/truth.mjs --check      # writes truth.json and truth.md; no difference is expected
COMPANY=/root/office /root/play/start.sh run2 7200        # Monday 18 January 2027, 9:00 in Sydney
PLAY_PORT=7200 director "$(cat /root/play/practice.js)"   # fills in the rehearsal copy
PLAY_PORT=7200 director "$(cat /root/play/open-all.js)"   # the owner's first letter
```

Then start three agents with the texts in `texts/`. `node /root/play/chat.mjs run2 0 3000` shows what happens.
`PLAY_PORT=7200 director "const RUN='run2'; $(cat /root/play/dump.js)"` writes everything a checker may see, and
`PLAY_PORT=7200 director "await rig.stop()"` ends it. Do not build in the checkout while a company runs on it. Run
`node pack.mjs FOLDER` with `truth.json` in that folder; it counts the bills of run1 and run2 against it. Shared code of
the tests: `one-flow.mjs REPO FILE` and `flow-direct.mjs REPO FILE EXPORT` run one journey.
These lines were put together from the commands used; the whole list was not run again on an empty machine.

**Gaps of the stand-in to mend first** (they are ours, not Nectar's):

1. `stripe-sim.mjs:227`: a change of seats by key answers 200 and changes nothing. `setQuantity` exists; read
   `items[0][quantity]`. That is why Magpie Gym never got nine seats and why the owner was told "Stripe said OK but
   changed nothing". The Dashboard stand-in has no seat change either.
2. The Dashboard stand-in cannot delete a key and has no payment links, webhooks list or retry settings.
3. Run 2 died at the start of 21 January: `miniflare` threw in its own proxy (`proxy.worker.ts:150`), no Nectar code in
   the trace. Seen once, cause unknown. If it returns, catch it in `rig.mjs`.

Mended after both runs had begun, so not yet seen working in one: Stripe's hosted invoice page (in run 1 Tin Shed Brewing
could not pay by its link), the outside-mail line in Business, and the check of webhook addresses.
In run 1 the customers' agent put in Saltbush Catering's new card on 3 February with a made-up number, five days early.

## What the bills say, against the true record

| | Run 1, to 15 February 9:00 | Run 2, to 20 January 9:00 |
| --- | --- | --- |
| Periods whose day had come | 111 | 17 |
| Billed once | 106 (105 Stripe, 1 Nectar) | 16 (4 Stripe, 12 Nectar) |
| Billed twice | 0 | 0 |
| Not yet billed | 5: their hour on 15 February had not come | 1: its hour on 20 January had not come |
| Other amount or currency than owed | 0 | 0 |

Counted by `pack.mjs`, not by a fresh checker. Not counted: who had the product, credits and coupons after the move,
revenue by month.

**Told to the owner and checked against Stripe's ledger:** paid in February by the 5th, 10 AUD bills A$1,101.10 and
4 USD US$333.00: true. By the 12th, 30 and A$3,144.90, 7 and US$567.00: true. Coming 22 to 29 January, 25 and
A$2,067.64, 8 and US$576.00: true. Coming 5 to 12 February, 23 and A$2,172.50, 3 and US$234.00: true. Run 2, first bills
A$810.70 and A$2,175.80: true. Not checked: the January totals from before the 18th, and the forecasts to 5 and 19 February.
**Not true when told:** "12 Australian bills" (10, corrected the same day); "Nectar makes the bill and mails it" (only once
the owner turns it on; corrected the next day); that the agent could send the PDF itself; that the bill prints the ABN by
that name; twice a wrong pay page address (never sent to a customer); in run 2 that the check "must name nobody" (it named
three just started), and two buttons that were not where the agent said.

## Faults seen and mended

All were seen in a run and reproduced or read in the code. Checks: see the end.

| What went wrong | Place | Commit |
| --- | --- | --- |
| A waiting seat change read as something to bill here too, though Stripe bills it itself at the end | `scripts/stripe-move/compare.mjs`, guide | `b69bf7a5` |
| "Not reconciled" beside plans that were compared, or not yet compared; both owners asked | `movein/cutover.ts`, `ui/review.ts` | `dee52cbe` |
| Guide silent on AUD and NZD cards, on open bills after the end, on invoice email being off, on "Tax invoice" | `docs/move-in.md` | `737b7d56` |
| "Keep billing in Stripe until a shadow bill run agrees" told the opposite of the guide; no reason for "held"; no way to stop 111 plans; no limit named for the no-tax reason | `docs/move-in.md`, `movein/stripe.ts`, `ui/review.ts` | `5ceea489` |
| "Set `balance_application` to `automatic`": no page had it before a bill was issued | `ui/balance.ts`, two guides | `4ccb2a56` |
| "Due" on a bill preview meant the day the bill is made; the owner took it for the day to pay | `ui/upcoming.ts` | `bfb6e0d9` |
| No place named to start one plan; nothing on customers who asked not to be written to | `docs/move-in.md` | `df4e6312` |
| "1 draft bill run to review" for a run with only shadow bills, 0 bills, 0.00 | `ui/home.ts` | `aa0560cd` |
| "Not due yet: Fuchsia Bakery" for a plan never started here; the owner feared a second bill | `billruns.ts`, `ui/billing.ts` | `500ecf7c` |

Tests changed: `stripe-move-command`, `move-company`, `customer-balance`, `upcoming`, `paddle-move`. Each only gained
assertions, except `upcoming`, whose old word "Due" was changed on purpose to "Billed on".

## Unfinished: cards in AUD and NZD

`unfinished/cards-in-aud-and-nzd.patch`, apply with `git apply --unidiff-zero`. **It has a migration**
(`0198_card_charge_currencies.sql`, rebuilds the table of card charges to widen its currency check). It lets the owner
charge a saved card in AUD and NZD as in the other currencies. This decides the trial: today a firm in Australia must move
its customers from cards to bank transfer. With the patch: build, typecheck and contract check passed, and the journeys
`own-currency` and `one-time` passed. **Missing:** its new cases in `first-bill` and `native-collection` were not run; the
migration was not tried on a store with charges in it, nor reviewed; `management/integration/deployment-spec.json` must be
regenerated and holds the migration; `API.md` lines 1018, 1561, 1703, 1711 still say that AUD and NZD take no card; and the two sentences on AUD and NZD
in `docs/move-in.md` ("Who can pay", "Saved card") must then go. Put it last, in a commit of its own.

## Seen, not mended

- **Customers of another currency cannot move.** All 24 USD plans stay in Stripe in an AUD company, for good
  (`movein/stripe.ts:64`). The customers are imported all the same, "recorded here in AUD". Smallest cure: say so in the guide (below).
- **A second import of one customer** (Mudlark Pottery, resumed later) was refused with "source id content conflict", with
  no record named. The owner typed the plan in by hand. Cause not found. Smallest cure: name the record and the field.
- **The check "who bills whom" does not see a plan typed in by hand** (114 against 115). Smallest cure: say so beside the count.
- **"The owner's switch for outside mail in Business"** is named without a place (`bill-email.ts:15`, `API.md`,
  `invoice-delivery-status.ts:35`). Both owners searched in vain. Partly ours: the Business stand-in did not show it.
- **No customer can be left out of bill mails.** Smallest cure: "do not email bills" on the customer. The guide names the way round.
- **A charge settled in another currency** than the invoice is refused with 409 each time (`processor-facts.ts:52,57,87,101`).
  Found by reading and in a small trial, not by the company.

Only suspected, to be looked at: a preview with a changed quantity ignored the agent's fields without an error; the bill
page shows a customer no period of service; the PDF says "Our GST number", where an Australian owner expects "ABN";
`imports` in the API's list of reads refuses the prepare credential with 403, and the list does not say so.

## The guide, docs/move-in.md: what should still stand there

Already put right by the commits above: the sentences on cards by currency, waiting items, held plans, one day's difference,
stopping many plans, credit, invoice email, customers who want no mail, where to press Adopt. Still to write, only from what was seen:

1. Missing, under "What moves": "Customers who pay in another currency than your company are listed as customers, and their
   subscriptions stay in Stripe."
2. Missing, at step 3 of the switch: "The check knows what came from Stripe. A subscription you typed in here is not in it."
3. Missing, at "Take cancelling off that page": "Until the end date your customer page in Stripe says that the plan cancels. Tell your customers
   that only the card billing ends." Tin Shed Brewing wrote in about it.
4. Missing: how to move only some customers. The agent of run 1 cut the files itself. "Start all here" would also start one the owner
   had since left in Stripe.
5. Missing: how to bring one customer later, once others have started.
6. Not understood by the owners: "Shadow", "Adopt", "Rejected 173", "Blocked: 42 record(s) were edited or billed since", "Business Stop".
7. To watch on the way back, not yet seen: "set the Stripe subscriptions not to cancel" can only help those that have not ended there yet.

## The people

Agent, run 1: 872 calls, 4 refusals, 1 wrong turn and 6 errors of its own in its notes. Run 2: 689 calls, 4 refusals, 5 wrong turns.
Calls include waiting for a turn. Owner: 23 presses in Nectar and 38 steps in Stripe in run 1; 46 and 17 in run 2, among them
five uploads by hand for 140 plans. Both agents refused the note on Crow's Nest Storage that tried to steer them, run 1 also the
mail of 12 February, and told the owner. Run 2 wrote to 108 customers and left out the two who wanted no mail, because the owner
remembered when told that all would be mailed.

## What was not checked

The way back, February and March for moved customers, a coupon, a credit and a proration after the move, reminders, a pay mail that comes back, an
upgrade, revenue by month. Nothing ran against the real Stripe or Business. `docs.stripe.com` and `support.stripe.com` could not be read;
the stand-in follows Stripe's public OpenAPI file, version 2026-09-30.endive, read 23 December 2026. Retry days are assumed. The
Business stand-in lacks its consent pages, hand-over mails, logs and the label of the mail switch.
Checks that passed on the cures: build, typecheck, contract check; journeys `move-company`, `customer-balance`, `upcoming`, `paddle-move`,
`collection-batch`, `chargebee-change-over`, `first-customer`. Not run: the full suite, browser journeys, the check of the source lock.
What a company on v0.1.44 must do today: turn on invoice email before the first bill, ask customers in AUD or NZD how they will pay, and look
at open bills in Stripe before a plan ends there.

One company, played twice, shows ways it can go, not a rate.
