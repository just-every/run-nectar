// peek.mjs FROM_ID [TO_ID]: reads mails of the played world without marking them as read. peek.mjs since ID: only headings.
const { mail } = await fetch(`http://127.0.0.1:${process.env.CONTROL_PORT ?? 7000}/state`, { method: 'POST', body: '{}' }).then(r => r.json())
const [a, b = a] = process.argv.slice(2)
if (a === 'since') for (const m of mail.filter(m => Number(m.id) >= Number(b))) console.log(m.id, m.at, m.from, '->', m.to.join(','), '|', m.subject)
else for (const m of mail.filter(m => Number(m.id) >= Number(a) && Number(m.id) <= Number(b))) console.log(`--- ${m.id} ${m.at} ${m.from} -> ${m.to.join(',')}\n${m.subject}\n\n${m.text}\n`)
