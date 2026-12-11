# Merchant Data Processing Agreement (DPA): Octopus Dropship

> **DRAFT for owner and legal review. Not in force.**
> - Fill every `[bracketed]` item.
> - Attach it to the merchant terms (Admin › Site content › Terms, section 14 "Privacy and data").
> - Use EU/UK SCC modules where transfers require them.

**Parties:** the merchant ("Controller") and [legal entity] ("Processor").

## 1. Subject matter and duration
The Processor processes buyer personal data only to fulfil orders that the Controller routes to the Octopus fulfilment service through the Octopus Dropship Shopify app. Processing lasts for the term of the merchant agreement, plus the retention periods in Annex 2.

## 2. Instructions
The Processor processes personal data only on the Controller's documented instructions: the app configuration, order routing, and these terms. It must not use the data for its own purposes, including marketing, profiling or AI training. It informs the Controller if an instruction appears unlawful.

## 3. Confidentiality and staff
Only staff with an operational need (warehouse, fulfilment, customer support for that order) may access buyer data. They are bound by confidentiality. Access is role-restricted, protected by multi-factor authentication, and logged.

## 4. Security (Annex 3)
The Processor keeps the technical and organisational measures in Annex 3.

## 5. Sub-processors
- **Approved:** the Controller authorises the sub-processors in Annex 4.
- **Changes:** the Processor gives [30] days' notice of new sub-processors. The Controller may object on reasonable grounds.
- **Terms:** sub-processors are bound by equivalent terms.

## 6. Data subject requests
The Processor assists the Controller:
- through Shopify's privacy webhooks (customers/data_request, customers/redact, shop/redact);
- on written request, within [10] business days.

## 7. Personal data breaches
The Processor notifies the Controller **without undue delay, and within [48] hours** of becoming aware of a breach affecting the Controller's buyer data. The notice includes the nature of the breach, the categories and approximate numbers affected, likely consequences, measures taken, and a contact point. The Processor also notifies Shopify where Shopify's terms require it.

## 8. Deletion and return
- **On termination or shop/redact:** the Processor erases buyer data, except where the law requires it to keep data (e.g. tax or customs records). Such data is kept minimised and protected.
- **Backups:** backup copies expire on the backup schedule.

## 9. Audits
The Processor makes available the information needed to demonstrate compliance, and allows audits [once a year, on 30 days' notice, at the Controller's cost], or provides an independent report instead.

## 10. Transfers
[Hosting region and transfer mechanism, e.g. SCCs. Describe any access from UAE or China.]

## 11. Liability
As set out in the merchant agreement.

---

### Annex 1: Processing details
- **Data subjects:** the Controller's buyers.
- **Categories:** name (incl. company if entered), shipping address, phone. **No email** is requested or kept.
- **Purpose:** order fulfilment, shipping, tracking, returns, cancellations and refunds.
- **Frequency:** continuous, while the store is connected.

### Annex 2: Retention
- **Buyer name, phone and address:** [180] days after order close; configurable in `site_settings.buyer_pii_retention`.
- **Privacy-request records:** [730] days, personal fields removed.
- **Webhook records:** [90] days.
- **Backups:** [schedule].

### Annex 3: Technical and organisational measures
- **Encryption:** TLS in transit; hosting-provider encryption at rest [confirm]; AES-256-GCM encryption of Shopify access tokens, with key versioning and rotation.
- **Separation:** test and production environments are separate, with separate credentials and keys. The Shopify app database role cannot read Octopus business tables.
- **Access:** role-based staff access with MFA, session limits and lockout; buyer-data access is restricted to operational roles and logged without logging the data itself.
- **Logging:** no personal data in application logs (ids and codes only).
- **Backups and incidents:** encrypted off-site backups with tested restores; an incident response plan.
- **Data minimisation:** no buyer email; privacy webhooks keep identifiers only.

### Annex 4: Sub-processors
[Supabase (database, Mumbai) · Vercel (hosting) · carriers [list] · tracking provider [if enabled] · backup storage [provider/region]]
