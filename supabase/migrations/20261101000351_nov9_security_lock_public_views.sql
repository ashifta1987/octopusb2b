-- 351 · Repo copy of the live-only migration security_lock_public_views_and_assignee (applied on live 9 Nov 2026 06:31 UTC
-- outside this repo, recorded only in supabase_migrations.schema_migrations). Idempotent: on live it changes nothing.
-- public_suppliers and pool_public_view are read-only views for buyers: no write privileges for anon/authenticated/public.
-- turnkey_pick_assignee(text) was revoked from clients; the function has since been removed, so that revoke is guarded.
do $$ begin
  if to_regclass('public.public_suppliers') is not null then
    revoke insert, update, delete, truncate, references, trigger on public.public_suppliers from anon, authenticated, public;
  end if;
  if to_regclass('public.pool_public_view') is not null then
    revoke insert, update, delete, truncate, references, trigger on public.pool_public_view from anon, authenticated, public;
  end if;
  if to_regprocedure('public.turnkey_pick_assignee(text)') is not null then
    revoke execute on function public.turnkey_pick_assignee(text) from anon, authenticated, public;
  end if;
end $$;
