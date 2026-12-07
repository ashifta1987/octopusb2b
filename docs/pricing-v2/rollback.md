# Octopus B2B — Staging & Production Rollback Guide (Migrations 310–337 & Code)

**Branch:** `feature/pricing-v2` (HEAD `d64daf6`, base `remediation/phase-0a` @ `b4bf568`, branched from `main` @ `ef96967`)  
**Environment State:**
- **Staging:** Migrations `310–337` applied (`public._migrations` verified via `rq.cjs staging`).
- **Live / Production:** **Untouched at migration `309`** (`20261101000309_duty_cleanup.sql` verified via `rq.cjs live`), running `main` (`ef96967`). **NEVER run any migration, down script, or write command against live now.**

> [!CAUTION]
> **Commercial-Value & Live-Safety Rules:** This guide contains **zero** commercial values. All staging tests and rollback checks run strictly on **staging**. Do **not** execute any command against `--live` or `.env.live` without separate explicit owner release sign-off.

---

## 1. Migration Inventory & Reverse Rollback Order (`337 → 310`)

Always unwind migrations in **strictly reverse numerical order (`337` down to `310`)** because later migrations modify or depend on tables, functions, triggers, and grants created in earlier migrations.

### 1.1 Pricing v2 Migrations (`322–337` — Staging Only)

