# Cedar Robotics billing export

The records describe a fictional monthly SaaS business with 240 customer
accounts and two months of billing history. All addresses used for email and
file links use example.com. The source site and Nectar both use New York time.
The November invoice runs across the end of daylight saving time.

`cedar-customers.csv` represents the **Download import-friendly file** customer
CSV extracted from Chargebee's export ZIP. It is used on its own in a fresh
installation. The JSON files use Chargebee's v2 list responses with each
endpoint's pages merged into a single `list`. The manifest is Nectar's
count assertion for those files. No Chargebee site or provider is contacted
by the journey.

The capture includes a deleted customer, a deleted subscription, a deleted
invoice, an archived product and archived price, identical duplicate
customer and invoice rows, an annual price, a metered price, a paused
subscription and one customer-specific price override. The first customer
has Unicode billing details, a long multiline note and a purchase-order
archive link in `meta_data`. The fixture includes paid and open invoices,
refunded and void credit notes, bank transfers, refunds, an authorization,
a coupon, unbilled charges and usage.

- [Chargebee import-friendly CSV export](https://www.chargebee.com/docs/billing/2.0/data-operations/bulk-operations)
- [Chargebee API v2 bulk list format](https://apidocs.chargebee.com/docs/api/list-ops)
- [Item-price fields and variants](https://apidocs.chargebee.com/docs/api/item_prices/item-price-object)
- [Invoice JSON](https://apidocs.chargebee.com/docs/api/invoices/list-invoices)
- [Credit-note JSON](https://apidocs.chargebee.com/docs/api/credit_notes/list-credit-notes)
- [Transaction JSON](https://apidocs.chargebee.com/docs/api/transactions/list-transactions)

## Dashboard files

`dashboard/` contains invented customer, catalog and subscription rows in
Chargebee's documented import-friendly bracket-column format. The ZIPs contain
the adjacent CSV bytes, compressed with DEFLATE. The subscription fixture
uses indexed item-price fields, integer cents and site-local timestamps.
`team.csv` is a Nectar roster prepared from Team Members. None of these files
came from a live Chargebee account.

- [Chargebee bulk downloads and site-local CSV conventions](https://www.chargebee.com/docs/billing/2.0/data-operations/bulk-operations)
- [Chargebee subscription import item fields](https://apidocs.chargebee.com/docs/api/subscriptions/import-subscription-for-items)
- [Chargebee site roles](https://www.chargebee.com/docs/billing/2.0/site-configuration/account_settings)
