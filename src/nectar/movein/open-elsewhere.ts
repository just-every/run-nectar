import type { Bindings } from '../../auth.server'
import { all } from '../core'
import type { MoveSource } from './sources'

export interface OpenElsewhere { source: MoveSource; reference: string; number: string; customer_id: string; customer: string; currency: string; remainingCents: number; issued: string; due: string }

/** The previous biller's own invoices that were unpaid when its records were taken. They are paid there, and Nectar hears of no payment. */
export const openAtPreviousBiller = (env: Bindings, source?: MoveSource) => all<OpenElsewhere>(env, `SELECT i.provider AS source, i.provider_ref AS reference, i.number, i.customer_id, c.name AS customer, UPPER(COALESCE(i.currency, 'USD')) AS currency, i.remaining_cents AS remainingCents, i.issue_date AS issued, i.due_date AS due
  FROM nc_incumbent_invoices i JOIN nc_customers c ON c.id = i.customer_id
  WHERE i.provider ${source ? '= ?' : "IN ('stripe', 'chargebee', 'paddle')"} AND i.document_kind = 'invoice' AND i.status = 'open' AND i.remaining_cents > 0 AND c.erased_at IS NULL ORDER BY i.issue_date, i.id`, ...source ? [source] : [])
