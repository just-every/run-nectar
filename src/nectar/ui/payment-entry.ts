import { field, h, select } from './html'

export function paymentEntryFields(currency = '$') {
  return h`${field(`Amount (${currency})`, 'amount')}${field('Received on', 'received_on', { type: 'date' })}
        ${select('Method', 'method', [{ value: 'bank_transfer', label: 'Bank transfer' }, { value: 'check', label: 'Check' }, { value: 'card_external', label: 'Card (taken outside Nectar)' }, { value: 'other', label: 'Other' }], 'bank_transfer')}${field('Reference', 'reference', { hint: 'The bank or remittance reference. Each is kept once per customer; if they reuse one, add the date received.' })}${field('Evidence note', 'evidence', { required: false })}`
}
