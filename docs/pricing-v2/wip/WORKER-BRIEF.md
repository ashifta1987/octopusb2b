# Pricing v2 — shared worker brief (read first)

Repo `/Users/ashifabdulkhadar/Desktop/octopusb2bapp`, branch `feature/pricing-v2` (stay on it; never commit/push/stash/switch — the coordinator commits). Also read `CLAUDE.md`, `docs/pricing-v2/CHECKLIST.md`, `docs/pricing-v2/design.md` (the authority), `docs/pricing-v2/baseline/summary-*.md`, `coverage-before.csv`, `wallet-readiness-before.csv`, and `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/remediation/BRIEF.md` (Phase 0A rules still apply).

## Owner rules (never relax)
- **No commercial values anywhere** — not in code, migrations, seeds, docs, logs, screenshots, test fixtures that are committed as documentation. Do not read or print current rates/percentages/limits/allowances/thresholds/operating expenses. Tests use ephemeral, non-commercial numbers only inside rolled-back transactions.
- **FREE = explicit zero** (valid, `CHECK >= 0`, revisable any time). **NULL = NOT SET → quote required** (never charges, never looks free). Positive values and percentage rates are chargeable. Existing zero rows are never converted to NULL without owner approval.
- New fields default NULL / disabled / unpublished. Every commercial parameter editable without code changes. No live billing or automatic deduction activation. Customer pages for unreleased features show "Preview / Available at launch" or "Request a quote" with no price; unreleased data never in APIs, exports, metadata or browser bundles.
- Staging + synthetic tenants only. **Never touch the live database** (counts/metadata via rq.cjs only if truly needed). No real provider calls, no real notifications. Preserve Phase 0A fixes and history; never edit/delete financial history.
- Rule 5: never edit an existing RLS policy — STOP and report BLOCKED. Rule 6: use RPCs. Migration-278: new functions are private unless granted (`revoke all … from public, anon; grant execute … to authenticated` only for user-called functions; internals service_role only). Column defaults/CHECK/index expressions must only use functions executable by `authenticated` (lesson from migration 321).
- Additive, reversible migrations with `supabase/migrations/down/<same>.down.sql`; `node scripts/check-migration-roundtrip.mjs <n>` must pass.

## Migration hand-off protocol (IMPORTANT — `db-migrate` applies EVERY pending file)
1. Draft your migration at `docs/pricing-v2/wip/<number>_<name>.sql` (+ `<number>_<name>.down.sql`), NOT in `supabase/migrations/`. Test it by loading it inside your rolled-back test transaction.
2. Move it into `supabase/migrations/` (+ `down/`) and apply to staging ONLY when (a) every lower-numbered migration of Pricing v2 is already applied (`select name from public._migrations order by name desc limit 5` on staging via rq.cjs), and (b) no browser suite is running (`pgrep -f "playwright test"` empty — poll with sleep up to 2 h). Then run `node scripts/check-migration-roundtrip.mjs <n>` and `node scripts/db-migrate.mjs --staging`. Never apply a number that is not yours.
3. Allocation: 322 PV2-A (wallet gateway), 323 PV2-B (wallet management), 324–326 PV2-Core (status/governance/registry), 327–329 schema (typed rate tables), 330–332 engine/calculators, 333–335 billing/leakage/profitability. Stay inside your range.

## Evidence and docs
Write notes to `docs/pricing-v2/wip/<WORKER>.md` (no values). Logs to `/Users/ashifabdulkhadar/.gemini/antigravity/brain/c63540fe-3817-4890-b5da-ff5fb71cd375/pricing-v2/evidence/<WORKER>-*.log`. A feature is "done" only with evidence: a test that fails before and passes after (or states why before-state cannot exist), `npx tsc --noEmit -p .`, `npx vitest run`, round trip, relevant existing DB suites with your migration loaded in-transaction. Never claim live verification.

Return: per item → what changed, files, tests + results, blocked items, owner decisions needed.
