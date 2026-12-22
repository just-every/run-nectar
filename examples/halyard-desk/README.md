# Halyard Desk

Halyard Desk Inc is a fictional help-desk software company in Denver with
thirty subscribers. Robin Vale owns it, Sasha Lind keeps its books, and an
agent runs its billing for the week of Monday 30 November to Friday 4 December
2026. Everything here is synthetic.

```sh
pnpm run build:app
node examples/halyard-desk/week.mjs
```

The script starts the built Worker on an empty local store, opens the book
through the public API and plays the week in under a minute. Only the card
network and the mail provider are simulated. It prints every call with who made
it and checks Friday's figures against the ones below. Set `HALYARD_TRACE` to a
file path to keep the full trace, or `HALYARD_SERVER` to play the same week on
another build's `dist/server`.

[book.mjs](book.mjs) holds the company, its prices and its customers,
[open.mjs](open.mjs) its history up to the week, and [week.mjs](week.mjs) the
week.

## The book

| Plan | Price a month |
| --- | --- |
| Starter | $49.00 flat |
| Team | $15.00 a seat |
| Scale | $600.00 flat |

Months are billed in arrears: November is invoiced on 1 December, due in 15
days. Twenty-eight customers started on 1 October and two on 1 November. All
but Juniper Vets paid October on 12 November.

## The week

| Day | What happens | Who acts |
| --- | --- | --- |
| Monday | Juniper Vets' October invoice is 14 days late | The agent proposes a reminder, Robin approves |
| Monday | Harrow Museum went from 12 to 16 seats on 16 November | The agent proposes, Robin approves |
| Monday | Brightwater Kayaks moves from Starter to 5 Team seats, and Cobalt Freight from 32 Team seats to Scale, both on 1 December | The agent proposes, Robin approves |
| Tuesday | November is invoiced under the owner's saved policy | Nobody |
| Tuesday | Larkspur Clinics' card pays $600.00; Finch and Rowe's card is declined for $120.00 | Robin charges saved cards |
| Wednesday | Eight transfers arrive | Sasha records them |
| Wednesday | Orchard Lane School disputes $75.00 of its $300.00 invoice | The customer raises it, Sasha places the hold |
| Wednesday | Larkspur Clinics gets $120.00 back for an outage | The agent proposes, Sasha prepares, Robin approves |
| Thursday | Eight more transfers arrive, one of them Juniper Vets' October payment, and Marlow Print pays $210.00 a second time | Sasha records them |
| Thursday | Harrow Museum asks why its bill has two Team lines | The agent answers from the invoice |
| Thursday | Pinecrest Cabins cancels from 1 January | The agent proposes, Robin approves |
| Friday | Marlow Print's second payment goes back by wire | Robin sends and records it |

## Friday's figures

| | Amount | How it adds up |
| --- | --- | --- |
| Billed | $5,444.00 | 30 November invoices: $5,414.00, plus $30.00 for Harrow Museum's four seats over 15 of 30 days |
| Received | $3,950.00 | $2,990.00 November transfers, $600.00 card, $150.00 October, $210.00 paid twice |
| Refunded | $120.00 | Larkspur Clinics, to its card |
| Returned | $210.00 | Marlow Print's second payment, by wire |
| Kept | $3,620.00 | $3,950.00 − $120.00 − $210.00 |
| Owed | $1,854.00 | 14 invoices due 16 December, including Finch and Rowe's $120.00 and Orchard Lane School's $300.00 |

The $210.00 return shows on Marlow Print's balance. It is not in the cash
refunds report, so add it when you say what went back to customers.

| Recurring revenue | Amount | Why |
| --- | --- | --- |
| End of October | $5,249.00 | 28 customers |
| End of November | $5,474.00 | $165.00 from two new customers, $60.00 from Harrow Museum's seats |
| End of December | $5,620.00 | Brightwater Kayaks $26.00, Cobalt Freight $120.00 |
| End of January | $5,560.00 | Pinecrest Cabins leaves, $60.00 |

December and January assume nothing else changes.
