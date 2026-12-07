# Browser E2E Triage (`TRI`) — Classic & ODS Post-Phase-0A / Pricing v2

- **Author**: `TRI` browser-failure triage worker (`feature/pricing-v2`)
- **Date**: 2026-12-07
- **Target environment**: Staging only (`http://localhost:3000` -> `.env.local` == `.env.staging`; live never touched)
- **Baseline logs**: `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/remediation/evidence/e2e-full/` (`classic.log`, `classic-rerun.log`, `ods.log`)
- **TRI evidence dir**: `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/`
- **Migration progression during TRI**:
  - `20261101000326_pv2_department_switches.sql` (`TRI-baseline-restore.log`, `TRI-classic-*`, `TRI-ppv2-alone`, `TRI-ods-*`, `TRI-after-classic`)
  - `20261101000329_pv2_schema_plans_ads_fx_contracts_bulk.sql` (`TRI-after-classic-flags`)
  - `20261101000332_pv2_wiring_legacy_fallback.sql` (`TRI-ppv2-after`, `TRI-after-ods`, final staging check)

---

## 1. Environment Baseline Findings & Fixes Applied

1. **Staging switch drift (`Class C`)**:
   - Before single-worker verification (`TRI-baseline-restore.log`, migration level `326`), staging `site_settings.shop_enabled` was `false` (left at `2026-12-06T20:38:59.483Z`) and `payment_provider_settings` row `provider = 'mock'` had `enabled = false` (`priority = 1`).
   - With `shop_enabled = false`, `proxy.ts` redirected `/shop/*` to `/account`, causing `pool-card-availability.spec.ts` to time out at `240s` while disabling `mock`, which prevented its test-body `finally` block from restoring `mock.enabled = true`.
   - **Action**: Restored `site_settings.shop_enabled = true` and `payment_provider_settings` `mock.enabled = true` ONCE (`TRI-baseline-restore.log`), and hardened snapshot+restore in `beforeAll`/`afterAll` + `240s` hook timeouts across 14 flag-toggling specs (committed in `a1b76b3`: `addon44-quick-fixes`, `batch2-dropship-escrow`, `ch1-shop`, `ch1-shop-off`, `dropship-step4`, `dropship-u1`, `ds8-dropship`, `pool-card-availability`, `request-flows`, `stock-pools`, `turnkey-t4`–`t7`). During verification, `dropship_v2_ui` was also restored to `true` (`is_public = true`) after a pre-existing `delete` fallback left the key absent (`lib/core/wallet-customer.ts:423` expects boolean `true`).
   - **Final staging verification**: `site_settings.shop_enabled = true`, `site_settings.dropship_v2_ui = true`, `payment_provider_settings` `mock.enabled = true` (`priority = 1`).

2. **Code / Test Fixes Applied**:
   - **Class B (Phase 0A regression — migration `316` FIN-010)**: `tests/e2e/batch2-dropship-escrow.spec.ts:212-238` (in `a1b76b3`). Card-paid Dropship `store_orders` now generate `documents`, `invoice_lines`, and `dropship_order_intake`, breaking `afterAll`'s manual `delete from organizations` with `documents_org_id_fkey`. Updated `afterAll` to delete `dropship_order_intake` + `cc:%` journals and delegate cleanup to `purgeTestOrgs([merchant.orgId], [merchant.id])` with `test.setTimeout(240_000)`.
   - **Class D (Pricing v2 regression — migrations `322–323`)**: `tests/e2e/helpers/customer.ts:103-116`. Wallet topups and RFQ fees now write `billable_events`, `billable_event_refunds`, `wallet_holds`, `wallet_adjustments`, and `failed_charges` referencing `journals(id)` and `store_orders.wallet_hold_id`, breaking `purgeTestOrgs` at `customer.ts:109` (`billable_events_journal_id_fkey`). Updated `purgeTestOrgs` to clear `store_orders.wallet_hold_id` and delete those child tables before `journals`.
   - **Class C (cleanup timeouts)**: Added `test.setTimeout(240_000)` to `afterAll` in `tests/e2e/w2a-warehouse.spec.ts:60`, `tests/e2e/w3a-warehouse.spec.ts:94`, and `tests/e2e/w5-warehouse.spec.ts:89`.
   - **Class A (trivial test-side fixes)**:
     - `tests/e2e/dropship-step3.spec.ts:255`: delete `ds_order_costs` before `store_orders` in `afterAll` (foreign key added in migration `305`).
     - `tests/e2e/pool-variant-address.spec.ts:277`: accept `'Deposit paid'` alongside `'You joined the pool|Pledge reserved'` when `router.refresh()` replaces the join banner rapidly (`app/ods/(site)/pool/` & `app/(store)/pool/`).
     - `tests/e2e/product-page-v2.spec.ts:407-415`: wait for `drawer-rfq` `input[name="quantity"]` to receive Drawer's deferred `requestAnimationFrame` `initialFocus` (`packages/ui/src/components/overlay.tsx:60-63`, `packages/ui/src/components/drawer.tsx:74`) before focusing `input[name="targetPrice"]`, preventing focus steal mid-`keyboard.type()`.

---

## 2. Summary Counts

### Baseline vs Post-Fix Breakdown (across `116` baseline `.spec.ts` files, `688` tests)

