// Halyard Desk Inc is invented, and so is everyone who buys from it. It sells
// a shared support inbox by the month, billed in arrears on the 1st in Denver.
// The amounts below are the whole opening book: change one and the hand
// figures in week.mjs change with it.
export const company = { legal_name: 'Halyard Desk Inc', timezone: 'America/Denver', invoice_prefix: 'HD', payment_terms_days: 15 }
export const plans = [
  { code: 'starter', name: 'Starter', kind: 'flat', unit_amount: '49.00' },
  { code: 'team', name: 'Team', kind: 'seat', unit_amount: '15.00' },
  { code: 'scale', name: 'Scale', kind: 'flat', unit_amount: '600.00' },
]
// [account, name, billing contact, plan, seats, first service day]
export const customers = [
  ['HD-01', 'Alder Street Dental', 'mira', 'starter', 1, '2026-10-01'],
  ['HD-02', 'Brightwater Kayaks', 'tomas', 'starter', 1, '2026-10-01'],
  ['HD-03', 'Cobalt Freight', 'ines', 'team', 32, '2026-10-01'],
  ['HD-04', 'Dunmore Optics', 'paul', 'starter', 1, '2026-10-01'],
  ['HD-05', 'Eastfield Bakery', 'noor', 'starter', 1, '2026-10-01'],
  ['HD-06', 'Finch and Rowe', 'greta', 'team', 8, '2026-10-01'],
  ['HD-07', 'Gable Roofing', 'otis', 'starter', 1, '2026-10-01'],
  ['HD-08', 'Harrow Museum', 'lena', 'team', 12, '2026-10-01'],
  ['HD-09', 'Ironbark Studio', 'sam', 'team', 5, '2026-10-01'],
  ['HD-10', 'Juniper Vets', 'dale', 'team', 10, '2026-10-01'],
  ['HD-11', 'Kestrel Air', 'ruth', 'scale', 1, '2026-10-01'],
  ['HD-12', 'Larkspur Clinics', 'abel', 'scale', 1, '2026-10-01'],
  ['HD-13', 'Marlow Print', 'joan', 'team', 14, '2026-10-01'],
  ['HD-14', 'Northgate Tutors', 'emil', 'team', 6, '2026-10-01'],
  ['HD-15', 'Orchard Lane School', 'vera', 'team', 20, '2026-10-01'],
  ['HD-16', 'Pinecrest Cabins', 'hugo', 'team', 4, '2026-10-01'],
  ['HD-17', 'Quarry Climbing', 'iris', 'starter', 1, '2026-10-01'],
  ['HD-18', 'Redwood Legal', 'max', 'scale', 1, '2026-10-01'],
  ['HD-19', 'Saltmarsh Foods', 'cleo', 'team', 9, '2026-10-01'],
  ['HD-20', 'Tidepool Swim', 'finn', 'starter', 1, '2026-10-01'],
  ['HD-21', 'Umber Ceramics', 'thea', 'starter', 1, '2026-10-01'],
  ['HD-22', 'Vantage Surveyors', 'karl', 'team', 7, '2026-10-01'],
  ['HD-23', 'Willow Hospice', 'jude', 'team', 16, '2026-10-01'],
  ['HD-24', 'Yarrow Pharmacy', 'nell', 'team', 11, '2026-10-01'],
  ['HD-25', 'Zephyr Bikes', 'arlo', 'starter', 1, '2026-10-01'],
  ['HD-26', 'Ashdown Travel', 'beth', 'starter', 1, '2026-10-01'],
  ['HD-27', 'Birch Hill Farm', 'cody', 'starter', 1, '2026-10-01'],
  ['HD-28', 'Calder Engineering', 'dina', 'scale', 1, '2026-10-01'],
  ['HD-29', 'Drift Coffee', 'evan', 'team', 3, '2026-11-01'],
  ['HD-30', 'Elmswood Theatre', 'faye', 'team', 8, '2026-11-01'],
].map(([account, name, contact, plan, seats, start]) => ({ account, name, plan, seats, start, email: `${contact}@${name.toLowerCase().replaceAll(' ', '-')}.example.test` }))
