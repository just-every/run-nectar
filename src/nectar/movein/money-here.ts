// What a customer's own money did on one bill here. A payment is received once, on the bill it was applied to. Credit from a
// bill that was paid takes that same money on to a later bill: it pays there too, up to what the first bill still holds, and
// says which bill received it. Goodwill, a write-off or credit from a bill nobody paid is relief, never money.
import type { Bindings } from '../../auth.server'
import { PROCESSOR_REVERSED_SQL, reopenedSql } from '../balance-sql'
import { all, one } from '../core'
import { refundRows } from '../refund-credits'

/** Money another bill received and that now pays this one. */
export interface Carried { invoice: string; number: string | null; cents: number }
export interface MoneyHere {
  /** `receivedCents` is after `returnedCents`. */
  receivedCents: number; returnedCents: number; carried: Carried[]
  /** Every payment ever applied and still on the bill, before returns. */
  payments: { payment: string; cents: number }[]
  /** Refunds that failed and disputes the bank ended without taking the money: it was on its way out and stayed. */
  back: { ref: string; cents: number }[]
}

export async function moneyHere(env: Bindings, invoice: string): Promise<MoneyHere> {
  const [bill, payments, back, credits, refunds] = await Promise.all([
    one(env, `SELECT ${PROCESSOR_REVERSED_SQL} + COALESCE((SELECT SUM(o.amount_cents) FROM nc_processor_objects o WHERE o.invoice_id = i.id AND o.kind = 'dispute' AND o.status = 'lost' AND NOT ${reopenedSql('o.account_ref', 'o.object_ref')}), 0) AS taken
      FROM nc_invoices i WHERE i.id = ?`, invoice),
    all<MoneyHere['payments'][number]>(env, 'SELECT payment_id AS payment, SUM(amount_cents) AS cents FROM nc_allocations WHERE invoice_id = ? GROUP BY payment_id', invoice),
    all<MoneyHere['back'][number]>(env, `SELECT refund_ref AS ref, amount_cents AS cents FROM nc_invoice_refunds WHERE invoice_id = ?1 AND status = 'failed' AND refund_ref IS NOT NULL
      UNION SELECT object_ref, amount_cents FROM nc_processor_objects WHERE invoice_id = ?1 AND (kind = 'refund' AND status IN ('failed', 'canceled') OR kind = 'dispute' AND status IN ('won', 'warning_closed', 'prevented'))`, invoice),
    all(env, `SELECT a.amount_cents AS cents, n.invoice_id AS source, s.number,
        COALESCE((SELECT SUM(b.amount_cents) FROM nc_usage_credit_applications b JOIN nc_credit_notes m ON m.id = b.credit_id WHERE m.invoice_id = n.invoice_id AND (b.applied_at, b.id) < (a.applied_at, a.id)), 0) AS earlier
      FROM nc_usage_credit_applications a JOIN nc_credit_notes n ON n.id = a.credit_id JOIN nc_invoices s ON s.id = n.invoice_id WHERE a.invoice_id = ? ORDER BY a.applied_at, a.id`, invoice),
    refundRows(env, { invoice }),
  ])
  const received = payments.reduce((sum, row) => sum + row.cents, 0), stayed = new Set(back.map(row => row.ref))
  // A reopened bill records its return as a reversal instead. A credit note for a cash refund must never count a second time. The
  // books keep a refund made here as sent, also when Stripe says later that it failed: that money is still here.
  const cash = refunds.reduce((sum, row) => sum + (row.failed || row.reopened || stayed.has(row.refund_ref) ? 0 : row.amount as number), 0)
  const returnedCents = Math.min(received, (bill?.taken ?? 0) + cash), carried: Carried[] = []
  for (const credit of credits) {
    const source = await moneyHere(env, credit.source)
    back.push(...source.back)
    // Credit used earlier took its part of that bill's money first.
    let skip = credit.earlier as number, want = credit.cents as number
    for (const part of [{ invoice: credit.source, number: credit.number, cents: source.receivedCents }, ...source.carried]) {
      const cents = Math.min(want, Math.max(0, part.cents - skip))
      skip = Math.max(0, skip - part.cents); want -= cents
      if (cents) carried.push({ ...part, cents })
    }
  }
  return { receivedCents: received - returnedCents, returnedCents, carried, payments, back }
}