| Metric | Classic (`classic.log` -> `TRI`) | ODS (`ods.log` -> `TRI`) |
|---|---|---|
| Baseline tests run (`--workers=3`) | `688` (`543` pass, `46` fail, `17` skip, `82` did not run) | `688` (`478` pass, `83` fail, `5` skip, `122` did not run) |
| Baseline specs passing 0 failures | `71 / 116` | `47 / 116` |
| Baseline specs with >=1 failure | `45 / 116` (`46` test failures) | `69 / 116` (`83` test failures) |
| Specs failing only under 3-worker load (transient `Class C`) | `23` (`classic-rerun` pass) + `4` (`shop-home-v2`, `product-divisions`, `dropship-catalogue`, `w7-retire` pass in `TRI-classic-*`) | `23` (passed 100% single-worker in `TRI-ods-*` / `TRI-after-ods` / `TRI-classic-ods-only`) + `2` (`w3a`, `ds14` transient DB contention in `TRI-after-ods` / `TRI-ods-o2b`) |
| Persistent regressions: **Class B** (Phase 0A) | `1` (`batch2-dropship-escrow` `afterAll` — **FIXED**) | `0` extra (`batch2` uses same `afterAll` fix) |
| Persistent regressions: **Class D** (Pricing v2 `322–326`) | `1` (`helpers/customer.ts` via `ods-t5` — **FIXED**) | `0` extra (`ods-t5` verifies same fix) |
| ODS-only specs run in wrong mode (Classic) | `5` (all `5` pass under `E2E_ODS_PREVIEW=on`) | `n/a` |
| Persistent **Class A** (shared pre-existing defects) | `5` (`c0-connectors:104`, `dropship-step2:244`, `dropship-step3:426`, `w2a:158`, `w4:251`) | `3` (`c0-connectors:104`, `dropship-step2:244`, `w4:251`) |
| Persistent **Class A** (unported classic-vs-ODS UI/route drift) | `n/a` | `41` (`12` key areas already covered by passing `ods-*` twins) |
| **Post-fix readiness** (`--workers=1`) | **`106 / 116` pass Classic** (`+ 5` ODS-only pass ODS = `111 / 116`; `5` pre-existing Class A remain) | **`70 / 116` verified pass ODS** (`72 / 116` excluding concurrent staging DB timeout on `w3a`/`ds14`; `41` unported Class A + `3` shared Class A remain) |

> **Note on `did not run` specs**: All `116` baseline `.spec.ts` files started in both `classic.log` and `ods.log` (`116` unique specs each). All `82` (Classic) and `122` (ODS) `did not run` tests were downstream tests skipped inside `test.describe.configure({ mode: 'serial' })` after an earlier test in the same spec failed. Two new Pricing v2 specs added later (`tests/e2e/pv2-pricing-admin.spec.ts`, `tests/e2e/pv2-wallet-ui.spec.ts`) bring total workspace E2E files to `118` and were outside this baseline triage set.

---

## 3. Classification Table — Classic Mode

### 3A. Persistent / Rerun Classic Failures (`classic-rerun.log`, `22` specs across Run 1 & Run 2)

