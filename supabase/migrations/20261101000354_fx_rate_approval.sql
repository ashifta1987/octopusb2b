-- 354 · FX rate changes need an admin's approval: weekly proposal from the ECB reference + manual proposal (owner spec M5,
-- 8 Dec 2026), and the scheduled-rate check moves to the 5-minute cadence (correction 2).
--
-- The approval record is staff_approvals (kind 'fx_rate_change', ref_type 'fx_rates'); fx_rates stays the only place a rate is
-- held; set_fx_rate stays the primitive and is no longer callable by clients (EXECUTE revoked from authenticated, anon, public).
--   Path A  job_fx_weekly_review()  pg_cron octopus-fx-weekly-review '0 2 * * 1' — PROPOSES the latest ECB reference rate
--           rounded to fx.rate_precision (default 2 dp). No reference → nothing proposed, audit says why. Never applies.
--   Path B  propose_fx_rate(rate, reason, effective_from, override, override_reason) — admin; reason mandatory.
--   Decide  decide_fx_rate_change(id, approve, note, seen_refresh) — admin + 2FA step-up; maker-checker; on approve,
--           set_fx_rate in the same transaction (348 recomputes the cached USD prices), status approved + executed.
-- Guards: one waiting rate change at a time (partial unique index); a change larger than fx.max_change_pct (default 5 %) needs
-- an explicit override with its reason recorded; a waiting proposal is refreshed by the weekly job, never duplicated and never
-- auto-applied (no timeout applies a rate).
--
-- Existing objects touched, narrowly and only for kind = 'fx_rate_change':
--   staff_approvals.kind CHECK      + 'fx_rate_change'
--   staff_approvals.requested_by    may be NULL only for a weekly (system) FX proposal — there is no person behind it
--   staff_approvals_two_person      an FX decision by the requester is allowed only as SELF-APPROVED (fx.allow_self_approval
--                                   on) or SELF-WITHDRAWN (rejecting your own proposal), and the note says so
--   staff_approvals_guard           a WAITING FX proposal may have its rate/figures refreshed in place by the weekly job
--                                   (transaction flag octopus.fx_refresh); everything else stays append-only. The clause is
--                                   injected into whatever guard body the database has (staging and live differ).
--   staff_approval_decide / _mark_executed  refuse FX rows (USE_FX_DECISION): an approval there would not apply the rate
--   office_staff_approval_alert     FX rows notify admins (existing staff_notify path) with the rate, not money wording
-- staff_approvals money columns for an FX row: amount_minor = proposed rate × 1,000,000 (CNY per USD in millionths),
-- currency 'CNY', amount_usd_minor = limit_usd_minor = 0.

-- ───────── settings ─────────
insert into public.site_settings (key, value, description, is_public) values
  ('fx.rate_precision', '2'::jsonb, 'Decimal places for the weekly proposed CNY rate (rounded from the ECB reference).', false),
  ('fx.max_change_pct', '5'::jsonb, 'A proposed CNY rate further than this many percent from the rate in force needs an explicit override and reason.', false),
  ('fx.allow_self_approval', 'false'::jsonb, 'Allow an admin to approve their own CNY rate proposal (only for a single-admin setup). Recorded in the decision note.', false)
on conflict (key) do nothing;

-- ───────── staff_approvals: FX kind, system requester, self-approval exception, refresh in place ─────────
alter table public.staff_approvals drop constraint if exists staff_approvals_kind_check;
alter table public.staff_approvals add constraint staff_approvals_kind_check
  check (kind = any (array['payment'::text, 'refund'::text, 'credit_note'::text, 'supplier_payment'::text, 'wallet_adjustment'::text, 'pay_later'::text, 'fx_rate_change'::text]));

alter table public.staff_approvals alter column requested_by drop not null;
alter table public.staff_approvals drop constraint if exists staff_approvals_requester;
alter table public.staff_approvals add constraint staff_approvals_requester
  check (requested_by is not null or (kind = 'fx_rate_change' and details ->> 'source' = 'weekly'));

