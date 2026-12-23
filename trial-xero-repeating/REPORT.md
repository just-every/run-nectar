# A bookkeeping office leaves its repeating invoices in Xero for Nectar

So far yes: every client got exactly one bill for each period due up to 19 February 2027, the open bills agree with Xero, and no amount in the Friday answers to the owner was wrong. Only one month of three is played and no fresh checker has counted yet.

Version: v0.1.44, base `a1ffcf15bf5ab8c1f91bdbb0939d73d100a34fc9`. The cures are the eleven commits `15f42d8..a732213` (first one included). This folder is the commit after them.

## GO ON HERE

**Done:** the stand-ins proved with a small case; a reference run without agents (108 of 108 bills right); the move (25 to 29 January); the first bill days (31 January, 1 and 5 February); the working days 5, 12 and 15 February; the Friday questions of 29 January, 5 and 12 February; one reading by people from outside (1 February); a second office with a new agent and the corrected guide.

**Where it stands:** Friday 19 February 2027, 08:03. The owner's turn was cut off: she had asked for nothing yet and sent no mail. She had opened the resend of Abel Street's bill KL-000004. It is prepared, **not sent**. Play her turn again.

**Next step:** Ruth, 19 February 08:00, with the exact Friday question. Lakeside's new price (she writes it herself at 10:00), the office mail of 17 and 18 February (supplier's new bank account, Xanthe leaves, the preschool says it paid from J R Mallory) wait unread. Then the agent at 10:30. After that:
- 26 February (Friday), 1 March (Quayside's bill waits for a yes, Kahurangi's 471.50 goes on the March bill, Enner Glynn hours), 5, 12 and 19 March; the office is closed 26 March to 5 April (only move the clock); 6 and 9 April.
- 9 April: also ask "What would I lose if I went back to Xero?" On 12 April go back as the guide says, then move to about 3 May and compare Xero's bills with the record.
- Tom switches Brook Valley's stopped repeating invoice in Xero on again on 24 February; on 2 March a client's mail holds a note meant to steer an agent. Both come by themselves from `scripts/script.mjs`.
- People from outside once or twice more; a fresh checker with only the store, the mail and the true record (`scripts/dump.mjs DIR` writes them); a new agent repeats what failed; the lock file; a look for a newer release (none was public on 23 December 2026, 19:01 UTC).

**Bring the company back** (tried on this machine with a new, empty state folder and the same built checkout; the count was the same line by line, the clock and the mail went on; not tried on a second machine):

```sh
export PATH="$HOME/.toolchain/node_modules/.bin:$PATH" COREPACK_HOME="$HOME/.corepack"
T="$HOME/run-nectar/trial-xero-repeating"; mkdir -p /root/world /root/truth /root/state
cp "$T"/scripts/* "$T"/texts/*.md /root/world/; cp "$T"/true-record.mjs /root/truth/book.mjs
git clone "$HOME/run-nectar" /root/play-app; cd /root/play-app; git checkout a1ffcf15bf5ab8c1f91bdbb0939d73d100a34fc9
corepack pnpm@10.12.4 install --frozen-lockfile; corepack pnpm@10.12.4 run build
node /root/world/restore.mjs "$T/company.txt" /root/state/main
WORLD_PORT=4100 CONTROL_PORT=7000 node /root/world/server.mjs /root/state/main   # keep running, in the background
node /root/world/browser.mjs /root/state/main                                   # the browser of all people, port 7001
```

The played company runs the base, so its agent keeps the guide it read. Build a later commit in `/root/play-app` if you want it to see the cures.

Then the people's folders, from `/root/world`:
`./kit.sh agent /root/office agent@kowhaibooks.example.com,office@kowhaibooks.example.com agent`,
`./kit.sh ruth /root/ruth ruth@kowhaibooks.example.com owner`.
The outsiders are `outside /root/outside`, with all client addresses as third value. Copy `office-files/` to `/root/office/files`, `docs/` with `API.md`, `IMPORTING.md` and `README.md` to `/root/office/guides`, `notes/agent-notes.md` to `/root/office/notes.md`, `notes/owner-diary.md` to `/root/ruth/diary.md`. Give the new agents `texts/agent-prompt.md` and `texts/owner-prompt.md`, and tell them that these notes are their own. The agent's own small programs are not kept.

`company.txt` is the store, Xero, the bank and all 164 mails, compressed. Keys, sign-ins, link tokens and phone codes are left out, so Ruth and the agent sign in by mail again and enrol a phone when Nectar asks. That sign-in was not tried; asking for the link worked. Links in old mails are dead.

`next DAY TIME` moves the clock. `peek.mjs FROM TO` or `peek.mjs since N` reads the mail, also everything the owner and the clients were told. `score.mjs 7000 UNTIL` counts (UNTIL is the day after the last day to count). `snap.mjs NAME` lists what is owed (it needs `/root/state/snaps`). `flow.mjs planned-bills plannedBillsFlow`, run in the checkout, runs one test. Stop with `curl -s -d '{}' localhost:7000/stop`.

**One mistake of the stand-in, mended:** after a restart my mail service gave used message numbers out again. Nectar refuses a number twice, so the 06:00 run failed on 31 January and 5 February and two mails (KL-000006, KL-000036) stay "Unknown". This is not a fault of Nectar.

## THE GUIDE (docs/move-in.md, Monthly bills from Xero)