| spec:line | mode | persistent? | root cause (`file:line`) | class | fix or recommendation | evidence log path |
|---|---|---|---|---|---|---|
| `batch2-dropship-escrow.spec.ts:292` (now `:290`) | classic | Yes (before fix) | Env `mock.enabled=false` + Phase 0A migration `316` creates `documents`/`dropship_order_intake`, breaking manual org delete (`documents_org_id_fkey`) at `batch2-dropship-escrow.spec.ts:224` | **B + C** | **Fixed**: restored `mock.enabled=true` & switched `afterAll` to delete `dropship_order_intake` + call `purgeTestOrgs` (`a1b76b3`). Verified `2/2` PASS. | `.../pricing-v2/evidence/TRI-classic-c1a.log`, `.../TRI-after-classic.log` |
| `ods-t5.spec.ts:102` | classic | Yes (before fix) | Env `shop_enabled=false` (`proxy.ts` redirect) + PV2 migrations `322–323` write `billable_events` referencing `journals(id)`, breaking `purgeTestOrgs` (`tests/e2e/helpers/customer.ts:109`) | **D + C** | **Fixed**: restored `shop_enabled=true` & updated `purgeTestOrgs` (`tests/e2e/helpers/customer.ts:103-116`) to clear `wallet_hold_id` and delete PV2 tables before `journals`. Verified `16/16` PASS. | `.../TRI-classic-c1b.log`, `.../TRI-after-classic.log` |
| `ods-t4.spec.ts:44` | classic | Yes (before fix) | Staging `site_settings.shop_enabled` was `false` (`proxy.ts` redirects `/shop/*` to `/account` instead of `/login?next=`) | **C** | **Fixed**: restored `shop_enabled=true` (`TRI-baseline-restore.log`). Verified `24/24` PASS. | `.../TRI-classic-c1b.log` |
| `ods-t4.spec.ts:197` | classic | Yes (before fix) | Staging `shop_enabled=false` redirected `/shop` to `/account` (`shop-main` missing) | **C** | **Fixed**: restored `shop_enabled=true`. Verified `24/24` PASS. | `.../TRI-classic-c1b.log` |
| `pool-card-availability.spec.ts:100` (`:112`) | classic | Yes (before fix) | `shop_enabled=false` stalled `/shop/products/*`, timing out at `240s` before `finally` restored `mock.enabled=true` | **C** | **Fixed**: moved snapshot+restore to `beforeAll`/`afterAll` (`a1b76b3`) and restored staging flags. Verified PASS. | `.../TRI-classic-c1a.log`, `.../TRI-after-classic.log` |
| `pool-variant-address.spec.ts:138` | classic | Yes (before fix) | `shop_enabled=false` in baseline; plus `:277` timed out waiting for `'You joined the pool\|Pledge reserved'` when `router.refresh()` immediately swapped UI to `'Deposit paid'` | **C + A** | **Fixed**: restored `shop_enabled=true`; updated `pool-variant-address.spec.ts:277` regex to include `Deposit paid`. Verified PASS (Classic & ODS). | `.../TRI-after-classic.log`, `.../TRI-after-ods.log` |
| `product-page-v2.spec.ts:358` | classic | Yes (before fix) | `shop_enabled=false` in baseline; plus intermittent `:409–410` race where Drawer's `requestAnimationFrame` `initialFocus` (`packages/ui/src/components/overlay.tsx:60-63`, `drawer.tsx:74`) stole focus from `targetPrice` back to `quantity`, turning `'3000'` into invalid `'30002.10'` | **C + A** | **Fixed**: restored `shop_enabled=true`; added `expect(locator('input[name="quantity"]')).toBeFocused()` wait in `product-page-v2.spec.ts:407-415`. Verified `2/2` PASS (Classic & ODS). | `.../TRI-ppv2-after.log`, `.../TRI-after-ods.log` |
| `dropship-catalogue.spec.ts:123` | classic | No (flake in rerun) | Intermittent Next dev hydration/filter click lag under rerun load; passes alone | **C** | No code fix needed; verified `5/5` PASS in 1-worker Classic & ODS. | `.../TRI-classic-c2.log`, `.../TRI-ods-o2a.log` |
| `dropship-step2.spec.ts:200` | classic | No (run 2 flake) | Intermittent Next dev load timeout in `classic-rerun` Run 2 | **C** | Verified PASS at `:160` & `:200` in Classic & ODS (`:244` still fails, below). | `.../TRI-classic-c2.log`, `.../TRI-after-classic.log` |
| `product-divisions.spec.ts:107` | classic | No (run 1 only) | Concurrent/dev load flake waiting for `division-banner`; passed Run 2 | **C** | Verified `2/2` PASS in `TRI-classic-c2.log`. | `.../TRI-classic-c2.log` |
| `shop-home-v2.spec.ts:66` | classic | No (run 1 only) | `shop_enabled=false` / run-1 load; passed Run 2 | **C** | Verified PASS in Classic & ODS. | `.../TRI-classic-c1b.log`, `.../TRI-ods-o1b.log` |
| `w7-retire.spec.ts:88` | classic | No (run 2 only) | Next dev latency/staff auth flake in `classic-rerun` Run 2 | **C** | Verified `3/3` PASS in `TRI-classic-c2.log`. | `.../TRI-classic-c2.log` |
| `w3a-warehouse.spec.ts:227,:316` | classic | Yes (before fix) | Concurrent `w3b` bench locks + `afterAll` `60s` hook timeout (`w3a-warehouse.spec.ts:93`, A13 QA-003) | **C** | **Fixed**: increased `w3a-warehouse.spec.ts:94` `afterAll` timeout to `240_000`. Verified `5/5` PASS in Classic. | `.../TRI-after-classic.log` |
| `w5-warehouse.spec.ts:147,:263` | classic | Yes (before fix) | Parallel DB contention + `afterAll` `60s` hook timeout (`w5-warehouse.spec.ts:88`, A13 QA-003) | **C** | **Fixed**: increased `w5-warehouse.spec.ts:89` `afterAll` timeout to `240_000`. Verified `6/6` PASS in Classic. | `.../TRI-after-classic.log` |
| `fee-owner-override.spec.ts:24` | classic (wrong mode) | Yes (Classic) | Tests `/office/shipping` duplicate-proposal / owner-override UI that exists only in ODS (`app/ods/office/`) | **A** | Run with `E2E_ODS_PREVIEW=on`; verified PASS in ODS. | `.../TRI-classic-ods-only.log` |
| `item-master-edit.spec.ts:32` | classic (wrong mode) | Yes (Classic) | Tests `/office/products/[id]/shipping` (`item-shipping-page`) which exists only in ODS (`app/ods/office/products/`) | **A** | Run with `E2E_ODS_PREVIEW=on`; verified `2/2` PASS in ODS. | `.../TRI-classic-ods-only.log` |
| `product-retirement.spec.ts:48` | classic (wrong mode) | Yes (Classic) | Tests `/office/warehouse/disposals` (`wh-disposal-form`) which exists only in ODS | **A** | Run with `E2E_ODS_PREVIEW=on`; verified PASS in ODS. | `.../TRI-classic-ods-only.log` |
| `stock-flow-receive.spec.ts:46` | classic (wrong mode) | Yes (Classic) | Tests `/office/warehouse/inbound/new` (`wh-inbound-new`) which exists only in ODS | **A** | Run with `E2E_ODS_PREVIEW=on`; verified PASS in ODS. | `.../TRI-classic-ods-only.log` |
| `stock-pools.spec.ts:95` | classic (wrong mode) | Yes (Classic) | Tests ODS `/shop/products/[slug]` `request-quote` (`app/ods/shop/products/[slug]/`); requires `E2E_ODS_PREVIEW=on` | **A** | Run with `E2E_ODS_PREVIEW=on`; verified `4/4` PASS in ODS. | `.../TRI-classic-ods-only.log` |
| `c0-connectors.spec.ts:104` | classic | Yes | `guardedFetch` (`lib/connectors/detect.ts:20,29,80,91`) runs `dns.promises.lookup('example.com')` outside the `8s` `AbortController`; sandbox DNS takes `30s` > `20s` test timeout (`QA-005`) | **A** | Report: race DNS lookup against `AbortController` in `lib/connectors/detect.ts` (pre-existing QA-005). `:142` & `:174` pass. | `.../TRI-classic-c2.log` |
| `dropship-step2.spec.ts:244` | classic | Yes | Pre-Phase 0A commit `548242f` locked `input-hs-code`/`t1Locked` (`app/office/dropship/product-form.tsx:256,1181-1266`) for Sourcing-linked items; `:304` still calls `.fill()` on disabled input and times out | **A** | Report: update `dropship-step2.spec.ts:304–310` to assert `t1Locked` read-only fields or edit via `/office/products/[id]/shipping`. | `.../TRI-classic-c2.log`, `.../TRI-after-classic.log` |
| `dropship-step3.spec.ts:426` | classic | Yes | (1) `app/account/dropship/sample/page.tsx:105-107` fires `24` concurrent `getDropshipProduct` calls per render, exhausting `auth_rate_hit('dropship-cat:', 120, 60)` (`RATE_LIMITED`); (2) fixed missing `ds_order_costs` delete in `afterAll` (`:255`) | **A** | **Partial fix**: fixed `afterAll` `ds_order_costs` cleanup (`dropship-step3.spec.ts:255`). Product bug at `sample/page.tsx:105-107` (pre-existing batch fetch vs rate limit) remains to fix. | `.../TRI-classic-c2.log` |
| `w2a-warehouse.spec.ts:158` | classic | Yes | Classic `app/office/warehouse/receive/[asn]/receive-client.tsx:70` unconditionally renders `data-testid="wh-line-expected"`, violating `:164` (`toHaveCount(0)`); ODS `receive-screen.tsx:50-59` omits it properly (blocked at `:83` in ODS) | **A** | Report: `receive-client.tsx:70` is unshipped classic code (`proxy.ts` serves ODS); fixed `w2a` `afterAll` `240_000` timeout. | `.../TRI-classic-c3.log` |
| `w4-warehouse.spec.ts:251` | classic | Yes | White-label `/t/[token]` intentionally displays `WS-*` reference instead of raw carrier tracking (`lib/connectors/runtime.ts`), failing old `:269` assertion (known stale per A13 QA-001) | **A** | Report: update test expectation in `w4-warehouse.spec.ts:269` from raw carrier tracking to masked `WS-*` ref. | `.../TRI-classic-c3.log` |

