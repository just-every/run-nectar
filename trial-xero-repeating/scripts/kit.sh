#!/bin/bash
# kit.sh PERSON FOLDER BOXES KINDS: writes a person's own commands into their folder.
P="$1"; F="$2"; BOXES="$3"; KINDS="$4"; C="${CONTROL_PORT:-7000}"; B="${BROWSER_PORT:-7001}"
mkdir -p "$F"
cat > "$F/browser" <<EOS
#!/usr/bin/env node
// browser open URL | look [WORDS] | click REF | type REF TEXT | choose REF OPTION | tick REF | upload REF FILE... | back
const [command, ...args] = process.argv.slice(2)
fetch('http://127.0.0.1:$B', { method: 'POST', body: JSON.stringify({ who: '$P', folder: '$F', command, args }) }).then(r => r.text()).then(console.log)
EOS
cat > "$F/today" <<EOS
#!/bin/bash
curl -s -d '{}' http://127.0.0.1:$C/now; echo
EOS
cat > "$F/mail" <<EOS
#!/usr/bin/env node
// mail | mail all | mail sent | mail read ID | mail send TO SUBJECT TEXT   (TEXT may be @FILE; several addresses with commas)
import { readFileSync } from 'node:fs'
const boxes = '$BOXES'.split(','), [c = 'new', ...a] = process.argv.slice(2)
const ask = (door, body) => fetch('http://127.0.0.1:$C/' + door, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json())
const text = v => v?.startsWith('@') ? readFileSync(v.slice(1), 'utf8') : v
const out = c === 'read' ? await ask('read', { boxes, id: a[0] }) : c === 'send' ? await ask('send', { from: boxes[0], to: a[0], subject: a[1], text: text(a.slice(2).join(' ')) }) : c === 'sent' ? await ask('sent', { boxes }) : await ask('mail', { boxes, all: c === 'all' })
if (c === 'read' && out.text) console.log(\`From: \${out.from}\nTo: \${out.to}\nDate: \${out.at}\nSubject: \${out.subject}\n\n\${out.text}\`)
else if (Array.isArray(out)) console.log(out.length ? out.map(m => \`\${m.id}  \${m.at}  \${m.from ? m.from + ' -> ' : ''}\${m.to}  \${m.subject}\${m.read === false ? '  (new)' : ''}\`).join('\n') : 'No new mail.')
else console.log(JSON.stringify(out))
EOS
if [[ "$KINDS" == *owner* ]]; then
cat > "$F/authenticator" <<EOS
#!/bin/bash
# authenticator KEY  -> the six digits your phone shows now for that key
curl -s -d "{\"secret\":\"\$1\"}" http://127.0.0.1:$C/code; echo
EOS
cat > "$F/business" <<EOS
#!/bin/bash
# business -> what your agent asks you to allow, and calls that wait for you in Nectar | business allow N | business refuse N
case "\$1" in allow) D='{"id":"'\$2'","yes":true}'; curl -s -d "\$D" http://127.0.0.1:$C/decide;; refuse) D='{"id":"'\$2'","yes":false}'; curl -s -d "\$D" http://127.0.0.1:$C/decide;; *) curl -s -d '{}' http://127.0.0.1:$C/waiting;; esac; echo
EOS
fi
if [[ "$KINDS" == *agent* ]]; then
cat > "$F/door" <<EOS
#!/usr/bin/env node
// Nectar's agent door through the company's Business: door list | door show TOOL | door call TOOL JSON [REQUEST_STATE] | door ask SCOPE,SCOPE WHY
// JSON may be @FILE. A value {"\$file":"PATH"} inside it is replaced by that file's text.
import { readFileSync } from 'node:fs'
const [c, name, json, state] = process.argv.slice(2)
const ask = (door, body = {}) => fetch('http://127.0.0.1:$C/' + door, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json())
const files = v => Array.isArray(v) ? v.map(files) : v && typeof v === 'object' ? v.\$file ? readFileSync(v.\$file, 'utf8') : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, files(x)])) : v
if (c === 'list') { const { tools, notice } = await ask('tools'); for (const t of tools ?? []) console.log(\`- \${t.name}: \${t.description.split('. ')[0]}.\`); if (notice) console.log(JSON.stringify(notice, null, 1)) }
else if (c === 'show') { const { tools } = await ask('tools'), t = tools.find(t => t.name === name); console.log(t ? JSON.stringify({ name: t.name, description: t.description, inputSchema: t.inputSchema }, null, 1) : 'Not open to you. door ask asks the owner for a scope.') }
else if (c === 'ask') console.log(JSON.stringify(await ask('ask', { scopes: name.split(','), why: json })))
else if (c === 'call') console.log(JSON.stringify(await ask('call', { name, args: files(JSON.parse(json?.startsWith('@') ? readFileSync(json.slice(1), 'utf8') : json || '{}')), requestState: state }), null, 1))
else console.log('door list | show TOOL | call TOOL JSON [REQUEST_STATE] | ask SCOPES WHY')
EOS
cat > "$F/xero" <<EOS
#!/usr/bin/env node
// Xero's Accounting API for Kōwhai Ledger Office: xero GET /RepeatingInvoices | xero GET '/Invoices?Statuses=AUTHORISED&DateFrom=2027-01-01' | xero POST /Invoices JSON (or @FILE)
import { readFileSync } from 'node:fs'
const [method = 'GET', path = '/Organisation', json] = process.argv.slice(2), url = new URL('http://x' + path)
const body = json ? JSON.parse(json.startsWith('@') ? readFileSync(json.slice(1), 'utf8') : json) : undefined
fetch('http://127.0.0.1:$C/xero', { method: 'POST', body: JSON.stringify({ method, path: decodeURIComponent(url.pathname), query: Object.fromEntries(url.searchParams), body }) }).then(r => r.json()).then(r => console.log(JSON.stringify(r, null, 1)))
EOS
cat > "$F/bank" <<EOS
#!/bin/bash
# bank FROM TO [FILE] -> the bank's own CSV export of the business account, such as: bank 2027-02-01 2027-02-12 feb.csv
curl -s -d "{\"from\":\"\$1\",\"to\":\"\$2\"}" http://127.0.0.1:$C/bank | node -e 'let r="";process.stdin.on("data",c=>r+=c).on("end",()=>{const {csv}=JSON.parse(r);const f=process.argv[1];if(f){require("fs").writeFileSync(f,csv);console.log("Saved "+f)}else process.stdout.write(csv)})' "\$3"
EOS
fi
chmod +x "$F"/{browser,today,mail} "$F"/{door,xero,bank,authenticator,business} 2>/dev/null
echo '{"type":"module"}' > "$F/package.json"
ls "$F"