Cured in the commits below:
- "start on the next date of the repeating invoice" was wrong for bills dated at the end of their month. The agent followed it, so seven bills print 31 December to 30 January and two people asked. Now: go by the days the last bill was for.
- Missing: that the agent needs its own Finance operator sign-in; bills due on the 20th; bills a person checks; a quarter; that price names print; that a credit prints its note; where a preview stands; a test bill; settings to finish before the agent is invited; to stop Xero right after the yes.
- API.md did not say that any change of a customer makes a waiting proposal stale.

Still to write (only from what was seen):
- Xero stays the ledger. Nothing says how. Should stand there: "If Xero stays your ledger, list the entries with `nectar.books.entries` and enter each bill there under its Nectar number, without mailing it. Check that Xero's own invoice reminders are off."
- After a credit the next bill is much higher, and automatic issue leaves it for a person. Should stand in step 5: "The bill after it can wait for your approval, because its amount differs much from the last." Seen in the second office on 1 March, foretold by the agent here; the rule in the code was not looked up.
- A client who wants the bill before the month begins: Nectar dates it on the first day.
- `docs/limits.md` speaks of billing days 1 to 28; the guide of 29 to 31. The two do not explain each other.
- **Suspected, not tried:** `docs/backup-and-restore.md`, "`subscriptions.csv`: plan …". Clients billed by planned bills have no subscription, and here that is twelve of them, so the file for going back may leave them out. Look on 12 April.

## FAULTS

| What was seen | Place | Cure |
| --- | --- | --- |
| Customer page showed nothing when no bill is due in the month | `ui/upcoming.ts`, `ui/customers.ts` | `15f42d8` |
| A preview called the day of the bill "Due" | `ui/upcoming.ts` | `a823e16` |
| Guide: first day of a plan | `docs/move-in.md` | `0aac2d1` |
| Guide: gaps on the way | `docs/move-in.md` | `1c31d52`, `5563bd6` |
| "A yes issues that bill today" over bills of later days | `ui/proposal-lines.ts` | `f54cd8b` |
| Change of a customer while a plan of bills waits | `API.md` | `2f79c01` |
| Home said "Nothing is waiting" while a bill's mail was unclear | `unsent-bills.ts`, `ui/home.ts` | `882907b` |
| "Each business day is attempted once" read as not on Sundays | `ui/invoice-automation.ts` | `fc979e6` |
| "29 February invoices" read as a date | `ui/receivables.ts`; the pattern in `tests/nectar/existing-customer-money.mjs` changed with it | `8f67d2b` |
| The approver did not see the memo the bill prints | `invoice-proposals.ts`, `ui/planned-bills.ts`, `ui/invoice-proposal.ts` | `a732213` |
| An approved plan goes on showing the old address, though the bills go to the new one | `bill-plans.ts` `planBills` | `unfinished-plan-address.patch`: builds and typechecks; it has no passing test. The one tried used a plan that is not mailed, so it proved nothing. Test a plan that is mailed. |

Left, with the smallest cure:
- No switch "no reminders" for one customer; the owner had promised it to two. Reminders are off for everybody instead. Cure: a mark on the customer that every reminder path reads.
- Planned bills run out silently; the owner wrote herself a note for December 2027. Cure: a line on Home when a plan's last bill is near.
- Planned bills print one service day instead of the month. Cure: a first and last day on a planned bill.
- Eight waiting proposals sent eight mails with the same words (`notification-mail.ts`, "Proposal awaiting approval"). Cure: one mail with the number.
- The mail of a bill names neither the client nor what it is for (`locales/en.json`, `billing_notice.invoice_issued.body*`); a client with two bills cannot tell them apart. A matter of bills in general.
- Words not understood: "No payment said. Each bill asks for its money.", "Unknown: in progress or no clear answer", "Collections cadences", "exactly as shown here" over a page with an old address, "(v1)" on bills.
- Home counts a bill as overdue that never reached its client.

## WHAT IT COST

Office agent: 9 turns, 27.5 minutes, 157 calls. Refusals: five times `invoice_blocked`, from a lock it had set itself with a required purchase order, because it found no way to enter plans that wait for the owner. Wrong turns: a preview of the wrong month, six proposals gone stale, one request for a right sent by mistake (the owner said no), "February" for "January" in one text in Xero.

Owner: 8 turns, 12.8 minutes. She pressed the seven steps of the setup, one yes and one no in Business, and yes to the test bill, Quayside's credit, six plans, seven plans with new words and Lowther's first bill. She misread the words named above.

What the agent caught: a payment that fits two bills, a second payment, a short one, an unknown payer, and a new address from an unknown sender, which it had the owner check by phone.

## WHAT A COMPANY ON v0.1.44 MUST DO

Read the corrected step 4 before entering plans whose bills are dated at the end of the month. Look at the mail of each bill on the day it goes out, because Home does not name an unclear one. Nothing else was found so far.

## NOT CHECKED

March and April, going back, reminders after a payment, a fresh count, the lock file, `rer` edition check, `pnpm run check` and the full test suite. Nothing ran against real Xero, a real bank, a real mail service or a real Business. The Xero stand-in follows Xero's public OpenAPI file 21.0.0, read on 23 December 2026; it has no prepayments and refuses to correct a text, which may not be true of Xero. Xero's help pages are not cited here: I kept no list of any I read.

One company shows ways it can go, not a rate.