### 3B. Transient Classic-Only Failures (`23` specs failed in `classic.log`, passed 100% in `classic-rerun.log`)

All `23` specs below passed both passes of `classic-rerun.log` (`--workers=1`) and represent 3-worker dev-server OOM / statement-timeout / flag-contention flakes (`Class C`). Eleven flag-hardened specs (`ch1-shop-off`, `ds8-dropship`, `turnkey-t4`–`t7`, plus `ch1-shop`, `dropship-u1`, `dropship-step4`, `request-flows`, `addon44-quick-fixes`) were also re-verified `100%` PASS after fixes under migration `329`:

- **Re-verified after fixes (`TRI-after-classic-flags.log`)**: `ch1-shop-off.spec.ts` (`3/3`), `ds8-dropship.spec.ts` (`8/8`), `turnkey-t4.spec.ts` (`5/5`), `turnkey-t5.spec.ts` (`6/6`), `turnkey-t6.spec.ts` (`8/8`), `turnkey-t7.spec.ts` (`6/6`).
- **Passed in `classic-rerun.log` (`--workers=1`)**: `ds-sourcing-picker.spec.ts` (`:184` candidate count shifted `101`->`100` due to parallel spec write), `ds10-dropship.spec.ts`, `ds12-dropship.spec.ts`, `ods-t9b2.spec.ts`, `one-app-shared.spec.ts`, `payments-three-options.spec.ts`, `self-ship-merchant.spec.ts` (`:87` parallel site setting/currency race), `shipping-queues.spec.ts`, `staff-verify-form.spec.ts`, `turnkey-catalogue.spec.ts`, `turnkey-t2.spec.ts`, `turnkey-t3.spec.ts`, `w0-warehouse.spec.ts`, `w1-warehouse.spec.ts`, `w2b-warehouse.spec.ts`, `w3b-warehouse.spec.ts`, `w6-warehouse.spec.ts`.

---

## 4. Classification Table — ODS Mode (`E2E_ODS_PREVIEW=on`, `69` failing specs in `ods.log`)

### 4A. Shared Pre-Existing & Fixed/Transient Failures (`28` of `69` specs)

