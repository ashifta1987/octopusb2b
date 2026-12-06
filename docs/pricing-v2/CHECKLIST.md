# Pricing v2 — persistent checklist (rate-free capability audit + implementation)

Branch: `feature/pricing-v2` (from `remediation/phase-0a` @ `b4bf568`, so it carries the Phase 0A fixes, migrations 310–321).
Resume here after any interruption. **No commercial values anywhere in this folder** — presence / source / type / status only.

## Ground rules (from the owner brief — never relax)
- No real prices, %, plan limits, allowances, discounts or thresholds are authorised. Do not seed, import or propose commercial values.
- Redact values in output, logs, screenshots, docs. Test numbers only as ephemeral, non-commercial values inside isolated automated tests.
- New fields: NULL, disabled, unpublished. UNSET must never charge and never look free. Unreleased customer views = "Preview / Available at launch" or "Request a quote", no price; never in APIs, exports, metadata or bundles.
- Local + isolated staging with synthetic tenants only. No production writes/deploys, no live debits, no real provider calls, no changes to active rates or history.
- Additive, reversible migrations (+ down), migration-278 grants, Rule 5 (no RLS policy edits — STOP and report), Rule 6 (RPCs).
- Wallet auto-debit settings default OFF; never enable anything in production.

## Phases
| # | Phase | Status |
|---|---|---|
| 0 | Branch + checklist | done |
| 1 | BASELINE (read-only): coverage + wallet trace + architecture inventory saved to `baseline/` BEFORE any change | done |
| 2 | Merge baseline → coverage-before.csv, wallet-readiness-before.csv | done |
| 3 | Design: single pricing source + engine + status enum (FREE/UNSET/DISABLED/INCLUDED/QUOTE_REQUIRED/FIXED/USAGE/PERCENTAGE/TIERED/PASS_THROUGH/INTERNAL_COST) | pending |
| 4 | Wallet payment service: mandates, holds, capture, idempotency, emergency stop, reconciliation (HIGHEST PRIORITY) | pending |
| 5 | Pricing & Calculators admin entry + typed rate cards + versioning/approval | pending |
| 6 | Calculators A–L | pending |
| 7 | Billing protections (billable event ids, trial/credit rules, refund caps, payment-state separation) | pending |
| 8 | Test proof (transient values only), regression, desktop/mobile | pending |
| 9 | Deliverables: before/after tables, matrices, calculator inventory, implementation log, redacted QA report, staging rollback, empty release checklist, must-stay-disabled list | pending |

## Deliverables (all under docs/pricing-v2/)
baseline/ · coverage.csv · wallet-readiness.csv · calculators.md · implementation-log.md · qa-report.md · rollback.md · release-config-checklist.md (field names + units only) · must-stay-disabled.md

## Log
- 7 Dec 2026 02:25 IST — branch created; baseline workers launched.
- 7 Dec 2026 02:50 IST — Phase 1 BASELINE done (10 auditors, 219 coverage rows, 114 wallet rows) and redaction-scanned. Before snapshots: `coverage-before.csv`, `wallet-readiness-before.csv`, `baseline/summary-*.md`. Phase 2 merge done.
- 7 Dec 2026 02:52 IST — OWNER DECISION: **FREE = explicit zero, revisable at any time.** NULL = UNSET (quote required; never charges, never looks free). No separate FREE flag. Existing zero-valued rows stay FREE (behaviour unchanged). Open item for owner: services previously described as "quoted later" that hold zero will count as FREE unless set to UNSET before release.