alter table public.staff_approvals drop constraint if exists staff_approvals_two_person;
alter table public.staff_approvals add constraint staff_approvals_two_person
  check (approved_by is null or approved_by <> requested_by
         or (kind = 'fx_rate_change' and (decision_note like 'SELF-APPROVED%' or decision_note like 'SELF-WITHDRAWN%')));

create unique index if not exists staff_approvals_one_fx_waiting on public.staff_approvals (kind)
  where kind = 'fx_rate_change' and status = 'waiting';

do $$
declare
  v_src text := (select prosrc from pg_proc where oid = 'public.staff_approvals_guard()'::regprocedure);
  v_marker text := E'begin\n  if tg_op = ''DELETE'' then';
  v_clause text := E'begin\n  -- 354: the weekly FX review refreshes a WAITING rate-change proposal in place (rate and figures only), never a decided one\n'
    || E'  if tg_op = ''UPDATE'' and old.kind = ''fx_rate_change'' and old.status = ''waiting'' and new.status = ''waiting''\n'
    || E'     and coalesce(current_setting(''octopus.fx_refresh'', true), '''') = ''on''\n'
    || E'     and (to_jsonb(new) - ''details'' - ''amount_minor'') is not distinct from (to_jsonb(old) - ''details'' - ''amount_minor'') then\n'
    || E'    return new;\n  end if;\n  if tg_op = ''DELETE'' then';
begin
  if position('octopus.fx_refresh' in v_src) > 0 then return; end if;   -- already injected
  if position(v_marker in v_src) = 0 then raise exception 'staff_approvals_guard has an unexpected shape; 354 refuses to patch it'; end if;
  execute format('create or replace function public.staff_approvals_guard() returns trigger language plpgsql set search_path to %L as %L',
                 'public', replace(v_src, v_marker, v_clause));
end $$;

-- ───────── figures for a proposal (shared by both paths and the weekly refresh) ─────────
create or replace function public.fx_change_snapshot(p_rate numeric)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  cur fx_rates := (select f from fx_rates f where f.id = current_fx_rate_id());
  ref fx_rates := (select f from fx_rates f where f.source = 'reference' order by f.effective_from desc, f.created_at desc limit 1);
begin
  return jsonb_build_object(
    'current_rate', cur.rate, 'current_rate_id', cur.id, 'current_rate_effective_from', cur.effective_from,
    'proposed_rate', p_rate,
    'reference_rate', ref.rate, 'reference_source', ref.note, 'reference_as_of', ref.effective_from,
    'variance_vs_current_pct', case when cur.rate > 0 then round((p_rate - cur.rate) / cur.rate * 100, 2) end,
    'variance_vs_reference_pct', case when ref.rate > 0 then round((p_rate - ref.rate) / ref.rate * 100, 2) end,
    'cny_product_count', (select count(*) from products where currency = 'CNY'),
    'cny_tier_count', (select count(*) from price_tiers where currency = 'CNY'),
    'top10_impact', coalesce((select jsonb_agg(jsonb_build_object('sku', x.sku, 'cny_amount', x.min_price_cents,
                                 'usd_now', x.min_price_usd_cents, 'usd_proposed', round_minor(x.min_price_cents::numeric / p_rate, 'USD'))
                                 order by x.min_price_cents desc, x.id)
                              from (select id, sku, min_price_cents, min_price_usd_cents from products
                                     where currency = 'CNY' and min_price_cents is not null
                                     order by min_price_cents desc, id limit 10) x), '[]'::jsonb));
end $function$;

create or replace function public.fx_setting_num(p_key text, p_default numeric)
returns numeric language sql stable security definer set search_path to 'public' as $function$
  select coalesce((select case when jsonb_typeof(value) = 'number' then (value #>> '{}')::numeric
                               when jsonb_typeof(value) = 'string' and (value #>> '{}') ~ '^[0-9]+(\.[0-9]+)?$' then (value #>> '{}')::numeric end
                     from site_settings where key = p_key), p_default);
$function$;

-- ───────── Path B: manual proposal ─────────
create or replace function public.propose_fx_rate(p_rate numeric, p_reason text, p_effective_from timestamptz default null,
                                                  p_override boolean default false, p_override_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_ovr text := nullif(btrim(coalesce(p_override_reason, '')), '');
  v_max numeric := fx_setting_num('fx.max_change_pct', 5);
  v_snap jsonb;
  v_var numeric;
  w staff_approvals;
  a staff_approvals;
begin
  if not is_admin() then raise exception 'FORBIDDEN'; end if;
  if p_rate is null or p_rate <= 0 or p_rate >= 1000 or p_rate <> round(p_rate, 6) then raise exception 'INVALID_RATE: Enter a rate above 0 with at most 6 decimals.'; end if;
  if length(v_reason) < 5 then raise exception 'REASON_REQUIRED: Say why the rate should change (5 characters or more).'; end if;
  if length(v_reason) > 1000 then raise exception 'INVALID_INPUT: reason longer than 1000 characters'; end if;
  if p_effective_from is not null and p_effective_from < now() - interval '1 minute' then raise exception 'INVALID_INPUT: the effective time is in the past'; end if;
  select * into w from staff_approvals where kind = 'fx_rate_change' and status = 'waiting' limit 1;
  if w.id is not null then raise exception 'FX_CHANGE_PENDING: % is already waiting for a decision. Approve or reject it first.', w.code; end if;
  v_snap := fx_change_snapshot(p_rate);
  v_var := (v_snap ->> 'variance_vs_current_pct')::numeric;
  if v_var is not null and abs(v_var) > v_max then
    if not coalesce(p_override, false) then
      raise exception 'FX_CHANGE_TOO_LARGE: % %% from the rate in force (limit % %%). Tick override and give the reason to propose it anyway.', v_var, v_max;
    end if;
    if v_ovr is null or length(v_ovr) < 5 then raise exception 'REASON_REQUIRED: Say why the override is needed (5 characters or more).'; end if;
  end if;
  insert into staff_approvals (kind, amount_minor, currency, amount_usd_minor, limit_usd_minor, reason, ref_type, ref_id, details, requested_by)
  values ('fx_rate_change', round(p_rate * 1000000)::bigint, 'CNY', 0, 0, v_reason, 'fx_rates', coalesce(v_snap ->> 'current_rate_id', 'none'),
          v_snap || jsonb_build_object('source', 'manual', 'effective_from', p_effective_from, 'max_change_pct', v_max,
                                       'override', coalesce(p_override, false) and v_var is not null and abs(v_var) > v_max,
                                       'override_reason', case when coalesce(p_override, false) and v_var is not null and abs(v_var) > v_max then v_ovr end,
                                       'refresh_count', 0),
          v_uid)
  returning * into a;
  perform staff_approval_audit('approval.requested', null, a, null);
  perform write_audit('fx.rate_change_proposed', 'staff_approvals', a.id::text,
    jsonb_build_object('code', a.code, 'source', 'manual', 'proposed_rate', p_rate, 'current_rate', v_snap -> 'current_rate', 'override', a.details -> 'override'));
  return jsonb_build_object('id', a.id, 'code', a.code, 'details', a.details);
end $function$;

-- ───────── Path A: weekly proposal (never applies) ─────────
create or replace function public.job_fx_weekly_review()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  ref fx_rates := (select f from fx_rates f where f.source = 'reference' order by f.effective_from desc, f.created_at desc limit 1);
  v_prec int := least(greatest(fx_setting_num('fx.rate_precision', 2)::int, 0), 6);
  v_max numeric := fx_setting_num('fx.max_change_pct', 5);
  v_prop numeric;
  v_snap jsonb;
  v_var numeric;
  w staff_approvals;
  a staff_approvals;
begin
  if ref.id is null then
    perform write_audit('fx.weekly_review_skipped', 'fx_rates', 'none', jsonb_build_object('reason', 'No ECB reference rate is recorded, so nothing was proposed.'));
    return jsonb_build_object('proposed', false, 'reason', 'no_reference');
  end if;
  v_prop := round(ref.rate, v_prec);
  select * into w from staff_approvals where kind = 'fx_rate_change' and status = 'waiting' for update;
  if w.id is not null then
    -- refresh in place, never a second row; a manual proposal keeps its own rate, only its figures are refreshed
    perform set_config('octopus.fx_refresh', 'on', true);
    if w.details ->> 'source' = 'weekly' then
      v_snap := fx_change_snapshot(v_prop);
      update staff_approvals
         set amount_minor = round(v_prop * 1000000)::bigint,
             details = v_snap || jsonb_build_object('source', 'weekly', 'first_proposed_at', coalesce(w.details -> 'first_proposed_at', to_jsonb(w.requested_at)),
                                                    'refreshed_at', now(), 'refresh_count', coalesce((w.details ->> 'refresh_count')::int, 0) + 1,
                                                    'max_change_pct', v_max, 'effective_from', null, 'override', false)
       where id = w.id returning * into a;
    else
      v_snap := fx_change_snapshot(w.amount_minor / 1000000.0);
      update staff_approvals
         set details = v_snap || jsonb_build_object('source', w.details -> 'source', 'effective_from', w.details -> 'effective_from',
                                                    'override', w.details -> 'override', 'override_reason', w.details -> 'override_reason',
                                                    'max_change_pct', w.details -> 'max_change_pct',
                                                    'refreshed_at', now(), 'refresh_count', coalesce((w.details ->> 'refresh_count')::int, 0) + 1)
       where id = w.id returning * into a;
    end if;
    perform set_config('octopus.fx_refresh', 'off', true);
    perform write_audit('fx.rate_change_refreshed', 'staff_approvals', a.id::text, jsonb_build_object('code', a.code,
      'previous_rate', w.amount_minor / 1000000.0, 'proposed_rate', a.amount_minor / 1000000.0, 'reference_rate', ref.rate,
      'refresh_count', a.details -> 'refresh_count', 'note', 'Still waiting for a decision; figures refreshed by the weekly review, nothing applied.'));
    return jsonb_build_object('proposed', false, 'refreshed', a.code);
  end if;
  v_snap := fx_change_snapshot(v_prop);
  v_var := (v_snap ->> 'variance_vs_current_pct')::numeric;
  if v_var = 0 then
    perform write_audit('fx.weekly_review_skipped', 'fx_rates', ref.id::text, jsonb_build_object('reason', 'The ECB reference rounds to the rate already in force.', 'reference_rate', ref.rate, 'proposed_rate', v_prop));
    return jsonb_build_object('proposed', false, 'reason', 'no_change');
  end if;
  if v_var is not null and abs(v_var) > v_max then
    perform write_audit('fx.weekly_review_skipped', 'fx_rates', ref.id::text, jsonb_build_object(
      'reason', format('The ECB reference is %s %% from the rate in force, above fx.max_change_pct (%s %%). An admin can propose it manually with an override.', v_var, v_max),
      'reference_rate', ref.rate, 'proposed_rate', v_prop));
    return jsonb_build_object('proposed', false, 'reason', 'over_max_change');
  end if;
  insert into staff_approvals (kind, amount_minor, currency, amount_usd_minor, limit_usd_minor, reason, ref_type, ref_id, details, requested_by)
  values ('fx_rate_change', round(v_prop * 1000000)::bigint, 'CNY', 0, 0,
          left(format('Weekly review: ECB reference %s CNY per USD (%s), proposed %s', trim_scale(ref.rate), to_char(ref.effective_from, 'YYYY-MM-DD'), trim_scale(v_prop)), 1000),
          'fx_rates', coalesce(v_snap ->> 'current_rate_id', 'none'),
          v_snap || jsonb_build_object('source', 'weekly', 'first_proposed_at', now(), 'refresh_count', 0, 'max_change_pct', v_max, 'effective_from', null, 'override', false),
          null)
  returning * into a;
  perform staff_approval_audit('approval.requested', null, a, null);
  perform write_audit('fx.rate_change_proposed', 'staff_approvals', a.id::text,
    jsonb_build_object('code', a.code, 'source', 'weekly', 'proposed_rate', v_prop, 'reference_rate', ref.rate, 'current_rate', v_snap -> 'current_rate'));
  return jsonb_build_object('proposed', true, 'code', a.code);
end $function$;

-- ───────── decision (and execution) ─────────
create or replace function public.decide_fx_rate_change(p_approval_id uuid, p_approve boolean, p_note text, p_seen_refresh int default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_self boolean;
  b staff_approvals;
  a staff_approvals;
  v_old numeric := (select rate from fx_rates where id = current_fx_rate_id());
  v_rate numeric;
  v_eff timestamptz;
  v_new uuid;
  v_rc jsonb;
begin
  perform require_step_up();
  if not is_admin() then raise exception 'FORBIDDEN'; end if;
  if p_approve is null then raise exception 'INVALID_INPUT: approve or reject'; end if;
  select * into b from staff_approvals where id = p_approval_id for update;
  if b.id is null or b.kind <> 'fx_rate_change' then raise exception 'NOT_FOUND: rate change not found'; end if;
  if b.status <> 'waiting' then raise exception 'INVALID_TRANSITION: % is already %', b.code, b.status; end if;
  if p_seen_refresh is not null and coalesce((b.details ->> 'refresh_count')::int, 0) <> p_seen_refresh then
    raise exception 'PROPOSAL_REFRESHED: The figures for % were refreshed since you opened it. Review them again.', b.code;
  end if;
  if not p_approve and length(coalesce(v_note, '')) < 3 then raise exception 'REASON_REQUIRED: say why it is rejected'; end if;
  v_self := b.requested_by is not null and b.requested_by = v_uid;
  if v_self then
    if not p_approve then
      v_note := 'SELF-WITHDRAWN: ' || v_note;
    elsif fx_setting_num('fx.allow_self_approval', 0) = 1 or coalesce((select value #>> '{}' from site_settings where key = 'fx.allow_self_approval'), 'false') = 'true' then
      v_note := 'SELF-APPROVED (fx.allow_self_approval is on): ' || coalesce(v_note, 'no note');
    else
      raise exception 'MAKER_CANNOT_APPROVE: Another admin must approve the rate you proposed.';
    end if;
  end if;
  if length(coalesce(v_note, '')) > 1000 then raise exception 'INVALID_INPUT: note longer than 1000 characters'; end if;

  if not p_approve then
    update staff_approvals set status = 'rejected', approved_by = v_uid, decided_at = now(), decision_note = v_note
     where id = b.id returning * into a;
    perform staff_approval_audit('approval.rejected', b, a, null);
    perform write_audit('fx.rate_change_rejected', 'staff_approvals', a.id::text,
      jsonb_build_object('code', a.code, 'proposed_rate', b.amount_minor / 1000000.0, 'rate_in_force', v_old, 'note', v_note));
    return jsonb_build_object('id', a.id, 'code', a.code, 'status', a.status);
  end if;

  v_rate := b.amount_minor / 1000000.0;
  v_eff := greatest(coalesce(nullif(b.details ->> 'effective_from', '')::timestamptz, now()), now());
  v_new := set_fx_rate(v_rate, left(b.code || ' · ' || b.reason, 500), v_eff);   -- 348: recomputes the cached USD prices now, or the 5-minute job when scheduled
  update staff_approvals set status = 'approved', approved_by = v_uid, decided_at = now(), decision_note = v_note,
                             executed_at = now(), executed_by = v_uid
   where id = b.id returning * into a;
  select details into v_rc from audit_log where action = 'fx.usd_cache_recomputed' and details ->> 'new_rate_id' = v_new::text
   order by created_at desc limit 1;
  perform staff_approval_audit('approval.approved', b, a, null);
  perform write_audit('fx.rate_change_approved', 'staff_approvals', a.id::text, jsonb_build_object(
    'code', a.code, 'old_rate', v_old, 'new_rate', v_rate, 'fx_rate_id', v_new, 'effective_from', v_eff, 'self_approved', v_self,
    'products_recomputed', v_rc -> 'products', 'price_tiers_recomputed', v_rc -> 'price_tiers',
    'recompute', case when v_rc is null then 'scheduled — the 5-minute job recomputes when the rate takes effect' else 'done' end));
  return jsonb_build_object('id', a.id, 'code', a.code, 'status', a.status, 'fx_rate_id', v_new, 'recomputed', v_rc);
end $function$;

-- ───────── grants ─────────
revoke all on function public.set_fx_rate(numeric, text, timestamptz) from public, anon, authenticated;   -- clients go through propose/decide
grant execute on function public.set_fx_rate(numeric, text, timestamptz) to service_role;
revoke all on function public.fx_change_snapshot(numeric) from public, anon, authenticated;
revoke all on function public.fx_setting_num(text, numeric) from public, anon, authenticated;
revoke all on function public.job_fx_weekly_review() from public, anon, authenticated;
grant execute on function public.job_fx_weekly_review() to service_role;
revoke all on function public.propose_fx_rate(numeric, text, timestamptz, boolean, text) from public, anon;
grant execute on function public.propose_fx_rate(numeric, text, timestamptz, boolean, text) to authenticated, service_role;
revoke all on function public.decide_fx_rate_change(uuid, boolean, text, integer) from public, anon;
grant execute on function public.decide_fx_rate_change(uuid, boolean, text, integer) to authenticated, service_role;

-- ───────── schedules: weekly review; scheduled-rate check on the 5-minute cadence (correction 2) ─────────
do $$
begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-fx-weekly-review') then perform cron.unschedule('octopus-fx-weekly-review'); end if;
    perform cron.schedule('octopus-fx-weekly-review', '0 2 * * 1', 'select public.job_fx_weekly_review()');
    if exists (select 1 from cron.job where jobname = 'octopus-fx-usd-cache') then perform cron.unschedule('octopus-fx-usd-cache'); end if;
    perform cron.schedule('octopus-fx-usd-cache', '*/5 * * * *', 'select public.job_fx_usd_cache()');
  end if;
end $$;

-- ───────── existing approval functions: FX rows are routed to decide_fx_rate_change (bodies otherwise identical to live) ─────────
CREATE OR REPLACE FUNCTION public.office_staff_approval_alert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- 354: FX rate changes go to admins with plain wording (amount_minor holds the rate in millionths, not money)
  if new.kind = 'fx_rate_change' then
    if tg_op = 'INSERT' and new.status = 'waiting' then
      perform public.staff_notify(null, 'admin', 'approval.waiting',
        'Rate change waiting · ' || new.code || ' · ' || trim_scale((new.amount_minor / 1000000.0)::numeric) || ' CNY per USD',
        left(new.reason, 600), '/admin/currency', 'staff_approval', new.id::text, 'approval:waiting:' || new.id);
    elsif tg_op = 'UPDATE' and old.status = 'waiting' and new.status <> 'waiting' then
      perform public.staff_notify(new.requested_by, case when new.requested_by is null then 'admin' end, 'approval.decided',
        new.code || ' ' || new.status::text || ' · rate ' || trim_scale((new.amount_minor / 1000000.0)::numeric) || ' CNY per USD',
        new.decision_note, '/admin/currency', 'staff_approval', new.id::text, 'approval:decided:' || new.id);
    end if;
    return null;
  end if;
  if tg_op = 'INSERT' and new.status = 'waiting' then
    perform public.staff_notify(null, public.office_finance_role(), 'approval.waiting',
      'Second approver needed · ' || new.code || ' · ' || replace(new.kind, '_', ' ') || ' ' || public.office_money_text(new.amount_minor, new.currency),
      left(new.reason, 600), '/office/approvals?item=' || new.id, 'staff_approval', new.id::text, 'approval:waiting:' || new.id);
  elsif tg_op = 'UPDATE' and old.status = 'waiting' and new.status <> 'waiting' then
    perform public.staff_notify(new.requested_by, null, 'approval.decided',
      new.code || ' ' || new.status::text || ' · ' || replace(new.kind, '_', ' ') || ' ' || public.office_money_text(new.amount_minor, new.currency),
      coalesce(new.decision_note, case when new.status = 'approved' then 'You can complete the action now.' end),
      '/office/approvals?item=' || new.id, 'staff_approval', new.id::text, 'approval:decided:' || new.id);
  end if;
  return null;
exception when others then
  raise warning 'staff alert skipped (%): %', tg_name, sqlerrm;
  return null;
end $function$;

CREATE OR REPLACE FUNCTION public.staff_approval_decide(p_id uuid, p_approve boolean, p_note text DEFAULT NULL::text, p_ip text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_uid uuid := auth.uid(); a public.staff_approvals; b public.staff_approvals; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_uid is null then raise exception 'NOT_SIGNED_IN'; end if;
  perform public.require_step_up();
  if not (public.is_staff() and public.can('finance', 'approve')) then raise exception 'FORBIDDEN'; end if;
  if p_approve is null then raise exception 'INVALID_INPUT: approve or reject'; end if;
  if v_note is not null and length(v_note) > 1000 then raise exception 'INVALID_INPUT: note longer than 1000 characters'; end if;
  select * into b from public.staff_approvals where id = p_id for update;
  if b.id is null then raise exception 'NOT_FOUND'; end if;
  if b.status <> 'waiting' then raise exception 'INVALID_TRANSITION'; end if;
  -- 354: an FX rate change is decided (and applied) only by decide_fx_rate_change
  if b.kind = 'fx_rate_change' then raise exception 'USE_FX_DECISION: decide rate changes in Admin › Currency'; end if;
  if b.requested_by = v_uid then raise exception 'MAKER_CANNOT_APPROVE: a different person must decide what you recorded'; end if;
  if not p_approve and length(coalesce(v_note, '')) < 3 then raise exception 'REASON_REQUIRED: say why it is rejected'; end if;
  update public.staff_approvals
     set status = (case when p_approve then 'approved' else 'rejected' end)::public.staff_approval_status,
         approved_by = v_uid, decided_at = now(), decided_ip = public.staff_approval_ip(p_ip), decision_note = v_note
   where id = p_id returning * into a;
  perform public.staff_approval_audit(case when p_approve then 'approval.approved' else 'approval.rejected' end, b, a, a.decided_ip);
  return jsonb_build_object('id', a.id, 'code', a.code, 'status', a.status, 'decided_at', a.decided_at);
end $function$;

CREATE OR REPLACE FUNCTION public.staff_approval_mark_executed(p_id uuid, p_ip text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_uid uuid := auth.uid(); a public.staff_approvals; b public.staff_approvals;
begin
  if v_uid is null then raise exception 'NOT_SIGNED_IN'; end if;
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  select * into b from public.staff_approvals where id = p_id for update;
  if b.id is null then raise exception 'NOT_FOUND'; end if;
  if not (b.requested_by = v_uid or public.can('finance', 'approve')) then raise exception 'FORBIDDEN'; end if;
  if b.status <> 'approved' or b.executed_at is not null then raise exception 'INVALID_TRANSITION'; end if;
  -- 354: FX rate changes are executed inside decide_fx_rate_change, never marked by hand
  if b.kind = 'fx_rate_change' then raise exception 'USE_FX_DECISION: rate changes are applied when approved'; end if;
  update public.staff_approvals set executed_at = now(), executed_by = v_uid where id = p_id returning * into a;
  perform public.staff_approval_audit('approval.executed', b, a, public.staff_approval_ip(p_ip));
  return jsonb_build_object('id', a.id, 'code', a.code, 'executed_at', a.executed_at);
end $function$;