| spec:line | mode | persistent? | root cause (`file:line`) | class | fix or recommendation | evidence log path |
|---|---|---|---|---|---|---|
| `ods-public.spec.ts:101,:107,:175` | ODS | No | 3-worker Next dev OOM/timeout & `shop_enabled=false` in `ods.log` | **C** | Verified `29/29` PASS in 1-worker ODS (`TRI-ods-o1a.log`). | `.../TRI-ods-o1a.log` |
| `ods-t3.spec.ts:237` | ODS | No | Transient `createUser: Gateway Timeout` in `ods.log` | **C** | Verified `29/29` PASS in 1-worker ODS. | `.../TRI-ods-o1a.log` |
| `ods-t4.spec.ts:44,:197` | ODS | No (env fixed) | `shop_enabled=false` + timeout in `ods.log` | **C** | Restored `shop_enabled=true`; verified `24/24` PASS in ODS. | `.../TRI-ods-o1a.log` |
| `ods-t5.spec.ts:102` | ODS | No (D fixed) | `shop_enabled=false` + `helpers/customer.ts:109` PV2 FK (`billable_events_journal_id_fkey`) | **D + C** | Fixed `purgeTestOrgs` (`customer.ts:103-116`); verified `16/16` PASS in ODS. | `.../TRI-ods-o1a.log` |
| `ods-t6.spec.ts:155` | ODS | No | `afterAll` `60s` timeout under 3 workers in `ods.log` | **C** | Verified `30/30` PASS in 1-worker ODS. | `.../TRI-ods-o1a.log` |
| `ods-t7-twins.spec.ts:114` | ODS | No | `beforeAll` `60s` timeout under 3 workers in `ods.log` | **C** | Verified `11/11` PASS in 1-worker ODS. | `.../TRI-ods-o1a.log` |
| `ods-t7.spec.ts:82` | ODS | No | Concurrent `deadlock detected` in `customer.ts:135` in `ods.log` | **C** | Verified `8/8` PASS in 1-worker ODS. | `.../TRI-ods-o1a.log` |
| `ods-t9.spec.ts:111` | ODS | No | Navigation `20s` timeout under 3 workers in `ods.log` | **C** | Verified `19/19` PASS in 1-worker ODS. | `.../TRI-ods-o1a.log` |
| `ods-t9b2.spec.ts:137` | ODS | No | Transient `createUser: Gateway Timeout` in `ods.log` | **C** | Verified `27/27` PASS in 1-worker ODS. | `.../TRI-ods-o1a.log` |
| `ods-t9b5.spec.ts:94` | ODS | No | Transient `signIn: Gateway Timeout` in `ods.log` | **C** | Verified `22/22` PASS in 1-worker ODS. | `.../TRI-ods-o1a.log` |
| `octo-bubble-ods.spec.ts:30` | ODS | No | Concurrent `deadlock detected` in `ods.log` | **C** | Verified `3/3` PASS in 1-worker ODS (`TRI-ods-o2a.log`). | `.../TRI-ods-o2a.log` |
| `brand-project-fields.spec.ts:159` | ODS | No (env fixed) | `shop_enabled=false` hid `path-card-brand` in `ods.log` | **C** | Restored `shop_enabled=true`; verified `2/2` PASS in ODS. | `.../TRI-ods-o1b.log` |
| `ea1-staff.spec.ts:80` | ODS | No | Load timeout in `ods.log` | **C** | Verified `3/3` PASS in 1-worker ODS. | `.../TRI-ods-o1b.log` |
| `pool-card-availability.spec.ts:100` | ODS | No (env fixed) | `shop_enabled=false` + `mock.enabled=false` in `ods.log` | **C** | Hardened `beforeAll`/`afterAll` + restored staging; verified PASS in ODS. | `.../TRI-ods-o1b.log` |
| `pool-variant-address.spec.ts:138` | ODS | No (fixed) | `shop_enabled=false` in `ods.log`; `:277` fast `router.refresh()` race | **C + A** | Fixed `:277` (`Deposit paid`); verified PASS in ODS (`TRI-after-ods.log`). | `.../TRI-ods-o1b.log`, `.../TRI-after-ods.log` |
| `product-page-v2.spec.ts:358` | ODS | No (fixed) | Drawer `rAF` `initialFocus` race (`overlay.tsx:60-63`) / 3-worker data load in `ods.log` | **C + A** | Fixed `:407-415` focus sync; verified `2/2` PASS in ODS (`TRI-ods-o1b`, `TRI-after-ods`). | `.../TRI-ods-o1b.log`, `.../TRI-after-ods.log` |
| `shop-home-v2.spec.ts:66` | ODS | No (env fixed) | `shop_enabled=false` in `ods.log` | **C** | Restored `shop_enabled=true`; verified PASS in ODS. | `.../TRI-ods-o1b.log` |
| `dropship-catalogue.spec.ts:137` | ODS | No | 3-worker timeout in `ods.log` | **C** | Verified `5/5` PASS in 1-worker ODS. | `.../TRI-ods-o2a.log` |
| `hs-suggest.spec.ts:16` | ODS | No | `ods.log` timeout under 3 workers | **C** | Verified PASS in 1-worker ODS. | `.../TRI-ods-o2b.log` |
| `publish-gate.spec.ts:24` | ODS | No | Transient strict-mode duplicate in `ods.log` | **C** | Verified PASS in 1-worker ODS. | `.../TRI-ods-o2b.log` |
| `ds10-dropship.spec.ts:129` | ODS | No | `60s` timeout in `ods.log` | **C** | Verified `4/4` PASS in 1-worker ODS. | `.../TRI-ods-o2b.log` |
| `item-master-edit.spec.ts:32` | ODS | No | Transient DB timeout in `lib/auth.ts:29` under 3 workers | **C** | Verified `2/2` PASS in 1-worker ODS. | `.../TRI-classic-ods-only.log` |
| `stock-pools.spec.ts:179` | ODS | No | `30s` timeout under 3 workers in `ods.log` | **C** | Verified `4/4` PASS in 1-worker ODS. | `.../TRI-classic-ods-only.log` |
| `w3a-warehouse.spec.ts:227` (`:316`) | ODS | Transient DB load | All 5 tests passed in `TRI-ods-o3b.log` (failing only on `60s` `afterAll` timeout, now `240s`); `TRI-after-ods` `:228` hit Postgres `8s` `statement_timeout` on `user_roles` (`lib/auth.ts:29`), silently setting `isStaff=false` and triggering `staffLayoutGuard` redirect to `/login` (`lib/staff/guard.ts:14`) | **C** | `afterAll` timeout fixed (`w3a-warehouse.spec.ts:94`). Report `lib/auth.ts:29` silently dropping `user_roles` query errors as `isStaff=false` under DB spikes. | `.../TRI-ods-o3b.log`, `.../TRI-after-ods.log` |
| `ds14-dropship.spec.ts:292` (`:197`,`:330`) | ODS | Transient DB contention | Passed `:160–:308` cleanly in `TRI-ods-o2b.log` (hit `deadlock` in `customer.ts:142` `afterAll`); `TRI-after-ods` `:197` hit `15.0s` staging server-action latency spike on CSV preview (`>15s` locator timeout) | **C** | All tests use `main:visible`; passes cleanly when staging DB isn't under concurrent migration/suite load. | `.../TRI-ods-o2b.log`, `.../TRI-after-ods.log` |
| `c0-connectors.spec.ts:104` | ODS | Yes | Same `lib/connectors/detect.ts` DNS lookup timeout (`QA-005`) | **A** | Same as Classic (`:142` & `:174` pass in ODS). | `.../TRI-after-ods.log` |
| `dropship-step2.spec.ts:160` (`:244`) | ODS | Yes (`:244`) | `:160` passed in 1-worker ODS; `:244` persists on pre-Phase 0A `t1Locked` disabled `input-hs-code` (`product-form.tsx:256,1181`) | **A** | Same as Classic (`:160` & `:200` pass in ODS; `:244` stale test). | `.../TRI-ods-o2a.log` |
| `w4-warehouse.spec.ts:251` | ODS | Yes | Same white-label `WS-*` ref vs carrier number (`A13 QA-001`) | **A** | Same as Classic. | `.../TRI-ods-o3b.log` |

