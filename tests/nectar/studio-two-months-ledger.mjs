// The studio's books for November and December 2026, written out by hand in
// pence before Nectar was asked. Harbor's dollar bill has its own lines below.

// Date, kind, customer, change in what is owed, VAT on a sale.
export const NOVEMBER = [
  ['2026-11-02', 'invoice', 'Tern', 12000, 2000],
  ['2026-11-02', 'invoice', 'Marlow Bakery Ltd', 180000, 30000],
  ['2026-11-02', 'invoice', 'Marlow Bakery Ltd', 180000, 30000],
  ['2026-11-04', 'payment', 'Marlow Bakery Ltd', -180000, null],
  ['2026-11-05', 'payment', 'Tern', -12000, null],
]
export const DECEMBER = [
  ['2026-12-01', 'invoice', 'Tern', 19200, 3200],
  ['2026-12-02', 'payment', 'Tern', -19200, null],
  ['2026-12-03', 'payment', 'Marlow Bakery Ltd', -180000, null],
]
// Every transfer was matched to its bill days later, from a statement. The bill is still paid on the day the money
// came, so the payment itself settles it in Pantry. Books that nobody sends to read each match on its own.
export const MATCHED_LATER = [
  ['2026-11-04', 'application', 'Marlow Bakery Ltd', 0, null],
  ['2026-11-05', 'application', 'Tern', 0, null],
  ['2026-12-02', 'application', 'Tern', 0, null],
  ['2026-12-03', 'application', 'Marlow Bakery Ltd', 0, null],
]
// Harbor: $300.00 billed at 0.79 is 237.00. 240.00 arrived on 3 December, so nothing is owed and 3.00 was gained.
export const HARBOR = { rate: '0.79', billed: 23700, arrived: 24000, gained: 300 }
// November: 3,720.00 billed with 620.00 VAT, 1,920.00 received, the second stage still owed.
export const AFTER_NOVEMBER = { customersOwe: 180000, taxOnSales: 62000, sales: 310000, money: 192000 }
// Both months: 192.00 more billed with 32.00 VAT, 1,992.00 more received, nothing owed.
export const AFTER_DECEMBER = { customersOwe: 0, taxOnSales: 65200, sales: 326000, money: 391200 }
