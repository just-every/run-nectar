# HappyToHelp ticket with live Nectar billing

Ticket HT-1042 asks how much a customer still owes. This local fixture reads the customer's plan, open invoices and outstanding balance from Nectar each time you open the ticket.

1. In a running Nectar installation, open the customer record and take the ID from its URL.
2. Under **More → Access → HappyToHelp ticket access**, issue a credential for that customer. Save the one-time value in a private file outside the checkout.
3. Start the fixture from the Nectar checkout with the installation origin, the customer ID and the path to that file.

   ```sh
   NECTAR_ORIGIN=http://127.0.0.1:8787 \
   NECTAR_CUSTOMER_ID=your-customer-id \
   HAPPYTOHELP_KEY_FILE="$HOME/.nectar-ticket-key" \
   node examples/happytohelp/ticket.mjs
   ```

Open the ticket at the printed loopback address. Allocate part of a payment to an open invoice in Nectar and reload the ticket to see the new amount owed. Revoke the credential in Access and reload to see the ticket with billing unavailable.

The fixture links its ticket to the configured customer on the server. In a support application, resolve that link from the ticket the signed-in agent is authorized to view.
