-- down 323 · reverses 20261101000323_pv2_wallet_management.sql cleanly back to 322 state.

-- 1. Unschedule pg_cron jobs added in 323
do $$
begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-expire-holds') then
      perform cron.unschedule('octopus-expire-holds');
    end if;
    if exists (select 1 from cron.job where jobname = 'octopus-wallet-reconciliation') then
      perform cron.unschedule('octopus-wallet-reconciliation');
    end if;
  end if;
end $$;

-- 2. Drop triggers & functions added in 323
drop trigger if exists trg_wallet_low_balance_alert on public.ledger_entries;
drop function if exists public.wallet_low_balance_alert_trg();

drop function if exists public.decide_wallet_adjustment(uuid, boolean, text);
drop function if exists public.request_wallet_adjustment(uuid, bigint, text, text, text);
drop function if exists public.run_daily_wallet_reconciliation(text);
drop function if exists public.my_wallet_statement_summary(text, timestamptz, timestamptz);
drop function if exists public.my_wallet_statement(text, timestamptz, timestamptz, text, integer, integer);
drop function if exists public.get_my_wallet_alert_settings(uuid);
drop function if exists public.set_wallet_low_balance_threshold(text, bigint, uuid);
drop function if exists public.detect_wallet_duplicates();
drop function if exists public.finance_duplicate_detections(text, integer);
drop function if exists public.finance_failed_charges_queue(text, integer);
drop function if exists public.list_my_failed_charges(text);
drop function if exists public.retry_failed_charge(uuid, boolean);
drop function if exists public.refund_wallet_billable_event(text, bigint, text, text);
drop function if exists public.wallet_charge_billable_event(text, uuid, text, text, bigint, text, text, uuid, text, text, text, uuid);
drop function if exists public._pv2_record_duplicate_detection(text, uuid, text, text, text, text, text, text, bigint, bigint, text);
drop function if exists public.my_wallet_payment_options(text, bigint);
drop function if exists public.wallet_payment_recovery_options(uuid, text, bigint);
drop function if exists public.cancel_wallet_holds(uuid, text, text, text, text);
drop function if exists public.capture_wallet_hold(uuid, text, bigint);
drop function if exists public.reserve_wallet_hold(uuid, bigint, text, text, text, text, timestamptz, uuid);
drop function if exists public.my_wallet_balances();
drop function if exists public.wallet_mandate_for_store_ok(uuid, text, text, bigint, uuid);
drop function if exists public.expire_wallet_mandates();
drop function if exists public.list_my_mandates(text, text, uuid);
drop function if exists public.revoke_mandate(uuid, text);
drop function if exists public.create_mandate(text, text, text, boolean, bigint, bigint, text, timestamptz, uuid, text, uuid);
drop function if exists public.set_wallet_mandate_terms_requirement(text, text, text);
drop function if exists public._pv2_assert_org_member(uuid);
drop function if exists public._pv2_assert_org_owner_or_admin(uuid);

