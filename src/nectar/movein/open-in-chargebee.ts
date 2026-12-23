import type { Bindings } from '../../auth.server'
import { all } from '../core'

export interface OpenInChargebee { number: string; customer_id: string; customer: string; currency: string; remainingCents: number; issued: string; due: string }

/** Chargebee's own invoices that were unpaid when its records were taken. They are paid there, and Nectar hears of no payment. */
export const openInChargebee = (env: Bindings) => all<OpenInChargebee>(env, `SELECT i.number, i.customer_id, c.name AS customer, UPPER(i.currency) AS currency, i.remaining_cents AS remainingCents, i.issue_date AS issued, i.due_date AS due
  FROM nc_incumbent_invoices i JOIN nc_customers c ON c.id = i.customer_id
  WHERE i.provider = 'chargebee' AND i.document_kind = 'invoice' AND i.status = 'open' AND i.remaining_cents > 0 ORDER BY i.issue_date, i.id`)
