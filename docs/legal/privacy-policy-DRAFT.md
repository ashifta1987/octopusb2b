# Privacy Policy: Octopus Dropship (Shopify app) and Octopus B2B dropshipping

> **DRAFT for owner and legal review. Not published.**
> - Fill every `[bracketed]` item.
> - Have it reviewed by counsel for each jurisdiction you serve (UAE PDPL, EU/UK GDPR, CCPA/CPRA where applicable).
> - Publish the approved text in **Admin › Site content › Pages › privacy** and link it from the Shopify App Store listing and the app.
> - Statements below describe what the software does as of the release candidate. Re-check them if the code changes.

**Last updated:** [date]. **Controller of merchant account data / processor of buyer data:** [legal entity name, registration number, address] ("Octopus", "we").

## 1. Who this policy covers
- **Merchants:** businesses that install the Octopus Dropship app on their Shopify store or use Octopus B2B dropshipping.
- **Buyers:** people who buy from a merchant's store. For buyer data, the **merchant is the controller** and Octopus acts as the merchant's **processor/service provider**, under our Data Processing Agreement with the merchant.

## 2. Buyer data we process, and why
To fulfil orders the merchant routes to our fulfilment service, we receive from Shopify, per fulfilment order:
- **Name** (first and last name, and company if the buyer entered one)
- **Shipping address** (address lines, city, region, postcode, country)
- **Phone number**

We **do not request or keep the buyer's email address.** Shopify's mandatory privacy webhooks may include an email. We discard it and keep only identifiers (customer id, order ids).

**Purpose:** only to pick, pack, ship, track and handle returns, cancellations and refunds for those orders, and to meet legal obligations (customs, tax, accounting). We do not use buyer data for marketing, profiling, advertising or training AI models.

## 3. Merchant data we process
Account and company details, users and roles, store connection details (shop domain, location and fulfilment-service ids), products, prices, orders, invoices, wallet and payment records, and support messages.

Shopify access tokens are stored **encrypted (AES-256-GCM)** in the Shopify app's own database and are never sent to the Octopus B2B platform.

## 4. Sharing
We share buyer shipping data only with:
- our warehouse operations;
- the carrier chosen for the shipment;
- customs or authorities where the law requires it;
- these sub-processors: [Supabase (database hosting, region: Mumbai, India), Vercel (application hosting), carriers: [list], tracking provider: [AfterShip, if enabled], backup storage: [provider/region]].

We **do not sell or share personal data** for cross-context behavioural advertising.

## 5. Buyer notifications
Shipping notification emails to buyers are sent by **Shopify**, only if the merchant switches this on in the app (off by default).

## 6. Retention
- **Buyer name, phone and address** on fulfilled, cancelled or refunded orders are erased **[180] days** after the order closes. The commercial record (amounts, SKUs) is kept for accounting.
- **Records of privacy requests** are kept for **[730] days**, with personal details removed.
- **Raw Shopify webhook records** are deleted after **[90] days**.
- **Encrypted backups** are kept for [daily: N, weekly: N, monthly: N] and then deleted. Erased data disappears from backups as they expire.

## 7. Buyer rights and privacy requests
Buyers should contact the merchant. We act on Shopify's privacy webhooks:
- **customers/data_request:** we give the merchant the shipping data we hold within [30] days.
- **customers/redact:** we erase the buyer's name, phone and address on the listed orders.
- **shop/redact:** we erase that store's buyer data and its credentials.

Merchants can contact us at [privacy email].

## 8. Security
- Encryption in transit (TLS).
- Encryption at rest by our hosting provider [confirm: Supabase AES-256 at rest].
- Field encryption of Shopify tokens.
- Role-based access with multi-factor authentication for staff.
- Restricted access to buyer data, with access logging.
- Encrypted off-site backups.
- An incident response plan that includes notifying affected merchants and Shopify.

## 9. International transfers
Data is hosted in [India (Mumbai)] and may be accessed from [UAE, China] by our staff and processors under [SCCs / appropriate safeguards].

## 10. Children
Our services are for businesses. We do not knowingly collect children's data.

## 11. Changes and contact
We will post updates here and notify merchants of material changes. Contact: [privacy email], [address]. Data protection officer or representative: [name/contact, if required].
