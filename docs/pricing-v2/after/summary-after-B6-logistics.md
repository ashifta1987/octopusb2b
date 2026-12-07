# B6-logistics After-State Summary (Staging Migrations 322–337)

## Coverage Status Counts (22 Rows: Before → After)
- `existing verified`: **2 → 3** (`37.6` Dropship Self-ship verified; `39.1`, `40.1` retained)
- `present but unverified`: **1 → 0**
- `partial`: **7 → 14** (upgraded: `37.2`, `37.9`, `38.3`, `38.4`, `39.2`, `41.1`, `41.2`; kept: `37.3`, `37.5`, `37.7`, `37.8`, `37.11`, `38.2`, `38.5`)
- `conflicting`: **3 → 3** (`37.1`, `37.4`, `38.1`)
- `missing`: **7 → 1** (`37.10` 3PL postage & pallets)
- `blocked`: **2 → 1** (`37.12` Rule 1 carrier adapter isolation)

## Wallet Readiness Counts (10 Rows: Before → After)
- `VERIFIED IN TEST`: **0 → 1** (`37-selfship`) | `PRESENT UNTESTED`: **3 → 0**
- `PARTIAL`: **2 → 4** (`37`, `37-sample`, `37-b2b`, `38`) | `MISSING`: **2 → 2** (`37-intl`, `37-3pl`)
- `NOT APPLICABLE`: **2 → 2** (`39`, `40`) | `DISABLED`: **1 → 1** (`41`)

## What Is Now Possible (Staging Only; Zero Commercial Rates Configured)
- **Governed Typed Rate Catalog & Admin UI (`M327–M329`, `PV2-UI1/4a`):** `shipping_rate_versions`, `shipping_remote_postcodes`, `shipping_peak_surcharges`, `shipping_peak_notices`, `insurance_rate_versions`, `commercial_rule_versions` (`SRC`/`TK`/`3PL`/`DS` markups), and `doc_*` `service_rate_versions` with two-person governance, bulk CSV drafts, and customer projections (`0` active rows at rest; `SHIP`/`DS`/`3PL` switches OFF).
- **Server Authoritative Shipping & Freight Engine (`M330–M332`, `M337`, `PV2-UI4b`):** Calculator I (`_pricing_calc_i_shipping`) evaluates multi-parcel weight/dims, fuel, remote postcodes, peak windows, DG/oversize/signature, division markups, insurance, `doc_*`, `self_ship` (`FCA` `0` `FREE`), and duty `EXCLUDED`; wired into `get_dropship_order_quote`, `quote_carrier_rates`, `dropship_rate_estimate` with verified byte-identical legacy parity.
- **Wallet Controls, Leakage & Caps (`M322`, `M323`, `M333–M335`, `PV2-UI2`):** `assert_wallet_debit_allowed()` enforces `wallet_enabled` + `billing_controls` in `ds_order_charge_core`, `create_dropship_sample_order`, `ds10_reweigh_decide`, `record_payment`; Detector 10 (`carrier_cost_exceeds_shipping_charge` + `FCA` exclusion), Calc K profitability, and capped cancellations/re-weigh refunds pass DB tests.

## Still Missing, Conflicting, or Blocked (Top Remaining Gaps)
1. **Unconfigured Live & Staging (`0` active PV2 rows):** Live stays at `M309` (`0` rate cards, `0` active `fee_versions`, `0` `wh_carrier_accounts`, `wallet_enabled=false`); staging `SHIP`/`DS`/`3PL` switches remain `OFF`.
2. **3PL Postage & Freight Pallets (`37.10` / `37-3pl`):** `wh_shipments` and `wh_freight_pallets` lack cost/charge columns; `wh_invoice_compute` and Calc H still exclude postage/pallets.
3. **Carrier Adapter Isolation (`37.12`):** Adapters stay in `lib/carriers/` and `lib/adapters/` (not `lib/integrations/<slug>/`), carrier names persist in `request-path-drawers.tsx`, `wh_carrier_accounts=0`.
4. **Legacy Weight/Markup Conflicts (`37.1`, `37.4`, `38.1`):** `test_rate_card_quote`, `dropship_rate_estimate`, `quote_carrier_rates`, `product-form.tsx`, `office/dropship/page.tsx`, and `create-shipment.tsx` still diverge from Calc I; `ds16_shipping_markup_pct` & `_pricing_calc_i_shipping` still coerce NULL markup to zero.
5. **Unwired Checkout, Invoicing & Ledger:** B2B `create_b2b_shipment`, Turnkey `tk_shipments`, standalone `/account/shipping`, billable `doc_*`, remote/peak/DG/oversize/signature, and insurance (`PackingClient` + `fee_versions.insurance_bp` locked) lack operational order/invoice/`exp:shipping:carrier` wiring.
6. **Re-weigh & Dropship Wallet Gaps:** `cc_split_revenue_entry` omits carrier cost delta on re-weighs; `ds_order_charge_core`/`ds10_reweigh_decide` ignore `wallet_mandates`; `DsWalletPanel` still lacks card UI; `PV2-UI2-e2e-ods` unfinished.
7. **Untested Engine Branches:** Calc I remote, peak, DG/oversize/signature, insurance, and B2B/TK/3PL markups lack dedicated assertions in `pv2-engine.test.mjs`; `self-ship.test.mjs` & `duty-removed.test.mjs` not run in PV2 logs.