| # | Up Migration File | What It Adds (One Line) | Down File (`supabase/migrations/down/...`) | Data-Safety Note (Staging Rows & Non-Commercial Status) | Round-Trip Evidence (`check-migration-roundtrip.mjs`) |
|---|---|---|---|---|---|
| **337** | `20261101000337_pv2_lookup_scope_and_fixture_cleanup.sql` | Scope/window lookup fixes across engine/calculators/wiring/leakage/trial, `pricing_retire_version`, and one-time E2E fixture closure | `20261101000337_pv2_lookup_scope_and_fixture_cleanup.down.sql` | **No tables dropped.** Restores pre-337 functions/constraints; `42` closed E2E rows & `3` cancelled batch drafts remain superseded/cancelled (`0` commercial rows) | **EMPTY diff** (`72,306` items) — `PV2-Fix2-roundtrip-pre.log`, `PV2-Fix2-roundtrip-post.log` |
| **336** | `20261101000336_pv2_fixes.sql` | Fixes `_pricing_apply_payload` timezone read and allows `ON DELETE SET NULL` on `pricing_calculations` / `revenue_leakage_findings` | `20261101000336_pv2_fixes.down.sql` | **No tables dropped.** Restores prior trigger/helper bodies (`0` commercial data) | **EMPTY diff** (`72,306` items) — `PV2-Fix-roundtrip-pre.log`, `PV2-Fix-roundtrip-post.log` |
| **335** | `20261101000335_pv2_billing_protections.sql` | Lifetime trial RFQ allowance/duplicate flags, credit-XOR-fee checks, 8-pair `charge_event_keys`, status separation, refund caps, dormant policy columns | `20261101000335_pv2_billing_protections.down.sql` | Drops `charge_event_keys` (`0`), `trial_duplicate_flags` (`0`), `rfq_trial_history` (`0`), plus state/dormant columns on `rfqs`/`orders`/`store_orders`/`rfq_trial_usage`/`commercial_rule_versions` (`0` commercial values) | **EMPTY diff** (`71,101` items) — `PV2-Leak-roundtrip.log` |
| **334** | `20261101000334_pv2_profitability.sql` | Governed `operating_expenses` (`INTERNAL_COST`), `pricing_profitability_report`, and quote loss flag check | `20261101000334_pv2_profitability.down.sql` | Drops `operating_expenses` (staging has `6` cancelled `e2e-pv2-%` rows, `0` active, `0` commercial) | **EMPTY diff** (`71,101` items) — `PV2-Leak-roundtrip.log` |
| **333** | `20261101000333_pv2_revenue_leakage.sql` | Read-only `revenue_leakage_runs`, `revenue_leakage_findings`, 11 detectors, and daily `pg_cron` job `octopus-revenue-leakage-scan` | `20261101000333_pv2_revenue_leakage.down.sql` | Unschedules cron job and drops `revenue_leakage_findings` (`63` staging scan rows) & `revenue_leakage_runs` (`7` runs); findings store zero commercial amounts | **EMPTY diff** (`71,101` items) — `PV2-Leak-roundtrip.log` |
| **332** | `20261101000332_pv2_wiring_legacy_fallback.sql` | Wires legacy RFQ/service/dropship/3PL/shipping/checkout RPCs to Pricing v2 engine with byte-identical legacy fallback | `20261101000332_pv2_wiring_legacy_fallback.down.sql` | **No tables dropped.** Restores pre-332 function bodies (`0` commercial rows) | **EMPTY diff** (`71,101` items) — `PV2-Engine-roundtrip.log` |
| **331** | `20261101000331_pv2_calculators_a_l.sql` | Calculator A–L SQL backends (`_pricing_calc_*`), `_pricing_compute_core` dispatcher, and named `pricing_calc_*` RPCs | `20261101000331_pv2_calculators_a_l.down.sql` | **No tables dropped.** Drops A–L functions & restores pre-331 `_pricing_compute_core` | **EMPTY diff** (`71,077` items) — `PV2-Engine-roundtrip.log` |
| **330** | `20261101000330_pv2_core_engine.sql` | Unit conversions, immutable `pricing_calculations` + `my_pricing_calculations`, `pricing_quote_acceptances`, precedence/discount/bound engine | `20261101000330_pv2_core_engine.down.sql` | Drops `pricing_quote_acceptances` (`8` E2E/test rows) and `pricing_calculations` (`10` E2E/test rows; non-commercial) | **EMPTY diff** (`70,347` items) — `PV2-Engine-roundtrip.log` |
| **329** | `20261101000329_pv2_schema_plans_ads_fx_contracts_bulk.sql` | Governed tables for plans, ads, FX, processor cost, partners, internal charges, contracts, promos, bounds, `pricing_batch_drafts`, `published_*` views | `20261101000329_pv2_schema_plans_ads_fx_contracts_bulk.down.sql` | Drops 329 tables/views; staging has `0` active rows (only closed E2E history: `ad_placement_versions` `10`, `processor_cost_versions` `9`, `pricing_batch_drafts` `4` cancelled; all others `0` rows) | **EMPTY diff** (`60,383` / `60,475` items) — `PV2-Schema-roundtrip.log`, `PV2-Schema-roundtrip-applied.log` |
| **328** | `20261101000328_pv2_schema_3pl_shipping_dropship.sql` | Governed 3PL, shipping, remote postcodes, peak notices, insurance, and Dropship fee tables + extensions on `fee_versions`/`wh_*`/`shipping_rate_cards` | `20261101000328_pv2_schema_3pl_shipping_dropship.down.sql` | Drops 328 tables/columns; staging has `0` active rows (closed E2E history: `wh_service_rate_versions` `9`, `shipping_rate_versions` `18`, `dropship_fee_versions` `9`; all others `0`) | **EMPTY diff** (`54,993` / `55,096` items) — `PV2-Schema-roundtrip.log`, `PV2-Schema-roundtrip-applied.log` |
| **327** | `20261101000327_pv2_schema_sourcing_brand_pools_tk.sql` | Governed Sourcing, MMB, MOQ Pool, and Turnkey rate tables, trial/credit/allowance tables, and `commercial_rule_versions` extensions | `20261101000327_pv2_schema_sourcing_brand_pools_tk.down.sql` | Drops 327 tables/columns; staging has `0` active rows (closed E2E history: `service_rate_versions` `41`, `service_rate_tiers` `8`, `purchasing_commission_versions` `11`; all others `0`) | **EMPTY diff** (`49,564` items) — `PV2-Schema-roundtrip.log`, `PV2-Schema-roundtrip-applied.log` |
| **326** | `20261101000326_pv2_department_switches.sql` | `pricing_department_switches` (10 departments, all OFF), maker-checker `pricing_department_switch_requests`, and `pricing_launch_checks` | `20261101000326_pv2_department_switches.down.sql` | Drops `pricing_department_switch_requests` (`43` E2E/test rows) and `pricing_department_switches` (`10` rows, all `OFF`, `0` commercial values) | **EMPTY diff** (`49,186` items) — `PV2-Core-roundtrip.log`, `PV2-Core-roundtrip-applied.log` |
| **325** | `20261101000325_pv2_readiness_registry.sql` | Metadata-only `pricing_registry` (`219` rows from `coverage-before.csv`), `pricing_registry_gaps`, `pricing_registry_sources`, live count RPCs | `20261101000325_pv2_readiness_registry.down.sql` | Drops `pricing_registry*` metadata tables (`219` seeded metadata rows; `0` commercial values) | **EMPTY diff** (`48,785` items) — `PV2-Core-roundtrip.log`, `PV2-Core-roundtrip-applied.log` |
| **324** | `20261101000324_pv2_status_governance.sql` | `pricing_rate_status` enum, rounding/classification helpers, `pricing` RBAC, `commercial_rule_versions`, `pricing_governed_tables`, `pricing_version_events`, `pricing_quote_freezes` | `20261101000324_pv2_status_governance.down.sql` | Drops `pricing_quote_freezes` (`4` E2E/test rows), `pricing_version_events` (`720` E2E/test rows), `commercial_rule_versions` (`18` cancelled/rejected E2E rows; `0` active), and `pricing_governed_tables` | **EMPTY diff** (`47,773` items) — `PV2-Core-roundtrip.log`, `PV2-Core-roundtrip-applied.log` |
| **323** | `20261101000323_pv2_wallet_management.sql` | `wallet_mandates`, `wallet_mandate_terms`, holds lifecycle + `pg_cron` `octopus-expire-holds`, alerts, `failed_charges`, duplicates, statements, daily recon + `pg_cron`, adjustments | `20261101000323_pv2_wallet_management.down.sql` | Unschedules 2 cron jobs; drops `wallet_mandates` (`0`), `wallet_mandate_terms` (`0`), `wallet_alert_settings` (`0`), `wallet_adjustments` (`0`), `failed_charges` (`2`), `wallet_duplicate_detections` (`1`), `wallet_reconciliation_runs` (`2`), `wallet_reconciliation_findings` (`8`), and 323 columns on `wallet_holds` (`0` commercial config) | **EMPTY diff** (`46,654` items) — `PV2-B-roundtrip.log` |
| **322** | `20261101000322_pv2_wallet_gateway_controls.sql` | Singleton `billing_controls` emergency stop, `billable_events`, `billable_event_refunds`, `pay_event`/`refund_event`, `wallet_enabled` wiring, pre-insert RFQ/SaaS idempotency | `20261101000322_pv2_wallet_gateway_controls.down.sql` | Drops `billable_event_refunds` (`0`), `billable_events` (`3` test/synthetic rows), `billing_controls` (`1` singleton row), and idempotency/pricing_status columns (`0` commercial rates) | **EMPTY diff** (`46,138` items) — `PV2-A-roundtrip.log`, `PV2-A-roundtrip-post.log` |

