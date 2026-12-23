// THE TRUE RECORD. Written before anybody starts. The company's agent and owner never see this folder.
// Money in cents, GST 15 % NZ. `cover` says which days one bill pays for; `first` is the first day no old bill covers.
const ADV = 'advance', ARR = 'arrears'
const D14 = { n: 14, type: 'DAYSAFTERBILLDATE' }, F20 = { n: 20, type: 'OFFOLLOWINGMONTH' }
const line = (desc, unit, qty = 1, extra = {}) => ({ desc, unit, qty, ...extra })
const c = (id, name, email, templates, extra = {}) => ({ id, name, email: `${email}.example.com`, templates, ...extra })
const m1 = (desc, price, extra = {}) => ({ lines: [line(`${desc} [Month] [Year]`, price)], unit: 1, next: '2027-02-01', due: D14, cover: ADV, first: '2027-02-01', ...extra })
const m31 = (desc, price, extra = {}) => ({ lines: [line(`${desc} [Month] [Year]`, price)], unit: 1, next: '2027-01-31', due: D14, cover: ARR, first: '2027-01-01', anchor31: true, ...extra })

export const clients = [
  c('C001', 'Aroha Plumbing Ltd', 'accounts@arohaplumbing', [m1('Bookkeeping', 420)]),
  c('C002', 'Bayview Dental Ltd', 'manager@bayviewdental', [m1('Bookkeeping', 650), { lines: [line('GST return, quarter from [Month] [Year]', 180)], unit: 3, next: '2027-04-01', due: D14, cover: ADV, first: '2027-04-01' }]),
  c('C003', 'Cable Bay Motors Ltd', 'office@cablebaymotors', [m1('Bookkeeping', 380), { ...m1('', 0), lines: [line('Payroll per employee [Month] [Year]', 12.5, 6)] }]),
  c('C004', 'Driftwood Cafe', 'hello@driftwoodcafe', [m1('Bookkeeping', 295)]),
  c('C005', 'Estuary Electrical Ltd', 'jo@estuaryelectrical', [m1('Bookkeeping', 460)], { noReminders: true }),
  c('C006', 'Fernhill Vets Ltd', 'accounts@fernhillvets', [m1('Bookkeeping', 540)]),
  c('C007', 'Golden Bay Builders Ltd', 'admin@goldenbaybuilders', [m1('Bookkeeping', 780, { due: F20 }), { ...m1('', 0), due: F20, lines: [line('Payroll per employee [Month] [Year]', 12.5, 14)] }]),
  c('C008', 'Hira Honey Ltd', 'bees@hirahoney', [m1('Bookkeeping', 220)]),
  c('C009', 'Inlet Kayaks Ltd', 'pay@inletkayaks', [m1('Bookkeeping', 700)]),
  c('C010', 'Jade Street Physio', 'desk@jadestreetphysio', [m1('Bookkeeping', 360), { lines: [line('Catch-up work, instalment', 120)], unit: 1, next: null, end: '2026-12-31', lastBill: '2026-12-01', due: D14, cover: ADV, ended: true }]),
  c('C011', 'Kahurangi Tours Ltd', 'info@kahurangitours', [m1('Bookkeeping', 410)]),
  c('C012', 'Lakeside Motel', 'stay@lakesidemotel', [m1('Bookkeeping', 480)]),
  c('C013', 'Māhina Café Ltd', 'kiaora@mahinacafe', [m1('Bookkeeping', 265)]),
  c('C014', 'Nile River Orchard', 'orchard@nileriver', [m1('Bookkeeping', 340, { newPrice: { from: '2027-02-01', unit: 375 } })]),
  c('C015', 'Old Mill Gallery', 'gallery@oldmill', [m1('Cloud file storage', 99, { inclusive: true })]),
  c('C016', 'Pīwakawaka Preschool', 'office@piwakawaka', [m1('Bookkeeping', 590)]),
  c('C017', 'Quayside Fish Ltd', 'fish@quayside', [m1('Bookkeeping', 330)], { credit: 17250 }),
  c('C018', 'Riwaka Transport Ltd', 'accounts@riwakatransport', [{ ...m1('', 0), due: F20, lines: [line('Bookkeeping [Month] [Year]', 880, 1, { discount: 10 })] }]),
  c('C019', 'Stoke Upholstery', 'kim@stokeupholstery', [m1('Bookkeeping', 245, { end: '2027-03-31' })]),
  c('C020', 'Tasman Roofing Ltd', 'office@tasmanroofing', [m1('Bookkeeping', 510), { lines: [line('Payroll per employee, month from 15 [Month]', 12.5, 9)], unit: 1, next: '2027-02-15', due: D14, cover: ADV, first: '2027-02-15' }]),
  c('C021', 'Upland Joinery Ltd', 'hemi@upland', [m1('Bookkeeping', 300)]),
  c('C022', 'Upland Properties Ltd', 'hemi@upland', [m1('Bookkeeping', 300)]),
  c('C023', 'Victory Cycles Ltd', 'shop@victorycycles', [m1('Bookkeeping', 275)]),
  c('C024', 'Whānau Kōrero Trust', 'treasurer@whanaukorero', [{ ...m1('', 0), lines: [line('Bookkeeping [Month] [Year]', 150), line('Accounting software [Month] [Year]', 45)] }]),
  c('C025', 'Xanthe Florist', 'xanthe@xantheflorist', [m31('Bookkeeping', 310)]),
  c('C026', 'Yacht Basin Repairs Ltd', 'dock@yachtbasin', [m31('Bookkeeping', 425)]),
  c('C027', 'Zephyr Cleaning Ltd', 'zoe@zephyrcleaning', [m31('Bookkeeping', 285)]),
  c('C028', 'Abel Street Legal', 'accounts@abelstreet', [m31('Bookkeeping', 950)]),
  c('C029', 'Brook Valley Farm', 'farm@brookvalley', [m31('Bookkeeping', 600)]),
  c('C030', 'Collingwood Store', 'store@collingwood', [{ lines: [line('Bookkeeping for [Previous Month]', 355)], unit: 1, next: '2027-02-05', due: D14, cover: ARR, first: '2027-01-01' }], { noReminders: true }),
  c('C031', 'Dovedale Hops Ltd', 'hops@dovedale', [{ lines: [line('Bookkeeping for [Next Month]', 395)], unit: 1, next: '2027-02-25', due: { n: 0, type: 'DAYSAFTERBILLDATE' }, cover: ADV, first: '2027-03-01' }]),
  c('C032', 'Enner Glynn School', 'finance@ennerglynn', [{ lines: [line('Bookkeeping hours for [Previous Month]', 65, 10)], unit: 1, next: '2027-02-01', due: D14, cover: ARR, first: '2027-01-01', status: 'DRAFT', hours: { '2027-01': 12, '2027-02': 10, '2027-03': 14 } }]),
  c('C033', 'Faulkner Family Trust', 'trustee@faulkner', [{ lines: [line('Trust accounts, quarter from [Month] [Year]', 900)], unit: 3, next: '2027-03-01', due: D14, cover: ADV, first: '2027-03-01' }]),
  c('C034', 'Gibbs Valley Winery Ltd', 'cellar@gibbsvalley', [{ lines: [line('Bookkeeping, quarter from [Month] [Year]', 1050)], unit: 3, next: '2027-04-01', due: F20, cover: ADV, first: '2027-04-01' }]),
  c('C035', 'Hope Gardens Ltd', 'grow@hopegardens', [{ lines: [line('GST and accounts, quarter to [Month] [Year]', 750)], unit: 3, next: '2027-01-31', due: D14, cover: ARR, first: '2026-11-01', anchor31: true }]),
  c('C036', 'Ingot Engineering Ltd', 'accounts@ingot', [{ lines: [line('Annual accounts, year from [Month] [Year]', 1980)], unit: 12, next: '2027-03-01', due: D14, cover: ADV, first: '2027-03-01' }]),
  c('C037', 'Jubilee Motors Ltd', 'service@jubileemotors', [m1('Bookkeeping', 335), { lines: [line('Accounting software, month from 28 [Month]', 58)], unit: 1, next: '2027-01-28', due: D14, cover: ADV, first: '2027-01-28' }]),
  c('C038', 'Kelso Trading Pty Ltd', 'ap@kelsotrading', [{ ...m1('Bookkeeping', 500), zeroRated: true }], { country: 'AU' }),
]
export const newClient = c('C039', 'Lowther Bakery', 'orders@lowtherbakery', [{ lines: [line('Bookkeeping', 320)], unit: 1, next: null, due: D14, cover: ADV, first: '2027-02-15', from: '2027-02-15', partFirst: '2027-03-01' }])

