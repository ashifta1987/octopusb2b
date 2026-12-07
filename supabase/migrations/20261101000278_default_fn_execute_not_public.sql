-- Follow-up to 277 (found while verifying 277 on staging, 1 Dec 2026).
-- 277 removed anon and authenticated from the public-schema default for functions created by postgres. A probe function
-- created afterwards still came out as {=X/postgres, ...}: executable by PUBLIC, so by anon and every signed-in user.
-- Reason: a per-schema default can only ADD to the global default, never remove from it, and the global default for
-- functions is Postgres's built-in "EXECUTE to PUBLIC". The fix is a GLOBAL default (no "in schema") for role postgres.
-- Tested on staging inside a rolled-back transaction: a new function then gets {postgres=X, service_role=X} only,
-- and an explicit "grant execute … to authenticated" still works.
-- Scope: functions created by postgres from now on, in every schema. Existing functions are untouched.
-- Watch: a future "create extension" run as postgres could create extension functions without PUBLIC execute;
-- check grants after any extension install.
-- Down: supabase/migrations/down/20261101000278_default_fn_execute_not_public.down.sql

alter default privileges for role postgres revoke execute on functions from public;
