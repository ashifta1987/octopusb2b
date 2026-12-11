# Security Incident Response Policy

> **DRAFT for owner approval. Not in force until the owner approves it and names the roles.**

## 1. Scope
Any suspected or confirmed event that may compromise the confidentiality, integrity or availability of:
- Octopus B2B systems;
- the Octopus Dropship Shopify app;
- merchant data;
- buyer personal data (name, address, phone);
- credentials, including Shopify tokens, database passwords, encryption keys and API secrets.

## 2. Roles (owner to name)
| Role | Person | Backup |
|---|---|---|
| Incident lead (decides, communicates) | [name] | [name] |
| Technical lead (contain, investigate, recover) | [name] | [name] |
| Privacy/legal contact (notifications) | [name] | [name] |

Contact channel: [phone/WhatsApp group]. Reporting address: [security@…]. Everyone, staff and contractors (including AI coding agents' operators), must report suspected incidents **immediately**.

## 3. Severity
- **SEV-1:** buyer or merchant personal data exposed, or credentials or keys leaked, or production compromised.
- **SEV-2:** suspected exposure being investigated; a security control is disabled.
- **SEV-3:** contained event with no data exposure.

## 4. Response steps
1. **Record:** open an incident log with a timeline in [location]. Never paste secrets or personal data into it.
2. **Contain:**
   - Rotate exposed secrets: `OCTOPUS_INTERNAL_CONNECT_SECRET`, database passwords, Supabase service keys, Shopify app secret, `SESSION_TOKEN_KEYS` (use the rotation procedure in `docs/session-token-encryption.md`).
   - Revoke sessions.
   - Disable affected integrations (e.g. pause fulfilment-order webhooks or the store connection).
   - Turn on maintenance mode if needed.
3. **Preserve evidence:** Vercel and Supabase logs, audit tables (`audit_log`, `buyer_pii_access_log`), and the git history.
4. **Assess scope:** which data, how many merchants and buyers, which period.
5. **Eradicate and recover:** fix the cause, restore from encrypted backups if needed (`docs/RUNBOOK-restore.md`), and verify.
6. **Notify** (privacy/legal contact, with incident lead approval):
   - **Merchants** whose buyers are affected: without undue delay and within **[48] hours** of confirmation (per the DPA).
   - **Shopify:** as required by the Shopify Partner Program Agreement and API terms [confirm current deadline and channel].
   - **Regulators:** where the law requires it, e.g. **72 hours** under GDPR, and as required under UAE PDPL [confirm].
   - **Buyers:** through the merchant, where required.
7. **Review:** within [10] business days, run a blameless post-incident review, record actions, and update this policy.

## 5. Testing
Run a tabletop exercise **every 6 months**, and a backup restore test **every quarter**. The adapter and mother restore procedures exist and have been tested on staging.

## 6. Approval
Approved by [owner name], [date]. Next review: [date + 12 months].
