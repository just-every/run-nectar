# From Chargebee to Nectar: one invented company, one month

Not for merge. The company, its people and its records are invented. Mail, card, bank and Chargebee were stand-ins; everything else was the product.

**The company got to money in the bank: four January bills were paid in full, USD 16,846.15, EUR 3,522.00 and GBP 8,234.00. No bill was missed or doubled. The move left some details behind that had to be named to the owner, and one bill went out wrong and was corrected 35 minutes later.**

This was only possible with the changes on this branch. On the version it starts from, 0 of 96 subscriptions, 1 of 27 prices and 177 of 294 old bills came over, and the first helper advised leaving January in Chargebee.

Other files here: `TABLE-AND-COUNT.md` (what should be true, and the independent count), `HELPER-MESSAGES.md` (what the helper told the owner), `SENT.md` (what customers received).

## The company

Quillmark sells business software to 95 customers on yearly contracts in dollars, euros and pounds. Its Chargebee book held 98 customer records (one duplicate, two deleted), 96 subscriptions, 294 bills since January 2022, coupons, one leftover credit note, one promotional credit, quotes and 49 saved cards.

What the old records were shaped on: Chargebee's official OpenAPI description on GitHub and the types in its public npm package. Its website and API pages could not be reached from here. So these are assumptions: the screens and button names, the limits and columns of its own file export, its rate limits, and how saved cards are handed over.

## Facts for a page "Coming from Chargebee"

### The steps

1. The agent captures six lists from Chargebee: a manifest, customers, item prices, subscriptions, invoices, coupons. This changes nothing there.
2. The owner opens **Move in**, chooses the files and presses **Preview the move**. The page says what comes, what is refused and what needs a person.
3. The owner presses **Apply this exact move**, and **Continue this move** until it says completed. Nobody is billed. It can be undone.
4. The owner presses **Check what can start here from Chargebee**. Each plan's next bill is compared with Chargebee's last one: 78 were ready, 6 held for a look, 9 were ending.
5. The owner starts the ready ones with one button, and the held ones one by one. Each starts at its own renewal day.
6. The owner ends each started plan in Chargebee at the end of its term, never at once. Then the same page checks that nobody is billed twice.
7. The agent prepares what differs from the old bill: agreed increases, leftover credits, changed seats. The owner approves each one before the renewal.
8. On each renewal day the owner opens **Billing**, prepares the draft, compares it and issues it. The bill goes out by mail if the owner has allowed that.

### What does not come along

- Saved cards. 42 of the 84 plans billed here had been charged by card without anybody doing anything. Those customers now get a bill and pay it themselves.
- Plans and prices in tiers (2 plans here), paused plans (1) and one-time charges. They stay in Chargebee.
- Unpaid old bills. They come along to read, and are collected in Chargebee.
- Leftover credits (EUR 180.00 and GBP 50.00 here). Each is named; a person grants it again.
- Purchase order numbers, days to pay, own fields and notes such as "do not email invoices". Each is named with the customer.
- Quotes, scheduled changes and contract terms.
- When and how old bills were paid. The amounts paid come along; the dates, methods and references do not.

### What only the owner can do

Upload and apply the move, start the plans, cancel in Chargebee, approve every price, credit and payment page, issue bills, look in the bank and in Stripe, download the files, and give Chargebee its notice.

### The time it took

- The helper: about 9 minutes and 101 steps for the move, and about 36 minutes for the whole month, in 11 conversations.
- The computer: 1.2 seconds to preview the whole book.
- The owner: not timed with a real person. It was ten numbered steps on the evening of the move, 84 cancellations in Chargebee, 9 proposals approved and 1 rejected, and one bill run on each of five days.

### The way back

1. Before any plan starts: undo the import. Everything it added is taken back.
2. Before a customer's first bill here: turn that one customer back, and take back the planned ending in Chargebee.
3. After a first bill: set the plan up again in Chargebee by hand from its next renewal, and end it here on the same day.
4. Type in what is new since the move: here 6 bills, 1 credit note, 4 payments, one new price list, one seat change, one new customer.
5. Download the files on the **Exports** page: customers, subscriptions, bills, bills of the earlier biller, payments, usage, and the number register.
6. Run the complete archive once and keep it. Only another Nectar can read it.

