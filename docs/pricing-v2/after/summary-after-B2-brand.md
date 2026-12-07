# Pricing v2 After-State Audit — B2-brand (Brand / Private Label)

**Repo / DB Snapshot:** `feature/pricing-v2` (HEAD `d64daf6`, migrations `322–337` applied on staging; live untouched at `309`; `10/10` `pricing_department_switches` OFF; `0` active governed rate rows; zero commercial values entered).

## Before -> After Status Counts
- **Coverage (`15` rows):**
  - Before: `existing verified: 1`, `partial: 3`, `present but unverified: 1`, `blocked: 1`, `conflicting: 3`, `missing: 6`
  - After: `existing verified: 1` (`10a`), `partial: 10` (`10b–10e`, `11a`, `11b`, `12a`, `13c–13e`), `blocked: 1` (`12b`), `conflicting: 3` (`12c`, `13a`, `13b`), `missing: 0`, `present but unverified: 0`
- **Wallet Readiness (`11` rows):**
  - Before: `NOT APPLICABLE: 1`, `PARTIAL: 2`, `PRESENT UNTESTED: 3`, `MISSING: 4`, `DISABLED: 1`
  - After: `NOT APPLICABLE: 1` (`10a`), `PARTIAL: 3` (`10b`, `13a`, `13d`), `VERIFIED IN TEST: 2` (`10e`, `13b`), `MISSING: 4` (`10d`, `11`, `12a`, `13e`), `DISABLED: 1` (`12b`)

## What Is Now Possible (Verified in Code, DB & Tests)
- **Governed Rate Schemas & Editors (`327–329`, `PV2-UI1`, `PV2-UI4a`):** Typed nullable versioned tables `brand_rate_versions`, `brand_method_rates`, `dropship_fee_versions` (splitting `standard_packaging` vs `protective_packaging` + `insert`/`sticker`), `wh_material_rate_versions`, `wh_service_rate_versions` (`kitting_*`), plus structural `brand_quotes`, `brand_quote_lines`, `brand_milestones`, `brand_proofs`, `wh_kitting_orders`, and `quotes.oem_setup_minor`/`branding_minor` exist (`0` rows; `pv2-schema-rates.test.mjs`, `pv2-pricing-reports.spec.ts` PASS).
- **Authoritative Calculators & Gating (`330–337`, `PV2-UI3`, `PV2-UI4b`):** Calculator `D` (`pricing_calc_branding`), `G` (`pricing_calc_dropship`), `H` (`pricing_calc_warehouse`), `C` (`pricing_calc_sourcing`), and `L` (`pricing_calc_consolidated_quote`) + loss-flag check (`pricing_check_quote_loss_flag`) calculate design/revision/method/packaging/kitting/deposit splits server-side; customer embeds (`10a`–`13e`) gate cleanly to `'Preview / Available at launch'` while switches stay OFF (`pv2-engine.test.mjs`, `pv2-calculators.spec.ts`, `pv2-calculators-gl.spec.ts` PASS).
- **Wallet Gateway, Protections & Leakage (`322–323`, `333`, `335`, `PV2-UI2`):** `pay_service_proforma` (`service='brand'`, `3PL`), `ds_order_charge_core`, `create_dropship_sample_order`, and `record_payment` enforce `assert_wallet_debit_allowed()` + `wallet_available()` (`pv2-wallet-gateway.test.mjs` `70/70` PASS); `12/13/34` overlap key & `trg_guard_wh_material_overlap` block double-billing Dropship orders under `wh_material_usage`, payment-status separation & completed+pending refund caps hold (`pv2-billing-protections.test.mjs` PASS); Detector `9` checks unbilled `wh_material_usage` (`pv2-leakage.test.mjs` PASS); Classic wallet UI E2E passed (`pv2-wallet-ui.spec.ts`).

## Still Missing / Blocked / Conflicting (Top Remaining Gaps)
1. **Unmounted MMB Quote/Milestone/Proof Workflow (`10b`, `10c`, `11a`, `11b`, `12a`, `13c`, `13e`):** `brand_quotes`, `brand_quote_lines`, `brand_milestones`, `brand_proofs` have `0` RPC/UI callers; `ProofReply` still files support tickets; `issue_service_proforma('brand',...)` has `0` app callers; `brand_project_paid()` still checks `journals.ref_type='brand_project'` vs `'document'`; `'brand'` is absent from `AUTO_DEBIT_SERVICES`.
2. **Production & Private Pool Title Gates (`10d`):** `set_brand_project_status('production')` still spawns `private_pools` with zero quote/deposit gate (`pp_record_title` has `0` app callers; `coalesce(quantity,<FALLBACK_QTY>)` unchanged).
3. **OEM & Sourcing Split (`10e`):** `quotes.oem_setup_minor` & `branding_minor` have `0` callers (`send_quote` / `QuoteForm` / `orders` / `rev:brand` unwired).
4. **Dropship Packing Conflicts & Blocks (`12b`, `12c`, `13a`, `13b`):** `get_dropship_order_quote` (`M337`) still omits `branded_packaging_*` (conflicting with `ds_variant_landed`) and ignores `protective`/inserts/stickers; `ds_packing_get`/`ds_packing_save`/`packing-client.tsx`/`fees-client.tsx` still block `'protective'`, `'insert'`, `'sticker'`; `packing_slip` & `gift_message` remain unread by `api/packing-slips/*` and `pack-client.tsx`; `create_dropship_sample_order` issues no `OCT-DS-` invoice.
5. **3PL Materials & Kitting Wiring (`13d`, `13e`):** `wh_material_use` & `wh_invoice_compute` (`M337`) still read `wh_materials` instead of `wh_material_rate_versions` and omit `wh_kitting_orders`; `wh_invoice_issue` still posts `rev:warehouse` instead of `rev:warehouse:packaging`.
6. **Hardcoded Literals & Legacy UI:** `EXAMPLE_QUOTE` (`content.ts:74-85`), `brand-request.tsx:342` duty copy, and missing admin UI for `brand.methods` remain unchanged.

## Unverified Items
- **OOM DB Suites (`13d`):** `w3b-warehouse.test.mjs` & `w6-warehouse.test.mjs` failed (`EXIT=1`, `out of shared memory` in unwind; `wh_materials=0`).
- **Unrun Legacy DB Suites (`10a`, `10c`, `10d`, `11a`, `12a`, `13c`):** `brand-request`, `brand-project-fields`, `brand-admin`, `stock-pools-brand-moq`, `proforma-invoicing`, `w3a-warehouse`.
- **Unfinished / Unported Browser Runs:** `PV2-UI2-e2e-ods.log` (`pv2-wallet-ui.spec.ts` ODS) stopped during test `1/2` (no `PV2-UI2.md`); `brand-admin.spec.ts:76`, `payments-three-options.spec.ts:206`, `proforma-pay.spec.ts:69`, `ds8-dropship.spec.ts:257` failed in ODS (`TRI.md §4B`).
