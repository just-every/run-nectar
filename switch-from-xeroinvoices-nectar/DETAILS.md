# From repeating invoices in Xero to Nectar: one month, tried out

One invented company, Harbourline IT Limited, moved its monthly bills from Xero's repeating invoices to Nectar and worked a month with it. The company, its customers, its bank lines and its people are invented. One company shows ways it can go, not a rate.

## The company

A managed-IT firm in Wellington, New Zealand. 38 customers on monthly contracts, priced per user, some with server care, backup or licences. 15% GST, 20 days to pay, bank transfer only, billed for the month ahead. Four customers always pay late. The owner looks through the drafts on the 1st and sends each by hand.

## Its old records

Written before the move, with the mess of a few years: 41 repeating invoices of which 38 are current, one deleted, one replaced by a newer one, one still active for a customer who left; old agreed prices; one price that includes GST; a charity discount; an open credit note; two customers without an email address and one with two; five names with macrons; five unpaid December and November bills; about 1,000 old sales invoice lines in three files, because the sales export stops at 500 invoices.

- `repeating-invoices.json` has the shape of `GET /RepeatingInvoices` in Xero's published OpenAPI description, which could be read.
- `Contacts.csv` and `SalesInvoices-*.csv` have the column names of Xero's own exports as generally known. Xero's help and developer pages could not be opened from this machine, so these names are assumed, not checked.
- Assumed: Xero has no export button for repeating invoices, only the API. Forum posts say so; one vendor page says otherwise. Not checked in Xero.

## What was real and what was a stand-in

Real: the repository, its guides, its install command, the built Worker, its database, its pages in Chrome, its agent door, its PDF files, its archives.

Stand-ins at the edge: the mail service (kept every message, sent none), the bank (CSV files), Xero (files, and the owner saying "entered in Xero"), and the agent service that introduces the helper to Nectar. Nectar's agent door only opens to a signed introduction from another service, and no guide gives a company's own agent a way in without one. A small local program made that introduction. This is the one step a real company could not do from the public pages today.

A local install never mails customers. Sending needs hosting; the built app was run as it would be hosted, on the same data.

The clock was moved for the app only. One small case proved the clock, the mail and the first bill before the helper started.

The company's helper had never seen Nectar and worked from the public pages until 29 January. It was stopped that day, after it had recorded the last bank file and before it could tell the owner. The way out, February's bills and the accountant's month were then done by whoever ran this trial, in the owner's pages. A second new helper repeated the move on the mended version and was stopped after its bills were right, before it wrote its message.

## What happened

- **28 December.** The helper read the old files and told the owner what would change, what would stay behind and what it would cost.
- **29 December.** 38 customers, their prices and plans entered. January compared with Xero on a practice copy: every bill equal to the cent.
- **1 January.** The owner switched Xero's repeating invoices off, approved and issued 38 bills, read one mail and allowed the rest. 38 mails, one per customer. Then the owner took the lasting yes back.
- **8, 15, 22 and 29 January.** Four bank files, 44 different lines. The second file repeated the first week and nothing counted twice. The helper asked about four things it could not know.
- **12, 14 and 19 January.** Seats changed at three customers.
- **22 January.** Two reminders, each with its own yes.
- **29 January.** The way out was tried.
- **1 February.** 38 bills, 49,593.09. The two with new seats waited for a separate look, as they should. All 38 were mailed.

## If we had to go back, what would we lose?

Answered from the store on 29 January.

Not lost: the 38 bills, the 38 payments with their bank references, the three open balances, the credit, every plan with its seats and price, the seats that change on 1 February, all addresses and second contacts, and the two part months not billed yet (172.26 and 152.02). They are in the CSV files. Order number, payment wording and tax number are in the bill run JSON.

Lost, or work by hand:

- As far as could be read, Xero cannot take these files as repeating invoices as they are. Someone types 38 of them again or writes them through Xero's API.
- The link between a bank line and its bill has to be made again in Xero.
- Which mails and reminders went out, who approved what, and why a bank line was matched are in Nectar's own archive only. Another service cannot read that file.
- Customers' links to their bills stop working when Nectar is switched off. Their PDFs stay in their mail.
- Bills after 1 January have Nectar's numbers. Xero goes on with its own.

## Stops, worst first

Mended here, each in its own commit:

| Stop | Cure |
|---|---|
| Money for an old December bill, same amount as January's, would have paid the January bill | cdbdc5e |
| Charges added to a plan paid in advance were never billed | 73e073c |
| A bill that was never mailed was shown as mailed, and asking about it gave a wrong answer | e20caf5, bb78521 |
| Seats added during a month paid ahead were refused, with no word on the way that works | d035e01 |
| Payments could not be taken along in a file | d250b3c, ebc7310 |
| Charges not billed yet and second contacts were missing from the files | 5c7f866, f8f9150 |
| Names with macrons stopped 5 of 38 PDFs | 6099763, 0a1c33f |
| The customer's bill said "Tax" and not GST, and not which days it covers | 2f5b794 |
| No guide for a company coming from repeating invoices | 4d89d6d |
| The owner confirmed a credit policy without being told that credits then apply by themselves | 8fdacc0 |
| The store said a person chose or set aside a bank line when the agent did | 4965bd5, 3076d93 |
| Dates on bill runs and payments were a day early in New Zealand | f32503f |
| Setup led a bank-transfer company to a card processor first | 9ed0be3 |
| Decisions waiting for the owner were not on the first page | c5c1c91 |
| Staff could not open the PDF the customer gets | 77a6d35 |
| Mailed reminders were not shown where late bills are followed up | cc977a3 |
| A whole month was called prorated | 1adc9c2 |

