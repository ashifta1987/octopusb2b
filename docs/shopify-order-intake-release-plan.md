# Shopify order intake: production release plan (corrected 11 Dec 2026)

> This file replaces the earlier draft, which assumed production had the 9-Nov "nov9" migrations as 351–353.
> **That assumption was wrong.** Production's `public._migrations` (220 rows, read 11 Dec 2026) contains main's
> `20261101000351_supplier_payables`, `20261101000352_rate_card_sync_runs` and `20261101000353_purchase_creates_lot`,
> plus fx `347–350`. It contains no pricing-v2 (310–339), no nov9 351–353, and nothing from 354 upwards.
> Nothing in this plan has been executed. Production migrations need the owner's explicit approval.

## Decisions

- **Shopify migration sequence: 357 → 358 → 359 → 363.** They depend only on objects already in production.
  They were verified on a local database rebuilt from production's 220 migrations: apply, full down, re-apply, plus the
  intake, tracking, ds8 and connector DB tests.
- **Do not merge `fix/migration-renumber-351-353`** (or `fix/renumber-rate-card-sync-356`). `scripts/db-migrate.mjs`
  keys on the file name, so production would re-run the renamed files. `361_supplier_payables` fails with "policy
  supplier_invoices_finance_read already exists". This was demonstrated on the production-shaped database.
- **360 (`pv2_mandate_order_store`) ships only with pricing-v2.** It calls pricing-v2 functions that do not exist in
  production. Before pricing-v2 can ship, it must be renumbered after the current maximum (≥ 365) and staging's
  ledger rows renamed. Otherwise its 310–339 bodies would overwrite newer production functions.
- nov9 351–353, 354 and 355 exist on staging only. Release them separately if wanted; their names do not clash.
- Align `main` with production by adding fx 347–350 with their exact applied names. This is a code-only PR; the
  names are already in the production ledger, so nothing re-runs.

## Pre-flight (read-only)

1. A working read-only live connection (owner provides `.env.live` credentials).
2. Run `node scripts/live-check.mjs`. **Pending must be exactly 357, 358, 359, 363** (and 364 if the tracking
   recovery/notify PR is included). Abort on anything else.
3. Run `node scripts/db-backup.mjs --live`, keep the backup encrypted, and record its checksum.

## Order

1. Mother PRs #41 → #42 → #43 (→ the recovery/notify PR, if approved).
2. `node scripts/db-migrate.mjs --live --one-transaction`. This applies 357, 358, 359, 363 in one transaction.
3. Deploy the mother. Verify `/api/internal/dropship/shopify/*` returns 401 without the secret.
4. Adapter PRs #11 → #16 → #17. Deploy the adapter.
5. `shopify app deploy` (owner): 10 scopes plus the fulfilment-order webhooks. Protected customer data: Name, Address,
   Phone only.
6. Post-deploy checks with a test organisation and a test store. Live order processing for real merchants stays off
   until final approval.

## Rollback

- Down scripts in reverse: 363 → 359 → 358 → 357. Verified: 0-line schema diff on the production-shaped database.
- `vercel rollback` for each app. Re-release the previous Shopify app version.
- Restore from the pre-flight backup only if data was damaged.
