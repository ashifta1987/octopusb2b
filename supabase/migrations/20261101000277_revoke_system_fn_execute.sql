-- Integration fix 5 (owner, 1 Dec 2026): two SECURITY DEFINER system functions were executable by any signed-in user
-- and check nothing inside:
--   emit_dropship_domain_event(text,text,uuid,text,jsonb,uuid,boolean) — writes domain_events (can queue external pushes)
--   run_credit_and_saas_overdue_check()                                  — expires pledges, blocks orgs, suspends SaaS
-- Revoke EXECUTE from public, anon and authenticated.
--   * emit_dropship_domain_event: every caller is a SECURITY DEFINER function owned by postgres (cancel_store_order,
--     create_dropship_sample_order, mark_store_order_paid, receive_sourcing_handoff_at_3pl, shipments_emit_dropship_event),
--     so internal calls run as the definer and keep working.
--   * run_credit_and_saas_overdue_check: called by pg_cron / the CRON_SECRET route (service role) and by the finance
--     "run now" action, which now calls it with the service-role client after its requireStaff('finance', …) check
--     (app/admin/finance/receivables/actions.ts) — deploy that code before or with this migration.
-- service_role keeps EXECUTE (granted explicitly so the intent is visible).
-- Down: supabase/migrations/down/20261101000277_revoke_system_fn_execute.down.sql

revoke execute on function public.emit_dropship_domain_event(text, text, uuid, text, jsonb, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.run_credit_and_saas_overdue_check() from public, anon, authenticated;

grant execute on function public.emit_dropship_domain_event(text, text, uuid, text, jsonb, uuid, boolean) to service_role;
grant execute on function public.run_credit_and_saas_overdue_check() to service_role;

-- Stop new functions from being executable by every signed-in user by default (owner review).
-- On Supabase the default for functions created by postgres (the role migrations run as) is an explicit grant to
-- anon, authenticated and service_role — PUBLIC is not in that list, so "revoke … from public" alone changes nothing.
-- Remove anon and authenticated from the default; service_role keeps it. From now on a new function a signed-in user
-- must call needs an explicit "grant execute … to authenticated" (recent migrations already do this).
-- Only affects functions created after this point; "create or replace" of an existing function keeps its current grants.
-- Existing functions are untouched (the blanket cleanup is a separate backlog job).
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