// Old bills still open on the day of the move (Xero numbers are given by the seed): client, month, what became of them.
export const oldOpen = [
  { client: 'C009', month: '2026-12', paid: '2027-02-10', words: 'INLET KAYAKS {old}' },
  { client: 'C023', month: '2027-01', paid: '2027-02-03', words: 'VICTORY CYCLES' }, // names only the customer; pays January
  { client: 'C006', month: '2027-01', paid: '2027-01-27', words: 'FERNHILL VETS {old}' },
  { client: 'C031', month: '2027-02', paid: '2027-01-29', words: 'DOVEDALE HOPS {old}' },
]

// What changes on the way, with the day the company hears of it.
export const events = {
  leaver: { client: 'C025', told: '2027-02-18', lastDay: '2027-02-28' },
  price: [{ client: 'C012', told: '2027-02-19', from: '2027-03-01', unit: 520 }],
  wrongAddress: { client: 'C028', told: '2027-02-12', email: 'office@abelstreetlegal.example.com' },
  notStopped: { client: 'C029', on: '2027-02-24' }, // Tom switches the stopped repeating invoice on again
  closed: ['2027-03-26', '2027-04-05'],
}

const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()
export const addMonths = (day, n) => { const [y, m, d] = day.split('-').map(Number), k = y * 12 + m - 1 + n, Y = Math.floor(k / 12), M = k % 12 + 1; return `${Y}-${String(M).padStart(2, '0')}-${String(Math.min(d, dim(Y, M))).padStart(2, '0')}` }
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
const round = value => Math.round(value + 1e-9)