-- 3. Restore exact 322 stub wallet_mandate_ok & pre-323 release_hold, expire_holds, run_payment_reconciliation
CREATE OR REPLACE FUNCTION public.wallet_mandate_ok(p_org uuid, p_currency text, p_service_code text, p_amount_minor bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select false;
$function$;
revoke all on function public.wallet_mandate_ok(uuid, text, text, bigint) from public, anon, authenticated;
grant execute on function public.wallet_mandate_ok(uuid, text, text, bigint) to service_role;

CREATE OR REPLACE FUNCTION public.release_hold(p_hold uuid, p_reason text DEFAULT NULL::text, p_expired boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare h wallet_holds;
begin
  select * into h from wallet_holds where id = p_hold for update;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  if h.status in ('released', 'expired') then return; end if;
  if h.status <> 'open' then raise exception 'HOLD_NOT_OPEN'; end if;
  perform post_journal('Released · ' || hold_subject(h.service, h.ref_type, h.ref_id), jsonb_build_array(
    jsonb_build_object('account', hold_account(h.org_id, h.currency), 'debit', h.amount_cents, 'credit', 0, 'org', h.org_id),
    jsonb_build_object('account', wallet_account(h.org_id, h.currency), 'debit', 0, 'credit', h.amount_cents, 'org', h.org_id)
  ), 'release:' || p_hold, 'hold', 'wallet_hold', p_hold);
  update wallet_holds set status = case when p_expired then 'expired' else 'released' end, closed_at = now() where id = p_hold;
  perform audit(case when p_expired then 'wallet.hold_expired' else 'wallet.release' end, h.org_id, h.service, h.ref_type, h.ref_id,
                jsonb_build_object('status', 'open'), jsonb_build_object('hold_id', p_hold, 'amount_cents', h.amount_cents, 'reason', p_reason));
end $function$;
revoke all on function public.release_hold(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.release_hold(uuid, text, boolean) to service_role;

CREATE OR REPLACE FUNCTION public.expire_holds()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record; n int := 0;
begin
  for r in select id from wallet_holds where status = 'open' and expires_at is not null and expires_at < now() loop
    perform release_hold(r.id, 'expired', true); n := n + 1;
  end loop;
  return n;
end $function$;
revoke all on function public.expire_holds() from public, anon, authenticated;
grant execute on function public.expire_holds() to service_role;

CREATE OR REPLACE FUNCTION public.run_payment_reconciliation()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s payment_settlements;
  chk payment_checkouts;
  v_checked int := 0;
  v_alerts int := 0;
begin
  if auth.uid() is not null and not (is_staff() and can('finance', 'view')) then
    raise exception 'FORBIDDEN';
  end if;
  if not pg_try_advisory_xact_lock(hashtext('cron:run_payment_reconciliation')) then
    return jsonb_build_object('skipped', true, 'reason', 'lock_held');
  end if;

  for s in select * from payment_settlements where not reconciled for update loop
    v_checked := v_checked + 1;
    select * into chk from payment_checkouts where id = s.checkout_id;
    if chk.id is null or chk.journal_id is null then
      insert into payment_reconciliation_alerts (provider, provider_payment_id, checkout_id, kind, expected_cents, actual_cents, currency, detail)
      values (s.provider, s.provider_payment_id, s.checkout_id, 'missing_in_ledger', s.gross_amount_cents, 0, s.currency,
              'Settlement ' || s.provider_payment_id || ' has no matching ledger journal');
      v_alerts := v_alerts + 1;
    elsif chk.total_amount_cents <> s.gross_amount_cents then
      insert into payment_reconciliation_alerts (provider, provider_payment_id, checkout_id, kind, expected_cents, actual_cents, currency, detail)
      values (s.provider, s.provider_payment_id, s.checkout_id, 'amount_mismatch', chk.total_amount_cents, s.gross_amount_cents, s.currency,
              format('Checkout expected %s cents, settlement reported %s cents', chk.total_amount_cents, s.gross_amount_cents));
      v_alerts := v_alerts + 1;
    end if;
    update payment_settlements set reconciled = true, reconciled_at = now() where id = s.id;
  end loop;

  return jsonb_build_object('checked', v_checked, 'alerts_raised', v_alerts);
end $function$;
revoke all on function public.run_payment_reconciliation() from public, anon;
grant execute on function public.run_payment_reconciliation() to authenticated, service_role;

-- 4. Drop views, tables, sequences, and columns added in 323
drop view if exists public.failed_charge_queue;
drop table if exists public.wallet_adjustments;
drop sequence if exists public.seq_wallet_adjustment;
drop table if exists public.wallet_reconciliation_findings;
drop table if exists public.wallet_reconciliation_runs;
drop table if exists public.wallet_alert_settings;
drop table if exists public.wallet_duplicate_detections;
drop table if exists public.failed_charges;
drop table if exists public.wallet_mandates;
drop table if exists public.wallet_mandate_terms;

alter table public.wallet_holds
  drop column if exists updated_at,
  drop column if exists release_reason,
  drop column if exists billable_event_id;
