// Why a refund made in the processor cannot take its own credit yet, in the
// words a reader sees beside revenue and in a refused request.
export const REFUND_CREDIT_BLOCKS = {
  customer_erased: 'This customer was erased, so no new credit can be issued. Finance records the difference outside Nectar.',
  processor_refund_source_changed: 'The records of this refund disagree. Compare it in the processor and at /app/processor-events before counting it.',
  refund_invoice_unknown: 'Nectar cannot tell which of its invoices this refund belongs to. For an imported invoice, look for a credit note in the imported history first.',
  currency_refund_not_supported: 'The processor recorded this refund in another currency than the invoice, so Nectar cannot tell how much of the invoice it returns. Finance compares both in the processor and records the difference outside Nectar.',
  invoice_refund_unresolved: 'A refund that Nectar sent for this invoice has no confirmed outcome yet. A person settles it with invoice.refund.reconcile first; that may be this same refund.',
  invoice_refund_source_not_supported: 'This invoice holds prepaid credit, a usage correction or a plan change, which have their own refund and credit steps.',
  refund_return_recorded: 'A person already recorded money returned from this payment, with its own credit. Check that it is not this same refund.',
  refund_carried_credit_open: 'An earlier credit from this invoice already reduced revenue and is still open for the customer to use. This refund may be paying that credit back. Settle that credit before counting the refund.',
  refund_already_reversed: 'Earlier credits already reversed this part of the invoice, so another credit would count it twice.',
  refund_payment_reversed: 'A bank return or dispute already took this payment back, or a person opened the invoice again for this refund, so the invoice is owed again. Settle that first; a credit on what the invoice owes is an ordinary credit.',
  refund_replaces_failed: 'An earlier refund on this invoice, of another amount, was credited and then failed at the processor. This one may be part of that same money, which is already out of revenue. Finance compares the two.',
  credited_refund_failed: 'The processor failed this refund after its credit was issued. The money did not reach the customer, who is still owed it. Revenue stays reduced by the credit; send it again for the same amount in the processor and the new refund takes this credit.',
} as const