By 29 January that meant 79 planned endings to take back and 6 plans to set up again; by 31 March it would be 20.

## Where Chargebee is better, and who should stay

- It charges saved cards by itself, in every currency, and tries again after a refusal. Nectar's payment page takes one card payment at a time and only in dollars.
- Its bills go out without anybody pressing anything. In the month played here the owner had to run Billing on each renewal day; when they were away in February, six bills were late until somebody asked.
- It has prices in tiers, pauses, quotes that turn into plans, and days to pay on each customer's record.
- One change corrects the quantity on a bill. In Nectar that took a credit note, a one-off bill and a seat change for next year.

**Stay with Chargebee if** most customers pay by saved card, above all in euros or pounds; if you sell in tiers; or if nobody will look at billing on renewal days. A company with some dozens of yearly customers who pay by bank transfer can move now.

## The stops, worst first

| Stop | Where | Mended |
| --- | --- | --- |
| Yearly plans, other currencies and agreed prices were refused: 0 of 96 subscriptions came over | `src/nectar/movein/chargebee-*.ts` | d07252a, f2d9025 |
| Nothing could be started here from Chargebee at the renewal, or checked against being billed twice | `chargebee-shadow.ts`, Move in page | 3a036f2, a5de171, 1f7317e, 3448c8f |
| Everything imported at once turned euro and pound customers into dollar customers | customer import | d07252a |
| A yearly plan with three prices could not take an agreed increase (`setup_proposal_too_large`) | `proposals.ts`, setup preview | 300f3b7, a07f266 |
| A prepared change went stale as soon as somebody else was billed, and again after each daily check | `setup-plan.ts` | 774b6d6, 7b647be |
| A refused approval said only "Precondition failed"; the owner went on to the next step and a customer had two open bills | decision page | 1581715 |
| The three old unpaid bills were nowhere beside what is owed: "Owed $0.00" | Receivables, `ageing` | 7935f8b, aa4c922 |
| The customer list, loaded after the full move, added customers a second time | customer import | 510a46c |
| A change to a customer cleared the address when it did not name it | `customer.update` | 9f7ce23 |
| 11 customers had further people who get the bill; the move only named them | `billing-contacts.ts` | a2da4db |
| Bills showed Chargebee's price ids, no period on each line, and a due day a year too late for yearly plans | bill, PDF, mail | 002f298, 60d5036, 17c6624 |
| The page after a card payment called it an unconfirmed signup | payment page | c2897f4 |
| Billing offered last month although every plan is billed ahead | Billing | 066cef8 |
| Credit was offered on bills it could not come off | customer page | cc18b09 |
| A purchase order number could be dropped without a word | invoice settings | 3405b1a |
| The agent could not open a moved customer or plan by its id, or see a fixed coupon | reads, subscription page | e63c87e, 84c9d30 |
| Nothing said that the moved customer's card is not charged here | customer page, bill | 6e44552 |
| The exports left out currency, period, discounts, terms, payments and the old bills | Exports | dcb5cb9, 079aee0 |
| The renewal notice called yearly charges monthly | notice | 8d60b7f |
| The guide did not say how an agent compares the next bill itself | `IMPORTING.md` | fa52f62 |

After an upgrade to this version, a change prepared before it must be prepared once more.

### Not mended, with the smallest cure

