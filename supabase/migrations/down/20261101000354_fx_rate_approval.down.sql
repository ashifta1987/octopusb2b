-- down 354: remove the FX approval flow; set_fx_rate callable by authenticated again; scheduled-rate check back to every minute.
-- Refuses while an FX rate change row exists (approvals are append-only and the restored constraints would not hold).
do $$ begin
  if exists (select 1 from public.staff_approvals where kind = 'fx_rate_change') then
    raise exception 'staff_approvals holds fx_rate_change rows; they are never deleted, so 354 cannot be rolled back';
  end if;
end $$;
do $$ begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-fx-weekly-review') then perform cron.unschedule('octopus-fx-weekly-review'); end if;
    if exists (select 1 from cron.job where jobname = 'octopus-fx-usd-cache') then perform cron.unschedule('octopus-fx-usd-cache'); end if;
    perform cron.schedule('octopus-fx-usd-cache', '* * * * *', 'select public.job_fx_usd_cache()');
  end if;
end $$;
drop function if exists public.decide_fx_rate_change(uuid, boolean, text, integer);
drop function if exists public.propose_fx_rate(numeric, text, timestamptz, boolean, text);
drop function if exists public.job_fx_weekly_review();
drop function if exists public.fx_change_snapshot(numeric);
drop function if exists public.fx_setting_num(text, numeric);
grant execute on function public.set_fx_rate(numeric, text, timestamptz) to authenticated;
drop index if exists public.staff_approvals_one_fx_waiting;
alter table public.staff_approvals drop constraint if exists staff_approvals_two_person;
alter table public.staff_approvals add constraint staff_approvals_two_person check (approved_by is null or approved_by <> requested_by);
alter table public.staff_approvals drop constraint if exists staff_approvals_requester;
alter table public.staff_approvals alter column requested_by set not null;
alter table public.staff_approvals drop constraint if exists staff_approvals_kind_check;
alter table public.staff_approvals add constraint staff_approvals_kind_check
  check (kind = any (array['payment'::text, 'refund'::text, 'credit_note'::text, 'supplier_payment'::text, 'wallet_adjustment'::text, 'pay_later'::text]));
do $$
declare v_src text := (select prosrc from pg_proc where oid = 'public.staff_approvals_guard()'::regprocedure);
        v_from int; v_to int;
begin
  -- the clause was injected as '354' (or '351' on staging, before the renumbering)
  v_from := coalesce(nullif(position(E'  -- 354: the weekly FX review' in v_src), 0), position(E'  -- 351: the weekly FX review' in v_src));
  if v_from = 0 then return; end if;
  v_to := position(E'  if tg_op = ''DELETE'' then' in v_src);
  execute format('create or replace function public.staff_approvals_guard() returns trigger language plpgsql set search_path to %L as %L',
                 'public', substr(v_src, 1, v_from - 1) || substr(v_src, v_to));
end $$;
delete from public.site_settings where key in ('fx.rate_precision', 'fx.max_change_pct', 'fx.allow_self_approval');
CREATE OR REPLACE FUNCTION public.office_staff_approval_alert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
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
  update public.staff_approvals set executed_at = now(), executed_by = v_uid where id = p_id returning * into a;
  perform public.staff_approval_audit('approval.executed', b, a, public.staff_approval_ip(p_ip));
  return jsonb_build_object('id', a.id, 'code', a.code, 'executed_at', a.executed_at);
end $function$;
