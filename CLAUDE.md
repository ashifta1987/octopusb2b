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
5. **Migrations.** Additive only, as numbered migration files. Never run DDL by
   any route other than a numbered migration file applied with
   `scripts/db-migrate.mjs` — not the Supabase SQL editor, not the Supabase
   Management API, not an MCP `execute_sql` / `apply_migration` tool, not a
   one-off script. DDL applied any other way leaves no `public._migrations` row
   and no file to review or release (this happened on 2 and 3 Dec 2026, on
   staging and on live). Never modify an existing RLS policy — if you believe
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

`types/supabase.ts` holds the generated types for the `public` schema, generated from staging on 1 Dec 2026 (staging was
then at migration 280; on 3 Dec it is at 286). Treat that number as indicative only: **`public._migrations` on each
database is the source of truth** for what is applied there.
**It reflects STAGING and may run ahead of production.** Functions and columns from migrations not yet on live already
appear in it (for example `tracking_events_public`, `tracking_event_public_label` and `whitelabel_blocked_terms` from
integration batch 1). Before writing code on `main` that calls something new, check that its migration is listed in
`public._migrations` on live, or that its branch has been released.
Read column and function names from it; don't guess them. Agents don't regenerate it: there is no management token on
purpose. Ask the owner to regenerate after schema changes, using the commands in `.env.example`.

## Two tracking systems — do not cross them

| | `wh_shipments` | `shipments` |
|---|---|---|
| What | Warehouse OS labels | Dropship / B2B |
| Adapters | `lib/carriers/` (`CarrierCode`) | aggregators, `lib/integrations/` |
| Recorded via | `wh_tracking_record_carrier` → `wh_tracking_apply` | `system_record_tracking` (and `system_record_ocean_tracking` for containers) |
| Poll | `wh_tracking_poll_targets` + `lib/carriers/poll.ts` | `aftership_poll_targets` + the AfterShip sync job |
| `tracking_token` | no | **yes** — backs the public `/t/{token}` page |

`/api/cron/carrier-tracking-poll` serves the **warehouse** side (`wh_shipments`) only. Do not put an aggregator such as
AfterShip behind it.

## Tracking white-label rules

- **`system_record_tracking` is not the only `shipment.tracking` emitter** (`system_record_ocean_tracking` is another).
  Any function that emits that event must put the buyer-safe label from `tracking_event_public_label()` in
  `description`, set `location` to null, and use our internal reference (`shipments.code`) for dropship shipments. The
  raw carrier text belongs in `tracking_events`, for staff, and never in the outbox payload (it reaches in-app
  notifications, email and merchant webhooks).
- **`scrub_dropship_whitelabel_text()` is a staff editor tool, not a serving-path scrubber.** It opens with
  `if auth.uid() is not null and not dropship_can_edit(division_id_of('DS')) then raise exception 'FORBIDDEN'`, so
  calling it for a signed-in customer breaks the page. The serving-path scrubbers are `tracking_event_public_label()`
  and `tracking_events_public()`. Note that `tracking_events_public` is a **function** taking `p_shipment uuid`, not a
  view.
