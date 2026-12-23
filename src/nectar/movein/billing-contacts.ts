// Who else gets a moved customer's bills. An imported contact is part of its
// customer's import record: undo takes it back, and a contact that a person
// adds later still keeps the customer from being undone. The role is a copy of
// the bill; it opens no sign-in to the customer's page.
import type { D1Sql } from '../../modules/import-kit/src/d1/index'
import { text } from './chargebee-fields'

type Row = Record<string, any>
export interface BillingContact { id: string; name: string; email: string }

const BY = 'import:chargebee', ROLE = 'billing_cc', EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const sql = (statement: string, ...params: unknown[]): D1Sql => ({ sql: statement, params })

/** Chargebee's contacts that are switched on and get the bills, by address; `unusable` ones name no address Nectar can write to. */
export function chargebeeBillingContacts(customer: Row, billingEmail: string, idOf: (email: string) => string) {
  const contacts = new Map<string, BillingContact>()
  let unusable = 0
  for (const contact of (Array.isArray(customer.contacts) ? customer.contacts : []) as Row[]) {
    if (!contact?.enabled || !contact.send_billing_email) continue
    const email = text(contact.email).toLowerCase()
    if (!EMAIL.test(email) || email.length > 200) { unusable++; continue }
    if (email !== billingEmail && !contacts.has(email)) contacts.set(email, { id: idOf(email), name: ([text(contact.first_name), text(contact.last_name)].filter(Boolean).join(' ') || email).slice(0, 120), email })
  }
  return { contacts: [...contacts.values()].sort((a, b) => a.email < b.email ? -1 : 1), unusable }
}

/** Contacts of `customer` that did not come with it. */
export const ADDED_CONTACTS = (customer: string) => `(SELECT COUNT(*) FROM nc_contacts WHERE customer_id = ${customer} AND created_by <> '${BY}')`
export const IMPORTED_CONTACTS = (customer: string) => `(SELECT json_group_array(json_object('id', id, 'name', name, 'email', email)) FROM (SELECT id, name, email FROM nc_contacts WHERE customer_id = ${customer} AND created_by = '${BY}' ORDER BY email))`

/** Absent when there is none, so journal snapshots taken before contacts moved still match. */
export const contactsValue = (saved: string) => { const contacts = JSON.parse(saved) as BillingContact[]; return contacts.length ? { contacts } : {} }

export const contactsMatch = (customer: string, contacts: BillingContact[] = []): D1Sql =>
  sql(`${IMPORTED_CONTACTS('?')} = ? AND NOT EXISTS(SELECT 1 FROM nc_contacts WHERE customer_id = ? AND created_by = '${BY}' AND role <> '${ROLE}')`,
    customer, JSON.stringify(contacts.map(({ id, name, email }) => ({ id, name, email }))), customer)
export const writeContacts = (customer: string, at: number, contacts: BillingContact[] = []): D1Sql[] => contacts.map(({ id, name, email }) =>
  sql('INSERT INTO nc_contacts (id, customer_id, name, email, role, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, customer, name, email, ROLE, BY, at))
export const removeContacts = (customer: string): D1Sql => sql(`DELETE FROM nc_contacts WHERE customer_id = ? AND created_by = '${BY}'`, customer)
