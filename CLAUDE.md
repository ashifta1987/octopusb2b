# CLAUDE.md — rules for AI agents working in this repo

Also read `AGENTS.md` (Next.js version notes). The section below is copied verbatim from the integration task brief
(`ANTIGRAVITY-TASKS-octopus-integrations.md`, 1 Dec 2026, §2) and applies to every integration task.

## 2. Hard rules — apply to every task

1. **Adapter isolation.** Every outbound call goes through an adapter in
   `lib/integrations/<slug>/`. No partner name may appear in a conditional
   anywhere else in the codebase. Writing `if (carrier === 'yunexpress')` outside
   an adapter file is a bug, not a feature.
2. **Credentials.** Resolve them server-side only, by the env var **name** stored
   in `wh_carrier_accounts.credential_env`. An adapter must never read
   `process.env` itself — the caller resolves the value and passes it in. Nothing
   credential-bearing may be imported into a client component.
3. **Sandbox vs live.** Read `mode` from `integrations.mode` or
   `wh_carrier_accounts.mode`. Base URLs differ. A sandbox price must never reach
   a customer-facing response.
4. **Logging.** Every adapter call writes `integration_logs` with
   `integration_code`, `direction`, `status`, `endpoint`, `duration_ms`,
   `trace_id`. Credentials redacted before writing.
5. **Migrations.** Additive only, as numbered migration files. Never run DDL in
   the Supabase SQL editor. Never modify an existing RLS policy — if you believe
   one blocks you, STOP and ask.
6. **Use the RPCs.** Never write directly to a table that has an RPC for the job.
   The RPCs carry the authorization checks.
7. **Scope.** One task per PR. Do not refactor anything you were not asked to
   change. Do not reformat files you are not editing.
8. **Verify before coding.** Check every partner method name against the
   partner's current documentation. Both 4PX and YunExpress version their APIs,
   and endpoint availability is gated per merchant account.

## Database function permissions (since migration 278, 1 Dec 2026)

**A new function is private unless its migration grants it.** Only `postgres` and `service_role` can execute it by default.
If signed-in users must call it, add `revoke all on function … from public, anon; grant execute on function … to authenticated;` in the same migration.
"permission denied for function" for signed-in users means a missing grant. See `docs/RUNBOOK-database-changes.md`.

## Database types

`types/supabase.ts` holds the generated types for the `public` schema, generated from staging on 1 Dec 2026, including
migrations up to 280.
**It reflects STAGING and may run ahead of production.** Functions and columns from migrations not yet on live already
appear in it (for example `tracking_events_public`, `tracking_event_public_label` and `whitelabel_blocked_terms` from
integration batch 1). Before writing code on `main` that calls something new, check that its migration is listed in
`public._migrations` on live, or that its branch has been released.
Read column and function names from it; don't guess them. Agents don't regenerate it: there is no management token on
purpose. Ask the owner to regenerate after schema changes, using the commands in `.env.example`.
