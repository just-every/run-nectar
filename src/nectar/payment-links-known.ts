// Who already is a customer under an address. Anyone can type an address into a payment link, so the record that one
// one-time purchase made says nothing about the person who later signs up there, until the company works with it.

/** A record that is nothing but its one-time purchase through a payment link: no subscription and no other bill. */
export const oneTimeBuyerSql = (customer: string) => `(EXISTS(SELECT 1 FROM nc_payment_link_attributions bought WHERE bought.customer_id=${customer}.id AND ${customer}.external_id='PL-'||bought.id)
  AND NOT EXISTS(SELECT 1 FROM nc_subscriptions held WHERE held.customer_id=${customer}.id)
  AND NOT EXISTS(SELECT 1 FROM nc_invoices other WHERE other.customer_id=${customer}.id AND NOT EXISTS(SELECT 1 FROM nc_payment_link_attempts bought WHERE bought.invoice_id=other.id AND ${customer}.external_id='PL-'||bought.id)))`

/** A customer who keeps their address from a second subscription signup. */
export const signedUpCustomerSql = `SELECT 1 FROM nc_customers c WHERE lower(c.billing_email)=? AND NOT ${oneTimeBuyerSql('c')}`
