# GO ON HERE

Played version: v0.1.44 (`a1ffcf1`), the newest public release on 23 December 2026, 18:48 UTC. The cures are `a1ffcf1..93e0a89`; this folder is the commit after them. The play is **not finished**: play 1 stands at 1 February 2027, 09:04, and should run to 5 April.

**Answer so far to "does every contract go on at its agreed price, and can every card client still pay?"** In play 1, yes for every period due until 1 February that has been billed (35 of 37; two wait for a client's answer). Without the cures it took two imports, 74 client lines typed by hand and an invented second site name. What the owner was told was mostly true; the untrue statements are in `result.json`.

One invented company shows ways it can go, not a rate.

## Steps

| Step | State |
|---|---|
| True record, stand-ins, moved clock proved | done |
| The move, play 1 on v0.1.44 | done on 12 January; Sandpiper typed by hand on 15 January |
| Bills of January, with Friday answers of 8, 15, 22 and 29 January | done |
| 1 February | half done, see "Where play 1 stands" |
| February, March, to 2 April | not played: seats up and down, short payment, stop to mails, steering payment words, new order number, early end with refund, Brannock's and Fennel Rail's new terms |
| "What would I lose if I went back?" and going back | not played |
| Fresh checker | not done; the counts in `result.json` come from the builder's own script |
| A new agent repeats what failed, play 2 on the mended build | done to 6 January: one import, 86 ready together, 87 started, 43 cards linked in one press. Not repeated by an agent: a move in parts, the undo refusals. Tests cover both |
| `sources.lock.json` | not regenerated. AGENTS.md line 39 asks for it after the last change; keep the toolchain value of the parent commit |
| Look for a newer release again, move the commits onto it | to do at the end |

**Next step:** a fresh play on the mended build, two new agents, one import, then January to April. The exact store of play 1 is not here (15 MB, 536 KB even when stripped and packed), so play 1 cannot be continued as it stood. On the mended build a new pair of agents reached 6 January in about 17 minutes of real time.

## Bring the company up on a new machine

Node 22.20.0 and pnpm 10.12.4 as pinned, with node under `~/.toolchain/node_modules/.bin` (`npm install --prefix ~/.toolchain node@22.20.0`), where `up.sh` and `bin/` look for it. The scripts expect the home folder `/root`; elsewhere replace `/root/` in them.

```sh
# 1. the mended repository at ~/run-nectar, installed and built
corepack pnpm@10.12.4 install --frozen-lockfile && corepack pnpm@10.12.4 run build
# 2. the stage and the people's commands
cp -r ~/run-nectar/trial-chargebee/stage ~/stage
mkdir -p ~/play/{agent,owner,people,shared,bin,guides/docs}
cp ~/stage/bin/* ~/play/bin/ && chmod +x ~/play/bin/*
for r in agent owner people; do cp ~/run-nectar/trial-chargebee/roles/$r.md ~/play/$r/ROLE.md; done
cp ~/run-nectar/{API,IMPORTING,README,RUN-LOCALLY,UPGRADING}.md ~/play/guides/ && cp -r ~/run-nectar/docs/. ~/play/guides/docs/
cd ~/stage && node truth.mjs truth.json && sha256sum truth.json   # 648402b7...a03
# 3. start: Monday 4 January 2027, 08:15. Folder, control port, Chargebee port
bash up.sh ~/stage/play 9100 9101
export STAGE=9100
node cli.mjs hand run on            # the clock runs; "run off" stops it
node cli.mjs hand to 2027-01-04T09:15:00Z   # moves it, with schedule and Chargebee
node cli.mjs hand raw stripe        # when the owner says I NEED STRIPE
node morning.mjs 2027-01-08         # a new day: letters, bank statements, both hear the date
node new.mjs 50                     # what was said since the last look (it also looks for a second stage)
node cli.mjs hand raw say '{"from":"Maeve","to":"owner","text":"..."}'   # speak for somebody
node cli.mjs hand sql "select number, status from nc_invoices"
pkill -TERM -f "node stage.mjs"     # saves; up.sh starts it again from the same folder
```

Checked: the packed copy of the scripts starts an empty company, moves the clock and lets Chargebee bill. Not checked: these lines one after another on another machine.

The agents get `roles/agent.md` or `roles/owner.md`, are told that it is Monday 4 January 2027, that `wait` returns after nine minutes, and that days come as a line from "(the day)". The owner begins with the two sentences of the brief. `nectar wait` needs a Bash limit of ten minutes. The owner's days in play 1: 4, 8, 11, 12, 14, 15, 20, 22, 26, 28, 29 January and 1 February.

Play by hand, because `letters.mjs` does not hold them: Northgate's right address (accounts@northgate.example.com) after its mail comes back; Carrick Coaches leaves on 8 March with EUR 3,198.00 back (tell the owner); the end questions on 5 April; answers of clients, Maeve, Dara the accountant and Padraig the web contractor. How they answered is in `told/`. `bank.mjs` pays for the clients who pay by transfer and plays the short payment and the steering words.

## Where play 1 stands (1 February 2027)

- 88 contracts bill in Nectar, 28 bills issued, nobody billed twice. Chargebee bills nobody.
- **Alder Point** (USD 5,650.00) is a draft. It answered on 26 January that APS-2026-0417 stays; the agent never read it and told the owner three times that there was no answer.
- **Weir & Daughters** asked on 28 January for three more seats from 8 February. Unread too.
- **Old Mill** ended in Chargebee on 1 February. A letter asking whether they go on waits for the owner's word.
- **Northgate**: its bill of 20 January came back. The new address reached the owner; the bill is not sent again.
- Owed: Carrick EUR 3,837.60, St Brendan EUR 3,300.00, Northgate GBP 285.40, Tamsin GBP 3,160.00, Pinecrest USD 230.00.

## Faults found

Cured, each in a commit of its own:

| Fault, seen in the play or a probe | Place | Commit |
|---|---|---|
| VAT numbers and exemptions did not move; 35 of 42 contracts were held wrongly | `movein/chargebee-tax.ts` (new), `chargebee-shadow.ts` | `8d8cfb7` |
| A book could not move in parts: agreed prices of the second part conflicted. Undoing the first part ended in an error 500 | `movein/chargebee-prices.ts` (new), `undo-blockers.ts` | `b5cb441` |
| Card clients could not be linked together, and the check did not see their cards | `movein/chargebee-cards.ts` (new), `first-payment.ts` | `3500852` |
| Days to pay that stand only on a subscription were not named | `movein/chargebee-attention.ts` | `330956f` |
| A refused capture or undo showed internal names | `ui/html.ts`, `ui/review.ts` | `9dc1421` |
| Guide sentences, see below | `IMPORTING.md` | `8c79e42` |
| A yearly price waiting for approval was called "Flat monthly"; a tiered one named no rhythm | `ui/price-approvals.ts` | `98e4f2e` |
| "Not reconciled" stood beside every client before any draft existed | `movein/cutover.ts`, `ui/review.ts` | `93e0a89` |

Seen, not cured:

1. **Approving an agreed price mails the client** "Billing correction and draft invoice explanation", with an internal price id. Both owners met it; in play 2 it went out to Brannock. Smallest cure: say it beside the Approve button, and write it in the client's words with the product's name. Places: `draft-correction-mail.ts` for the mail, `ui/credit-correction.ts` for the page.
2. **The reason or number of an exemption is not printed on the bill** unless it stands in the client's Invoice memo. Smallest cure: print the stored reference. A matter of bills in general.
3. **Days to pay and order numbers are typed by hand** (32 clients in play 2). Smallest cure: carry `net_term_days` and `po_number` into the client's bill settings. Nectar allows 15, 30, 45 or 60 days there (`invoice-content.ts:43`).
4. **"(v2)" or "(v7)" is printed on clients' bills** (`priceLabel`, `inputs.ts:34`). The owner and four clients did not understand it. An agreed price becomes a further version, so a moved book shows it often.
5. **"Paid invoice" still says "Due 11 February, Net 30"** and never that a card was charged (Rathgar).
6. **Receivables goes on naming an old Chargebee bill** after it was paid there (Dovecote, KL-4137). No way was found to clear it.
7. **Saving the business details drops a prepared tax policy** without saying so beforehand (play 2).
8. **Move in opens on Stripe Billing**; a Chargebee mover has to find the link at the top.
9. **`price_change` refuses a yearly price** with `pricing_cadence_change_requires_separate_terms` and names no next step.
10. **"Check who bills whom"** counts a paused contract as billed by Chargebee and leaves an ending one out of its count without saying so.
11. **One client cannot be left out of the switch for bills by mail**; both agents kept it off because of the two who want paper.

Suspected only: uploading again, on the mended version, a capture that v0.1.44 already moved in will conflict for customers whose VAT facts are now carried. Whether customers that Chargebee made in a real Stripe account have a default payment method is unknown.

Not Nectar's: the sender `auth@example.test`, the agent's name "Agent door conformance" and the server's date of December 2026 come from the stand-ins.

## The guide

In the commits already: what else to read (`comments`, `unbilled_charges`, scheduled changes), who can read the check, moving in parts, cards through the company's own Stripe account, what a bill prints about an exemption. Still missing or wrong:

- *"The same day, cancel each started subscription in Chargebee at the end of its term"*. Add: "First look under Chargebee's email notifications whether a cancelled or scheduled cancellation is mailed to customers, and switch that off." Both owners stopped here.
- *"Record purchase order numbers and payment terms on the customer"* (step 5). It should say: "before that customer's first bill here; the terms can be 15, 30, 45 or 60 days."
- Missing: "Bills are not mailed until you turn that on or send each one. The switch mails every customer who has an address."
- Missing: "A price in tiers is not moved. Enter it under Prepare a tiered price version, have it approved, and start the contract on its renewal day."
- Missing: "Compare the last four digits before the first charge: Stripe's default card can be a newer one than Chargebee shows." (Harbor & Finch)
- Missing: which rights a restricted Stripe key needs. The play used Customers read, Payment methods read, Payment intents write, Charges read; not proved against real Stripe.
- Missing: what to do with a charge that waits in Chargebee when the contract ends there (Marrow & Pine, USD 350.00).
- *"To go back before a subscription's first bill here ..."* says nothing of going back after it. Not played, so no sentence is offered.
- `docs/bill-runs`: *"The invoice date can be any day from the end of the billed period up to today"* is wrong for bills in advance.

`notes/agent-1.md` holds 18 points of the first agent, with quotes.

## What a company on v0.1.44 must do today

Move the whole book in one capture, not in parts. Type each client's VAT number or exemption before the check. Link each card client on its first bill. Read a proposal's page to its end before approving: it may mail the client.

## Checks

At `93e0a89`: build 0, typecheck 0, `contract-docs check` 0, `api-fields --check` 0, `build-deployment-spec --check` 0, `chargebee-change-over` 0. At `98e4f2e`: `chargebee-yearly`, `chargebee-move`, `chargebee-import`, `chargebee-change-over`, `move-company` 0. `flows.mjs`, which holds the changed test for `98e4f2e`, stopped late with "fetch failed" while a later journey was setting up; the reason was not looked into, and it was not run again.

Not checked: anything against real Chargebee, Stripe, mail or bank. Chargebee's help pages were refused by this machine's network, so the stand-in follows its public OpenAPI file on GitHub (version 2026-12-15, read on 23 December 2026). The stand-in for a Business has no policy editor, no Today page and no mail relay.

## In this folder

`told/` what everybody wrote (play 2 packed: `base64 -d told/play-2.txt.xz.b64 | xz -d`), `notes/` the agents', owners' and clients' own notes, `roles/` what they were given, `stage/` the scripts and the true record, `store/play-1.json` bills and contracts as they stood, `result.json` the counts.
