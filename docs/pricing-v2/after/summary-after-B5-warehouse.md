# Pricing v2 After-State Summary — B5-warehouse (3PL Warehousing)

**Audit Scope:** Staging DB (migration `337` applied) & branch `feature/pricing-v2` vs before snapshots; live DB untouched at `309`. Zero commercial values configured; `3PL` department switch `OFF` (`enabled=false`, `published=false`, `auto_debit_enabled=false`, `live_billing_enabled=false`).

## Before -> After Status Counts
- **Coverage (`17` rows):**
  - Before: `partial=7`, `missing=8`, `blocked=1`, `conflicting=1`
  - After: `partial=15`, `blocked=1` (`24a`), `conflicting=1` (`24b`), `missing=0` (`8` former `missing` rows `22b, 29-33, 35, 36` moved to `partial` via M328 schema, M331/M337 Calc H/L, M333/M335 guards & UI4a/UI4b)
- **Wallet Readiness (`15` rows):**
  - Before: `PARTIAL=8` (`22-28, 34`), `MISSING=7` (`29-33, 35, 36`)
  - After: `PARTIAL=8`, `MISSING=7` (unchanged status; M322/M323/M335 added emergency stop, mandates, balances/statements & refund caps, while 3PL invoicing & 7 unbilled services remain unwired)

## What Is Now Possible
- **Governed Typed Rate Schema & UI (M324-329, UI1, UI4a):** `wh_service_rate_versions`, `wh_storage_age_tiers` (additive vs `replace_standard_rate` + overlap guard), `wh_storage_class_surcharges`, `wh_material_rate_versions`, `wh_rate_versions` / `fee_versions` unit labels (`per_pallet_month`, `per_cbm_month` vs `per_cbm_day`), structural tables (`wh_inbound_pickups`, `wh_kitting_orders`), and operational billing columns (`wh_asns.counted_*`, `volume_cbm`, `wh_lots.original_*`, `wh_counts`, `wh_label_prints`, `wh_stock_disposals`) are editable with 2-person approval/rollback at `/admin/pricing/rates/3PL` and `/admin/pricing/versions` (`pv2-schema-rates.test.mjs`, `pv2-pricing-reports.spec.ts`).
- **Server-Side Calculator H & Billing Protections (M330-337, UI4b):** `pricing_calc_warehouse` simulates inbound cartons/pallets, original lot-age lineage, additive/replacement age bands, storage classes, daily/monthly unit conversions, materials, kitting & monthly minimums (`pv2-engine.test.mjs`), gated at `/3pl`, `/3pl/apply`, `/ods/shop/warehouse`, `/account/calculators/H`, and `/office/warehouse/invoices` (`pv2-calculators-gl.spec.ts`). `wh_invoice_compute` checks `wh_service_rate_versions` + `counted_cartons` with verified legacy parity. Leakage Detector 9a-9f scans unbilled 3PL activity (`pv2-leakage.test.mjs`); `trg_guard_wh_counts_overlap` (`05/29`) & `trg_guard_wh_material_overlap` (`12/13/34`) guard overlaps; `pay_service_proforma('wallet')` enforces `assert_wallet_debit_allowed()` (`pv2-wallet-gateway.test.mjs`).

## What Is Still Missing / Blocked
- **`24a` (Blocked):** No operational RPC populates `volume_cbm` on `wh_pallets`/`wh_pallet_stays`, and `wh_invoice_compute` (`337:5929`) still hardcodes `not_measured`.
- **`24b` (Conflicting):** `pp_storage_accrue` (298) untouched (coerces NULL box dims to zero, ignores `private_pools.fee_version_id`/`dropship_fee_versions`); `fees/actions.ts:30,49` keeps hidden zero fallbacks; active staging `fee_versions` has `storage_per_cbm_day_status=UNSET`.
- **Unbilled 3PL Services (`22b, 29-33, 35, 36`):** `wh_invoice_compute`, `wh_invoice_issue`, `wh_invoice_lines_kind_check` & wallet charge paths still omit pallet receiving, counting, labels, inbound pickup, lot ageing, special storage, kitting, disposals, and loose-bin storage.

## Top Remaining Gaps & Unverified Paths
1. **Operational Capture Missing:** Dock counts (`counted_cartons`/`counted_pallets`), `volume_cbm`, `wh_lots.original_lot_id` (`wh_receive_transfer`/`wh_return_complete`), `wh_counts`, `wh_label_prints`, `wh_inbound_pickups`, `wh_kitting_orders`, `wh_stock_disposals`, and `wh_returns.rate_version_id` are not populated by operational RPCs/UI.
2. **Invoicing, Currency, GL & Reversals (`wh_invoice_issue` / `wh_invoice_guard`):** Still hardcodes `USD` (`wh_invoice_compute:5948,5963` & `wh_invoice_issue`), lumps 3PL revenue into `rev:warehouse` (0 entries in `storage`/`returns`/`handling`; `pickpack`/`packaging` DS-only), lacks 3PL invoice void/credit UI, and leaves `wh_pack_void_material` unchecked after `invoiced_at`.
3. **Wallet & Legacy Test Gaps:** `wh_invoice_compute` active `wh_service_rate_versions` branch has no DB test; `w6-warehouse.test.mjs` & `w3b-warehouse.test.mjs` failed on staging (`LINE_OWNER_MISMATCH` / `APPROVALS_APPEND_ONLY` / memory unwind); `pv2-wallet-ui.spec.ts` failed in ODS (`PV2-UI2-e2e-ods.log:415`) and omits `/account/warehouse?tab=invoices` (`CustomerEmergencyStopBanner` & `DEBITS_PAUSED` copy missing there).
