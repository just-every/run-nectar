// One Chrome with a separate profile per person. Commands: open, look, click, type, choose, tick, upload, back.
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
const { chromium } = createRequire('/root/play-app/package.json')('@playwright/test')
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const CONTROL = process.env.CONTROL_PORT ?? 7000, people = new Map(), dir = process.argv[2]
const world = (door, body = {}) => fetch(`http://127.0.0.1:${CONTROL}/${door}`, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json())
const { origin } = await world('origin')
async function person(who) {
  if (people.has(who)) return people.get(who)
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 }, locale: 'en-NZ', timezoneId: 'Pacific/Auckland' }), page = await context.newPage(), p = { page, context, notes: [], folder: null }
  page.setDefaultTimeout(8000)
  page.on('dialog', d => { p.notes.push(`The page asked: "${d.message()}" and you said OK`); d.accept() })
  page.on('download', async d => { const to = `${p.folder}/${d.suggestedFilename()}`; await d.saveAs(to); p.notes.push(`Saved ${to}`) })
  people.set(who, p); return p
}
const look = page => page.evaluate(() => {
  let n = 0; const out = [], seen = e => { const s = getComputedStyle(e); return s.display !== 'none' && s.visibility !== 'hidden' && !e.closest('[hidden]') }
  const name = e => (e.getAttribute('aria-label') || [...(e.labels ?? [])].map(l => l.innerText).join(' ') || e.placeholder || e.name || '').replace(/\s+/g, ' ').trim().slice(0, 160)
  const block = /^(DIV|P|LI|TR|SECTION|H\d|FORM|ARTICLE|HEADER|FOOTER|MAIN|NAV|UL|OL|TABLE|DL|DT|DD|FIELDSET|DETAILS|SUMMARY|LABEL|PRE|BR)$/
  const walk = node => {
    if (node.nodeType === 3) { const t = node.textContent.replace(/\s+/g, ' '); if (t.trim()) out.push(t); return }
    if (node.nodeType !== 1 || ['SCRIPT', 'STYLE', 'SVG', 'svg', 'NOSCRIPT', 'TEMPLATE'].includes(node.tagName) || !seen(node)) return
    const tag = node.tagName, mark = kind => { n++; node.setAttribute('data-ref', n); return `[${n} ${kind}` }
    if (block.test(tag)) out.push('\n')
    if (/^H\d$/.test(tag)) out.push('#'.repeat(Number(tag[1])) + ' ')
    if (tag === 'A' && node.href) { out.push(`${mark('link')} "${node.innerText.replace(/\s+/g, ' ').trim()}" -> ${node.getAttribute('href')}]`); return }
    if (tag === 'BUTTON') { out.push(`${mark('button')} "${(node.innerText || name(node)).replace(/\s+/g, ' ').trim()}"${node.disabled ? ' (off)' : ''}]`); return }
    if (tag === 'INPUT') { if (node.type === 'hidden') return; if (['checkbox', 'radio'].includes(node.type)) out.push(`${mark(node.type)} ${node.checked ? 'x' : ' '} "${name(node)}"]`); else if (node.type === 'submit') out.push(`${mark('button')} "${node.value}"]`); else out.push(`${mark(node.type === 'file' ? 'file' : 'field')} "${name(node)}" = "${node.type === 'password' ? '' : node.value}"]`); return }
    if (tag === 'TEXTAREA') { out.push(`${mark('text box')} "${name(node)}" = "${node.value}"]`); return }
    if (tag === 'SELECT') { out.push(`${mark('list')} "${name(node)}" = "${node.selectedOptions[0]?.text ?? ''}" of: ${[...node.options].slice(0, 60).map(o => o.text).join(' | ')}]`); return }
    if (tag === 'SUMMARY') { out.push(`${mark(node.parentElement.open ? 'open section' : 'closed section')} "${node.innerText.replace(/\s+/g, ' ').trim()}"]\n`); return }
    if (tag === 'DETAILS' && !node.open) { const s = node.querySelector('summary'); if (s) walk(s); return }
    for (const child of node.childNodes) walk(child)
    if (tag === 'TD' || tag === 'TH') out.push(' | ')
    if (block.test(tag)) out.push('\n')
  }
  walk(document.body)
  return out.join('').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim()
})
async function shown(p, find) {
  await p.page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {})
  let text = await look(p.page)
  if (find) { const rows = text.split('\n'), hit = rows.flatMap((r, i) => r.toLowerCase().includes(find.toLowerCase()) ? [i] : []); const keep = new Set(hit.flatMap(i => [i - 2, i - 1, i, i + 1, i + 2, i + 3, i + 4, i + 5, i + 6])); text = hit.length ? rows.filter((_, i) => keep.has(i)).join('\n') : `Nothing on this page says "${find}".` }
  const notes = p.notes.splice(0)
  const limit = 14000, cut = text.length > limit ? `${text.slice(0, limit)}\n… ${text.length - limit} more characters: use look WORDS to see the part around some words` : text
  return `Page: ${p.page.url()}\nTitle: ${await p.page.title()}\n${notes.length ? `${notes.join('\n')}\n` : ''}\n${cut}`
}
const at = (p, ref) => /^\d+$/.test(ref) ? p.page.locator(`[data-ref="${ref}"]`) : p.page.getByText(ref, { exact: false }).first()
const act = {
  open: async (p, [url]) => { await p.page.goto(url.startsWith('http') ? url : origin + url).catch(e => { if (!/ERR_ABORTED|Download/.test(e.message)) throw e }); await p.page.waitForTimeout(300) },
  look: async () => {},
  click: async (p, [ref]) => { await at(p, ref).click(); await p.page.waitForTimeout(700) },
  type: async (p, [ref, ...words]) => { await at(p, ref).fill(words.join(' ')); return true },
  choose: async (p, [ref, ...words]) => { await at(p, ref).selectOption({ label: words.join(' ') }); return true },
  tick: async (p, [ref]) => { const b = at(p, ref); await b.setChecked(!(await b.isChecked()), { force: true }); return true },
  upload: async (p, [ref, ...paths]) => { await at(p, ref).setInputFiles(paths); return true },
  shot: async (p, [name = 'page']) => { mkdirSync(`${dir}/shots`, { recursive: true }); await p.page.screenshot({ path: `${dir}/shots/${name}.png`, fullPage: true }); return true },
  back: async p => { await p.page.goBack() },
}
createServer(async (request, response) => {
  let raw = ''; for await (const chunk of request) raw += chunk
  const { who, folder, command, args = [] } = JSON.parse(raw)
  let answer
  try {
    const p = await person(who); p.folder = folder
    if (!act[command]) answer = `No such command. There are: ${Object.keys(act).join(', ')}`
    else { const quiet = await act[command](p, args); answer = quiet ? `Done.${p.notes.length ? ` ${p.notes.splice(0).join(' ')}` : ''}` : await shown(p, command === 'look' ? args.join(' ') : undefined) }
  } catch (error) { answer = `That did not work: ${error.message.split('\n')[0]}` }
  response.end(answer)
}).listen(Number(process.env.BROWSER_PORT ?? 7001), '127.0.0.1', () => console.log('browser ready'))