### 1.2 Phase 0A Migrations (`310–321` — Staging Only; Live Untouched at `309`)

| # | Up Migration File | What It Adds (One Line) | Down File (`supabase/migrations/down/...`) | Data-Safety Note (Staging Rows & Non-Commercial Status) | Round-Trip Evidence (`check-migration-roundtrip.mjs`) |
|---|---|---|---|---|---|
| **321** | `20261101000321_restore_default_expression_helpers.sql` | Restores `authenticated` `EXECUTE` on 3 column-default helpers (`next_dropship_import_job_code`, `next_store_order_number`, `current_legal_entity_id`) | `20261101000321_restore_default_expression_helpers.down.sql` | **Grants only.** Zero rows touched (`0` commercial data) | **EMPTY diff** (`46,138` items) — `W11-roundtrip.log`, `integration-roundtrip-316-317.log` |
| **320** | `20261101000320_dropship_sourcing_picker_page.sql` | Adds server-side paged/searchable Sourcing item picker RPC `list_sourcing_candidates_for_dropship_page` | `20261101000320_dropship_sourcing_picker_page.down.sql` | **Function only.** Drops RPC (`0` rows touched) | **EMPTY diff** (`46,137` items) — `W10-roundtrip-320.log` |
| **319** | `20261101000319_store_tracking_branded_link.sql` | White-label store tracking updates (`SHP-`/`WS-` + `/t/<token>`) and reship original-order tracking refresh | `20261101000319_store_tracking_branded_link.down.sql` | **Functions only.** Restores prior `ds_sup_order_ship`, `ds10_reship_create`, `c1_wh_order_shipped` | **EMPTY diff** (`46,137` items) — `W9-roundtrip.log` |
| **318** | `20261101000318_no_vat_free_zone_entity.sql` | Adds `legal_entities.charges_vat` (`false` default) and updates `is_uae_vat_entity` | `20261101000318_no_vat_free_zone_entity.down.sql` | Drops `charges_vat` column on `legal_entities` (`0` commercial rates) | **EMPTY diff** (`46,128` items) — `W8-roundtrip.log` |
| **317** | `20261101000317_new001_code_padding.sql` | Adds `pad_code()` helper across 24 column defaults and 5 functions so codes never truncate past pad width | `20261101000317_new001_code_padding.down.sql` | **Defaults/functions only.** No existing codes rewritten; restores `lpad(...)` defaults | **EMPTY diff** (`46,125` items) — `W7-roundtrip.log`, `integration-roundtrip-316-317.log` |
| **316** | `20261101000316_fin010_aggregator_dropship_invoice.sql` | Issues `OCT-DS-` invoice + `dropship_order_intake` record for card-paid Dropship orders (`FIN-010`) | `20261101000316_fin010_aggregator_dropship_invoice.down.sql` | Drops `ds_finalize_store_order_charge`, `ds_issue_store_order_invoice`, and `document_id` on `dropship_order_intake` (`0` commercial rates) | **EMPTY diff** (`46,125` items) — `W6-roundtrip.log`, `integration-roundtrip-316-317.log` |
| **315** | `20261101000315_sec_w5_authz_approvals_inventory.sql` | Enforces `profiles.active` + profile guard, import authz, two-person payment approvals, stock movement guard, `supplier_verification_requests` | `20261101000315_sec_w5_authz_approvals_inventory.down.sql` | Drops `supplier_verification_requests`, `admin_set_staff_active`, `guard_profile_update`, and restores prior functions | **EMPTY diff** (`46,260` items) — `W5-roundtrip.log` |
| **314** | `20261101000314_w4_refunds_escrow_wallet.sql` | Retires `wallet_credit_limits` (`wallet_available` >= 0), enforces refund caps, escrow release accounting, and sample stock check | `20261101000314_w4_refunds_escrow_wallet.down.sql` | **Functions/grants only.** Restores prior refund/escrow/wallet functions (`0` commercial rates) | **EMPTY diff** (`46,260` items) — `W4-roundtrip.log`, `integration-roundtrip-311-314.log` |
| **313** | `20261101000313_sec_w3_payments_pools.sql` | Re-validates `pool_pledge` & `order`/`proforma` amounts/statuses at checkout and webhook (`PLB-001`, `PLB-002`, `SOP-007`, `FIN-012`) | `20261101000313_sec_w3_payments_pools.down.sql` | **Functions only.** Restores prior pool/checkout/webhook functions (`313.down` must precede `312.down` for `confirm_aggregator_webhook`) | **EMPTY diff** (`46,260` items) — `W3-313-roundtrip.log` |
| **312** | `20261101000312_w2_revenue_reporting_and_paylater.sql` | Fixes `division_report` / `admin_revenue_by_stream` double counting (`cc:` splits), adds `order_ar_posted` & pay-later fixes | `20261101000312_w2_revenue_reporting_and_paylater.down.sql` | **Functions only.** Drops `order_ar_posted` and restores prior reporting/pay-later functions | **EMPTY diff** (`46,260` items) — `W2-roundtrip-312.log` |
| **311** | `20261101000311_sec_definer_hardening.sql` | Hardens `SECURITY DEFINER` ACLs, strips `sellable_qty` for non-staff (`DS-007`), hides 3 `site_settings`, revokes 4 0-policy table grants | `20261101000311_sec_definer_hardening.down.sql` | **Grants/functions only.** Restores pre-311 grants & function bodies (`321.down` should run prior if restoring staging symmetrically) | **EMPTY diff** (`46,260` items) — `W1-roundtrip.log`, `integration-roundtrip-311-314.log` |
| **310** | `20261101000310_sec_fin006_close_internal_finance_fns.sql` | Closes `issue_pay_later_shipment_invoice(uuid)` and `post_document_receivable(uuid)` to `service_role` only (`FIN-006`) | `20261101000310_sec_fin006_close_internal_finance_fns.down.sql` | **Grants only.** Re-grants `authenticated, service_role` (`0` rows touched; emergency only — re-opens FIN-006) | **EMPTY diff** (`46,260` items) — reported in `FIN-006-CONTAINMENT.md` & `REMEDIATION_REPORT_PHASE_0A.md` §4 (no separate `*-roundtrip-310.log` file) |

