-- Migration 270: Recompute pools.pool_price_minor when unpaid pending pledges expire (29 Nov 2026).
-- Note: join_pool() (269) and withdraw_pledge() (100) already recompute pools.pool_price_minor via pool_unit_price();
-- run_credit_and_saas_overdue_check() (208) previously decremented pools.filled_qty when expiring overdue pending
-- pledges without updating pool_price_minor.
-- Down: supabase/migrations/down/20261101000270_pool_expiry_price_recompute.down.sql

create or replace function public.run_credit_and_saas_overdue_check() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_exp_min int := coalesce((select (value #>> '{}')::int from site_settings where key = 'payments.pool_pledge_expiry_minutes'), 60);
  v_grace int := coalesce((select (value #>> '{}')::int from site_settings where key = 'payments.pay_later_grace_days'), 7);
  v_notice int := coalesce((select (value #>> '{}')::int from site_settings where key = 'payments.saas_suspend_notice_days'), 7);
  v_expired_pledges int := 0;
  v_reminders int := 0;
  v_blocked int := 0;
  v_suspended int := 0;
  pl pool_pledges;
  d documents;
  sub saas_subscriptions;
  v_stage text;
  v_days_diff int;
begin
  if not pg_try_advisory_xact_lock(hashtext('cron:run_credit_and_saas_overdue_check')) then
    return jsonb_build_object('skipped', true, 'reason', 'lock_held');
  end if;
  -- 1. Expire unpaid ('pending') pool pledges older than v_exp_min and recompute pool_price_minor at the lower filled_qty
  for pl in
    select * from pool_pledges
     where status = 'pending'
       and joined_at < now() - make_interval(mins => v_exp_min)
       for update
  loop
    update pool_pledges set status = 'withdrawn', withdrawn_at = now(), updated_at = now() where id = pl.id;
    update pools
       set filled_qty = greatest(0, filled_qty - pl.qty),
           pool_price_minor = case
             when status = 'open' then public.pool_unit_price(product_id, greatest(0, filled_qty - pl.qty), currency, fx_rate_id)
             else pool_price_minor
           end
     where id = pl.pool_id;
    v_expired_pledges := v_expired_pledges + 1;
  end loop;

  -- 2. Pay-later invoice reminders (-3d, 0d, +3d, +7d, +14d)
  for d in
    select * from documents
     where doc_type = 'commercial_invoice'
       and coalesce(status, '') not in ('paid', 'void', 'cancelled')
       and coalesce(amount_cents, 0) > coalesce(paid_cents, 0)
       and due_at is not null
       for update
  loop
    v_days_diff := floor(extract(epoch from (now() - d.due_at)) / 86400.0)::int;
    v_stage := case
      when v_days_diff >= 14 then 'overdue_14d'
      when v_days_diff >= 7  then 'overdue_7d'
      when v_days_diff >= 3  then 'overdue_3d'
      when v_days_diff >= 0  then 'due_today'
      when v_days_diff >= -3 then 'due_in_3d'
      else null
    end;

    if v_stage is not null and coalesce(d.last_reminder_stage, '') <> v_stage then
      update documents set last_reminder_stage = v_stage where id = d.id;
      insert into notifications (org_id, division_id, title, body, link)
      values (
        d.org_id, d.division_id,
        'Invoice ' || d.number || ' · ' || replace(v_stage, '_', ' '),
        'Amount due: ' || ((d.amount_cents - d.paid_cents) / 100.0)::numeric(12,2) || ' ' || d.currency,
        '/account/invoices'
      );
      perform emit_event('invoice.reminder', 'document', d.id, jsonb_build_object('org_id', d.org_id, 'number', d.number, 'stage', v_stage, 'due_at', d.due_at));
      v_reminders := v_reminders + 1;
    end if;

    if v_days_diff > v_grace then
      update customer_credit_terms
         set overdue_blocked = true, updated_at = now()
       where org_id = d.org_id and not overdue_blocked;
      if found then v_blocked := v_blocked + 1; end if;
    end if;
  end loop;

  -- 3. Overdue SaaS subscriptions: warn after grace period, suspend after grace + notice period
  for sub in
    select s.*
      from saas_subscriptions s
      join documents inv on inv.id = s.current_document_id
     where s.status in ('active', 'past_due')
       and coalesce(inv.status, '') not in ('paid', 'void', 'cancelled')
       and inv.due_at is not null
       and inv.due_at + make_interval(days => v_grace) < now()
       for update of s
  loop
    if sub.grace_warned_at is null then
      update saas_subscriptions set status = 'past_due', grace_warned_at = now(), updated_at = now() where id = sub.id;
      insert into notifications (org_id, division_id, title, body, link)
      values (sub.org_id, sub.division_id, 'SaaS subscription past due — warning', 'Please settle your overdue subscription invoice to avoid service suspension.', '/account/invoices');
    elsif sub.grace_warned_at + make_interval(days => v_notice) < now() then
      update saas_subscriptions set status = 'suspended', suspended_at = now(), updated_at = now() where id = sub.id;
      insert into notifications (org_id, division_id, title, body, link)
      values (sub.org_id, sub.division_id, 'SaaS subscription suspended', 'Your subscription was suspended due to an unpaid overdue invoice.', '/account/invoices');
      v_suspended := v_suspended + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'expired_pledges', v_expired_pledges,
    'reminders_sent', v_reminders,
    'orgs_overdue_blocked', v_blocked,
    'saas_suspended', v_suspended
  );
end $$;

revoke all on function public.run_credit_and_saas_overdue_check() from public, anon;
grant execute on function public.run_credit_and_saas_overdue_check() to authenticated, service_role;