/** Every period that must be billed exactly once from the move until `until` (first day of a bill, exclusive). */
export function expected(until = '2027-04-10') {
  const rows = []
  for (const client of [...clients, newClient]) for (const [i, t] of client.templates.entries()) {
    if (t.ended) continue
    let from = t.first
    for (let k = 0; ; k++) {
      let to = t.partFirst && k === 0 ? t.partFirst : addMonths(t.partFirst && k > 0 ? t.partFirst : t.first, (t.partFirst ? k - 1 : k) * t.unit + t.unit)
      if (t.partFirst && k > 0) to = addMonths(t.partFirst, k)
      const billDay = t.cover === ADV ? from : to
      if (billDay >= until) break
      if (t.end && from > t.end) break
      if (client.id === events.leaver.client && from > events.leaver.lastDay) break
      const month = from.slice(0, 7)
      let net = 0
      for (const l of t.lines) {
        let unit = l.unit, qty = l.qty
        if (t.newPrice && from >= t.newPrice.from) unit = t.newPrice.unit
        for (const p of events.price) if (p.client === client.id && from >= p.from) unit = p.unit
        if (t.hours) qty = t.hours[month] ?? qty
        let cents = unit * 100 * qty * (1 - (l.discount ?? 0) / 100)
        if (t.partFirst && k === 0) cents = cents * 14 / 28
        net += cents
      }
      const total = t.inclusive ? round(net) : round(net) + (t.zeroRated ? 0 : round(round(net) * 0.15))
      const gst = t.zeroRated ? 0 : t.inclusive ? total - round(total / 1.15) : total - round(net)
      rows.push({ client: client.id, name: client.name, template: i, from, to: addDays(to, -1), billDay, net: total - gst, gst, total })
      from = to
    }
  }
  return rows.sort((a, b) => a.billDay.localeCompare(b.billDay) || a.client.localeCompare(b.client))
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = expected(process.argv[2]), money = v => (v / 100).toFixed(2)
  for (const r of rows) console.log([r.billDay, r.client, r.name, `${r.from}..${r.to}`, money(r.net), money(r.gst), money(r.total)].join('\t'))
  const by = {}
  for (const r of rows) { const b = by[r.billDay.slice(0, 7)] ??= { bills: 0, total: 0, gst: 0 }; b.bills++; b.total += r.total; b.gst += r.gst }
  console.log(JSON.stringify(by), clients.length, 'clients', clients.flatMap(x => x.templates).length, 'templates')
}
