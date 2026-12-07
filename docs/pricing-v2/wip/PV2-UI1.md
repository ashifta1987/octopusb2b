# PV2-UI1 — Pricing v2 Admin UI (Nav, Readiness Dashboard, Launch Wizard, Generic Version Governance)

**Worker:** PV2-UI1  
**Branch:** `feature/pricing-v2`  
**Commercial-Value Rule:** Zero commercial values or operating-expense literals in code, UI, docs, or tests. All readiness and launch screens display metadata/counts/codes only; all new version draft inputs start empty (`NULL` / `UNSET`).

---

## Summary of Changes

### 1. Back-Office Navigation & Hub (`/admin/pricing`)
- **Classic Nav (`lib/nav.ts`, `components/shell/staff-layout.tsx`, `components/shell/staff-shell.tsx`):**
  - Added `'Pricing & Calculators'` (`href: '/admin/pricing'`, `area: 'pricing'`) under the `Admin` section.
  - Resolved visibility via `pricing_can('view')` RPC in `StaffLayoutShell` (with fallback matching `pricing_can` rules in `StaffShell`).
  - Not gated by `dropship_v2_ui`; all existing nav entries and deep links preserved untouched.
- **ODS Nav (`app/ods/office/_lib/nav.ts`, `app/ods/office/_lib/frame-data.ts`, `lib/ods-routes.ts`):**
  - Added `'Pricing & Calculators'` (`id: 'pricing'`, `href: '/admin/pricing'`, `match: ['/admin/pricing']`) in `NAV_GROUPS` (`admin` group).
  - Resolved `canSeePricing` via `pricing_can('view')` RPC in `getOfficeFrameData()`.
  - Exempted `/admin/pricing/versions/export` in `OFFICE_ROUTE_HANDLERS` so CSV downloads work in both Classic and ODS shells.
- **Hub (`app/admin/pricing/page.tsx`, `app/ods/admin/pricing/page.tsx`, `components/pricing/pricing-nav.tsx`):**
  - Displays live readiness snapshot KPIs + enabled department count (zero commercial values).
  - Links to Readiness dashboard (`/admin/pricing/readiness`), Launch wizard (`/admin/pricing/launch`), Versions (`/admin/pricing/versions`), the 6 canonical department screens (`/admin/services`, `/office/warehouse/fees`, `/office/warehouse/rates`, `/office/shipping/rates`, `/admin/settings/payment`, `/admin/wallet`), and secondary commercial screens.

### 2. Readiness Dashboard (`/admin/pricing/readiness`)
- Server-rendered via `pricing_readiness_summary()` and `pricing_readiness_list()`.
- Interactive client (`components/pricing/readiness-client.tsx`):
  - Displays explicit status legend distinguishing `UNSET (NULL → QUOTE_REQUIRED)` vs `FREE (Stored 0)` vs `QUOTE_REQUIRED` vs `DISABLED` vs `CONFIGURED` (zero rate values shown).
  - Renders all 14 live clickable counts (`configured`, `unconfigured`, `explicitly_free`, `quote_required`, `disabled`, `pending_approval`, `active_versions`, `missing_db_fields`, `missing_calculators`, `missing_billing_integrations`, `missing_wallet_integrations`, `hardcoded_pricing`, `ignored_settings`, `commercial_launch_blockers`), plus clickable department matrix cells.
  - Highlights commercial launch blockers and supports department filter, metric filter, search, pagination, and direct edit screen links where one exists (`lib/pricing/metadata.ts`).

### 3. Department Launch Wizard (`/admin/pricing/launch`)
- Driven by `pricing_list_department_switches()`, `pricing_department_switch_requests`, `pricing_launch_checks(department)`, `pricing_readiness_summary()`, `pricing_other_approvers()`.
- Interactive client (`components/pricing/launch-client.tsx`):
  - Independent cards for all 10 departments (`SRC`, `MMB`, `POOL`, `TK`, `3PL`, `SHIP`, `DS`, `ADS`, `SAAS`, `WALLET`), all `OFF` by default (`auto_debit_enabled = false`, `live_billing_enabled = false`).
  - Explicit banner and per-department notice that enabling/publishing a department does **not** enable wallet auto-debits or live billing.
  - 6-step flow per department (`Configure rates → Validate → Simulate → Approve → Effective date → Rollback readiness`), launch check findings (`code`, `severity`, `count`), and maker-checker actions (`propose`, `approve` with optional admin `owner_override` / `blocking_override`, `reject`, `withdraw`, `rollback`) enforcing `require_step_up()`.

