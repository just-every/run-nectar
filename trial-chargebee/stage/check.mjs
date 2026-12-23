import { company, upload } from './probe.mjs'
const { h, api, owner } = await company()
const files = { ...upload(), ...(process.argv[2] ? { untaxed_reference: process.argv[2] } : {}) }
try {
  const preview = await api('import.preview', files)
  for (const row of preview.attention) if (/tax|VAT|exempt/i.test(row.reason) && !/retained/.test(row.reason)) console.log(row.location, '|', row.reason.slice(0, 330))
  let done = await api('import.apply', { ...files, fingerprint: preview.fingerprint })
  while (done.next) done = await api(done.next.action, done.next.body)
  console.log(done.state)
  let check = await api('shadow/check?source=chargebee')
  const { list, ...head } = check
  console.log(JSON.stringify(head, (k, v) => Array.isArray(v) ? `[${v.length}]` : v).slice(0, 1500), Object.keys(check))
  const { writeFileSync } = await import('node:fs'); writeFileSync('/root/stage/check-out.json', JSON.stringify(check, null, 1))
} catch (error) { console.log(error.message.slice(0, 600)) } finally { await h.close() }
