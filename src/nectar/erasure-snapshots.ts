import { REVENUE_POLICY_VERSION } from './revenue-allocation'

// Shared report/run snapshots keep other customers and their numeric totals.
// The selected customer's structured free text is withdrawn recursively.
const structural = new Set(['id','customer','customerId','subscription','subscriptionId','invoice','invoiceId','sourceId','lineId','paymentId','period','periodStart','periodEnd','start','end','date','issueDate','dueDate','currency','kind','status','metric','version','quantity','unitAmount','unit_amount','href','path'])
// Only these allocation methods also occur verbatim as schedule policies.
// Keep personal matches active everywhere else, including nested evidence.
const policyMethods = new Set(['one-time-service-date', 'unused-minimum-at-settlement', 'zero-consideration', 'consumption-quantity-largest-remainder'])
function revenuePolicy(table: string, column: string, key: string, value: unknown) {
  if (table === 'nc_period_closes' && column === 'packet_json') return key === 'policyVersion' && value === REVENUE_POLICY_VERSION
  if (column !== 'basis_json') return false
  if (table === 'nc_revenue_schedules') return key === 'version' && value === REVENUE_POLICY_VERSION
  return table === 'nc_revenue_entries' && key === 'method' && typeof value === 'string' && policyMethods.has(value)
}

// Fields of a record that hold Nectar's own words, amounts and dates, never a person's.
const typed = new Set([...structural].filter(key => !['customer','subscription','invoice','href','path'].includes(key) && !/id$/i.test(key)))
const amountOrDate = /^-?\d{1,4}%?$|^-?\d+[.,]\d+$|^\d{4}-\d{2}(?:-\d{2})?$/
const codeWord = /^[A-Za-z][A-Za-z0-9_-]*$/
// The company's own catalog and links, and the names and addresses of its other customers.
const othersOwn = new Set(['nc_products','nc_prices','nc_meters','nc_features','nc_coupons','nc_promotion_codes','nc_billing_entities','nc_payment_links','nc_customers','nc_contacts'])

// Fields that say who the customer is. What stands there names a person also when it is a plain number or word.
const naming = /^(?:(?:customer|buyer)_?(?:name|email)?|(?:customer)?_?external_?id|(?:billing)?_?email)$/i

const strings = (text: string): string[] => {
  const held: string[] = []
  try { JSON.parse(text, (_key, value) => { if (typeof value === 'string') held.push(value); return value }) } catch { return [] }
  return held
}

/** A customer's words: `all` goes from that customer's records and lines, `elsewhere` also from everybody else's.
 * An amount, a word Nectar uses, or what the company or another customer has too identifies nobody there.
 * `named` goes from everybody's fields that say who a customer is, unless another customer is called the same. */
export interface Personal { all: string[]; elsewhere: string[]; named: string[] }
interface Image { table: string; row: Record<string, unknown>; scoped: boolean }
export function personalWords(identity: string[], cells: { place: string; value: string }[], images: Image[], words: ReadonlySet<string>, company: Record<string, unknown>, othersRow: (image: Image) => boolean): Personal {
  const shared = new Set<unknown>(Object.values(company)), others = new Set(shared), places = new Set<string>()
  const known = new Set(identity), wanted = new Set(cells.map(cell => cell.value).filter(value => !known.has(value)))
  for (const image of images) for (const [column, value] of Object.entries(image.row)) {
    const { table, scoped } = image
    if (typeof value !== 'string') continue
    if (column.endsWith('_json')) {
      if (wanted.size && !scoped && othersRow(image)) for (const held of strings(value)) if (wanted.has(held)) shared.add(held)
      continue
    }
    if (words.has(column) && codeWord.test(value) || !scoped && othersOwn.has(table)) shared.add(value)
    if (!scoped && (table === 'nc_customers' || table === 'nc_contacts')) others.add(value)
    if (!scoped) places.add(`${table}.${column}=${value}`)
  }
  for (const { place, value } of cells) if (!known.has(value) && places.has(`${place}=${value}`)) shared.add(value)
  const all = [...new Set([...cells.map(cell => cell.value), ...identity])]
  return { all, elsewhere: all.filter(value => !shared.has(value) && !amountOrDate.test(value)), named: identity.filter(value => !others.has(value)) }
}

export function redactShared(value: unknown, ids: Set<string>, personal: Personal, table: string, column: string): unknown {
  return redactValue(value, ids, personal, false, '', table, column)
}

function redactValue(value: unknown, ids: Set<string>, personal: Personal, owned: boolean, key: string, table = '', column = ''): unknown {
  if (typeof value === 'string') {
    if (ids.has(value) || !owned && typed.has(key)) return value
    if ((owned ? personal.all : personal.elsewhere).includes(value) || naming.test(key) && personal.named.includes(value)) return '[erased]'
    return owned && !structural.has(key) ? '' : value
  }
  if (Array.isArray(value)) return value.map(v => redactValue(v,ids,personal,owned,key))
  if (value && typeof value === 'object') {
    const entries=Object.entries(value)
    const selected=owned||entries.some(([k,v])=>['id','customer','customer_id','customerId','subscription','subscription_id','subscriptionId','invoice','invoice_id','invoiceId','sourceId','paymentId','record_id'].includes(k)&&typeof v==='string'&&ids.has(v))
    // Table and column apply only to the root object, never to children.
    return Object.fromEntries(entries.map(([k,v]) => [k,
      !selected && revenuePolicy(table, column, k, v) ? v : redactValue(v, ids, personal, selected, k)
    ]))
  }
  return value
}
export function redactSnapshotCsv(text:string,ids:ReadonlySet<string>,personal:Personal) {
  const rows:string[][]=[];let row:string[]=[],cell='',quoted=false
  for(let i=0;i<text.length;i++){
    const char=text[i]
    if(char==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++}else quoted=!quoted}
    else if(!quoted&&(char===','||char==='\n')){row.push(cell);cell='';if(char==='\n'){rows.push(row);row=[]}}
    else if(!quoted&&char==='\r')continue
    else cell+=char
  }
  if(cell||row.length){row.push(cell);rows.push(row)}
  return rows.map(r=>r.map(c=>{const value=(r.some(cell=>ids.has(cell))?personal.all:personal.elsewhere).includes(c)?'[erased]':c;return /[",\r\n]/.test(value)?`"${value.replaceAll('"','""')}"`:value}).join(',')).join('\r\n')+'\r\n'
}