1. **Correcting a quantity on an issued yearly bill** takes three separate steps, and the plan shows the old seats until the next renewal. `subscriptions.ts:69,155`, `draft-correction-plan.ts:79`, `invoice-voids.ts`. Cure: one proposal that credits the bill, issues the right one for the same period and sets the seats.
2. **Bills do not go out by themselves unless that is turned on, and nobody is told.** Cure: a line on the start page, "6 renewals are due and not billed", and the same in an agent's read.
3. **Saved cards and card payments outside dollars.** Large; belongs to the card work.
4. **Reports for revenue, owed and recurring income answer 409** for a company with several currencies. Cure: one table for each currency.
5. **A payment page attempt can stay at `creating_checkout`** and nothing warns the owner. It belongs to the card work under way elsewhere.
6. **`nc_guard_other` hides why a guard refused** (migration 0014, line 443). The cure needs a migration.
7. **Bank lists:** German headings (Buchungstag, Betrag) are refused as `columns_unknown` (`bank-statement.ts:33`), and a transfer for an old bill that is already paid is asked about every time, even when it names the bill.
8. **The guides disagree:** "Imports of real books are on hold" (`docs/move-in.md`) beside a full change-over in `IMPORTING.md`. The owner must be able to read which holds for Chargebee.
9. **An agent's `prepare` key** cannot read the import, the start check, who may approve, or whether automatic billing is on, and cannot withdraw its own proposal.
10. **Purchase order numbers and days to pay** could come along where a customer has one plan; today they are only named.
11. **Bill mails** carry no link to pay and no receipt follows a payment.
12. `customer.update` without `tax_exempt` clears the exemption.
13. Small texts: "36 years" totals on the proposal page; "Quillmark Software Inc.." with two dots (`ui/offer.ts:13`); a long "Skipped" list on each bill run; `previous_biller_period` for a plan that has not started; two reminder routes that contradict each other.

### What a real owner would still stumble over

84 cancellations by hand in Chargebee; telling 42 customers that their card is no longer charged; confirming who they are at `/app/security` before an approval works; and remembering each renewal day.

## Told to the owner, and not true

- "Three approvals will do" for the January changes. Larkspur's was refused and needed a mended version.
- The second helper said that Nectar cannot take cards and sends no mail. It does both once it is set up.
- The bill QN-000003 to Tamar asked GBP 8,708.00 for 15 seats; 12 were agreed. Chargebee held 15 too. Corrected 35 minutes later.
- Larkspur's increase was first prepared for one year only, after a misunderstood sentence. The owner caught it before approving.
- Before the change above: "Owed $0.00", "billing stays monthly", "36 monthly service periods".
- The owner told the helper twice that something was done when it was not (a payment, and two changes in Chargebee). The helper found all of it in the records.

## What an agent can now do that it could not

Bring over a yearly book in three currencies; compare each next bill with Chargebee's; prepare an agreed increase on a plan with several prices, a leftover credit and a seat change, and find them still good weeks later; name old unpaid bills beside new ones; read a moved customer by its id; answer "what would we lose?" from the store.

A second fresh helper, in February, repeated what had failed. It found the four late payers, the six bills that had not gone out, and prepared a 4% increase on its first try. As owner I issued those bills; amounts and customers were as it had said.

## The way out, tried

- The complete archive of the month's store (288 tables, 7,078 rows) was loaded into an empty copy and compared: content and schema match. Sign-in accounts are not in it.
- All files on the Exports page were downloaded. All 294 old bills and all 4 payments agree with the sources to the cent.
- From the files alone, the helper rebuilt the next bill of all 87 renewing plans. None differed by a cent. They were not loaded into another service.

## How the helper was connected

The owner issued a credential that can only prepare. A local gate on the same machine passed the helper's calls on to the installation's own agent door. No cloud account was used. The first helper installed the tool by the guides; the month's installation was set up for the helper beforehand.

## Weak points of this trial

- The stand-ins had faults of their own: four January transfers stood in Chargebee's list already in December, the bank list had a wrong balance, and for a short time the helper's clock was behind.
- One bill was mailed 20 hours after it was issued, because the stand-in did not run the minute work in between.
- The 11 further recipients were missing during the month. The change came after the last count and was then shown on the whole book in an empty installation: all 11 arrive.

## Not tried

A real card, bank, mail service or Chargebee account; Chargebee's own screens; tax (the company declared that none is due); refunds; a dispute; two people approving; the hosted installation; loading the files into another service; and any other company. One company shows ways it can go, not a rate.
