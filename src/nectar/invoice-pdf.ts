import { transferInstructionFacts } from './transfer-instruction-presentation'
import { customerLineFacts } from './customer-invoice'
// Small PDF writer with byte-accurate offsets and separate text and image objects.
import { insist, type Row } from './core'
import { customerText } from './locale'
import { jpegSize } from './invoice-branding'
import type { CustomerInvoiceReceipt } from './payment-receipts'
import { customerTaxHeading, customerTaxLines } from './invoice-tax-facts'
import type { BilledTo } from './bill-to'
import { correctedText } from './portal-page'

/** An empty line between the parts of a bill. */
const GAP=' '

export function invoicePdf(data: Row): Uint8Array {
  const row=data.invoices[0], content=data.content, brand=content.branding,L=customerText(data.customer.language,row.currency??'USD',data.merchant.day_first)
  const money=(cents:number)=>L.money(cents,row.currency??'USD')
  // A paid invoice asks for nothing, so it says so and leaves out how to pay.
  // A name or address the font cannot print stays on the page and off the PDF; it never stops the bill.
  const {name,address,corrected}:BilledTo=data.billedTo,correction=corrected?correctedText(corrected,L):''
  // The title names the document and its number: a bookkeeper files by both. Then who bills, and who is billed.
  const title=L.t('receipt.invoice',{number:row.number}),from=data.merchant.address??''
  const rows=[title,GAP,data.merchant.legal_name,printable(from)?from:'',GAP,printable(name)?name:L.t('invoice.nameNotShown'),printable(address)?address:'',GAP,printable(correction)?correction:'',row.paid_in_full?L.t('invoice.paidInFull',{date:L.day(row.paid_on)}):'',
    row.money_held ? L.t('invoice.heldCredit') : '',
    `${L.t('portal.issued')}: ${L.day(row.issue_date)}`,`${L.t('portal.due')}: ${L.day(row.due_date)}`,
    content.paymentTermsDays?`${L.t('invoice.terms')}: Net ${content.paymentTermsDays}`:'',
    content.poNumber?`${L.t('invoice.po')}: ${content.poNumber}`:'',content.memo,
    ...Object.entries(content.customFields).map(([key,value])=>`${key}: ${value}`),...(row.paid_in_full||!brand.remitTo?[]:[GAP,brand.remitTo,title]),
    ...(row.transferInstructions&&!row.paid_in_full?[L.t('transfer.heading'),L.t('transfer.testMode'),...transferInstructionFacts(row.transferInstructions,L).map(([label,value])=>`${label}: ${value}`)]:[]),
    GAP,L.t('portal.lines'),...data.lines.flatMap((line:Row)=>[`${line.description}: ${money(line.amount_cents)}`,...customerLineFacts(line,L,row.currency)]),
    GAP,`${L.t('portal.subtotal')}: ${money(row.subtotal_cents)}`,`${customerTaxHeading(data.tax,L.t)}: ${money(row.tax_cents)}`,`${L.t('portal.total')}: ${money(row.total_cents)}`,...customerTaxLines(data.tax,L.t),
    ...data.credits.map((credit:Row)=>`${credit.number}: ${money(credit.amount_cents)}${credit.subtotal_cents===null||credit.tax_cents===null?'':` · ${L.t('portal.subtotal')}: ${money(credit.subtotal_cents)} · ${L.t('portal.tax')}: ${money(credit.tax_cents)}`}`),
    ...data.payments.map((payment:Row)=>`${L.t('portal.payment')} ${L.day(payment.received_on)}: ${money(payment.amount_cents)}`),
    `${L.t('portal.credited')}: ${money(row.credited_cents)}`,`${L.t('portal.paid')}: ${money(row.paid_cents)}`,row.refunded_cents?`${L.t('invoice.refunded')}: ${money(row.refunded_cents)}`:'',`${L.t('portal.owed')}: ${money(row.balance_cents)}`,brand.footer]
  return customerPdf(rows, brand)
}

export function invoiceReceiptPdf(receipt: CustomerInvoiceReceipt, language: string): Uint8Array {
  const L = customerText(language, receipt.currency)
  return customerPdf([
    L.t('receipt.title', { number: receipt.number }),
    L.t('receipt.invoice', { number: receipt.invoiceNumber }),
    L.t('receipt.receivedOn', { date: L.day(receipt.receivedOn) }),
    L.t('receipt.applied', { amount: L.money(receipt.amountCents) }),
  ], { color: '#202923', logo: '' })
}

const EXTRA: Record<string, number> = { '€': 128, '‘': 145, '’': 146, '“': 147, '”': 148, '–': 150, '—': 151, '…': 133, '™': 153, 'œ': 156, 'Œ': 140, 'Ÿ': 159, 'Š': 138, 'š': 154, 'Ž': 142, 'ž': 158 }
/** The long vowels of Māori and other Pacific names, with each plain letter's Helvetica width. The standard font has no
 * such letters, and some readers leave them out without a word, so a bar is drawn over the plain letter. The bar is a
 * short en dash: readers swap Helvetica for fonts that share its width, but not the width of the macron sign. */