> **Evidence Directories:** Pricing v2 logs are in `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`. Phase 0A logs are in `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/remediation/evidence/`.

---

## 2. Critical Dependency & Ordering Warnings

1. **Always roll back in reverse (`337 → 310`):** Never skip or reorder down files.
2. **`337` depends on `330–336` (and `327`/`329`):** `337` rewrote 27 functions from `330–335`, updated `guard_pricing_governed_version` (`324`/`327`), extended `pricing_batch_drafts_status_check` (`329`), and added `_pricing_org_active_plan`, `pricing_retire_version`, and `pricing_cancel_batch_draft`. `337.down.sql` restores exact pre-`337` definitions — **`337.down.sql` MUST run before `336`–`330`**.
3. **`336` depends on `327`, `330`, `333`:** Restores `_pricing_apply_payload` (`327`), `guard_pricing_calculations` (`330`), and `guard_revenue_leakage_findings_immutable` (`333`).
4. **`335` depends on `322`, `323`, `327`, `330`, `331`, `332`:** Wraps `pay_event` (`322`), `refund_event` (`322`), `refund_wallet_billable_event` (`323`), `_pricing_calc_b_rfq_sample` (`331`), `core_submit_rfq`/`create_dropship_product_request` (`332`), and extends `rfq_trial_usage` (`327`) and `commercial_rule_versions` (`324`/`327`).
5. **`334` depends on `324` & `327–329`:** `operating_expenses` registers in `pricing_governed_tables`; `334.down.sql` deletes that registry row before dropping `operating_expenses`.
6. **`333` depends on `324–332`:** Leakage detectors query `billable_events`, governed rate tables, and `pricing_calculations`. `333.down.sql` unschedules `octopus-revenue-leakage-scan`.
7. **`332` depends on `330` & `331`** (and `330–331` depend on `324–329`).
8. **`329` depends on `324` & `325`** (unregisters governed tables and restores `325`'s `_pricing_eval_source_row`). **`327` & `328` depend on `324`**.
9. **`326` depends on `324` & `325`** (`pricing_can`, `pricing_readiness_counts`). **`325` depends on `324`** (`pricing_can`, `pricing_rate_status`).
10. **`322` before `323` forward → `323.down.sql` MUST run before `322.down.sql`:** `323` replaces `322`'s `wallet_mandate_ok` stub, wraps `pay_event`/`refund_event`, and adds `wallet_holds.billable_event_id` referencing `billable_events`.
11. **`312`, `313`, `314`, `316` function overlap:** `confirm_aggregator_webhook` and `ds_order_charge_core` are layered in order `312 → 313 → 316 → 322`; reverse down order (`322 → 316 → 314 → 313 → 312`) restores exact historical bodies without losing `FIN-004`/`FIN-010` semantics prematurely.
12. **`321` vs `311`:** `321` restores `authenticated` `EXECUTE` on 3 column-default functions closed by `311`; reverse order `321 → 311` keeps staging inserts functional until `311` is unwound.
13. **Note on `324.down`–`335.down` `DROP TABLE` behaviour:** Rolling back drops the newly created Pricing v2 tables and deletes staging E2E/test/scan records in `pricing_calculations`, `pricing_version_events`, `revenue_leakage_*`, `wallet_reconciliation_*`, and `billable_events`. On staging these are non-commercial synthetic/E2E rows; if Pricing v2 were ever rolled back on an environment carrying real business records, export/snapshot those tables before running `.down.sql`.

---

## 3. Exact Staging Rollback Commands (Staging Only)

### 3.1 Verify Round-Trip Safety Before Rolling Back (Read-Only / Rolled-Back Check)
`scripts/check-migration-roundtrip.mjs` runs strictly inside `BEGIN ... ROLLBACK` on **staging** (`assertStagingDatabase`), unwinding newer applied migrations, running `up → down`, and asserting an empty canonical schema diff:

```bash
# Single migration check (staging only, rolled back)
node scripts/check-migration-roundtrip.mjs 337

# Check any list of migrations (e.g. Pricing v2 322–337)
node scripts/check-migration-roundtrip.mjs 322 323 324 325 326 327 328 329 330 331 332 333 334 335 336 337
```

### 3.2 Transactional Staging Rollback (`down` Files + `_migrations` Deletion)
Run inside **one single `BEGIN ... COMMIT` transaction** on **staging** (using `.env.staging`, **never** `.env.live`), applying down files in reverse order and deleting the matching `public._migrations` rows together so schema and migration history stay atomic. Note: `SET CONSTRAINTS ALL IMMEDIATE` between down steps ensures deferred FK/ledger constraints execute before subsequent `ALTER`/`DROP` DDL.

```bash
# Example: Roll back ONLY Pricing v2 (337 -> 322) on STAGING, keeping Phase 0A (310–321)
set -euo pipefail
source .env.staging   # staging DATABASE_URL only; NEVER .env.live

node - <<'EOF'
import fs from 'node:fs';
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from './scripts/lib-staging-guard.mjs';

loadStagingEnvOrExit();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

// Change 322 to 310 if also rolling back Phase 0A (321 -> 310)
const minNum = 322;
const files = fs.readdirSync('supabase/migrations')
  .filter((f) => f.endsWith('.sql'))
  .filter((f) => {
    const m = f.match(/^20261101000(\d{3})_/);
    return m && Number(m[1]) >= minNum && Number(m[1]) <= 337;
  })
  .sort()
  .reverse();

await db.query('begin');
try {
  for (const f of files) {
    const downPath = `supabase/migrations/down/${f.replace(/\.sql$/, '.down.sql')}`;
    const sql = fs.readFileSync(downPath, 'utf8');
    await db.query('set constraints all immediate');
    await db.query(sql);
    await db.query('delete from public._migrations where name = $1', [f]);
    await db.query('set constraints all deferred');
    console.log(`rolled back ${f}`);
  }
  await db.query('commit');
  console.log('COMMITTED staging rollback');
} catch (err) {
  await db.query('rollback');
  console.error('ROLLED BACK transaction due to error:', err.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
EOF
```

Or using `psql` per migration inside a single `BEGIN ... COMMIT` block (reverse order `337 → 322`, or down to `310`):

```sql
BEGIN;
SET CONSTRAINTS ALL IMMEDIATE;
\i supabase/migrations/down/20261101000337_pv2_lookup_scope_and_fixture_cleanup.down.sql
DELETE FROM public._migrations WHERE name = '20261101000337_pv2_lookup_scope_and_fixture_cleanup.sql';
\i supabase/migrations/down/20261101000336_pv2_fixes.down.sql
DELETE FROM public._migrations WHERE name = '20261101000336_pv2_fixes.sql';
-- ... continue strictly in reverse order through 322 (or 310) ...
\i supabase/migrations/down/20261101000322_pv2_wallet_gateway_controls.down.sql
DELETE FROM public._migrations WHERE name = '20261101000322_pv2_wallet_gateway_controls.sql';
COMMIT;
```

Post-rollback staging verification (read-only):

```bash
node /Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/audit/tools/rq.cjs staging \
  "select name from public._migrations order by name desc limit 10"
```

---

## 4. Code Rollback (`git log --oneline` Commit Hashes) & Vercel Instant Rollback

### 4.1 Branch Commit History (`main` @ `ef96967` → `feature/pricing-v2` @ `d64daf6`)

| Hash | Group | Scope |
|---|---|---|
| `d64daf6` | **PV2-Fix2 (HEAD)** | Migration `337` (lookup scope/window fixes, version retirement, one-time E2E fixture closure) + E2E cleanup + tests |
| `fec7ef9` | **PV2 UI + Fix (M336)** | Calculator framework + A–L calculators/embeds, leakage/profitability/rate forms, admin hub, migration `336`, wallet UI |
| `e4b25ad` | **PV2 Wave 4 (M333–335)** | Revenue leakage scanner (`333`), profitability + OpEx (`334`), billing protections (`335`) |
| `5dd6eae` | **TRI** | Browser-failure triage (test-side cleanup/timeouts) + `docs/pricing-v2/wip/TRI.md` |
| `1425fdd` | **PV2 Schema Test Fix** | `pv2-schema-rates` emptiness check E2E fixture adjustment |
| `14c7e29` | **PV2 Wave 3 (M330–332)** | Server pricing engine (`330`), calculators A–L backends (`331`), legacy-fallback wiring (`332`), TS facade |
| `fb06cac` | **PV2 Admin UI (UI1)** | Pricing & Calculators nav, readiness dashboard, launch wizard, generic version governance |
| `f79ce0c` | **PV2 Wave 2 (M327–329)** | Typed governed rate schemas (`327–329`), bulk drafts, `published_*` projections |
| `a1b76b3` | **PV2 Wave 0/1 (M322–326)** | Wallet gateway (`322`), wallet management (`323`), status/governance (`324`), registry (`325`), department switches (`326`) |
| `20fe689` | **PV2 Docs** | `docs/pricing-v2/design.md` + `WORKER-BRIEF.md` |
| `14e5312` | **PV2 Docs** | `docs/pricing-v2/CHECKLIST.md` expansion |
| `925e1b0` | **PV2 Docs** | Owner decision recorded (`FREE = 0`, `UNSET = NULL`) |
| `ddffac1` | **PV2 Baseline** | Rate-free baseline audit (`coverage-before.csv`, `wallet-readiness-before.csv`, `baseline/summary-*.md`) |
| `b4bf568` | **Phase 0A (`remediation/phase-0a` tip)** | T7 Sourcing paged picker (`320`) + column default helper grant fix (`321`) |
| `79fd985` | **Phase 0A** | DS-006 store tracking white-label (`319`) |
| `a1e9a01` | **Phase 0A** | Free-zone entity VAT flag (`318`, `legal_entities.charges_vat`) |
| `1975ab4` | **Phase 0A** | FIN-010 aggregator Dropship invoice (`316`) + NEW-001 `pad_code` (`317`) |
| `fe18f28` | **Phase 0A** | Critical security & financial integrity (`311–315`) |
| `cbfbe26` | **Phase 0A** | FIN-006 containment (`310` — grants only) |
| `ef96967` | **`main` (Live Production)** | Duty follow-ups (`309` — current production state) |

### 4.2 Exact `git revert` Commands (Always Match Code Version to DB Migration State)
Note: `git revert A..B` reverts commits strictly after `A` through `B` (`(A, B]`).
- **Revert all Pricing v2 commits (`ddffac1` through `d64daf6`) back to Phase 0A (`b4bf568`, keeping `310–321`):**
  ```bash
  # Roll back staging DB 337 -> 322 first, then revert Pricing v2 commits newest-first:
  git revert --no-edit b4bf568..d64daf6
  # Or keep baseline/design docs and revert implementation waves only (a1b76b3 through d64daf6):
  git revert --no-edit 20fe689..d64daf6
  ```
- **Revert latest wave/fix only (example: `337` or `336` + UI):**
  ```bash
  git revert --no-edit d64daf6          # revert migration 337 + PV2-Fix2 (after running 337.down.sql)
  git revert --no-edit e4b25ad..d64daf6 # revert fec7ef9 (UI screens + 336) and d64daf6 (337) after running 337->336 downs
  ```
- **Revert entire branch (`Phase 0A + Pricing v2`) back to `main` (`ef96967`):**
  ```bash
  # Roll back staging DB 337 -> 310 first, then:
  git revert --no-edit ef96967..d64daf6
  ```

### 4.3 Vercel Instant Rollback Note (Future Production Releases Only)
- **Live today is untouched** on `main` (`ef96967`), deployment ID `dpl_GqjnZXAcnij37xtEedGgrK52RArS` (`REMEDIATION_REPORT_PHASE_0A.md` §6).
- **Do NOT touch Vercel production or live DB now.**
- When a future approved release is deployed to production, **Vercel Instant Rollback** reverts the Next.js app bundle/routes immediately to the prior deployment (`dpl_GqjnZXAcnij37xtEedGgrK52RArS` or latest pre-release `dpl_*`).
- **Important:** Vercel Instant Rollback reverts **application code only** — it does **not** revert PostgreSQL migrations. If database migrations were applied to live during a release, either keep additive/compatible code or execute the corresponding `.down.sql` scripts in reverse order inside a transaction and remove the `_migrations` rows to match the rolled-back app deployment.

---

## 5. Known Blockers for a Future Production Release

Per `REMEDIATION_REPORT_PHASE_0A.md` (§6–§7), `docs/pricing-v2/design.md` (§9), and live metadata checks (`rq.cjs live`):

1. **Live DB is at migration `309` (`20261101000309_duty_cleanup.sql`):**
   - All `28` migrations (`310–321` Phase 0A + `322–337` Pricing v2) must be applied in strict numerical order (`node scripts/db-migrate.mjs --live`) **only after** separate owner approval and matching code deployment. Never run against live now.
2. **Webhook secrets must be set in Vercel production before deploying (`INT-002` / `SEC-011`):**
   - `PAYMENT_WEBHOOK_SECRET` and `YUNEXPRESS_WEBHOOK_SECRET` must be configured in Vercel production (names only; without them, payment and carrier webhooks refuse calls). Mock payment route `/pay/mock` and mock webhooks return `404` on production by design (`INT-002`).
3. **Second active staff account needed for two-person approvals (`BO-003`):**
   - Live currently has only **one active staff member** (`REMEDIATION_REPORT_PHASE_0A.md` §6; `summary-B8-finance.md`). This blocks two-person maker-checker workflows (`pricing_approve_version`, `pricing_approve_department_switch`, `decide_wallet_adjustment`, `decide_finance_approval`, `issue_payment_refund` above the configured threshold, and supplier verification) until a second active Finance/Admin staff account (with MFA/AAL2) is added, or an explicit audited `owner_override` is invoked where supported (`fee_versions`, governed rate versions, `pricing_department_switches`).
4. **Staff MFA (AAL2) enforcement (`SEC-003`):**
   - All staff/admin/pricing/finance actions require verified MFA (`AAL2`) and `profiles.active = true` (`REMEDIATION_REPORT_PHASE_0A.md` §6; `lib/pricing/guard.ts`).
5. **Unresolved Phase 0A & Governance Decisions (`REMEDIATION_REPORT_PHASE_0A.md` §7, `design.md` §9):**
   - `FIN-019`: UAE accountant tax ruling on VAT for wallet charges and payment surcharges (`318` keeps `AE-SANFORD` `charges_vat = false`).
   - `FIN-017`: Owner decision on the Finance approval threshold value.
   - `ARC-003`: MCP endpoint authentication/rate-limiting decision (static key vs per-user OAuth).
   - `SEC-012`: Storage bucket RLS policy decision (requires explicit Rule 5 approval).
   - `FIN-013`: Case refund vs cancellation accounting policy with accountant.
   - Open Pricing v2 rate decisions: legacy zero-valued `service_prices` rows on live (keep `0` = `FREE` vs set `NULL` = `UNSET`), empty governed rate tables (`active = 0`), and all 10 department launch switches / auto-debit / live billing flags remaining `OFF` until management review (`must-stay-disabled.md`).
