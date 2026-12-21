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

export function redactShared(value: unknown, ids: Set<string>, personal: string[], table: string, column: string): unknown {
  return redactValue(value, ids, personal, false, '', table, column)
}

function redactValue(value: unknown, ids: Set<string>, personal: string[], owned: boolean, key: string, table = '', column = ''): unknown {
  if (typeof value === 'string') {
    if (ids.has(value)) return value
    if (personal.includes(value)) return '[erased]'
    if (owned && !structural.has(key)) return ''
    return personal.includes(value) ? '[erased]' : value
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
export function redactSnapshotCsv(text:string,personal:string[]) {
  const rows:string[][]=[];let row:string[]=[],cell='',quoted=false
  for(let i=0;i<text.length;i++){
    const char=text[i]
    if(char==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++}else quoted=!quoted}
    else if(!quoted&&(char===','||char==='\n')){row.push(cell);cell='';if(char==='\n'){rows.push(row);row=[]}}
    else if(!quoted&&char==='\r')continue
    else cell+=char
  }
  if(cell||row.length){row.push(cell);rows.push(row)}
  return rows.map(r=>r.map(c=>{const value=personal.includes(c)?'[erased]':c;return /[",\r\n]/.test(value)?`"${value.replaceAll('"','""')}"`:value}).join(',')).join('\r\n')+'\r\n'
}