const LONG_VOWELS: Record<string, [string, number]> = { 'Ā': ['A', 667], 'ā': ['a', 556], 'Ē': ['E', 667], 'ē': ['e', 556], 'Ī': ['I', 278], 'ī': ['i', 222], 'Ō': ['O', 778], 'ō': ['o', 556], 'Ū': ['U', 722], 'ū': ['u', 556] }
const DASH_WIDTH = 556
const hex = (code: number) => code.toString(16).padStart(2, '0')
/** Whether the PDF can show every character. */
export const printable = (text: string) => Array.from(text.normalize('NFC').replace(/\s/g, ' '), c => LONG_VOWELS[c] ? 32 : EXTRA[c] ?? c.codePointAt(0)!).every(code => code >= 32 && code <= 255)

/** One line as PDF text. A character the font cannot show still refuses the document. */
function shownText(line: string) {
  return (line.match(/[ĀāĒēĪīŌōŪū]|[^ĀāĒēĪīŌōŪū]+/g) ?? ['']).map(run => {
    const vowel = LONG_VOWELS[run]
    if (!vowel) return `<${Array.from(run, c => {
      const code = EXTRA[c] ?? c.codePointAt(0)!
      insist(code >= 32 && code <= 255, 'invoice_pdf_character_unsupported', 409)
      return hex(code)
    }).join('')}> Tj`
    const [letter, width] = vowel, rise = /[a-hj-z]/.test(letter) ? 4 : 6, scale = Math.round(Math.max(width - 180, 200) / DASH_WIDTH * 100), bar = DASH_WIDTH * scale / 100
    // Copied or searched text gets the real letter back. A bar much shorter than its letter would read as a space after it.
    return `/Span << /ActualText <FEFF${run.codePointAt(0)!.toString(16).padStart(4, '0')}> >> BDC [<${hex(letter.codePointAt(0)!)}> ${(width + bar) / 2}] TJ ${rise} Ts ${scale} Tz <96> Tj 100 Tz 0 Ts [${(bar - width) / 2}] TJ EMC`
  }).join(' ')
}

function customerPdf(rows: string[], brand: { color: string; logo: string }): Uint8Array {
  const wrap=(line:string)=>{
    const wrapped:string[]=[];let current=''
    for(const word of line.split(/\s+/)){
      if(current&&current.length+word.length+1>86){wrapped.push(current);current=''}
      current+=(current?' ':'')+word
    }
    return [...wrapped,current]
  }
  const lines=rows.filter(Boolean).flatMap(value=>String(value).normalize('NFC').split(/\r?\n/).flatMap(wrap))
  const objects:string[]=[],add=(value:string)=>{objects.push(value);return objects.length}
  const catalog=add(''),pages=add(''),font=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  let image=0,dimensions={width:1,height:1}
  if(brand.logo){const bytes=Uint8Array.from(atob(brand.logo),c=>c.charCodeAt(0));dimensions=jpegSize(bytes);const binary=Array.from(bytes,b=>String.fromCharCode(b)).join('');image=add(`<< /Type /XObject /Subtype /Image /Width ${dimensions.width} /Height ${dimensions.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${binary.length} >>\nstream\n${binary}\nendstream`)}
  const color=brand.color.slice(1).match(/../g)!.map((c:string)=>(parseInt(c,16)/255).toFixed(4)).join(' '),kids=[]
  for(let start=0;start<lines.length;start+=42){
    const logo=image?`q 72 0 0 ${Math.min(60,72*dimensions.height/dimensions.width)} 480 732 cm /Logo Do Q\n`:''
    const text=lines.slice(start,start+42).map((line,index)=>`${index?'0 -16 Td ':''}${start+index||line.length>45?shownText(line):`/F1 18 Tf ${shownText(line)} /F1 11 Tf`}`).join('\n')
    const stream=`${logo}BT /F1 11 Tf ${color} rg 48 720 Td\n${text}\nET`
    const contents=add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    kids.push(add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> ${image?`/XObject << /Logo ${image} 0 R >>`:''} >> /Contents ${contents} 0 R >>`))
  }
  objects[catalog-1]=`<< /Type /Catalog /Pages ${pages} 0 R >>`;objects[pages-1]=`<< /Type /Pages /Kids [${kids.map(id=>`${id} 0 R`).join(' ')}] /Count ${kids.length} >>`
  let output='%PDF-1.4\n',offsets=[0]
  objects.forEach((object,index)=>{offsets.push(output.length);output+=`${index+1} 0 obj\n${object}\nendobj\n`})
  const xref=output.length;output+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n${offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size ${objects.length+1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Uint8Array.from(output,c=>c.charCodeAt(0))
}
