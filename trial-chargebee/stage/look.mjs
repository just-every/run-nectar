// A page as a person reads it: its words, its links, and its forms with a number each.
import { createRequire } from 'node:module'
const { parse } = createRequire('/root/run-nectar/package.json')('parse5')

const attr = (node, name) => node.attrs?.find(one => one.name === name)?.value
const BLOCK = new Set(['p', 'div', 'section', 'article', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'tr', 'table', 'form', 'header', 'footer', 'main', 'nav', 'dl', 'dt', 'dd', 'details', 'summary', 'label', 'fieldset', 'legend', 'br', 'button', 'aside', 'caption', 'thead', 'tbody'])

export function words(html) {
  const forms = []
  let out = ''
  const plain = node => node.nodeName === '#text' ? node.value : (node.childNodes ?? []).map(plain).join('')
  const walk = (node, form, label) => {
    if (node.nodeName === '#text') { out += node.value.replace(/\s+/g, ' '); return }
    const tag = node.tagName
    if (['script', 'style', 'head', 'svg', 'template'].includes(tag) || attr(node, 'hidden') !== undefined) return
    if (tag === 'form') {
      form = { n: forms.length + 1, action: attr(node, 'action') ?? '', method: (attr(node, 'method') ?? 'get').toLowerCase(), fields: [], id: attr(node, 'id') }
      forms.push(form); out += `\n[form ${form.n}]`
    }
    const owner = attr(node, 'form') ? forms.find(one => one.id === attr(node, 'form')) ?? form : form
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      const type = tag === 'input' ? attr(node, 'type') ?? 'text' : tag, name = attr(node, 'name')
      const field = { name, type, value: tag === 'textarea' ? plain(node) : attr(node, 'value'), checked: attr(node, 'checked') !== undefined, required: attr(node, 'required') !== undefined }
      if (tag === 'select') {
        const options = [], collect = one => { if (one.tagName === 'option') options.push({ value: attr(one, 'value') ?? plain(one).trim(), text: plain(one).trim(), selected: attr(one, 'selected') !== undefined }); else (one.childNodes ?? []).forEach(collect) }
        collect(node); field.options = options; field.value = (options.find(one => one.selected) ?? options[0])?.value
      }
      if (name) owner?.fields.push(field)
      if (type !== 'hidden' && name) out += ` {${name}${type === 'text' ? '' : ` (${type})`}${field.required ? ' *' : ''}${type === 'checkbox' || type === 'radio' ? `=${field.value ?? 'on'}${field.checked ? ' ticked' : ''}` : field.value ? `: ${field.value.slice(0, 200)}` : ''}${field.options ? ` | ${field.options.length > 24 ? `${field.options.length} choices, for example ` : ''}${field.options.slice(0, 24).map(one => one.value === one.text ? one.value : `${one.value} = ${one.text}`).join('; ')}` : ''}} `
      return
    }
    if (tag === 'button') { if (attr(node, 'name')) owner?.fields.push({ name: attr(node, 'name'), type: 'button', value: attr(node, 'value') }); out += ` <button${attr(node, 'name') ? ` ${attr(node, 'name')}=${attr(node, 'value')}` : ''}: ${plain(node).replace(/\s+/g, ' ').trim()}> `; return }
    if (BLOCK.has(tag)) out += '\n'
    if (/^h[1-4]$/.test(tag ?? '')) out += '#'.repeat(Number(tag[1])) + ' '
    if (tag === 'td' || tag === 'th') out += ' | '
    for (const child of [...(node.childNodes ?? []), ...(node.content?.childNodes ?? [])]) walk(child, form, label)
    if (tag === 'a' && attr(node, 'href')) out += ` (${attr(node, 'href')})`
    if (tag === 'form') out += `\n[end of form ${form.n}]`
    if (BLOCK.has(tag)) out += '\n'
  }
  walk(parse(html))
  return { text: out.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim(), forms }
}