### 4B. Unported Classic-vs-ODS Pre-Existing UI / Route Drift (`41` specs — all **Class A**, `A13 QA-001`)

All `41` specs below assert Classic routes, Classic auth flows, Classic `data-testid`s, or single-table locators that differ in `app/ods/**` (no Phase 0A or Pricing v2 regression). Twelve key merchant/staff flows already have green ODS twin coverage; the rest require porting per `A13` QA-001:

| spec:line | persistent? | root cause under `E2E_ODS_PREVIEW=on` (`file:line`) | class | recommendation / ODS twin | evidence log path |
|---|---|---|---|---|---|
| `account-sourcing.spec.ts:23` | Yes (ODS) | Expects `/account/sourcing/<uuid>`; ODS redirects to `/account/requests/<uuid>` (`A13`) | **A** | Port URL expectation to `/account/requests/` | `.../TRI-after-ods.log` |
| `addon36a.spec.ts:48` | Yes (ODS) | ODS `site-v2` footer omits `Staff sign-in` link (`9fd807b`) | **A** | Update locator for ODS `site-v2` footer | `.../TRI-ods-o3a.log` |
| `addon44-make-my-brand.spec.ts:7` | Yes (ODS) | Classic `nav[aria-label="Services"] li a` replaced by `site-v2` header `services-menu` | **A** | Port to `site-v2` nav (`ods-t3` covers ODS service pages) | `.../TRI-ods-o3a.log` |
| `batch1-whitelabel-support.spec.ts:197` | Yes (ODS) | `OctopusDataGrid` renders both desktop `<table>` (`data-grid.tsx:718`) and mobile `<ul aria-label="... (read-only)">` (`data-grid.tsx:865`), causing strict ×2 violation on `locator('main').getByText(...)`; `:156` & `:279` pass | **A** | Scope locator with `:visible` or desktop table (`data-grid`) | `.../TRI-ods-o2a.log` |
| `batch2-dropship-escrow.spec.ts:292` | Yes (ODS) | `:248` passes; `:290` expects `finance-holds-page` (`app/admin/finance/holds/holds-client.tsx:99`), absent in `app/ods/admin/finance/holds/_components/holds-screen.tsx` | **A** | Add `data-testid="finance-holds-page"` or ODS twin locator | `.../TRI-ods-o2a.log` |
| `batch3.spec.ts:116` | Yes (ODS) | ODS `app/ods/account/requests/_components/quote-actions.tsx:133` + `request-logic.ts:197` renders `"Decline Option A (QT-...)"` vs classic `"Decline quote QT-...?"`; remaining 5 tests pass | **A** | Accept `Decline (Option [A-Z]|quote)` in `batch3:122` | `.../TRI-ods-o2a.log` |
| `brand-admin.spec.ts:76` | Yes (ODS) | `:40` & `:69` pass; `:76` strict mode ×2 on `brand-row` (table + `(read-only)` mobile list in `OctopusDataGrid`, `A13 QA-001`) | **A** | Scope `brand-row` to visible/desktop element | `.../TRI-after-ods.log` |
| `bug6-auth-gaps.spec.ts:216` | Yes (ODS) | `:101` & `:176` pass; `:216` expects classic `#email` on first paint vs ODS two-step login (`email-continue`) | **A** | Port `:274` to two-step ODS login (`helpers/customer.ts:39-45`) | `.../TRI-ods-o3a.log` |
| `ch1-shop-off.spec.ts:43` (`:44`) | Yes (ODS) | Custom `login()` (`ch1-shop-off.spec.ts:31-36`) omits ODS `email-continue` step before `password` | **A** | Port `login()` to handle `email-continue` when visible | `.../TRI-ods-o3a.log` |
| `ch1-shop.spec.ts:80` (`:81`) | Yes (ODS) | Signed-in `/` stays `/` per ODS 4.1 decision (`proxy.ts:276`, `A13`); tests 2–8 (`1b`–`8`) pass | **A** | Assert ODS `/` behavior (`ods-t3.spec.ts:237` covers ODS `/` CTA) | `.../TRI-ods-o1b.log` |
| `divisions-access.spec.ts:66` | Yes (ODS) | Strict `getByRole('heading', { name: 'Brand projects' })` matches `h1` + empty-state `h2` `"No brand projects yet"` (`A13`) | **A** | Add `{ exact: true }` (`getByRole('heading', { name: 'Brand projects', exact: true })`) | `.../TRI-ods-o3a.log` |
| `divisions-admin.spec.ts:60` | Yes (ODS) | Expects classic `#add-division` form on `/admin/staff` (`ods-t9b5` covers ODS admin staff) | **A** | Port to ODS `/admin/staff` drawer (`ods-t9b5`) | `.../TRI-ods-o3a.log` |
| `dropship-early-access.spec.ts:70` | Yes (ODS) | Expects classic `dropship-merchant-shell` | **A** | Covered by `ods-t7-twins.spec.ts:288,308` (`11/11` PASS) | `.../TRI-ods-o2a.log` |
| `dropship-step3.spec.ts:280` | Yes (ODS) | Expects classic `dropship-merchant-shell` | **A** | Covered by `ods-t7-twins.spec.ts:226` (`11/11` PASS) | `.../TRI-ods-o2a.log` |
| `dropship-step4.spec.ts:101` (`:110`) | Yes (ODS) | Expects classic `back-to-octopus-account` link | **A** | Covered by `ods-t7-twins.spec.ts:245,269` (`11/11` PASS) | `.../TRI-ods-o2a.log` |
| `dropship-u1.spec.ts:244` (`:251`) | Yes (ODS) | Expects classic `account-tabs` testid | **A** | Covered by `ods-t7-twins.spec.ts:114–196` (`11/11` PASS) | `.../TRI-ods-o2b.log` |
| `ds6-dropship.spec.ts:104` (`:201`) | Yes (ODS) | Desktop tests pass; phone `:201` expects classic `dropship-phone-tabs` | **A** | Covered by `ods-t7-twins.spec.ts:339` (`11/11` PASS) | `.../TRI-ods-o2b.log` |
| `ds8-dropship.spec.ts:257` | Yes (ODS) | Desktop tests pass; phone `:257` expects classic `dropship-phone-tabs` | **A** | Covered by `ods-t7-twins.spec.ts:339` (`11/11` PASS) | `.../TRI-ods-o2b.log` |
| `ds12-dropship.spec.ts:230` | Yes (ODS) | Desktop tests pass; phone `:230` expects classic `dropship-phone-tabs` | **A** | Covered by `ods-t7-twins.spec.ts:339` (`11/11` PASS) | `.../TRI-ods-o2b.log` |
| `ds16-owner-decisions.spec.ts:172` (`:202`) | Yes (ODS) | `:172` passes; `:202` expects `tk-custom-branded` (`components/turnkey/quote-staff.tsx:205`) visible on initial tab vs ODS tab layout (`A13`) | **A** | Open Quote tab first on ODS `/admin/turnkey/projects/[code]` | `.../TRI-ods-o1b.log` |
| `golden.spec.ts:45,:143` | Yes (ODS) | GP1 expects `/onboarding` vs ODS `/welcome/setup` (`proxy.ts`); GP2 expects `/account/sourcing/` vs `/account/requests/` (`A13`) | **A** | Add ODS twin or parameterise ODS routes in `golden.spec.ts` | `.../TRI-ods-o3a.log` |
| `home-final.spec.ts:8,:48` | Yes (ODS) | Classic hero & `home-faq` replaced by ODS `site-v2` home (`app/ods/(site)/page.tsx`, commit `9fd807b`) | **A** | ODS home covered by `ods-t3.spec.ts` (`29/29` PASS) | `.../TRI-ods-o1b.log` |
| `ledger-staging.spec.ts:42` | Yes (ODS) | Custom `login()` expects `/^password/i` before `email-continue` on ODS `/login` (`A13`) | **A** | Switch `ledger-staging` to `customerLogin` helper | `.../TRI-ods-o3a.log` |
| `moderation-badge.spec.ts:28` | Yes (ODS) | Expects classic `navigation[name='Portal']` + `moderation-badge` | **A** | Port to ODS Office sidebar count badge (`ods-t9b5`) | `.../TRI-ods-o3a.log` |
| `notifications-read.spec.ts:45` | Yes (ODS) | Expects classic `section-menu` `nav-badge` (`A13`) | **A** | Port to ODS Account topbar / sidebar badge | `.../TRI-ods-o3a.log` |
| `ods-t9b6-twins.spec.ts:32` | Yes (ODS) | Expects `#services li[data-service="dropship"]`; `site-v2` home (`app/ods/(site)/page.tsx:80-81`, `9fd807b`) uses `<FamilyGrid>` under `#family` (`A13:116`) | **A** | Update `ods-t9b6-twins.spec.ts:37` to `#family [data-service="dropship"]` | `.../TRI-ods-o3a.log` |
| `one-app-shared.spec.ts:43` | Yes (ODS) | Classic `h1` company name vs ODS `"Good morning, E2E"` (`app/ods/account/_lib/status.ts:110`); rest `:72`–`:143` pass | **A** | Covered by `ods-t6.spec.ts` (`30/30` PASS) | `.../TRI-ods-o1a.log` |
| `payments-three-options.spec.ts:206` | Yes (ODS) | Expects classic `choose-how-to-pay` vs ODS `order-payment.tsx` (`payment-card`/`pay-button`, `A13`) | **A** | Port to ODS `order-payment` testids (high priority money flow) | `.../TRI-ods-o3a.log` |
| `product-page.spec.ts:49,:59,:85,:100` | Yes (ODS) | Classic `/p/[slug]` (`gallery-main`, `qty-input`, `subtotal`) replaced by ODS Product Page v2 | **A** | Covered by `product-page-v2.spec.ts` (`2/2` PASS in ODS) | `.../TRI-ods-o3b.log` |
| `proforma-pay.spec.ts:69` | Yes (ODS) | Expects classic `pay-<pfId>` vs ODS `/account/invoices` UI (`A13`) | **A** | Port to ODS invoices action (covered in `ods-t6`) | `.../TRI-ods-o3b.log` |
| `staff-login.spec.ts:55` | Yes (ODS) | `:55` expects classic `summary` `"account menu"` absent in ODS header; `:101–:125` pass | **A** | Assert ODS office account menu trigger | `.../TRI-ods-o3b.log` |
| `turnkey-catalogue.spec.ts:42` | Yes (ODS) | Expects `tk-overview` on `/turnkey` (`app/(store)/turnkey/page.tsx:61`), which in ODS is on `/admin/turnkey` (`app/ods/admin/turnkey/_components/overview-view.tsx:44`) | **A** | Update `/turnkey` testid to `service-page[data-service="turnkey"]` | `.../TRI-ods-o3b.log` |
| `turnkey-t2.spec.ts:50` | Yes (ODS) | Expects classic `tk-created` (`app/account/turnkey/[code]/page.tsx:89`), absent on ODS `/account/turnkey/[code]` | **A** | Port to ODS Turnkey project detail | `.../TRI-ods-o3b.log` |
| `turnkey-t3.spec.ts:80` | Yes (ODS) | Expects `tk-staff-fees` (`record-panels.tsx:134`) visible without clicking Fees tab (`A13:109`) | **A** | Open Fees tab first on ODS project screen | `.../TRI-ods-o3b.log` |
| `turnkey-t4.spec.ts:96` (`:98`) | Yes (ODS) | Expects `tk-staff-drawings` (`record-panels.tsx:188`) visible without opening tab | **A** | Open Drawings tab first on ODS project screen | `.../TRI-ods-o3b.log` |
| `turnkey-t5.spec.ts:99` (`:101`) | Yes (ODS) | Expects classic `tk-phase-production_qc` (`components/turnkey/project-phases.tsx:18`) | **A** | Port to ODS Turnkey timeline component | `.../TRI-ods-o3b.log` |
| `turnkey-t6.spec.ts:119` (`:121`) | Yes (ODS) | Expects `tk-balance-gate` (`record-panels.tsx:427`) visible without opening Balance/Shipment tab | **A** | Open target tab first on ODS project screen | `.../TRI-ods-o3b.log` |
| `w0-warehouse.spec.ts:132` | Yes (ODS) | Expects classic `wh-portal` (`app/account/warehouse/page.tsx:186`) vs ODS `warehouse-view.tsx`; `:59–:119` pass | **A** | Covered in ODS by `ods-t6.spec.ts:115` (`30/30` PASS) | `.../TRI-ods-o3b.log` |
| `w1-warehouse.spec.ts:89` | Yes (ODS) | Expects classic `wh-portal` (`app/account/warehouse/page.tsx:186`) | **A** | Port `:112` to ODS warehouse view (`ods-t6`) | `.../TRI-ods-o3b.log` |
| `w2a-warehouse.spec.ts:83` | Yes (ODS) | Expects classic `wh-portal-stock-on-its-way-in` (`app/account/warehouse/page.tsx:242`), removed in ODS `warehouse-view.tsx` (also blocks `:116` & `:158` in serial mode) | **A** | Port `:83` to ODS Inbound KPI/table | `.../TRI-classic-ods-only.log` |
| `w5-warehouse.spec.ts:124` (`:125`) | Yes (ODS) | Expects removed classic `wh-portal-units-in-stock` (`app/account/warehouse/page.tsx:242`, `A13 QA-001`) | **A** | Port `:125` to ODS Stock panel; `afterAll` `240s` fix verified clean | `.../TRI-ods-o3b.log`, `.../TRI-after-ods.log` |

