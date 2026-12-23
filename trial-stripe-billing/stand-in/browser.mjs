// Reads a real page in Chrome as a person sees it: its words in order, with a
// number on everything that can be pressed or filled.
import { createRequire } from 'node:module'
const { chromium } = createRequire('/opt/node-tools/node_modules/x.js')('playwright')

const read = () => {
  const out = [], marks = []
  document.querySelectorAll('[data-n]').forEach(node => node.removeAttribute('data-n'))
  const mark = (node, text) => { marks.push(node); node.setAttribute('data-n', marks.length); out.push(`[${marks.length} ${text}]`) }
  const clean = text => (text ?? '').replace(/\s+/g, ' ').trim()
  const labelOf = node => clean(node.getAttribute('aria-label') || [...(node.labels ?? [])].map(l => l.innerText).join(' ') || node.placeholder || node.name)
  const seen = node => { if (!node.checkVisibility || !node.checkVisibility({ checkVisibilityCSS: true })) return false; return true }
  const walk = node => {
    if (node.nodeType === 3) { const text = clean(node.textContent); if (text) out.push(text); return }
    if (node.nodeType !== 1 || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'svg', 'TEMPLATE'].includes(node.tagName) || !seen(node)) return
    const tag = node.tagName
    if (tag === 'INPUT') { const type = node.type; if (type === 'hidden') return
      if (type === 'checkbox' || type === 'radio') return mark(node, `${type === 'radio' ? 'choice' : 'box'} ${node.checked ? '☑' : '☐'} ${node.disabled ? 'disabled' : ''}`.trim())
      if (type === 'submit') return mark(node, `button: ${node.value}`)
      return mark(node, `${type === 'file' ? 'file' : 'field'} "${labelOf(node)}"${type === 'file' ? '' : ` = "${node.value}"`}${node.required ? ' required' : ''}`) }
    if (tag === 'TEXTAREA') return mark(node, `text field "${labelOf(node)}" = "${node.value}"`)
    if (tag === 'SELECT') return mark(node, `list "${labelOf(node)}" = "${clean(node.selectedOptions[0]?.text)}" of ${[...node.options].slice(0, 12).map(o => clean(o.text)).join(' | ')}${node.options.length > 12 ? ' | …' : ''}`)
    if (tag === 'BUTTON') return mark(node, `button${node.disabled ? ' (off)' : ''}: ${clean(node.innerText || node.getAttribute('aria-label'))}`)
    if (tag === 'SUMMARY') { mark(node, `${node.parentElement.open ? 'close' : 'open'}: ${clean(node.innerText)}`); out.push('\n'); return }
    if (tag === 'A') { const to = node.getAttribute('href') ?? ''; return mark(node, `link: ${clean(node.innerText || node.getAttribute('aria-label'))} → ${to.length > 90 ? `${to.slice(0, 90)}…` : to}`) }
    const block = /^(P|DIV|SECTION|ARTICLE|H\d|LI|TR|TABLE|UL|OL|FORM|LABEL|HEADER|FOOTER|MAIN|NAV|DL|DT|DD|FIELDSET|DETAILS|BR|HR|PRE)$/.test(tag)
    if (block) out.push('\n')
    if (/^H\d$/.test(tag)) out.push('#'.repeat(Number(tag[1])))
    if (tag === 'LI') out.push('-')
    node.childNodes.forEach(walk)
    if (tag === 'TD' || tag === 'TH') out.push('|')
    if (block) out.push('\n')
  }
  walk(document.body)
  return out.join(' ').replace(/[ \t]*\n[\s]*/g, '\n').trim()
}

export async function browserFor() {
  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  const people = new Map()
  async function person(name) {
    if (!people.has(name)) {
      const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 }, timezoneId: 'Australia/Sydney', locale: 'en-AU' }), page = await context.newPage()
      const who = { context, page, text: '', downloads: [], dialogs: [] }
      page.on('dialog', async dialog => { who.dialogs.push(dialog.message()); await dialog.accept() })
      page.on('download', async file => { const path = `/root/play/downloads/${name.replace(/\W+/g, '-')}-${file.suggestedFilename()}`; await file.saveAs(path); who.downloads.push(path) })
      page.setDefaultTimeout(60000)
      people.set(name, who)
    }
    return people.get(name)
  }
  async function show(who, from = 0, size = 9000) {
    await who.page.waitForLoadState('load').catch(() => {})
    await who.page.waitForTimeout(150)
    if (!from) who.text = await who.page.evaluate(read)
    const notes = [...who.dialogs.splice(0).map(text => `(The browser asked: "${text}" and you said OK)`), ...who.downloads.splice(0).map(path => `(Saved file: ${path})`)]
    const part = who.text.slice(from, from + size), left = who.text.length - from - size
    return `${notes.join('\n')}${notes.length ? '\n' : ''}PAGE ${who.page.url().replace(/^http:\/\/127\.0\.0\.1:\d+/, '')}\n${part}${left > 0 ? `\n… ${left} more characters: use "more ${from + size}"` : ''}`
  }
  const at = (who, n) => who.page.locator(`[data-n="${Number(n)}"]`)
  return { browser, person, show, at, close: () => browser.close() }
}