Not mended, with the smallest cure:

| Stop | Place | Smallest cure |
|---|---|---|
| A company's own agent has no way in without another service | agent door | already being built |
| An agent has no tool for a seat change or an added charge. The owner enters both and the part month is worked out by hand | `src/nectar/agent-door/` | one tool that prepares both for the owner's approval |
| Changing seats inside a month already billed needs a second approver, only on that day, once per customer per month. One person alone cannot use it | `src/nectar/plan-changes.ts:80,88,89` | let the owner approve below a limit they set |
| A customer is recorded as past due on the due date itself. Everywhere else late starts the day after. 21 customers got such an entry, 16 of them had paid by then or that day | `src/nectar/entitlement-state.ts:23`, `src/nectar/subscription-state-capture.ts:80` | compare with `<`, and take the day after the due date as the day of change (`subscription-states.ts:37`). `tests/nectar/entitlement-visibility.mjs:95` states the present rule, and access rights hang on it, so this needs a decision |
| An added charge has a service period of one day, though its text names 20 days | charge lines in `src/nectar/interval-rating.ts` | let a charge carry its own from and to |
| Approval pages show world time: 1 February in New Zealand reads "Sun, Jan 31" | `src/modules/agent-door/pages.ts:37`, shared code | use the company's time zone |
| The next bill shown to the agent is the one already issued | `src/nectar/agent-door/customer-billing.ts:94` | start from the first month not billed |
| Two people sending the same money back at the same moment: one is refused rightly but sometimes with `precondition_failed` and not `return_reference_exists` | `src/nectar/balance.ts:91,103` | check the reference first in the same write |
| No yes for "this month's bills only". The lasting yes stays until it is taken back | approvals | a yes for a named list |
| Installing as the root user stops at "The cached Node runtime is unsafe or incomplete" | the install tool, not this repository | say which folder has the wrong owner |
| Updating needs Nectar stopped, and a shallow copy needs `git fetch --deepen` first | `UPGRADING.md` | one sentence |
| The hosted start page says it runs on your own computer | start page | say where to sign in |

## What a real owner would still stumble over

- The agent's way in, until that is built.
- Hosting and a mail service have to exist before the first bill can be mailed.
- Nectar cannot draft January before 1 January. The real comparison happens on the day the bills go out.
- Two agreed prices for one product wait for an approval each, or become two products.
- A line that says "Dec bal" or carries only a person's name still needs someone who knows the customers.

## Told to the owner and not true, or not whole

- "Nectar can't send email yet." True for a copy on one's own computer only.
- Seats "must be entered that same day, once per customer per month". There was a way without that limit, but nothing named it. Now the refusal does.
- "Prepared Dec 31, 2026", shown on 1 January.
- "A person said this is not a customer's money", stored for four payments of old bills that were left for Xero. It was the agent, and it was customers' money. New lines say what is true. The old entries stay as they were written.

## The move, for a page "Coming from repeating invoices in Xero"

1. List what Xero bills now: customer, lines, seats, price, tax included or not, next date.
2. Enter each customer with the ID you use, one billing email, and other readers as contacts.
3. Enter each price, billed in advance, without GST.
4. Start each plan on the first day Xero has not billed.
5. The owner confirms GST and how credits apply.
6. On that first day, compare each draft with the repeating invoice it replaces.
7. Switch the repeating invoices off in Xero. Then approve and issue.
8. Read one mail, then allow the rest. Finish the old bills in Xero.

**Does not come along:** old invoices and payments, open old bills, Xero's bank rules and automatic bank feed, supplier bills, payroll, the GST return.

**Only the owner:** confirm GST and credits, switch Xero off, approve the bills, allow mail, say yes to each reminder, decide on money nobody can place, enter seat changes.

**Time:** the helper worked about one hour from the old files to 38 mailed bills, and about 1 hour 20 minutes in the rest of January, most of it on three seat changes and two updates. The owner's minutes were not measured.

**Way back:**

1. Download customers, subscriptions, invoices, payments and the bill run.
2. Make the repeating invoices again from the subscriptions without an end date, from the first day Nectar has not billed.
3. Bill `charges_not_billed_json` once by hand.
4. Carry over open balances and kept credits.
5. End the plans in Nectar and take back the yes for mails.
6. Keep one archive for what the files do not hold.

## Where Xero is better

From general knowledge of Xero, not checked for this trial. Xero has the whole ledger, supplier bills, payroll, the GST return and a daily bank feed. Its repeating invoices need no second system. Nectar takes a bank file someone downloads. For the ledger Nectar only fills Pantry by itself; for any other books the entries have to be carried over.

Stay with Xero if you send a handful of bills that hardly ever change, or if one person does the books and the bills in the same place and has no agent. Nectar begins to pay off with seats that change, money with poor references and an agent that does the chasing.

## What an agent can now do that it could not

Bill seats added in the middle of a month paid ahead, on the next bill. Tell an old bill's money from a new one's. Give the owner a bill's real mail state. Point to the way that works when a change is refused.

## Undo

Every cure is a commit that can be taken back alone, and none changes the database. Files already downloaded keep their old columns.

## Not tried

A real Xero account, a real bank feed, real mail arriving, card payments, a customer who leaves or disputes a bill, a second year, a GST return, other currencies, and loading the files into another real service.
