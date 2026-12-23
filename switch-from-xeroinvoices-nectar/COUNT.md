# The last count

A counter who had seen nothing of the month got only the old records, the four bank files, the messages the mail service was given, a copy of Nectar's database from 1 February and one page of facts known to the owner. It worked out by itself what each customer should have been billed, had paid and still owed, and compared.

**Missed 0, doubled 0, lost 0. Untrue: 27 records of three kinds.**

| | Expected | Found |
|---|---|---|
| January bills | 38: 42,328.62 + 6,349.33 = 48,677.95 | the same, no customer differs |
| February bills | 38: 43,124.40 + 6,468.69 = 49,593.09 | the same, no customer differs |
| Received for Nectar's bills | 46,614.75 in 38 payments | the same |
| of which on January's bills | 45,881.62 | the same |
| Kept as credit, then used in February | 733.13, Johnsonville Optics | the same |
| Credit from the old service | 57.50, Island Bay Vet | taken off January |
| Money for old bills in Xero | 3,192.33 | none of it in Nectar |
| Still owed for January | 2,738.83 | Mana Legal 1,992.38, Southerly 537.05, Kākāpō 209.40 |
| Bank lines | 54, of them 44 different | the 10 repeats not counted twice |
| Bills mailed | 38 and 38 | none missed or doubled; all 76 PDFs right |
| Reminders | 2 | Southerly and Mana, 22 January |

## Untrue records

1. Four bank lines for old bills say "A person said this is not a customer's money". Written before the cure 3076d93. New lines no longer say so.
2. Two added charges have a service period of one day, though their text names 20 and 13 days. Amount and month are right.
3. 21 customers are recorded as past due from the due date itself. 16 of them had paid by the end of that day. Not mended, see DETAILS.

None of these reached a customer.

## What the counter could not check

- Whether a mail arrived. The records show what the mail service was given.
- Two customers' addresses, because the old files have none for them. The owner gave these to the helper.
- Who really chose where a payment goes. 19 older entries say a person did while the recorded actor is the helper. Cured for new ones by 4965bd5.
- What "Hart L, Books" 200.00 was meant for. It was put on the January bill.
- Payers known only by a contact's name were matched by contact and exact amount.
- Nine archive exports are marked "aborted" in the store. Looked up afterwards: all nine files exist. The export tool clears its temporary copy when it is done and records that with this word (shared code, `modules/portability/import.mjs:295` of the pinned tool). Misleading to a reader, no harm to the backups.