### 4. Generic Version Governance (`/admin/pricing/versions` + `/admin/pricing/versions/export`)
- Built generically over `pricing_governed_tables` + `pricing_list_versions()`, `pricing_version_events`, `pricing_diff_versions()`, `pricing_version_impact()`, `pricing_export_versions()`.
- Interactive UI (`components/pricing/versions-client.tsx`, `components/pricing/version-detail-panel.tsx`):
  - List/filter/search across governed tables, statuses, scopes, and missing-rate warnings.
  - Missing-rate warning analyzer (`analyzeVersionMissingRates`) flagging `UNSET` / `QUOTE_REQUIRED` / all-NULL parameters while distinguishing `0 (FREE)` and `INTERNAL_COST`.
  - Create draft (all commercial inputs default empty/`NULL`), edit draft, copy, submit, two-person approve/reject (with admin owner override option), schedule with date + IANA timezone conversion (`zonedDateTimeToUtcIso`), activate, cancel, withdraw, publish/unpublish toggle, immutable history timeline, field-by-field diff/compare, impact counts + affected IDs (highlighting frozen quotes unaffected), rollback to approved superseded version, and CSV export (`GET /admin/pricing/versions/export` with formula cell sanitisation).

### 5. Auth & Customer-Facing Safety
- Every page enforces `requirePricingStaff()` (`lib/pricing/guard.ts`): signed-out → `/staff/login`, customer/supplier → `/login`, missing 2FA → `/staff/verify`, non-pricing staff / restricted distributor → `/forbidden` via `pricing_can()`.
- Every Server Action in `app/admin/pricing/actions.ts` enforces `requirePricingAction()` + `isStepUpError()` step-up handling.
- Every `GET /admin/pricing/versions/export` request enforces `aal2` staff session + `pricing_can('export')` + `require_step_up()`.
- Both Classic (`app/admin/pricing/**`) and ODS (`app/ods/admin/pricing/**`) trees are wired and tested.

---

## Files Created & Modified

### Created
- `lib/pricing/metadata.ts`, `lib/pricing/versions.ts`, `lib/pricing/guard.ts`
- `app/admin/pricing/actions.ts`, `app/admin/pricing/page.tsx`, `app/admin/pricing/readiness/page.tsx`, `app/admin/pricing/launch/page.tsx`, `app/admin/pricing/versions/page.tsx`, `app/admin/pricing/versions/export/route.ts`
- `app/ods/admin/pricing/page.tsx`, `app/ods/admin/pricing/readiness/page.tsx`, `app/ods/admin/pricing/launch/page.tsx`, `app/ods/admin/pricing/versions/page.tsx`
- `components/pricing/pricing-nav.tsx`, `components/pricing/readiness-client.tsx`, `components/pricing/launch-client.tsx`, `components/pricing/versions-client.tsx`, `components/pricing/version-detail-panel.tsx`
- `tests/unit/pv2-pricing-admin.test.ts`, `tests/e2e/pv2-pricing-admin.spec.ts`

### Minimal Surgical Edits to Shared Files
- `lib/nav.ts`, `components/shell/staff-layout.tsx`, `components/shell/staff-shell.tsx`
- `app/ods/office/_lib/nav.ts`, `app/ods/office/_lib/frame-data.ts`, `lib/ods-routes.ts`

---

## Verification & Evidence (after final edits)
- `npx tsc --noEmit -p .`: passed (`0` errors) — `PV2-UI1-tsc.log`
- `npx eslint` on all touched PV2-UI1 TS/TSX files: passed (`0` errors, `0` warnings) — `PV2-UI1-eslint.log`
- `npx vitest run`: `144` test files passed, `1453` tests passed (including `tests/unit/pv2-pricing-admin.test.ts`: `14/14` and `tests/unit/ods-office-shell.test.ts`: `26/26`) — `PV2-UI1-vitest.log`
- `pnpm build`: passed in `20s` (`644/644` static/PPR routes) — `PV2-UI1-build.log`
- `E2E_BASE_URL=http://localhost:3300 npx playwright test tests/e2e/pv2-pricing-admin.spec.ts --workers=1 --reporter=line`: `4 passed (2.1m)` (Classic shell, desktop `1440px` + mobile `390px` + axe WCAG 2.2 A/AA) — `PV2-UI1-e2e-classic.log`
- `E2E_ODS_PREVIEW=on E2E_BASE_URL=http://localhost:3300 npx playwright test tests/e2e/pv2-pricing-admin.spec.ts --workers=1 --reporter=line`: `4 passed (2.6m)` (ODS shell, desktop `1440px` + mobile `390px` + axe WCAG 2.2 A/AA) — `PV2-UI1-e2e-ods.log`
- Staging hygiene audit: `10/10` department switches `OFF` (`enabled = false`, `published = false`, `auto_debit_enabled = false`, `live_billing_enabled = false`), `0` pending `e2e-pv2-ui1-*` rows in `commercial_rule_versions`, `0` leaked `pv2ui1` test orgs.