---

## 5. Readiness Statement (BEFORE -> AFTER)

- **BEFORE TRI**:
  - Staging flags (`shop_enabled = false`, `payment_provider_settings` `mock.enabled = false`) plus unupdated cleanup hooks after migration `316` and Pricing v2 migrations `322–323` caused widespread cascade failures across `classic.log` (`46` failures across `45 / 116` specs; `71 / 116` specs green) and `ods.log` (`83` failures across `69 / 116` specs; `47 / 116` specs green).
- **AFTER TRI Fixes** (zero uncommitted app-code changes; `7` test/helper files in working diff + `14` flag-hardening commits in `a1b76b3`; `npx tsc --noEmit` reports zero errors in `tests/e2e/`):
  - **All Phase 0A (`Class B`) and Pricing v2 (`Class D`) E2E regressions are resolved** (`batch2-dropship-escrow` & `helpers/customer.ts` `purgeTestOrgs`), and both pass in post-fix runs (`TRI-after-classic.log`, `TRI-ods-o1a.log`).
  - **Classic readiness (`116` baseline specs)**: **`106 / 116` specs pass** when run single-worker (`--workers=1`), **`5 / 116`** are ODS-only staff/shop specs that pass **`5 / 5`** under `E2E_ODS_PREVIEW=on`, and **`5 / 116`** fail on pre-existing `Class A` bugs (`c0-connectors:104`, `dropship-step2:244`, `dropship-step3:426`, `w2a-warehouse:158`, `w4-warehouse:251`).
  - **ODS readiness (`116` baseline specs, `E2E_ODS_PREVIEW=on`)**: **`70 / 116` specs are verified passing** (`72 / 116` functionally clean when staging DB is not experiencing transient `8s` `statement_timeout` on `w3a` / `15s` latency on `ds14`), **`3 / 116`** fail on shared pre-existing `Class A` bugs (`c0-connectors:104`, `dropship-step2:244`, `w4-warehouse:251`), and **`41 / 116`** fail solely on unported pre-existing `Class A` classic-vs-ODS route/DOM drift (`12` of which already have green `ods-*` twins).
