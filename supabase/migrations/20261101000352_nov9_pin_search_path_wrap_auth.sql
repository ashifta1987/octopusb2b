-- 352 · Repo copy of the live-only migration pin_function_search_path_wrap_auth (live, 9 Nov 2026 06:34 UTC).
-- That migration was a one-off sweep (pin every unpinned public function; wrap auth.uid()/jwt()/role() in RLS policies in
-- (select …) so they are evaluated once per statement). Replaying the sweep today would also touch objects created since, so
-- this file reproduces its END STATE on live instead, object by object, taken from live's catalog on 9 Dec 2026:
--   11 functions still carrying search_path = public, extensions from the sweep
--   17 policies whose live text still carries the sweep's (select auth.…()) wrapping
-- Deliberately NOT here: rfqs.rfq_read. Its live text differs from the repo by more than the sweep's wrapping (live lets
-- distributors read every submitted/assigned/quoting/quoted RFQ; the repo only those they quoted on). That is a separate,
-- unexplained live change, reported to the owner, not something to copy into the repo.
-- Idempotent and guarded (an object that no longer exists is skipped). On live it changes nothing.

-- pinned search_path
do $$
declare f text;
begin
  foreach f in array array['_is_definer_ctx()', 'acct_code(text,text)', 'guard_currency_immutable()', 'hold_subject(text,text,text)', 'money_modules()', 'ref_label(text)', 'restorable_tables()', 'set_entry_currency()', 'set_updated_at()', 'svc_label(text)', 'turnkey_uuid(text,integer,integer)'] loop
    if to_regprocedure('public.' || f) is not null then
      execute format('alter function public.%s set search_path = public, extensions', f);
    end if;
  end loop;
end $$;

-- policies, with the expressions exactly as they are on live
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'account_managers' and policyname = 'am_read') then
    alter policy "am_read" on public.account_managers using (((staff_user_id = ( SELECT auth.uid() AS uid)) OR (org_id IN ( SELECT my_org_ids() AS my_org_ids))));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_jobs' and policyname = 'ai_own') then
    alter policy "ai_own" on public.ai_jobs using (((created_by = ( SELECT auth.uid() AS uid)) OR can('ai'::text, 'view'::text))) with check ((created_by = ( SELECT auth.uid() AS uid)));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'assistant_feedback' and policyname = 'fb_read') then
    alter policy "fb_read" on public.assistant_feedback using (((user_id = ( SELECT auth.uid() AS uid)) OR assistant_staff_can(org_id)));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'distributor_suppliers' and policyname = 'ds_read') then
    alter policy "ds_read" on public.distributor_suppliers using (((distributor_id = ( SELECT auth.uid() AS uid)) OR can('suppliers'::text, 'view'::text)));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'finance_approvals' and policyname = 'fa_read') then
    alter policy "fa_read" on public.finance_approvals using ((can('finance'::text, 'view'::text) OR (requested_by = ( SELECT auth.uid() AS uid))));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'import_jobs' and policyname = 'ij_own') then
    alter policy "ij_own" on public.import_jobs using (((created_by = ( SELECT auth.uid() AS uid)) OR can('products'::text, 'view'::text))) with check ((created_by = ( SELECT auth.uid() AS uid)));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'import_rows' and policyname = 'ir_own') then
    alter policy "ir_own" on public.import_rows using ((EXISTS ( SELECT 1
   FROM import_jobs j
  WHERE ((j.id = import_rows.job_id) AND ((j.created_by = ( SELECT auth.uid() AS uid)) OR can('products'::text, 'view'::text)))))) with check ((EXISTS ( SELECT 1
   FROM import_jobs j
  WHERE ((j.id = import_rows.job_id) AND (j.created_by = ( SELECT auth.uid() AS uid))))));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'manager_limits' and policyname = 'ml_read') then
    alter policy "ml_read" on public.manager_limits using (((manager_user_id = ( SELECT auth.uid() AS uid)) OR is_admin()));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'notifications' and policyname = 'notif_own') then
    alter policy "notif_own" on public.notifications using (((user_id = ( SELECT auth.uid() AS uid)) OR ((user_id IS NULL) AND (org_id IN ( SELECT my_org_ids() AS my_org_ids)))));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'notifications' and policyname = 'notif_upd') then
    alter policy "notif_upd" on public.notifications using (((user_id = ( SELECT auth.uid() AS uid)) OR ((user_id IS NULL) AND (org_id IN ( SELECT my_org_ids() AS my_org_ids))))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ((user_id IS NULL) AND (org_id IN ( SELECT my_org_ids() AS my_org_ids)))));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'org_members' and policyname = 'om_read') then
    alter policy "om_read" on public.org_members using (((user_id = ( SELECT auth.uid() AS uid)) OR (org_id IN ( SELECT my_org_ids() AS my_org_ids)) OR can('customers'::text, 'view'::text)));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'profiles' and policyname = 'profiles_self') then
    alter policy "profiles_self" on public.profiles using (((id = ( SELECT auth.uid() AS uid)) OR can('customers'::text, 'view'::text) OR can('staff'::text, 'view'::text)));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'profiles' and policyname = 'profiles_self_upd') then
    alter policy "profiles_self_upd" on public.profiles using (((id = ( SELECT auth.uid() AS uid)) OR can('staff'::text, 'edit'::text)));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'restore_requests' and policyname = 'restore_read') then
    alter policy "restore_read" on public.restore_requests using ((can('backups'::text, 'view'::text) OR (requested_by = ( SELECT auth.uid() AS uid))));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'staff_backup_codes' and policyname = 'backup_codes_own') then
    alter policy "backup_codes_own" on public.staff_backup_codes using ((user_id = ( SELECT auth.uid() AS uid)));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'turnkey_leads' and policyname = 'turnkey_leads_own') then
    alter policy "turnkey_leads_own" on public.turnkey_leads using ((buyer_user_id = ( SELECT auth.uid() AS uid)));
  end if;
end $$;
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'user_roles' and policyname = 'user_roles_read') then
    alter policy "user_roles_read" on public.user_roles using (((user_id = ( SELECT auth.uid() AS uid)) OR can('staff'::text, 'view'::text)));
  end if;
end $$;
