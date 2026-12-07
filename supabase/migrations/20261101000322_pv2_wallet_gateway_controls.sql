-- 322 · Pricing v2 · PV2-A Wallet Gateway, Billing Controls & Idempotency/Pricing-State Fixes
--
-- Scope:
--   1. Singleton `billing_controls` table (`new_debits_enabled` emergency stop, default true so existing
--      wallet_enabled behaviour is unchanged when deployed; refunds/reversals/statements always keep working)
--      + internal control guards (`billing_new_debits_enabled`, `assert_wallet_debit_allowed`)
--      + admin toggle RPC (`admin_set_new_debits_enabled` with is_admin + step-up + old/new audit)
--      + staff read RPC (`get_billing_controls`).
--   2. `billable_events` & `billable_event_refunds` tables (unique `event_key`, nullable `amount_minor` until priced,
--      RLS on, no direct writes, customer-safe view `my_billable_events` and RPC `list_my_billable_events`
--      with zero internal/margin fields).
--   3. Gateway RPCs (service_role only):
--      - `wallet_mandate_ok(uuid, text, text, bigint)` stub returning false until PV2-B (migration 323) replaces it.
--      - `pay_event(...)`: validates controls, rejects NULL `p_amount_minor` with `RATE_UNSET`, treats `0` as explicit
--        FREE (`captured`, no journal/debit, idempotent), takes wallet advisory lock, checks `wallet_available`
--        (no overdraft, no fallback), checks `wallet_mandate_ok` in `'autopay'` mode, inserts `billable_events`
--        first (idempotent replay & concurrent replay safe; cross-org `event_key` reuse refused), posts balanced
--        journal via `post_journal`, records audit.
--      - `refund_event(...)`: reverses captured events to wallet, capped at captured minus completed and pending
--        refunds, idempotent on `refund_key`, allowed even when debits are paused or wallet is disabled.
--   4. Honour BOTH `billing_controls.new_debits_enabled` (`DEBITS_PAUSED`) AND `site_settings.wallet_enabled`
--      (`WALLET_DISABLED`) across all debit paths: `wallet_charge`, `place_hold`, `capture_hold` (emergency stop),
--      `create_escrow_hold_internal` (`funding_method = 'wallet'`), `ds_order_charge_core` (wallet/protection),
--      `create_dropship_sample_order`, `ds_billing_charge` (+ `ds_billing_jobs` safe handling +
--      `ds_order_autopay_waiting` exit), `subscribe_saas_plan` (wallet), `ds10_reweigh_decide` ('charge'),
--      `record_ad_click`, `join_pool` (wallet), `pay_service_proforma` (wallet), `record_payment` (wallet).
--   5. Fix idempotency-after-insert bugs in `core_submit_rfq`, `create_dropship_product_request`, and
--      `subscribe_saas_plan`; fix NULL service price -> zero coercion in `core_submit_rfq`,
--      `core_request_service`, and `create_dropship_product_request` (NULL => QUOTE_REQUIRED, accepted unpriced,
--      notifies staff; explicit 0 => FREE).
--
-- Down: supabase/migrations/down/20261101000322_pv2_wallet_gateway_controls.down.sql

-- ── 1. Controls: billing_controls singleton ────────────────────────────────────────────────────────────────────
create table if not exists public.billing_controls (
  id integer primary key default 1 check (id = 1),
  new_debits_enabled boolean not null default true,
  emergency_stop_reason text,
  paused_at timestamptz,
  paused_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

insert into public.billing_controls (id, new_debits_enabled)
values (1, true)
on conflict (id) do nothing;

alter table public.billing_controls enable row level security;
revoke all on table public.billing_controls from public, anon, authenticated;
grant select, insert, update, delete on table public.billing_controls to service_role;

drop policy if exists billing_controls_staff_read on public.billing_controls;
create policy billing_controls_staff_read on public.billing_controls
  for select to authenticated
  using (is_staff());

create or replace function public.billing_new_debits_enabled()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce((select new_debits_enabled from public.billing_controls where id = 1), false);
$function$;

revoke all on function public.billing_new_debits_enabled() from public, anon, authenticated;
grant execute on function public.billing_new_debits_enabled() to service_role;

create or replace function public.assert_wallet_debit_allowed()
returns void
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
  if not public.billing_new_debits_enabled() then
    raise exception 'DEBITS_PAUSED: New wallet debits, holds, and captures are temporarily paused.' using errcode = 'P0001';
  end if;
  if not public.setting_bool('wallet_enabled') then
    raise exception 'WALLET_DISABLED: Wallet payments are disabled.' using errcode = 'P0001';
  end if;
end $function$;

revoke all on function public.assert_wallet_debit_allowed() from public, anon, authenticated;
grant execute on function public.assert_wallet_debit_allowed() to service_role;

create or replace function public.get_billing_controls()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role');
  c public.billing_controls;
begin
  if not (v_role = 'service_role' or public.is_staff()) then
    raise exception 'FORBIDDEN';
  end if;
  select * into c from public.billing_controls where id = 1;
  return jsonb_build_object(
    'new_debits_enabled', coalesce(c.new_debits_enabled, false),
    'wallet_enabled', public.setting_bool('wallet_enabled'),
    'emergency_stop_reason', c.emergency_stop_reason,
    'paused_at', c.paused_at,
    'updated_at', c.updated_at
  );
end $function$;

revoke all on function public.get_billing_controls() from public, anon;
grant execute on function public.get_billing_controls() to authenticated, service_role;

create or replace function public.admin_set_new_debits_enabled(
  p_enabled boolean,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_old public.billing_controls;
  v_new public.billing_controls;
begin
  if v_role <> 'service_role' then
    if auth.uid() is null or not public.is_admin() then
      raise exception 'FORBIDDEN';
    end if;
    perform public.require_step_up();
  elsif auth.uid() is not null then
    if not public.is_admin() then
      raise exception 'FORBIDDEN';
    end if;
    perform public.require_step_up();
  end if;

  if p_enabled is null then
    raise exception 'INVALID_INPUT: p_enabled is required';
  end if;

  select * into v_old from public.billing_controls where id = 1 for update;

  insert into public.billing_controls (
    id, new_debits_enabled, emergency_stop_reason, paused_at, paused_by, updated_at, updated_by
  )
  values (
    1, p_enabled,
    case when p_enabled then null else v_reason end,
    case when p_enabled then null else now() end,
    case when p_enabled then null else auth.uid() end,
    now(), auth.uid()
  )
  on conflict (id) do update set
    new_debits_enabled = excluded.new_debits_enabled,
    emergency_stop_reason = excluded.emergency_stop_reason,
    paused_at = excluded.paused_at,
    paused_by = excluded.paused_by,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by
  returning * into v_new;

  perform public.write_audit(
    case when p_enabled then 'billing_controls.debits_resumed' else 'billing_controls.emergency_stop' end,
    'billing_controls',
    '1',
    jsonb_build_object(
      'old', jsonb_build_object(
        'new_debits_enabled', v_old.new_debits_enabled,
        'emergency_stop_reason', v_old.emergency_stop_reason
      ),
      'new', jsonb_build_object(
        'new_debits_enabled', v_new.new_debits_enabled,
        'emergency_stop_reason', v_new.emergency_stop_reason
      ),
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'ok', true,
    'new_debits_enabled', v_new.new_debits_enabled,
    'emergency_stop_reason', v_new.emergency_stop_reason,
    'paused_at', v_new.paused_at,
    'updated_at', v_new.updated_at
  );
end $function$;

revoke all on function public.admin_set_new_debits_enabled(boolean, text) from public, anon;
grant execute on function public.admin_set_new_debits_enabled(boolean, text) to authenticated, service_role;

-- ── 2. billable_events & billable_event_refunds ────────────────────────────────────────────────────────────────
create table if not exists public.billable_events (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  org_id uuid not null references public.organizations(id) on delete restrict,
  division_id uuid references public.divisions(id) on delete restrict,
  currency char(3) not null check (currency in ('USD', 'CNY')),
  service_code text not null,
  stream text,
  kind text not null default 'usage' check (kind ~ '^[a-z][a-z0-9_]{1,39}$'),
  mode text not null default 'explicit' check (mode in ('explicit', 'autopay')),
  amount_minor bigint check (amount_minor is null or amount_minor >= 0),
  refunded_minor bigint not null default 0 check (refunded_minor >= 0),
  pending_refund_minor bigint not null default 0 check (pending_refund_minor >= 0),
  status text not null default 'pending' check (status in ('pending', 'captured', 'failed', 'released', 'refunded')),
  journal_id uuid references public.journals(id) on delete restrict,
  document_id uuid references public.documents(id) on delete restrict,
  calc_id uuid,
  ref_type text,
  ref_id uuid,
  memo text,
  error_code text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint billable_events_refund_cap_check check (
    amount_minor is null or (refunded_minor + pending_refund_minor) <= amount_minor
  )
);

create index if not exists billable_events_org_created_idx on public.billable_events (org_id, created_at desc);
create index if not exists billable_events_ref_idx on public.billable_events (ref_type, ref_id) where ref_id is not null;

alter table public.billable_events enable row level security;
revoke all on table public.billable_events from public, anon, authenticated;
grant select, insert, update, delete on table public.billable_events to service_role;

drop policy if exists billable_events_read on public.billable_events;
create policy billable_events_read on public.billable_events
  for select to authenticated
  using (org_id in (select my_org_ids()) or (is_staff() and can('finance', 'view')));

create table if not exists public.billable_event_refunds (
  id uuid primary key default gen_random_uuid(),
  billable_event_id uuid not null references public.billable_events(id) on delete restrict,
  refund_key text not null unique,
  org_id uuid not null references public.organizations(id) on delete restrict,
  currency char(3) not null check (currency in ('USD', 'CNY')),
  amount_minor bigint not null check (amount_minor > 0),
  status text not null default 'completed' check (status in ('pending', 'completed', 'failed', 'cancelled')),
  reason text,
  journal_id uuid references public.journals(id) on delete restrict,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists billable_event_refunds_ev_idx on public.billable_event_refunds (billable_event_id, status);
create index if not exists billable_event_refunds_org_idx on public.billable_event_refunds (org_id, created_at desc);

alter table public.billable_event_refunds enable row level security;
revoke all on table public.billable_event_refunds from public, anon, authenticated;
grant select, insert, update, delete on table public.billable_event_refunds to service_role;

drop policy if exists billable_event_refunds_read on public.billable_event_refunds;
create policy billable_event_refunds_read on public.billable_event_refunds
  for select to authenticated
  using (org_id in (select my_org_ids()) or (is_staff() and can('finance', 'view')));

-- Customer-safe view and RPC (no internal margin/cost/actor columns)
create or replace view public.my_billable_events with (security_barrier = true) as
  select id, event_key, org_id, division_id, currency, service_code, kind, mode,
         amount_minor, refunded_minor, status, journal_id, document_id,
         ref_type, ref_id, memo, created_at, updated_at
    from public.billable_events
   where org_id in (select my_org_ids());

revoke all on public.my_billable_events from public, anon;
grant select on public.my_billable_events to authenticated, service_role;

create or replace function public.list_my_billable_events(
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  id uuid,
  event_key text,
  org_id uuid,
  division_id uuid,
  currency char(3),
  service_code text,
  kind text,
  mode text,
  amount_minor bigint,
  refunded_minor bigint,
  status text,
  journal_id uuid,
  document_id uuid,
  ref_type text,
  ref_id uuid,
  memo text,
  created_at timestamptz,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path to 'public'
as $function$
  select e.id, e.event_key, e.org_id, e.division_id, e.currency, e.service_code, e.kind, e.mode,
         e.amount_minor, e.refunded_minor, e.status, e.journal_id, e.document_id,
         e.ref_type, e.ref_id, e.memo, e.created_at, e.updated_at
    from public.billable_events e
   where e.org_id in (select my_org_ids())
   order by e.created_at desc, e.id desc
   limit greatest(1, least(coalesce(p_limit, 50), 200))
   offset greatest(0, coalesce(p_offset, 0));
$function$;

revoke all on function public.list_my_billable_events(integer, integer) from public, anon;
grant execute on function public.list_my_billable_events(integer, integer) to authenticated, service_role;

-- ── 3. Gateway: wallet_mandate_ok stub, pending recorder, pay_event, refund_event ──────────────────────────────
-- Replaced in migration 323 (PV2-B) once wallet_mandates exists. Fails closed (false) until then.
create or replace function public.wallet_mandate_ok(
  p_org uuid,
  p_currency text,
  p_service_code text,
  p_amount_minor bigint
)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select false;
$function$;

revoke all on function public.wallet_mandate_ok(uuid, text, text, bigint) from public, anon, authenticated;
grant execute on function public.wallet_mandate_ok(uuid, text, text, bigint) to service_role;

create or replace function public.record_pending_billable_event(
  p_event_key text,
  p_org uuid,
  p_currency text,
  p_service_code text,
  p_amount_minor bigint,
  p_kind text default 'usage',
  p_ref_type text default null,
  p_ref_id uuid default null,
  p_memo text default null,
  p_stream text default null,
  p_division_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_key text := nullif(btrim(coalesce(p_event_key, '')), '');
  v_cur text := upper(btrim(coalesce(p_currency, current_platform_currency())));
  v_svc text := nullif(btrim(coalesce(p_service_code, '')), '');
  v_stream text;
  v_div uuid;
  v_ev public.billable_events;
begin
  if v_key is null then raise exception 'EVENT_KEY_REQUIRED'; end if;
  if p_org is null then raise exception 'NO_ORG'; end if;
  if v_svc is null then raise exception 'SERVICE_REQUIRED'; end if;
  if v_cur not in ('USD', 'CNY') then raise exception 'UNSUPPORTED_CURRENCY: %', v_cur; end if;
  if p_amount_minor is not null and p_amount_minor < 0 then raise exception 'INVALID_AMOUNT'; end if;

  v_stream := coalesce(
    nullif(btrim(coalesce(p_stream, '')), ''),
    case lower(v_svc)
      when 'rfq' then 'rfq_fees'
      when 'dropship_request' then 'dropship_request_fees'
      when 'ads' then 'ads'
      when 'advertising' then 'ads'
      when 'sample' then 'service_fees'
      when 'qc' then 'service_fees'
      when 'certification' then 'service_fees'
      when 'factory_audit' then 'service_fees'
      when '3pl' then 'service_fees'
      when 'saas' then 'service_fees'
      else lower(v_svc)
    end
  );
  v_div := coalesce(
    p_division_id,
    case
      when v_stream = 'ads' or p_ref_type = 'ad_campaign' then null
      else coalesce(
        division_id_of(division_code_for_service(v_svc)),
        division_id_of(division_code_for_service(v_stream)),
        division_id_of('SRC')
      )
    end
  );

  insert into public.billable_events (
    event_key, org_id, division_id, currency, service_code, stream, kind, mode,
    amount_minor, status, ref_type, ref_id, memo, created_by
  )
  values (
    v_key, p_org, v_div, v_cur::bpchar, v_svc, v_stream, coalesce(nullif(btrim(p_kind), ''), 'usage'), 'explicit',
    p_amount_minor, 'pending', p_ref_type, p_ref_id, p_memo, auth.uid()
  )
  on conflict (event_key) do nothing
  returning * into v_ev;

  if v_ev.id is null then
    select * into v_ev from public.billable_events where event_key = v_key;
    if v_ev.org_id <> p_org then
      raise exception 'EVENT_KEY_CONFLICT: event_key already belongs to another organization' using errcode = 'P0001';
    end if;
  end if;
  return v_ev.id;
end $function$;

revoke all on function public.record_pending_billable_event(text, uuid, text, text, bigint, text, text, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.record_pending_billable_event(text, uuid, text, text, bigint, text, text, uuid, text, text, uuid) to service_role;

create or replace function public.pay_event(
  p_event_key text,
  p_org uuid,
  p_currency text,
  p_service_code text,
  p_amount_minor bigint,
  p_mode text default 'explicit',
  p_ref_type text default null,
  p_ref_id uuid default null,
  p_memo text default null,
  p_kind text default 'usage',
  p_stream text default null,
  p_division_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_key text := nullif(btrim(coalesce(p_event_key, '')), '');
  v_cur text := upper(btrim(coalesce(p_currency, current_platform_currency())));
  v_svc text := nullif(btrim(coalesce(p_service_code, '')), '');
  v_mode text := lower(btrim(coalesce(p_mode, 'explicit')));
  v_kind text := coalesce(nullif(btrim(coalesce(p_kind, '')), ''), 'usage');
  v_stream text;
  v_div uuid;
  v_ev public.billable_events;
  v_avail bigint;
  v_j uuid;
begin
  if v_key is null then raise exception 'EVENT_KEY_REQUIRED' using errcode = 'P0001'; end if;
  if p_org is null or not exists (select 1 from public.organizations where id = p_org and archived_at is null) then
    raise exception 'NO_ORG' using errcode = 'P0001';
  end if;
  if v_cur not in ('USD', 'CNY') then
    raise exception 'UNSUPPORTED_CURRENCY: %', v_cur using errcode = 'P0001';
  end if;
  if v_svc is null then raise exception 'SERVICE_REQUIRED' using errcode = 'P0001'; end if;
  if v_mode not in ('explicit', 'autopay') then
    raise exception 'INVALID_MODE: %', p_mode using errcode = 'P0001';
  end if;

  -- NULL = UNSET: never charges, never becomes zero
  if p_amount_minor is null then
    raise exception 'RATE_UNSET: rate is not set for service % (%)', v_svc, v_cur using errcode = 'P0001';
  end if;
  if p_amount_minor < 0 then
    raise exception 'INVALID_AMOUNT: negative amount % not allowed', p_amount_minor using errcode = 'P0001';
  end if;

  v_stream := coalesce(
    nullif(btrim(coalesce(p_stream, '')), ''),
    case lower(v_svc)
      when 'rfq' then 'rfq_fees'
      when 'dropship_request' then 'dropship_request_fees'
      when 'ads' then 'ads'
      when 'advertising' then 'ads'
      when 'sample' then 'service_fees'
      when 'qc' then 'service_fees'
      when 'certification' then 'service_fees'
      when 'factory_audit' then 'service_fees'
      when '3pl' then 'service_fees'
      when 'saas' then 'service_fees'
      else lower(v_svc)
    end
  );
  v_div := coalesce(
    p_division_id,
    case
      when v_stream = 'ads' or p_ref_type = 'ad_campaign' then null
      else coalesce(
        division_id_of(division_code_for_service(v_svc)),
        division_id_of(division_code_for_service(v_stream)),
        division_id_of('SRC')
      )
    end
  );

  -- Acquire advisory lock on (org, currency) wallet account before inspecting/mutating state
  perform pg_advisory_xact_lock(hashtext(public.acct_code('wallet:' || p_org::text, v_cur)));

  select * into v_ev from public.billable_events where event_key = v_key for update;
  if found then
    if v_ev.org_id <> p_org then
      raise exception 'EVENT_KEY_CONFLICT: event_key already belongs to another organization' using errcode = 'P0001';
    end if;
    if v_ev.status in ('captured', 'refunded') then
      if trim(v_ev.currency) <> v_cur or v_ev.service_code <> v_svc or (v_ev.amount_minor is distinct from p_amount_minor) then
        raise exception 'EVENT_KEY_CONFLICT: event_key already captured with different parameters' using errcode = 'P0001';
      end if;
      return jsonb_build_object(
        'ok', true, 'replayed', true, 'event_id', v_ev.id, 'event_key', v_ev.event_key,
        'status', v_ev.status, 'amount_minor', v_ev.amount_minor, 'currency', trim(v_ev.currency),
        'service_code', v_ev.service_code, 'mode', v_ev.mode, 'journal_id', v_ev.journal_id
      );
    end if;
  end if;

  if p_amount_minor > 0 then
    perform public.assert_wallet_debit_allowed();
    if v_mode = 'autopay' and not public.wallet_mandate_ok(p_org, v_cur, v_svc, p_amount_minor) then
      raise exception 'AUTOPAY_MANDATE_REQUIRED: Active autopay mandate is required for % (%)', v_svc, v_cur using errcode = 'P0001';
    end if;
    v_avail := public.wallet_available(p_org, v_cur);
    if v_avail < p_amount_minor then
      raise exception 'WALLET_INSUFFICIENT: available % needed % %', v_avail, p_amount_minor, v_cur using errcode = 'P0001';
    end if;
  end if;

  -- Insert billable_events row first (handles concurrent cross-org event_key race on unique index)
  if v_ev.id is null then
    insert into public.billable_events (
      event_key, org_id, division_id, currency, service_code, stream, kind, mode,
      amount_minor, status, ref_type, ref_id, memo, created_by
    )
    values (
      v_key, p_org, v_div, v_cur::bpchar, v_svc, v_stream, v_kind, v_mode,
      p_amount_minor, 'pending', p_ref_type, p_ref_id, p_memo, auth.uid()
    )
    on conflict (event_key) do nothing
    returning * into v_ev;

    if v_ev.id is null then
      select * into v_ev from public.billable_events where event_key = v_key for update;
      if v_ev.org_id <> p_org then
        raise exception 'EVENT_KEY_CONFLICT: event_key already belongs to another organization' using errcode = 'P0001';
      end if;
      if v_ev.status in ('captured', 'refunded') then
        if trim(v_ev.currency) <> v_cur or v_ev.service_code <> v_svc or (v_ev.amount_minor is distinct from p_amount_minor) then
          raise exception 'EVENT_KEY_CONFLICT: event_key already captured with different parameters' using errcode = 'P0001';
        end if;
        return jsonb_build_object(
          'ok', true, 'replayed', true, 'event_id', v_ev.id, 'event_key', v_ev.event_key,
          'status', v_ev.status, 'amount_minor', v_ev.amount_minor, 'currency', trim(v_ev.currency),
          'service_code', v_ev.service_code, 'mode', v_ev.mode, 'journal_id', v_ev.journal_id
        );
      end if;
    end if;
  end if;

  -- Explicit 0 = FREE event: captured with zero journal/debit
  if p_amount_minor = 0 then
    update public.billable_events
       set amount_minor = 0,
           mode = v_mode,
           memo = coalesce(nullif(btrim(coalesce(p_memo, '')), ''), memo),
           status = 'captured',
           journal_id = null,
           error_code = null,
           updated_at = now()
     where id = v_ev.id;

    perform public.audit(
      'wallet.pay_event_free', p_org, v_svc,
      coalesce(p_ref_type, 'billable_event'), coalesce(p_ref_id::text, v_ev.id::text),
      null, jsonb_build_object('event_key', v_key, 'amount_minor', 0, 'currency', v_cur, 'mode', v_mode)
    );

    return jsonb_build_object(
      'ok', true, 'replayed', false, 'event_id', v_ev.id, 'event_key', v_key,
      'status', 'captured', 'amount_minor', 0, 'currency', v_cur,
      'service_code', v_svc, 'mode', v_mode, 'journal_id', null
    );
  end if;

  v_j := public.post_journal(
    coalesce(nullif(btrim(coalesce(p_memo, '')), ''), v_svc || ' charge'),
    jsonb_build_array(
      jsonb_build_object('account', public.wallet_account(p_org, v_cur), 'debit', p_amount_minor, 'credit', 0, 'org', p_org),
      jsonb_build_object('account', public.revenue_account(v_stream, v_cur), 'debit', 0, 'credit', p_amount_minor)
    ),
    'ev:' || v_key,
    v_stream,
    p_ref_type,
    p_ref_id
  );

  if v_div is not null then
    update public.journals set division_id = coalesce(division_id, v_div) where id = v_j;
    update public.ledger_entries set division_id = coalesce(division_id, v_div) where journal_id = v_j;
  elsif v_stream = 'ads' then
    update public.journals set report_line = coalesce(report_line, 'advertising') where id = v_j;
  end if;

  update public.billable_events
     set amount_minor = p_amount_minor,
         mode = v_mode,
         memo = coalesce(nullif(btrim(coalesce(p_memo, '')), ''), memo),
         status = 'captured',
         journal_id = v_j,
         error_code = null,
         updated_at = now()
   where id = v_ev.id;

  perform public.audit(
    'wallet.pay_event', p_org, v_svc,
    coalesce(p_ref_type, 'billable_event'), coalesce(p_ref_id::text, v_ev.id::text),
    null, jsonb_build_object('event_key', v_key, 'amount_minor', p_amount_minor, 'currency', v_cur, 'mode', v_mode, 'journal_id', v_j)
  );

  return jsonb_build_object(
    'ok', true, 'replayed', false, 'event_id', v_ev.id, 'event_key', v_key,
    'status', 'captured', 'amount_minor', p_amount_minor, 'currency', v_cur,
    'service_code', v_svc, 'mode', v_mode, 'journal_id', v_j
  );
end $function$;

revoke all on function public.pay_event(text, uuid, text, text, bigint, text, text, uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.pay_event(text, uuid, text, text, bigint, text, text, uuid, text, text, text, uuid) to service_role;

create or replace function public.refund_event(
  p_event_key text,
  p_amount_minor bigint,
  p_refund_key text default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_key text := nullif(btrim(coalesce(p_event_key, '')), '');
  v_ev public.billable_events;
  v_ref public.billable_event_refunds;
  v_refund_key text;
  v_reason text := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Event refund');
  v_completed bigint := 0;
  v_pending bigint := 0;
  v_stream text;
  v_rev_acct uuid;
  v_j uuid;
  v_ref_id uuid;
begin
  if v_key is null then raise exception 'EVENT_KEY_REQUIRED' using errcode = 'P0001'; end if;
  if p_amount_minor is null or p_amount_minor <= 0 then
    raise exception 'INVALID_AMOUNT: refund amount must be positive' using errcode = 'P0001';
  end if;

  select * into v_ev from public.billable_events where event_key = v_key;
  if v_ev.id is null then
    raise exception 'NOT_FOUND: billable event % not found', v_key using errcode = 'P0001';
  end if;

  -- Acquire wallet advisory lock in the same order as pay_event to avoid deadlocks, then lock event row
  perform pg_advisory_xact_lock(hashtext(public.acct_code('wallet:' || v_ev.org_id::text, trim(v_ev.currency))));
  select * into v_ev from public.billable_events where id = v_ev.id for update;

  v_refund_key := coalesce(
    nullif(btrim(coalesce(p_refund_key, '')), ''),
    'refund:' || v_ev.event_key || ':' || p_amount_minor::text
  );

  select * into v_ref from public.billable_event_refunds where refund_key = v_refund_key for update;
  if found then
    if v_ref.billable_event_id <> v_ev.id then
      raise exception 'REFUND_KEY_CONFLICT: refund key already used on another event' using errcode = 'P0001';
    end if;
    if v_ref.amount_minor <> p_amount_minor then
      raise exception 'REFUND_KEY_CONFLICT: refund key already used with a different amount' using errcode = 'P0001';
    end if;
    return jsonb_build_object(
      'ok', true, 'replayed', true, 'refund_id', v_ref.id, 'refund_key', v_ref.refund_key,
      'event_id', v_ev.id, 'event_key', v_ev.event_key, 'status', v_ref.status,
      'amount_minor', v_ref.amount_minor, 'refunded_minor', v_ev.refunded_minor,
      'remaining_minor', greatest(0::bigint, coalesce(v_ev.amount_minor, 0) - v_ev.refunded_minor - v_ev.pending_refund_minor),
      'journal_id', v_ref.journal_id
    );
  end if;

  if v_ev.status not in ('captured', 'refunded') then
    raise exception 'EVENT_NOT_CAPTURED: cannot refund event in status %', v_ev.status using errcode = 'P0001';
  end if;
  if coalesce(v_ev.amount_minor, 0) <= 0 then
    raise exception 'INVALID_AMOUNT: zero-amount free event cannot be refunded' using errcode = 'P0001';
  end if;

  select coalesce(sum(amount_minor) filter (where status = 'completed'), 0)::bigint,
         coalesce(sum(amount_minor) filter (where status = 'pending'), 0)::bigint
    into v_completed, v_pending
    from public.billable_event_refunds
   where billable_event_id = v_ev.id;

  if v_completed + v_pending + p_amount_minor > v_ev.amount_minor then
    raise exception 'REFUND_EXCEEDS_CAPTURED: captured %, completed %, pending %, requested %',
      v_ev.amount_minor, v_completed, v_pending, p_amount_minor using errcode = 'P0001';
  end if;

  v_stream := coalesce(v_ev.stream, lower(v_ev.service_code));
  if v_ev.journal_id is not null then
    select la.id into v_rev_acct
      from public.ledger_entries le
      join public.ledger_accounts la on la.id = le.account_id and la.kind = 'revenue'
     where le.journal_id = v_ev.journal_id
     order by le.credit_cents desc, le.id
     limit 1;
  end if;
  if v_rev_acct is null then
    v_rev_acct := public.revenue_account(v_stream, trim(v_ev.currency));
  end if;

  -- Refunds/reversals keep working even when new_debits_enabled = false or wallet_enabled = false
  v_j := public.post_journal(
    'Refund · ' || coalesce(v_ev.memo, v_ev.service_code) || ' · ' || v_reason,
    jsonb_build_array(
      jsonb_build_object('account', v_rev_acct, 'debit', p_amount_minor, 'credit', 0),
      jsonb_build_object('account', public.wallet_account(v_ev.org_id, trim(v_ev.currency)), 'debit', 0, 'credit', p_amount_minor, 'org', v_ev.org_id)
    ),
    'ev-refund:' || v_refund_key,
    v_stream,
    v_ev.ref_type,
    v_ev.ref_id
  );

  if v_ev.division_id is not null then
    update public.journals set division_id = coalesce(division_id, v_ev.division_id) where id = v_j;
    update public.ledger_entries set division_id = coalesce(division_id, v_ev.division_id) where journal_id = v_j;
  elsif v_stream = 'ads' then
    update public.journals set report_line = coalesce(report_line, 'advertising') where id = v_j;
  end if;

  insert into public.billable_event_refunds (
    billable_event_id, refund_key, org_id, currency, amount_minor, status, reason, journal_id, created_by
  )
  values (
    v_ev.id, v_refund_key, v_ev.org_id, v_ev.currency, p_amount_minor, 'completed', v_reason, v_j, auth.uid()
  )
  returning id into v_ref_id;

  update public.billable_events
     set refunded_minor = v_completed + p_amount_minor,
         pending_refund_minor = v_pending,
         status = case when v_completed + p_amount_minor >= amount_minor then 'refunded' else 'captured' end,
         updated_at = now()
   where id = v_ev.id;

  perform public.audit(
    'wallet.event_refund', v_ev.org_id, v_ev.service_code,
    coalesce(v_ev.ref_type, 'billable_event'), coalesce(v_ev.ref_id::text, v_ev.id::text),
    null, jsonb_build_object('event_key', v_ev.event_key, 'refund_key', v_refund_key, 'amount_minor', p_amount_minor, 'reason', v_reason, 'journal_id', v_j)
  );

  return jsonb_build_object(
    'ok', true, 'replayed', false, 'refund_id', v_ref_id, 'refund_key', v_refund_key,
    'event_id', v_ev.id, 'event_key', v_ev.event_key, 'status', 'completed',
    'amount_minor', p_amount_minor, 'refunded_minor', v_completed + p_amount_minor,
    'remaining_minor', greatest(0::bigint, v_ev.amount_minor - (v_completed + p_amount_minor) - v_pending),
    'journal_id', v_j
  );
end $function$;

revoke all on function public.refund_event(text, bigint, text, text) from public, anon, authenticated;
grant execute on function public.refund_event(text, bigint, text, text) to service_role;

-- ── 4. All debit paths honour billing_controls.new_debits_enabled & site_settings.wallet_enabled ────────────────
create or replace function public.wallet_charge(
  p_org uuid,
  p_amount bigint,
  p_memo text,
  p_stream text,
  p_idem text,
  p_ref_type text default null::text,
  p_ref_id uuid default null::uuid,
  p_currency text default null::text
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_bal bigint;
  v_cur text := coalesce(p_currency, current_platform_currency());
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, v_cur)));
  if p_idem is not null and exists(select 1 from journals where idempotency_key = p_idem) then
    return (select id from journals where idempotency_key = p_idem);
  end if;
  perform public.assert_wallet_debit_allowed();
  v_bal := wallet_available(p_org, v_cur);
  if v_bal < p_amount then
    raise exception 'WALLET_INSUFFICIENT: available % needed % %', v_bal, p_amount, v_cur using errcode = 'P0001';
  end if;
  return post_journal(p_memo, jsonb_build_array(
    jsonb_build_object('account', wallet_account(p_org, v_cur), 'debit', p_amount, 'credit', 0, 'org', p_org),
    jsonb_build_object('account', revenue_account(p_stream, v_cur), 'debit', 0, 'credit', p_amount)
  ), p_idem, p_stream, p_ref_type, p_ref_id);
end $function$;

revoke all on function public.wallet_charge(uuid, bigint, text, text, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.wallet_charge(uuid, bigint, text, text, text, text, uuid, text) to service_role;

create or replace function public.place_hold(
  p_org uuid,
  p_amount_cents bigint,
  p_service text,
  p_ref_type text,
  p_ref_id text,
  p_expires_at timestamptz default null::timestamptz
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  h wallet_holds;
  v_id uuid;
  v_cur text := 'USD';
begin
  if p_amount_cents is null or p_amount_cents <= 0 then raise exception 'INVALID_AMOUNT'; end if;
  perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, v_cur)));
  select * into h from wallet_holds where service = p_service and ref_type = p_ref_type and ref_id = p_ref_id;
  if h.id is not null then return h.id; end if;                       -- idempotent on the reference
  perform public.assert_wallet_debit_allowed();
  if wallet_available(p_org, v_cur) < p_amount_cents then
    raise exception 'INSUFFICIENT_FUNDS: available % needed %', wallet_available(p_org, v_cur), p_amount_cents using errcode = 'P0001';
  end if;
  insert into wallet_holds(org_id, amount_cents, currency, service, ref_type, ref_id, expires_at, created_by)
  values (p_org, p_amount_cents, v_cur, p_service, p_ref_type, p_ref_id, p_expires_at, auth.uid()) returning id into v_id;
  perform post_journal('Hold · ' || hold_subject(p_service, p_ref_type, p_ref_id), jsonb_build_array(
    jsonb_build_object('account', wallet_account(p_org, v_cur), 'debit', p_amount_cents, 'credit', 0, 'org', p_org),
    jsonb_build_object('account', hold_account(p_org, v_cur), 'debit', 0, 'credit', p_amount_cents, 'org', p_org)
  ), 'hold:' || v_id, 'hold', 'wallet_hold', v_id);
  perform audit('wallet.hold', p_org, p_service, p_ref_type, p_ref_id, null, jsonb_build_object('hold_id', v_id, 'amount_cents', p_amount_cents));
  return v_id;
end $function$;

revoke all on function public.place_hold(uuid, bigint, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.place_hold(uuid, bigint, text, text, text, timestamptz) to service_role;

create or replace function public.capture_hold(
  p_hold uuid,
  p_stream text default null::text,
  p_amount_cents bigint default null::bigint
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  h wallet_holds;
  v_amt bigint;
  v_stream text;
begin
  select * into h from wallet_holds where id = p_hold for update;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  if h.status = 'captured' then return; end if;
  if h.status <> 'open' then raise exception 'HOLD_NOT_OPEN'; end if;
  if not public.billing_new_debits_enabled() then
    raise exception 'DEBITS_PAUSED: New wallet debits, holds, and captures are temporarily paused.' using errcode = 'P0001';
  end if;
  v_amt := coalesce(p_amount_cents, h.amount_cents);
  if v_amt <= 0 or v_amt > h.amount_cents then raise exception 'INVALID_AMOUNT'; end if;
  v_stream := coalesce(p_stream, h.service);
  perform post_journal('Charged · ' || hold_subject(h.service, h.ref_type, h.ref_id), jsonb_build_array(
    jsonb_build_object('account', hold_account(h.org_id, h.currency), 'debit', h.amount_cents, 'credit', 0, 'org', h.org_id),
    jsonb_build_object('account', revenue_account(v_stream, h.currency), 'debit', 0, 'credit', v_amt),
    jsonb_build_object('account', wallet_account(h.org_id, h.currency), 'debit', 0, 'credit', h.amount_cents - v_amt, 'org', h.org_id)
  ) - (case when h.amount_cents = v_amt then 2 else 99 end), 'capture:' || p_hold, v_stream, 'wallet_hold', p_hold);
  update wallet_holds set status = 'captured', captured_cents = v_amt, stream = v_stream, closed_at = now() where id = p_hold;
  perform audit('wallet.capture', h.org_id, h.service, h.ref_type, h.ref_id, jsonb_build_object('status', 'open'),
                jsonb_build_object('hold_id', p_hold, 'captured_cents', v_amt, 'released_cents', h.amount_cents - v_amt));
end $function$;

revoke all on function public.capture_hold(uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.capture_hold(uuid, text, bigint) to service_role;

create or replace function public.create_escrow_hold_internal(
  p_org uuid,
  p_division uuid,
  p_service text,
  p_target_type text,
  p_target_id uuid,
  p_funding_method text,
  p_amount_cents bigint,
  p_currency text,
  p_idempotency_key text,
  p_checkout_id uuid default null::uuid
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing uuid;
  v_hold_id uuid;
  v_div uuid := payment_division_for_service(p_service, p_division);
  v_entity uuid := current_legal_entity_id(now());
  m public.payment_option_settings;
  v_rule text;
  v_days int;
  v_label text;
  v_milestones jsonb;
  v_order_id uuid := null;
  v_store_order_id uuid := null;
  v_doc_id uuid := null;
  v_pool_id uuid := null;
  v_ord public.orders;
  v_so public.store_orders;
  v_debit_acct uuid;
  v_j uuid;
  v_active_held bigint := 0;
begin
  select id into v_existing from public.escrow_holds where idempotency_key = p_idempotency_key;
  if v_existing is not null then return v_existing; end if;

  select * into m from public.payment_option_settings where service = p_service and option = 'payment_protection';
  if m.service is not null and not m.enabled then
    raise exception 'OPTION_DISABLED: Payment protection is not enabled for %', p_service;
  end if;

  v_rule := coalesce(m.release_rule, case p_service
    when 'dropship' then 'delivery_plus_days'
    when 'pools' then 'pool_close'
    when 'warehouse' then 'service_month_end'
    else 'milestones'
  end);
  v_days := coalesce(m.auto_release_days, 7);

  v_label := case v_rule
    when 'delivery_plus_days' then format('tracking shows delivered (+%s days dispute window)', v_days)
    when 'pool_close' then 'the MOQ pool closes successfully'
    when 'service_month_end' then 'the end of the service month'
    when 'customer_confirmation' then 'your delivery confirmation'
    else '30% at production start, 70% at QC passed and shipped'
  end;

  v_milestones := case v_rule
    when 'milestones' then jsonb_build_array(
      jsonb_build_object('key', 'production_start', 'label', '30% at production start', 'pct', 30, 'amount_cents', round(p_amount_cents * 0.30)::bigint, 'released_cents', 0),
      jsonb_build_object('key', 'qc_shipped', 'label', '70% at QC passed and shipped', 'pct', 70, 'amount_cents', p_amount_cents - round(p_amount_cents * 0.30)::bigint, 'released_cents', 0)
    )
    else jsonb_build_array(
      jsonb_build_object('key', 'full_release', 'label', '100% when ' || v_label, 'pct', 100, 'amount_cents', p_amount_cents, 'released_cents', 0)
    )
  end;

  if p_target_type = 'order' then
    select * into v_ord from public.orders where id = p_target_id for update;
    if v_ord.id is null or v_ord.org_id <> p_org then raise exception 'ORDER_NOT_FOUND'; end if;
    if p_amount_cents is null or p_amount_cents <= 0 then raise exception 'INVALID_AMOUNT'; end if;
    select coalesce(sum(e.amount_cents - e.released_cents - e.refunded_cents), 0)::bigint
      into v_active_held
      from public.escrow_holds e
     where e.order_id = v_ord.id
       and e.status in ('held', 'partially_released', 'disputed');
    if coalesce(v_ord.paid_cents, 0) + v_active_held + p_amount_cents > coalesce(v_ord.total_cents, 0) then
      raise exception 'AMOUNT_EXCEEDS_BALANCE: order has % paid and % held out of %', v_ord.paid_cents, v_active_held, v_ord.total_cents;
    end if;
    v_order_id := v_ord.id;
    v_div := coalesce(v_ord.division_id, v_div);
    v_entity := coalesce((select legal_entity_id from public.proforma_invoices where order_id = v_ord.id order by issued_at desc limit 1), v_entity);
  elsif p_target_type = 'dropship_order' then
    select * into v_so from public.store_orders where id = p_target_id for update;
    if v_so.id is null or v_so.org_id <> p_org then raise exception 'STORE_ORDER_NOT_FOUND'; end if;
    if v_so.cancelled_at is not null then raise exception 'ORDER_CANCELLED'; end if;
    if coalesce(v_so.kind, 'store') = 'sample' then raise exception 'SAMPLE_ORDER_NO_ESCROW: Sample orders pay directly from your wallet'; end if;
    if v_so.payment_state <> 'unpaid' then raise exception 'ORDER_ALREADY_PAID: store order % is already %', v_so.order_number, v_so.payment_state; end if;
    perform public.assert_dropship_new_activity(p_org);
    if v_so.total_cents is not null and p_amount_cents is distinct from v_so.total_cents then
      raise exception 'AMOUNT_MISMATCH: store order expects % cents, got % cents', v_so.total_cents, p_amount_cents;
    end if;
    v_store_order_id := v_so.id;
    v_div := division_id_of('DS');
  elsif p_target_type = 'proforma' then
    v_doc_id := p_target_id;
    select order_id, legal_entity_id into v_order_id, v_entity from public.documents where id = p_target_id;
    v_entity := coalesce(v_entity, current_legal_entity_id(now()));
  elsif p_target_type = 'pool_pledge' then
    select pool_id, order_id into v_pool_id, v_order_id from public.pool_pledges where id = p_target_id;
  end if;

  if p_service = 'dropship' or p_target_type = 'dropship_order' then
    perform public.assert_org_kyc_verified(p_org, 'pay for Dropship orders with Payment protection');
  end if;

  if p_funding_method = 'wallet' then
    perform public.assert_wallet_debit_allowed();
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, p_currency)));
    if wallet_available(p_org, p_currency) < p_amount_cents then
      raise exception 'WALLET_INSUFFICIENT: available % needed %', wallet_available(p_org, p_currency), p_amount_cents;
    end if;
    v_debit_acct := wallet_account(p_org, p_currency);
  else
    v_debit_acct := cash_account(p_currency);
  end if;

  insert into public.escrow_holds (
    org_id, division_id, legal_entity_id, service, target_type, target_id, order_id, store_order_id, document_id, pool_id,
    checkout_id, funding_method, amount_cents, currency, release_rule, milestone_label,
    milestones, auto_release_days, status, idempotency_key, created_by
  )
  values (
    p_org, v_div, v_entity, p_service, p_target_type, p_target_id, v_order_id, v_store_order_id, v_doc_id, v_pool_id,
    p_checkout_id, p_funding_method, p_amount_cents, upper(p_currency)::char(3), v_rule, v_label,
    v_milestones, v_days, 'held', p_idempotency_key, auth.uid()
  )
  returning id into v_hold_id;

  v_j := post_journal(
    'Held (payment protection) · ' || p_service || ' · ' || coalesce(v_so.order_number, p_target_id::text),
    jsonb_build_array(
      jsonb_build_object('account', v_debit_acct, 'debit', p_amount_cents, 'credit', 0, 'org', case when p_funding_method = 'wallet' then p_org::text else '' end),
      jsonb_build_object('account', protection_hold_account(p_org, p_currency), 'debit', 0, 'credit', p_amount_cents, 'org', p_org)
    ),
    'escrow-hold:' || v_hold_id::text, 'hold', 'wallet_hold', v_hold_id
  );
  update public.journals set division_id = v_div where id = v_j;
  update public.ledger_entries set division_id = v_div where journal_id = v_j;
  update public.escrow_holds set hold_journal_id = v_j where id = v_hold_id;

  insert into public.escrow_hold_events (hold_id, org_id, step, title, body, amount_cents, actor_id)
  values
    (v_hold_id, p_org, 'paid', 'Paid upfront', 'Payment received via ' || replace(p_funding_method, '_', ' '), p_amount_cents, auth.uid()),
    (v_hold_id, p_org, 'held', 'Held under Payment protection', 'We hold your payment until ' || v_label, p_amount_cents, auth.uid());

  if v_order_id is not null then
    update public.orders
       set payment_option = 'payment_protection',
           status = case when status in ('pi_issued', 'deposit_pending') then 'confirmed'::order_status else status end
     where id = v_order_id;
    insert into public.order_events (order_id, org_id, kind, title, body, created_by)
    values (v_order_id, p_org, 'payment', 'Payment protection active', 'Paid & held until ' || v_label, auth.uid());
  elsif v_store_order_id is not null then
    perform public.mark_store_order_paid(v_store_order_id, null, v_hold_id);
  end if;

  perform write_audit(
    'payment_protection.held', 'escrow_holds', v_hold_id::text,
    jsonb_build_object('org_id', p_org, 'service', p_service, 'target_type', p_target_type, 'target_id', p_target_id,
                       'order_id', v_order_id, 'store_order_id', v_store_order_id, 'amount_cents', p_amount_cents,
                       'funding_method', p_funding_method, 'release_rule', v_rule, 'legal_entity_id', v_entity)
  );
  return v_hold_id;
end $function$;

revoke all on function public.create_escrow_hold_internal(uuid, uuid, text, text, uuid, text, bigint, text, text, uuid) from public, anon, authenticated;
grant execute on function public.create_escrow_hold_internal(uuid, uuid, text, text, uuid, text, bigint, text, text, uuid) to service_role;

create or replace function public.ds_order_charge_core(
  p_so uuid,
  p_option text,
  p_mode text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  so public.store_orders;
  x public.dropship_order_intake;
  st public.dropship_order_settings;
  v_div uuid := division_id_of('DS');
  v_entity uuid := current_legal_entity_id(now());
  v_opt text;
  v_amt bigint;
  v_sub bigint;
  v_vat bigint;
  v_avail bigint;
  v_inv jsonb;
  v_inv_id uuid;
  v_inv_no text;
  v_j uuid;
  v_hold uuid;
  v_res jsonb;
  v_net int;
  v_due timestamptz;
  v_entries jsonb;
begin
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND: This order was not found.'; end if;
  if coalesce(so.kind, 'store') = 'sample' then raise exception 'SAMPLE_ORDER: Sample orders are paid when they are placed.'; end if;
  select * into x from public.dropship_order_intake where store_order_id = so.id for update;
  if x.store_order_id is null then
    insert into public.dropship_order_intake (store_order_id, org_id, channel, payment_due_at)
    values (so.id, so.org_id, so.channel, so.created_at + make_interval(days => public.ds_order_expiry_days()))
    returning * into x;
  end if;
  if so.payment_state <> 'unpaid' then
    return jsonb_build_object('ok', true, 'already_paid', true, 'store_order_id', so.id, 'order_number', so.order_number, 'payment_state', so.payment_state);
  end if;
  if x.expired_at is not null then raise exception 'ORDER_EXPIRED: The payment window ended, so this order went back to your store and was not charged.'; end if;
  if so.cancelled_at is not null then raise exception 'ORDER_CANCELLED: This order is cancelled.'; end if;
  perform public.assert_dropship_new_activity(so.org_id);
  perform public.assert_org_kyc_verified(so.org_id, 'pay for Dropship orders');
  if x.hold_code = 'address' then raise exception 'ADDRESS_PROBLEM: Fix the delivery address first. %', coalesce(x.address_issue, ''); end if;
  if x.hold_code = 'high_risk' and p_mode <> 'merchant' then
    raise exception 'HIGH_RISK: This order is on hold as high risk. Check it in your store, then choose Charge and ship or Cancel.';
  end if;
  if public.ds_order_stock_short(so.id) then
    if x.hold_code is distinct from 'stock_shortage' then
      perform public.ds_order_set_hold(so.id, 'stock_shortage', 'Not enough stock for this order right now. It is not charged; Octopus tells you when it is back.');
    end if;
    raise exception 'STOCK_SHORT: Not enough stock for this order right now, so it was not charged.';
  end if;

  select * into st from public.dropship_order_settings where org_id = so.org_id;
  v_opt := coalesce(nullif(btrim(coalesce(p_option, '')), ''), st.payment_mode, 'wallet');
  if v_opt not in ('wallet', 'protection', 'pay_later') then raise exception 'INVALID_INPUT: Choose how to pay.'; end if;
  if v_opt = 'pay_later' and not public.ds_order_pay_later_ok(so.org_id) then
    if nullif(btrim(coalesce(p_option, '')), '') is not null then raise exception 'OPTION_UNAVAILABLE: This payment option is not available.'; end if;
    v_opt := 'wallet';
  end if;
  v_amt := so.total_cents;
  v_vat := coalesce(so.vat_cents, 0);
  v_sub := coalesce(so.subtotal_cents, greatest(0::bigint, v_amt - v_vat));

  if v_opt in ('wallet', 'protection') then
    perform public.assert_wallet_debit_allowed();
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || so.org_id, 'USD')));
    v_avail := wallet_available(so.org_id, 'USD');
    if v_avail < v_amt then
      update public.dropship_order_intake set last_charge_error = 'WALLET_INSUFFICIENT', updated_at = now() where store_order_id = so.id;
      if p_mode = 'auto' and not exists (select 1 from public.dropship_order_events e where e.store_order_id = so.id and e.kind = 'awaiting_funds') then
        perform public.ds_order_event(so.id, so.org_id, 'awaiting_funds', 'Waiting for payment',
          format('Your wallet has %s; this order needs %s. It waits until %s, then goes back to your store unfulfilled.',
                 public.ds_order_usd(v_avail), public.ds_order_usd(v_amt), to_char(x.payment_due_at at time zone 'UTC', 'DD Mon YYYY')), v_amt);
      end if;
      return jsonb_build_object('ok', false, 'code', 'WALLET_INSUFFICIENT', 'store_order_id', so.id, 'order_number', so.order_number,
        'available_cents', v_avail, 'needed_cents', v_amt, 'payment_due_at', x.payment_due_at,
        'message', format('Not enough in your wallet: you have %s and this order needs %s. Add funds; the order waits until %s.',
                          public.ds_order_usd(v_avail), public.ds_order_usd(v_amt), to_char(x.payment_due_at at time zone 'UTC', 'DD Mon YYYY')));
    end if;
  end if;

  if x.hold_code is not null then
    perform public.ds_order_set_hold(so.id, null, case when x.hold_code = 'high_risk' then 'You checked the order and chose Charge and ship.' else null end);
  end if;

  if v_opt = 'protection' then
    v_hold := public.create_escrow_hold_internal(so.org_id, v_div, 'dropship', 'dropship_order', so.id, 'wallet', v_amt, 'USD', 'ds-prot:' || so.id::text, null);
    select hold_journal_id into v_j from public.escrow_holds where id = v_hold;
  else
    if v_opt = 'pay_later' then
      perform set_config('octopus.in_ds_order_charge_core', so.id::text, true);
      v_res := public.checkout_pay_later(so.org_id, 'dropship', 'dropship_order', so.id, v_amt, 'USD', 'ds-paylater:' || so.id::text);
      perform set_config('octopus.in_ds_order_charge_core', '', true);
      v_net := coalesce((v_res ->> 'net_days')::int, 30);
      v_due := now() + make_interval(days => v_net);
    end if;

    v_inv := public.ds_issue_store_order_invoice(
      so.id, v_opt, v_amt, case when v_opt = 'wallet' then v_amt else 0 end, v_entity, v_due, v_net, 'USD'
    );
    v_inv_id := (v_inv ->> 'invoice_id')::uuid;
    v_inv_no := v_inv ->> 'invoice_number';

    if v_opt = 'wallet' then
      v_entries := jsonb_build_array(
        jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', v_amt, 'credit', 0, 'org', so.org_id),
        jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', 0, 'credit', v_sub)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat));
      end if;
      v_j := post_journal('Dropship order ' || so.order_number || ' · ' || v_inv_no || ' · paid from wallet', v_entries, 'ds-charge:' || so.id::text, 'dropship', 'store_order', so.id);
    else
      v_entries := jsonb_build_array(
        jsonb_build_object('account', receivable_account(so.org_id, 'USD'), 'debit', v_amt, 'credit', 0, 'org', so.org_id),
        jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', 0, 'credit', v_sub)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat));
      end if;
      v_j := post_journal('Dropship order ' || so.order_number || ' · ' || v_inv_no || ' · pay later (Net ' || v_net || ')', v_entries, 'ds-paylater-ar:' || so.id::text, 'dropship', 'store_order', so.id);
      update public.credit_reservations set status = 'invoiced', invoice_id = v_inv_id, invoiced_at = now()
       where id = (v_res ->> 'reservation_id')::uuid and status = 'reserved';
    end if;
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    perform public.mark_store_order_paid(so.id, null, null);
  end if;

  perform public.ds_finalize_store_order_charge(so.id, v_opt, v_amt, v_j, v_inv_id, v_inv_no, v_entity, v_due);
  select * into so from public.store_orders where id = so.id;

  perform write_audit('ds_order.charged', 'store_orders', so.id::text,
    jsonb_build_object('org_id', so.org_id, 'order_number', so.order_number, 'option', v_opt, 'subtotal_cents', v_sub, 'vat_cents', v_vat,
                       'amount_cents', v_amt, 'invoice', v_inv_no, 'journal_id', v_j, 'hold_id', v_hold, 'mode', p_mode, 'legal_entity_id', v_entity));
  return jsonb_build_object('ok', true, 'store_order_id', so.id, 'order_number', so.order_number, 'option', v_opt,
    'subtotal_cents', v_sub, 'vat_cents', v_vat, 'amount_cents', v_amt,
    'invoice_number', v_inv_no, 'payment_state', so.payment_state, 'merchant_status', so.merchant_status);
end $function$;

revoke all on function public.ds_order_charge_core(uuid, text, text) from public, anon, authenticated;
grant execute on function public.ds_order_charge_core(uuid, text, text) to service_role;

create or replace function public.ds_order_autopay_waiting()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  o record;
  r record;
  v jsonb;
  n int := 0;
begin
  for o in
    select distinct so.org_id
      from public.store_orders so join public.dropship_order_intake x on x.store_order_id = so.id
      join public.company_services cs on cs.org_id = so.org_id and cs.service = 'dropship' and cs.status = 'on'
      join public.organizations org on org.id = so.org_id and org.kyc_status = 'verified'::public.kyc_status
     where so.payment_state = 'unpaid' and so.cancelled_at is null and x.expired_at is null and x.hold_code is null and so.total_cents is not null
       and not exists (select 1 from public.dropship_order_settings s where s.org_id = so.org_id and not s.auto_pay)
  loop
    for r in
      select so.id from public.store_orders so join public.dropship_order_intake x on x.store_order_id = so.id
       where so.org_id = o.org_id and so.payment_state = 'unpaid' and so.cancelled_at is null and x.expired_at is null and x.hold_code is null and so.total_cents is not null
       order by so.created_at, so.order_number
    loop
      begin
        v := public.ds_order_charge_core(r.id, null, 'auto');
      exception when others then
        v := public.ds_order_err(sqlerrm);
      end;
      if coalesce((v ->> 'ok')::boolean, false) then n := n + 1;
      elsif (v ->> 'code') in ('WALLET_INSUFFICIENT', 'WALLET_DISABLED', 'DEBITS_PAUSED') then exit;
      end if;
    end loop;
  end loop;
  return n;
end $function$;

revoke all on function public.ds_order_autopay_waiting() from public, anon, authenticated;
grant execute on function public.ds_order_autopay_waiting() to service_role;

create or replace function public.create_dropship_sample_order(
  p_variant_id uuid,
  p_qty integer,
  p_destination_country text,
  p_shipping_method text,
  p_buyer_name text,
  p_buyer_phone text,
  p_shipping_address jsonb,
  p_idempotency_key text,
  p_incoterm text default null::text,
  p_is_test boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_country char(2) := upper(btrim(coalesce(p_destination_country, '')))::char(2);
  v_method text := lower(btrim(coalesce(p_shipping_method, '')));
  v_idem text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_route public.dropship_routes;
  v_incoterm text;
  v_existing public.store_orders;
  v_sellable integer;
  v_lines jsonb;
  v_quote jsonb;
  v_sub_cents bigint;
  v_total_cents bigint;
  v_spendable_cash bigint;
  v_unit_prod bigint;
  v_var_label text;
  v_order_id uuid;
  v_order_no text;
  v_journal_id uuid;
  v_entity uuid := current_legal_entity_id(now());
  v_vat record;
  v_entries jsonb;
begin
  v_org := public.assert_dropship_new_activity();
  perform public.assert_org_kyc_verified(v_org, 'place Dropship sample orders');

  if p_qty is null or p_qty < 1 or p_qty > 3 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SAMPLE_QTY', 'message', 'Sample quantity must be between 1 and 3 per product.');
  end if;
  if btrim(coalesce(p_buyer_name, '')) = '' then
    return jsonb_build_object('ok', false, 'code', 'BUYER_NAME_REQUIRED', 'message', 'Enter the recipient full name.');
  end if;
  if p_shipping_address is null or jsonb_typeof(p_shipping_address) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'ADDRESS_REQUIRED', 'message', 'Enter a shipping address.');
  end if;
  if v_idem is null then
    return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_REQUIRED', 'message', 'Missing idempotency key.');
  end if;

  perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || v_org::text, 'USD')));

  select * into v_existing from public.store_orders where org_id = v_org and kind = 'sample' and channel = 'manual' and external_order_id = v_idem limit 1;
  if v_existing.id is not null then
    return jsonb_build_object(
      'ok', true, 'idempotent', true, 'store_order_id', v_existing.id, 'order_number', v_existing.order_number,
      'kind', v_existing.kind, 'merchant_status', v_existing.merchant_status, 'payment_state', v_existing.payment_state,
      'subtotal_cents', v_existing.subtotal_cents, 'vat_cents', v_existing.vat_cents, 'total_cents', v_existing.total_cents
    );
  end if;

  perform public.assert_wallet_debit_allowed();

  select * into v_var from public.dropship_variants where id = p_variant_id;
  if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Selected variant not found.'); end if;

  select * into v_prod from public.dropship_products where id = v_var.product_id;
  if v_prod.id is null or v_prod.status <> 'active'
     or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org)
     or not public.dropship_product_supplier_eligible(v_prod) then
    return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'This product is not available.');
  end if;

  -- Lock warehouse stock row for fast_ship variants and refuse out-of-stock samples BEFORE debiting wallet
  if v_prod.fulfilment_type = 'fast_ship' then
    perform 1
      from public.warehouse_stock
     where warehouse_id = public.default_warehouse_code() and item_id = v_var.item_id
       for update;
  end if;
  v_sellable := public.ds_variant_sellable_qty(p_variant_id);
  if v_sellable is not null and v_sellable < p_qty then
    return jsonb_build_object(
      'ok', false, 'code', 'STOCK_SHORT', 'available_qty', v_sellable, 'requested_qty', p_qty,
      'message', 'Not enough stock for this sample order right now.'
    );
  end if;

  select * into v_route from public.dropship_routes r
   where r.product_id = v_prod.id and r.destination_country = v_country and r.shipping_method = v_method and r.is_active limit 1;
  if v_route.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ROUTE', 'message', 'No active shipping route for this country and method.');
  end if;

  v_incoterm := upper(btrim(coalesce(nullif(btrim(coalesce(p_incoterm, '')), ''), v_route.incoterm, 'DDP')));
  v_lines := jsonb_build_array(jsonb_build_object('variant_id', p_variant_id, 'qty', p_qty));
  v_quote := public.get_dropship_order_quote(v_lines, v_country, v_method, v_incoterm, 'USD', null, 'order');
  if not coalesce((v_quote ->> 'ok')::boolean, false) then return v_quote; end if;

  v_sub_cents := (v_quote ->> 'total_cents')::bigint;
  select * into v_vat from public.compute_uae_vat(v_entity, v_org, v_sub_cents);
  v_total_cents := v_vat.total_cents;
  v_spendable_cash := public.wallet_available(v_org, 'USD');

  if v_spendable_cash < v_total_cents then
    return jsonb_build_object(
      'ok', false, 'code', 'WALLET_INSUFFICIENT', 'wallet_balance_cents', greatest(0, v_spendable_cash),
      'required_cents', v_total_cents, 'shortfall_cents', v_total_cents - greatest(0, v_spendable_cash),
      'message', 'Not enough in your wallet'
    );
  end if;

  insert into public.store_orders (
    org_id, kind, channel, external_order_id, external_order_name, buyer_name, buyer_phone, shipping_address,
    destination_country, buyer_currency, fx_rate_to_usd, shipping_method, incoterm, billed_weight_g,
    product_cents, processing_cents, shipping_cents,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents,
    shipping_rate_card_id, fee_version_id,
    payment_state, merchant_status, staff_stage, is_test, created_by
  ) values (
    v_org, 'sample', 'manual', v_idem, 'SAMPLE · ' || v_prod.model_no, btrim(p_buyer_name), nullif(btrim(coalesce(p_buyer_phone, '')), ''), p_shipping_address,
    v_country, 'USD', null, v_method, v_incoterm, (v_quote ->> 'billed_weight_g')::int,
    (v_quote ->> 'product_cents')::bigint, (v_quote ->> 'processing_cents')::bigint, (v_quote ->> 'shipping_cents')::bigint,
    v_sub_cents, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label, v_total_cents,
    (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid, (v_quote -> 'version_ids' ->> 'fee_version_id')::uuid,
    'paid', 'processing', 'paid_to_assign', coalesce(p_is_test, false), v_uid
  )
  returning id, order_number into v_order_id, v_order_no;

  if (v_quote -> 'version_ids' ->> 'shipping_rate_card_id') is not null then
    update public.shipping_rate_cards set used_count = used_count + 1 where id = (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid;
  end if;

  v_unit_prod := ((v_quote ->> 'product_cents')::bigint / p_qty::bigint);
  select string_agg(value, ' / ') into v_var_label from jsonb_each_text(coalesce(v_var.options, '{}'::jsonb));

  insert into public.store_order_items (
    store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label,
    fulfilment_type, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents
  ) values (
    v_order_id, v_prod.id, v_var.id, v_var.item_id, v_var.model_no, v_prod.title, v_var_label,
    v_prod.fulfilment_type, p_qty, v_unit_prod, (v_quote ->> 'product_cents')::bigint, v_unit_prod, (v_quote ->> 'product_cents')::bigint
  );

  if v_total_cents > 0 then
    v_entries := jsonb_build_array(
      jsonb_build_object('account', public.wallet_account(v_org, 'USD'), 'debit', v_total_cents, 'credit', 0, 'org', v_org),
      jsonb_build_object('account', public.revenue_account('dropship_samples', 'USD'), 'debit', 0, 'credit', v_sub_cents)
    );
    if coalesce(v_vat.vat_cents, 0) > 0 then
      v_entries := v_entries || jsonb_build_array(
        jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat.vat_cents)
      );
    end if;
    v_journal_id := public.post_journal('Dropship sample order ' || v_order_no, v_entries, 'dropship_sample:' || v_order_id::text, 'dropship', 'store_order', v_order_id);
  end if;

  perform public.emit_dropship_domain_event('store_order.paid', 'store_order', v_order_id, 'store_order:' || v_order_id::text || ':paid',
    jsonb_build_object('store_order_id', v_order_id, 'order_number', v_order_no, 'kind', 'sample'), division_id_of('DS'), false);
  perform public.process_dropship_domain_events(25);
  select * into v_existing from public.store_orders where id = v_order_id;

  perform write_audit('dropship.sample_order_paid', 'store_orders', v_order_id::text,
    jsonb_build_object('order_number', v_order_no, 'kind', 'sample', 'subtotal_cents', v_sub_cents, 'vat_cents', coalesce(v_vat.vat_cents, 0), 'total_cents', v_total_cents, 'journal_id', v_journal_id));

  return jsonb_build_object(
    'ok', true, 'idempotent', false, 'store_order_id', v_order_id, 'order_number', v_order_no, 'kind', 'sample',
    'payment_state', v_existing.payment_state, 'merchant_status', v_existing.merchant_status,
    'subtotal_cents', v_sub_cents, 'vat_cents', coalesce(v_vat.vat_cents, 0), 'vat_label', v_vat.vat_label, 'total_cents', v_total_cents,
    'quote', v_quote || public.uae_vat_json(v_entity, v_sub_cents, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label)
                     || jsonb_build_object('total_cents', v_total_cents)
  );
end $function$;

revoke all on function public.create_dropship_sample_order(uuid, integer, text, text, text, text, jsonb, text, text, boolean) from public, anon;
grant execute on function public.create_dropship_sample_order(uuid, integer, text, text, text, text, jsonb, text, text, boolean) to authenticated, service_role;

create or replace function public.ds_billing_charge(p_org uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  s public.saas_billing_settings;
  sub public.dropship_plan_subscriptions;
  p public.dropship_plans;
  v_div uuid := division_id_of('DS');
  v_entity uuid := current_legal_entity_id(now());
  v_vat record;
  v_total bigint;
  v_start timestamptz;
  v_end timestamptz;
  v_avail bigint;
  v_charge uuid;
  v_inv uuid;
  v_no text;
  v_j uuid;
  v_desc text;
  v_entries jsonb;
begin
  select * into s from public.saas_billing_settings where id = 1;
  select * into sub from public.dropship_plan_subscriptions where org_id = p_org for update;
  if not coalesce(s.enabled, false) or sub.org_id is null then return jsonb_build_object('ok', false, 'code', 'BILLING_OFF'); end if;
  if sub.status in ('free', 'free_forever', 'cancelled') then return jsonb_build_object('ok', false, 'code', 'NOTHING_TO_CHARGE'); end if;
  if sub.plan_code is null or sub.plan_approved_at is null then return jsonb_build_object('ok', false, 'code', 'PLAN_NOT_APPROVED'); end if;
  if exists (select 1 from public.store_connections c where c.org_id = p_org and c.status = 'active') then
    return jsonb_build_object('ok', false, 'code', 'SHOPIFY_BILLING', 'message', 'Billed through Shopify once your store is connected.');
  end if;
  if not exists (select 1 from public.organizations o where o.id = p_org and o.kyc_status = 'verified'::public.kyc_status) then
    return jsonb_build_object('ok', false, 'code', 'KYC_NOT_VERIFIED', 'message', 'Complete company verification (KYC) first to pay for your Dropship plan.');
  end if;
  select * into p from public.dropship_plans where code = sub.plan_code;
  if p.price_cents is null then return jsonb_build_object('ok', false, 'code', 'PRICE_NOT_SET'); end if;

  v_start := case
    when sub.status = 'trial' then least(coalesce(sub.trial_ends_at, now()), now())
    when sub.status = 'active' and sub.current_period_end is not null then sub.current_period_end
    else now() end;
  v_start := date_trunc('second', v_start);
  if sub.status = 'active' and sub.current_period_end is not null and sub.current_period_end > now() then
    return jsonb_build_object('ok', true, 'already_paid', true, 'period_end', sub.current_period_end);
  end if;
  v_end := v_start + interval '1 month';
  if exists (select 1 from public.dropship_plan_charges c where c.org_id = p_org and c.period_start = v_start) then
    return jsonb_build_object('ok', true, 'already_paid', true);
  end if;

  perform public.assert_wallet_debit_allowed();

  select * into v_vat from public.compute_uae_vat(v_entity, p_org, p.price_cents);
  v_total := v_vat.total_cents;

  perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, 'USD')));
  v_avail := wallet_available(p_org, 'USD');
  if v_avail < v_total then
    update public.dropship_plan_subscriptions
       set last_charge_error = 'WALLET_INSUFFICIENT',
           status = case when status in ('grace', 'paused') then status else 'grace' end,
           grace_ends_at = case when status in ('grace', 'paused') then grace_ends_at else now() + make_interval(days => s.grace_days) end,
           updated_at = now()
     where org_id = p_org returning * into sub;
    perform ds_notify(p_org, null, 'Plan fee not paid: add funds',
      format('Your %s plan costs %s a month and your wallet has %s. Add funds before %s; after that new pushes pause. Paid orders keep shipping.',
             p.name, ds12_usd(v_total), ds12_usd(v_avail), to_char(coalesce(sub.grace_ends_at, now()) at time zone 'UTC', 'DD Mon YYYY')),
      '/account/dropship/wallet#add-funds', 'ds-plan-unpaid:' || p_org::text || ':' || to_char(coalesce(sub.grace_ends_at, v_start), 'YYYYMMDD'));
    return jsonb_build_object('ok', false, 'code', 'WALLET_INSUFFICIENT', 'available_cents', v_avail, 'needed_cents', v_total,
      'message', format('Not enough in your wallet: you have %s and the plan costs %s.', ds12_usd(v_avail), ds12_usd(v_total)));
  end if;

  insert into public.dropship_plan_charges (org_id, plan_code, period_start, period_end, amount_cents, legal_entity_id)
  values (p_org, p.code, v_start, v_end, v_total, v_entity) returning id into v_charge;
  v_no := next_document_number('invoice', v_div, now(), v_entity);
  v_desc := format('Octopus Dropship plan · %s · %s – %s', p.name, to_char(v_start at time zone 'UTC', 'DD Mon YYYY'), to_char(v_end at time zone 'UTC', 'DD Mon YYYY'));
  insert into public.documents (
    org_id, division_id, legal_entity_id, doc_type, number,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency, status, payment_option, data
  )
  values (
    p_org, v_div, v_entity, 'commercial_invoice', v_no,
    p.price_cents, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total, v_total, 'USD', 'paid', 'pay_now',
    jsonb_build_object('service', 'dropship', 'kind', 'plan_fee', 'title', v_desc, 'plan_code', p.code, 'plan_name', p.name,
                       'period_start', v_start, 'period_end', v_end, 'payment_option', 'wallet', 'plan_charge_id', v_charge)
      || public.uae_vat_json(v_entity, p.price_cents, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
  )
  returning id into v_inv;
  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  values (v_inv, 'dropship', v_desc, 1, p.price_cents, p.price_cents, 'dropship_plan_charge', v_charge::text);
  if v_vat.vat_cents > 0 then
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_inv, 'dropship', coalesce(v_vat.vat_label, 'UAE VAT (5%)'), 1, v_vat.vat_cents, v_vat.vat_cents, 'vat', v_charge::text);
  end if;

  v_entries := jsonb_build_array(
    jsonb_build_object('account', wallet_account(p_org, 'USD'), 'debit', v_total, 'credit', 0, 'org', p_org),
    jsonb_build_object('account', revenue_account('service_fees', 'USD'), 'debit', 0, 'credit', p.price_cents)
  );
  if v_vat.vat_cents > 0 then
    v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat.vat_cents));
  end if;
  v_j := post_journal(v_desc || ' · ' || v_no || ' · paid from wallet', v_entries,
    'ds-plan:' || p_org::text || ':' || to_char(v_start at time zone 'UTC', 'YYYYMMDDHH24MISS'), 'dropship', 'dropship_plan_charge', v_charge);
  update public.journals set division_id = v_div where id = v_j;
  update public.ledger_entries set division_id = v_div where journal_id = v_j;
  update public.dropship_plan_charges set journal_id = v_j, invoice_id = v_inv where id = v_charge;
  update public.dropship_plan_subscriptions
     set status = 'active', channel = 'wallet', current_period_start = v_start, current_period_end = v_end,
         grace_ends_at = null, paused_at = null, last_charge_error = null, updated_at = now()
   where org_id = p_org;
  perform ds_notify(p_org, null, format('Plan invoice %s: %s', v_no, ds12_usd(v_total)),
    format('%s paid from your wallet. It is on your weekly statement.', v_desc), '/account/dropship/billing', 'ds-plan-paid:' || v_charge::text);
  perform write_audit('ds_plan.charged', 'dropship_plan_charges', v_charge::text,
    jsonb_build_object('org_id', p_org, 'plan', p.code, 'subtotal_cents', p.price_cents, 'vat_cents', v_vat.vat_cents, 'amount_cents', v_total, 'invoice', v_no, 'journal_id', v_j,
                       'period_start', v_start, 'period_end', v_end, 'legal_entity_id', v_entity));
  return jsonb_build_object('ok', true, 'invoice_number', v_no, 'invoice_id', v_inv, 'subtotal_cents', p.price_cents, 'vat_cents', v_vat.vat_cents, 'amount_cents', v_total, 'period_start', v_start, 'period_end', v_end);
end $function$;

revoke all on function public.ds_billing_charge(uuid) from public, anon, authenticated;
grant execute on function public.ds_billing_charge(uuid) to service_role;

create or replace function public.ds_billing_jobs()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  s public.saas_billing_settings;
  r record;
  v jsonb;
  v_started int := 0;
  v_charged int := 0;
  v_failed int := 0;
  v_grace int := 0;
  v_paused int := 0;
  v_reminders int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('cron:ds_billing_jobs')) then
    return jsonb_build_object('skipped', true, 'reason', 'lock_held');
  end if;
  select * into s from public.saas_billing_settings where id = 1;
  if not s.enabled and s.scheduled_start is not null and s.scheduled_start <= now() and s.pending_enabled is null and s.approved_by is not null then
    perform set_config('octopus.saas_switch', 'on', true);
    update public.saas_billing_settings set enabled = true, enabled_at = now(), scheduled_start = null, updated_at = now() where id = 1;
    perform set_config('octopus.saas_switch', '', true);
    perform write_audit('saas_billing.started_on_date', 'saas_billing_settings', '1', jsonb_build_object('at', now()));
    select * into s from public.saas_billing_settings where id = 1;
  end if;
  if not s.enabled then
    return jsonb_build_object('enabled', false);
  end if;
  -- every Dropship merchant has a plan period while fees are on (new merchants: first run after activation, or when they pick)
  for r in select cs.org_id from public.company_services cs
            where cs.service = 'dropship' and cs.status in ('on', 'paused')
              and not exists (select 1 from public.dropship_plan_subscriptions x where x.org_id = cs.org_id) loop
    perform ds_billing_ensure(r.org_id);
    v_started := v_started + 1;
  end loop;

  for r in select x.* from public.dropship_plan_subscriptions x
            where x.status in ('trial', 'active', 'grace', 'paused')
              and not exists (select 1 from public.store_connections c where c.org_id = x.org_id and c.status = 'active')
            order by x.org_id loop
    if r.status = 'trial' and r.trial_ends_at > now() then
      if r.trial_ends_at - now() <= interval '7 days' and r.plan_approved_at is null then
        perform ds_notify(r.org_id, null,
          format('Free trial: %s days left', greatest(1, ceil(extract(epoch from (r.trial_ends_at - now())) / 86400.0))::int),
          format('Choose and approve your plan before %s to keep pushing products. Nothing is charged before then.', to_char(r.trial_ends_at at time zone 'UTC', 'DD Mon YYYY')),
          '/account/dropship/billing',
          'ds-plan-trial-' || case when r.trial_ends_at - now() <= interval '2 days' then '2' else '7' end || ':' || r.org_id::text || ':' || to_char(r.trial_ends_at, 'YYYYMMDD'));
        v_reminders := v_reminders + 1;
      end if;
    elsif r.status = 'trial' then
      if r.plan_approved_at is not null and r.plan_code is not null then
        begin
          v := ds_billing_charge(r.org_id);
        exception when others then
          v := public.ds_order_err(sqlerrm);
        end;
        if coalesce((v ->> 'ok')::boolean, false) then v_charged := v_charged + 1; else v_failed := v_failed + 1; end if;
      else
        update public.dropship_plan_subscriptions
           set status = 'grace', grace_ends_at = r.trial_ends_at + make_interval(days => s.grace_days), updated_at = now()
         where org_id = r.org_id;
        perform ds_notify(r.org_id, null, 'Approve your plan to keep pushing',
          format('Your free trial ended. New pushes pause on %s. Paid orders keep shipping.', to_char((r.trial_ends_at + make_interval(days => s.grace_days)) at time zone 'UTC', 'DD Mon YYYY')),
          '/account/dropship/billing', 'ds-plan-grace:' || r.org_id::text || ':' || to_char(r.trial_ends_at, 'YYYYMMDD'));
        v_grace := v_grace + 1;
      end if;
    elsif r.status = 'active' and r.current_period_end is not null and r.current_period_end <= now() then
      begin
        v := ds_billing_charge(r.org_id);
      exception when others then
        v := public.ds_order_err(sqlerrm);
      end;
      if coalesce((v ->> 'ok')::boolean, false) then v_charged := v_charged + 1; else v_failed := v_failed + 1; end if;
    elsif r.status in ('grace', 'paused') then
      if r.plan_approved_at is not null and r.plan_code is not null then
        -- funds may have arrived: try again (a failed retry changes nothing; the notice is de-duplicated per grace period)
        begin
          v := ds_billing_charge(r.org_id);
        exception when others then
          v := public.ds_order_err(sqlerrm);
        end;
        if coalesce((v ->> 'ok')::boolean, false) then v_charged := v_charged + 1; continue; end if;
        if (v ->> 'code') in ('DEBITS_PAUSED', 'WALLET_DISABLED') then v_failed := v_failed + 1; continue; end if;
      end if;
      if r.status = 'grace' and r.grace_ends_at is not null and r.grace_ends_at <= now() then
        update public.dropship_plan_subscriptions set status = 'paused', paused_at = now(), updated_at = now() where org_id = r.org_id;
        perform ds_notify(r.org_id, null, 'New pushes are paused',
          'Your plan is not approved or paid, so new pushes are paused. Paid orders keep shipping. Approve your plan in Plan and billing to continue.',
          '/account/dropship/billing', 'ds-plan-paused:' || r.org_id::text || ':' || to_char(now(), 'YYYYMMDD'));
        perform write_audit('ds_plan.paused', 'dropship_plan_subscriptions', r.org_id::text, jsonb_build_object('org_id', r.org_id));
        v_paused := v_paused + 1;
      end if;
    end if;
  end loop;

  -- orders per month: never stops an order; one notice per month at 100 %
  for r in select x.org_id, p.orders_month_limit lim, p.name
             from public.dropship_plan_subscriptions x join public.dropship_plans p on p.code = x.plan_code
            where x.status in ('trial', 'active', 'grace', 'paused') and p.orders_month_limit is not null
              and x.orders_limit_month is distinct from date_trunc('month', now())::date loop
    if (select count(*) from public.store_orders so where so.org_id = r.org_id and coalesce(so.kind, 'store') = 'store'
          and so.created_at >= date_trunc('month', now())) >= r.lim then
      update public.dropship_plan_subscriptions set orders_limit_month = date_trunc('month', now())::date, updated_at = now() where org_id = r.org_id;
      perform ds_notify(r.org_id, null, format('Orders this month reached your %s plan (%s)', r.name, r.lim),
        'Orders keep coming in and shipping. Consider a bigger plan in Plan and billing.', '/account/dropship/billing',
        'ds-plan-orders:' || r.org_id::text || ':' || to_char(now(), 'YYYYMM'));
    end if;
  end loop;
  return jsonb_build_object('enabled', true, 'started', v_started, 'charged', v_charged, 'failed', v_failed, 'grace', v_grace,
                            'paused', v_paused, 'reminders', v_reminders);
end $function$;

revoke all on function public.ds_billing_jobs() from public, anon, authenticated;
grant execute on function public.ds_billing_jobs() to service_role;

create or replace function public.ds10_reweigh_decide(p_so uuid, p_decision text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  so public.store_orders;
  v jsonb;
  v_dec text := lower(btrim(coalesce(p_decision, '')));
  v_sub bigint;
  v_amt bigint;
  v_div uuid := division_id_of('DS');
  v_entity uuid := current_legal_entity_id(now());
  v_vat record;
  v_inv uuid;
  v_no text;
  v_j uuid;
  v_until timestamptz;
  v_id uuid;
  v_entries jsonb;
begin
  if not public.ds10_staff_edit() then raise exception 'FORBIDDEN: Support or Dropship editors decide re-weigh charges.'; end if;
  if v_dec not in ('charge', 'absorb') then raise exception 'INVALID_INPUT: Choose charge or absorb.'; end if;
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND'; end if;
  if exists (select 1 from public.dropship_reweighs where store_order_id = so.id) then raise exception 'ALREADY_DECIDED: This parcel''s weight was already decided.'; end if;
  v := public.ds10_reweigh_calc(so.id);
  if not coalesce((v ->> 'ok')::boolean, false) then raise exception 'NOT_READY: %', v ->> 'reason'; end if;
  v_sub := (v ->> 'amount_cents')::bigint;
  if v_dec = 'charge' then
    if (v ->> 'tolerance_unknown')::boolean then raise exception 'TOLERANCE_NOT_SET: The weighing tolerance of this order''s fee version is not set, so nothing can be charged. Absorb it.'; end if;
    if not (v ->> 'over')::boolean then raise exception 'WITHIN_TOLERANCE: The parcel is within the tolerance; Octopus absorbs it.'; end if;
    perform public.assert_wallet_debit_allowed();
    select * into v_vat from public.compute_uae_vat(v_entity, so.org_id, v_sub);
    v_amt := v_vat.total_cents;
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || so.org_id, 'USD')));
    if wallet_available(so.org_id, 'USD') < v_amt then
      raise exception 'WALLET_INSUFFICIENT: The merchant''s wallet has % and the re-weigh charge is %. Try again after a top-up.', ds_order_usd(wallet_available(so.org_id, 'USD')), ds_order_usd(v_amt);
    end if;
    v_until := now() + make_interval(days => (v ->> 'dispute_days')::int);
    v_no := next_document_number('invoice', v_div, now(), v_entity);
    insert into public.documents (
      org_id, division_id, legal_entity_id, doc_type, number,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency, status, payment_option, data
    )
    values (
      so.org_id, v_div, v_entity, 'commercial_invoice', v_no,
      v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_amt, v_amt, 'USD', 'paid', 'pay_now',
      jsonb_build_object('service', 'dropship', 'kind', 'reweigh', 'store_order_id', so.id, 'order_number', so.order_number, 'external_order_name', so.external_order_name,
                         'title', 'Re-weigh adjustment · order ' || so.order_number, 'quoted_weight_g', v ->> 'quoted_g', 'billed_weight_g', v ->> 'billed_g',
                         'payment_option', 'wallet', 'dispute_until', v_until)
        || public.uae_vat_json(v_entity, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
    )
    returning id into v_inv;
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_inv, 'dropship', format('Shipping re-weigh · order %s · billed %s g vs %s g at payment (+%s g)', so.order_number, v ->> 'billed_g', v ->> 'quoted_g', v ->> 'diff_g'),
            1, v_sub, v_sub, 'store_order', so.id::text);
    if v_vat.vat_cents > 0 then
      insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
      values (v_inv, 'dropship', coalesce(v_vat.vat_label, 'UAE VAT (5%)'), 1, v_vat.vat_cents, v_vat.vat_cents, 'vat', so.id::text);
    end if;

    v_entries := jsonb_build_array(
      jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', v_amt, 'credit', 0, 'org', so.org_id),
      jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', 0, 'credit', v_sub)
    );
    if v_vat.vat_cents > 0 then
      v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', 0, 'credit', v_vat.vat_cents));
    end if;
    v_j := post_journal('Dropship re-weigh · order ' || so.order_number || ' · ' || v_no || ' · paid from wallet',
      v_entries, 'ds10-reweigh:' || so.id::text, 'dropship', 'store_order', so.id);
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
  else
    v_amt := v_sub;
  end if;
  insert into public.dropship_reweighs (store_order_id, org_id, wh_order_id, quoted_weight_g, measured_weight_g, billed_weight_g, tolerance_g, amount_cents,
                                        decision, invoice_id, charge_journal_id, photo_path, dispute_until)
  values (so.id, so.org_id, (v ->> 'wh_order_id')::uuid, (v ->> 'quoted_g')::int, (v ->> 'actual_g')::int, (v ->> 'billed_g')::int, (v ->> 'tolerance_g')::int,
          case when v_dec = 'charge' then v_amt else greatest(v_amt, 0) end, case when v_dec = 'charge' then 'charged' else 'absorbed' end, v_inv, v_j, v ->> 'photo_path', v_until)
  returning id into v_id;
  update public.store_orders set actual_pack_weight_g = (v ->> 'actual_g')::int, updated_at = now() where id = so.id;
  if v_dec = 'charge' then
    perform public.ds10_notify(so.org_id, 'Re-weigh on order ' || coalesce(so.external_order_name, so.order_number) || ': +' || ds_order_usd(v_amt),
      format('The parcel weighed more than the product data (%s g billed vs %s g). You can dispute this until %s.', v ->> 'billed_g', v ->> 'quoted_g', to_char(v_until at time zone 'UTC', 'DD Mon YYYY')),
      '/account/dropship/orders/' || so.id::text);
  end if;
  perform write_audit('ds_reweigh.' || case when v_dec = 'charge' then 'charged' else 'absorbed' end, 'dropship_reweighs', v_id::text,
    jsonb_build_object('org_id', so.org_id, 'store_order_id', so.id, 'amount_cents', v_amt, 'invoice', v_no, 'journal_id', v_j));
  return jsonb_build_object('ok', true, 'id', v_id, 'decision', v_dec, 'amount_cents', v_amt, 'invoice_number', v_no);
end $function$;

revoke all on function public.ds10_reweigh_decide(uuid, text) from public, anon;
grant execute on function public.ds10_reweigh_decide(uuid, text) to authenticated, service_role;

create or replace function public.record_ad_click(p_campaign uuid, p_fingerprint text)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  c record;
  v_charge bigint;
begin
  select * into c from ad_campaigns where id = p_campaign for update;
  if c is null or c.status <> 'active' or not setting_bool('ads_enabled') then return false; end if;
  if exists(select 1 from ad_clicks where campaign_id = p_campaign and fingerprint = p_fingerprint and created_at > now() - interval '24 hours') then
    insert into ad_clicks(campaign_id, fingerprint, charged_cents, currency, valid) values (p_campaign, p_fingerprint, 0, c.currency, false);
    return false;
  end if;
  perform public.assert_wallet_debit_allowed();
  v_charge := c.max_cpc_cents;
  if c.spent_today_cents + v_charge > c.daily_budget_cents or c.org_id is null or wallet_available(c.org_id, c.currency) < v_charge then
    update ad_campaigns set status = 'paused' where id = p_campaign;
    return false;
  end if;
  insert into ad_clicks(campaign_id, fingerprint, charged_cents, currency) values (p_campaign, p_fingerprint, v_charge, c.currency);
  perform wallet_charge(c.org_id, v_charge, 'Ad click · ' || c.name, 'ads',
    'adclick:' || p_campaign || ':' || p_fingerprint || ':' || to_char(now(),'YYYYMMDD'), 'ad_campaign', p_campaign, c.currency);
  update ad_campaigns set spent_today_cents = spent_today_cents + v_charge where id = p_campaign;
  return true;
end $function$;

revoke all on function public.record_ad_click(uuid, text) from public, anon, authenticated;
grant execute on function public.record_ad_click(uuid, text) to service_role;

create or replace function public.join_pool(
  p_pool uuid,
  p_qty integer,
  p_address uuid default null::uuid,
  p_pay_source text default 'wallet'::text,
  p_terms uuid default null::uuid,
  p_variant text default null::text,
  p_max_unit_price_minor bigint default null::bigint,
  p_rollover_next boolean default false
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  p pools;
  v_org uuid := my_org_id();
  v_id uuid;
  v_price bigint;
  v_dep bigint;
  v_buyers int;
  v_terms uuid;
  v_status pledge_status;
  v_variant text := nullif(left(btrim(coalesce(p_variant, '')), 120), '');
begin
  if not setting_bool('pool_enabled') then raise exception 'POOLS_DISABLED'; end if;
  if v_org is null then raise exception 'NO_ORG'; end if;
  if p_max_unit_price_minor is not null and p_max_unit_price_minor < 0 then raise exception 'INVALID_AMOUNT'; end if;
  select * into p from pools where id = p_pool for update;
  if p.id is null then raise exception 'NOT_FOUND'; end if;
  if p.status <> 'open' then raise exception 'POOL_NOT_OPEN: %', p.status; end if;
  if p.deadline_at <= now() then raise exception 'POOL_DEADLINE_PASSED'; end if;
  if p.currency <> current_platform_currency() then raise exception 'POOL_CURRENCY_MISMATCH: pool % vs platform %', p.currency, current_platform_currency(); end if;
  if p_qty is null or p_qty < p.min_pledge then raise exception 'PLEDGE_BELOW_MINIMUM: %', p.min_pledge; end if;
  if v_variant is null then raise exception 'VARIANT_REQUIRED'; end if;
  if p_address is not null and not exists(select 1 from addresses where id = p_address and org_id = v_org) then raise exception 'INVALID_ADDRESS'; end if;
  if exists(select 1 from pool_pledges where pool_id = p_pool and org_id = v_org and status in ('pending','paid')) then raise exception 'ALREADY_PLEDGED'; end if;
  select count(*) into v_buyers from pool_pledges where pool_id = p_pool and status in ('pending','paid');
  if v_buyers >= p.max_buyers then raise exception 'POOL_FULL_BUYERS: %', p.max_buyers; end if;
  if p_pay_source = 'wallet' then perform public.assert_wallet_debit_allowed(); end if;
  if p_pay_source = 'card' and not exists (select 1 from payment_provider_settings where enabled and 'card' = any(methods)) then raise exception 'CARD_PAYMENTS_UNAVAILABLE'; end if;
  v_terms := coalesce(p_terms, p.terms_version_id, (select id from terms_versions where kind = 'group_buy' and status = 'published' order by published_at desc limit 1));
  -- deposit on the pool price at the quantity AFTER this pledge
  v_price := pool_unit_price(p.product_id, p.filled_qty + p_qty, p.currency, p.fx_rate_id);
  v_dep := round_minor(v_price::numeric * p_qty * p.deposit_pct / 100.0, p.currency);
  v_status := case when p_pay_source = 'wallet' then 'paid' else 'pending' end;
  insert into pool_pledges(pool_id, org_id, buyer_user_id, qty, deposit_minor, currency, address_id, pay_source, status, terms_version_id, paid_at, variant, max_unit_price_minor, rollover_next)
    values (p_pool, v_org, auth.uid(), p_qty, v_dep, p.currency, p_address, p_pay_source, v_status, v_terms, case when v_status = 'paid' then now() end, v_variant, p_max_unit_price_minor, coalesce(p_rollover_next, false))
    returning id into v_id;
  if p_pay_source = 'wallet' and v_dep > 0 then
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || v_org, p.currency)));
    if wallet_available(v_org, p.currency) < v_dep then raise exception 'WALLET_INSUFFICIENT'; end if;
    perform post_journal('Group-buy deposit · ' || p.code, jsonb_build_array(
      jsonb_build_object('account', wallet_account(v_org, p.currency), 'debit', v_dep, 'credit', 0, 'org', v_org),
      jsonb_build_object('account', escrow_account(p.currency), 'debit', 0, 'credit', v_dep)
    ), 'pooldep:' || v_id, 'pools', 'pool_pledge', v_id);
  end if;
  -- pending (card) pledges reserve quantity too; they lapse if unpaid at fill time
  update pools set filled_qty = filled_qty + p_qty,
                   pool_price_minor = pool_unit_price(product_id, filled_qty + p_qty, currency, fx_rate_id)
    where id = p_pool returning * into p;
  perform pool_log(p_pool, 'joined', 'A buyer joined', (select buyer_code from organizations where id = v_org) || ' pledged ' || p_qty, p_qty);
  perform log_status('pool_pledge', v_id, null, v_status::text);
  perform emit_event('pool.joined', 'pool', p_pool, jsonb_build_object('org_id', v_org, 'pledge_id', v_id, 'qty', p_qty));
  return v_id;
end $function$;

revoke all on function public.join_pool(uuid, integer, uuid, text, uuid, text, bigint, boolean) from public, anon;
grant execute on function public.join_pool(uuid, integer, uuid, text, uuid, text, bigint, boolean) to authenticated, service_role;

create or replace function public.pay_service_proforma(
  p_document uuid,
  p_amount bigint,
  p_method text,
  p_reference text default null::text,
  p_idempotency_key text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  d public.documents;
  v_key text;
  e public.document_payments;
  v_rule text;
  v_pay uuid;
  v_j uuid;
  v_inv uuid;
  v_full boolean;
  v_debit uuid;
  v_entity uuid;
  v_service_role boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
begin
  if p_method not in ('wallet', 'bank_transfer') then raise exception 'PAYMENT_METHOD_UNKNOWN: %', p_method; end if;
  v_key := coalesce(nullif(btrim(coalesce(p_idempotency_key, '')), ''),
                    case when p_method = 'bank_transfer' and nullif(btrim(coalesce(p_reference, '')), '') is not null then 'bank:' || upper(btrim(p_reference)) end);
  if v_key is null then raise exception 'IDEMPOTENCY_KEY_REQUIRED: send one key per payment (a repeated request with the same key is not charged twice)'; end if;
  select * into e from public.document_payments where idempotency_key = v_key;
  if found then return jsonb_build_object('payment_id', e.id, 'invoice_id', e.invoice_id, 'repeated', true); end if;

  select * into d from public.documents where id = p_document for update;
  if d.id is null or d.doc_type <> 'proforma_invoice' or d.order_id is not null then raise exception 'NOT_A_SERVICE_PROFORMA'; end if;
  select * into e from public.document_payments where idempotency_key = v_key;
  if found then return jsonb_build_object('payment_id', e.id, 'invoice_id', e.invoice_id, 'repeated', true); end if;

  if p_method = 'wallet' then
    if not (v_service_role or d.org_id in (select my_org_ids()) or can('wallet', 'approve')) then raise exception 'FORBIDDEN'; end if;
    perform public.assert_wallet_debit_allowed();
  else
    if not (v_service_role or can('finance', 'approve')) then raise exception 'FORBIDDEN'; end if;
    perform require_step_up();
  end if;
  if coalesce(d.status, '') in ('invoiced', 'paid') then raise exception 'PROFORMA_ALREADY_PAID: % is already paid', d.number; end if;
  if coalesce(d.status, '') in ('void', 'cancelled') then raise exception 'PROFORMA_CANCELLED'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > coalesce(d.amount_cents, 0) - d.paid_cents then
    raise exception 'INVALID_AMOUNT: % is more than the % still to pay', p_amount, coalesce(d.amount_cents, 0) - d.paid_cents;
  end if;

  if not v_service_role and auth.uid() is not null and (p_method <> 'wallet' or d.org_id not in (select my_org_ids())) then
    perform public._require_staff_approval('payment', 'document', p_document::text, p_amount, d.currency);
  end if;

  if p_method = 'wallet' then
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || d.org_id, d.currency)));
    if wallet_available(d.org_id, d.currency) < p_amount then raise exception 'WALLET_INSUFFICIENT'; end if;
    v_debit := wallet_account(d.org_id, d.currency);
  else
    v_debit := cash_account(d.currency);
  end if;

  v_entity := coalesce(d.legal_entity_id, current_legal_entity_id(d.created_at));
  insert into public.document_payments(document_id, org_id, legal_entity_id, amount_cents, currency, method, reference, idempotency_key, created_by)
  values (d.id, d.org_id, v_entity, p_amount, d.currency, p_method, nullif(btrim(coalesce(p_reference, '')), ''), v_key, auth.uid())
  returning id into v_pay;

  v_j := post_journal('Payment ' || coalesce(nullif(btrim(coalesce(p_reference, '')), ''), v_key) || ' · ' || d.number, jsonb_build_array(
           jsonb_build_object('account', v_debit, 'debit', p_amount, 'credit', 0, 'org', case when p_method = 'wallet' then d.org_id::text else '' end),
           jsonb_build_object('account', receivable_account(d.org_id, d.currency), 'debit', 0, 'credit', p_amount, 'org', d.org_id)
         ), 'docpay:' || v_pay, coalesce(nullif(d.data ->> 'service', ''), 'service_fees'), 'document', d.id);
  update public.document_payments set journal_id = v_j where id = v_pay;
  update public.documents set paid_cents = paid_cents + p_amount where id = d.id;
  v_full := d.paid_cents + p_amount >= coalesce(d.amount_cents, 0);

  v_rule := coalesce(setting('invoicing.service_proforma_rule') #>> '{}', 'on_full_payment');
  if v_rule = 'per_payment' then
    v_inv := issue_proforma_tax_invoice(d.id, p_amount, 'payment');
    update public.document_payments set invoice_id = v_inv where id = v_pay;
  elsif v_full then
    v_inv := issue_proforma_tax_invoice(d.id, coalesce(d.amount_cents, 0), 'full');
    update public.document_payments set invoice_id = v_inv where document_id = d.id and invoice_id is null;
  end if;
  update public.documents set status = case when v_full then 'invoiced' else 'part_paid' end where id = d.id;
  perform write_audit('proforma.payment', 'documents', d.id::text,
    jsonb_build_object('number', d.number, 'amount_cents', p_amount, 'method', p_method, 'fully_paid', v_full, 'invoice_id', v_inv, 'rule', v_rule));
  perform emit_event('payment.confirmed', 'document', d.id, jsonb_build_object('org_id', d.org_id, 'document', d.number, 'fully_paid', v_full));
  return jsonb_build_object('payment_id', v_pay, 'invoice_id', v_inv, 'fully_paid', v_full, 'repeated', false);
end $function$;

revoke all on function public.pay_service_proforma(uuid, bigint, text, text, text) from public, anon;
grant execute on function public.pay_service_proforma(uuid, bigint, text, text, text) to authenticated, service_role;

create or replace function public.record_payment(
  p_order uuid,
  p_amount bigint,
  p_method text,
  p_reference text,
  p_provider_event text default null::text
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  o record;
  v_pay uuid;
  v_purpose text;
  v_from_wallet boolean := p_method = 'wallet';
  v_debit_acct uuid;
  v_entity uuid;
begin
  perform require_step_up();
  select * into o from public.orders where id = p_order for update;
  if o is null then raise exception 'NOT_FOUND'; end if;
  if v_from_wallet then
    if o.org_id not in (select my_org_ids()) and not can('wallet','approve') then raise exception 'FORBIDDEN'; end if;
  elsif not can('finance','approve') then raise exception 'FORBIDDEN';
  end if;
  if p_provider_event is not null and exists(select 1 from public.payments where provider_event_id = p_provider_event) then
    return (select id from public.payments where provider_event_id = p_provider_event);
  end if;
  if v_from_wallet then
    perform public.assert_wallet_debit_allowed();
  end if;
  if p_amount <= 0 or o.paid_cents + p_amount > o.total_cents then raise exception 'INVALID_AMOUNT'; end if;
  if auth.uid() is not null and auth.role() <> 'service_role' and not (v_from_wallet and o.org_id in (select my_org_ids())) then
    perform public._require_staff_approval('payment', 'order', p_order::text, p_amount, o.currency);
  end if;
  v_entity := coalesce((select legal_entity_id from public.proforma_invoices where order_id = p_order order by issued_at desc limit 1), current_legal_entity_id(now()));
  v_purpose := case when o.paid_cents < o.deposit_cents then 'deposit' else 'balance' end;
  insert into public.payments(org_id, order_id, legal_entity_id, purpose, method, amount_cents, currency, reference, provider_event_id, status, matched_by, confirmed_at)
    values (o.org_id, p_order, v_entity, v_purpose, p_method, p_amount, o.currency, p_reference, p_provider_event, 'confirmed', auth.uid(), now())
    returning id into v_pay;
  if v_from_wallet then
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || o.org_id, o.currency)));
    if wallet_available(o.org_id, o.currency) < p_amount then raise exception 'WALLET_INSUFFICIENT'; end if;
    v_debit_acct := wallet_account(o.org_id, o.currency);
  else
    v_debit_acct := cash_account(o.currency);
  end if;
  perform post_journal('Payment ' || coalesce(p_reference, v_pay::text) || ' · ' || o.code, jsonb_build_array(
    jsonb_build_object('account', v_debit_acct, 'debit', p_amount, 'credit', 0, 'org', case when v_from_wallet then o.org_id::text else '' end),
    jsonb_build_object('account', receivable_account(o.org_id, o.currency), 'debit', 0, 'credit', p_amount, 'org', o.org_id)
  ), 'pay:' || v_pay, 'orders', 'payment', v_pay);
  update public.orders set paid_cents = paid_cents + p_amount where id = p_order;
  insert into public.documents(org_id, legal_entity_id, doc_type, number, order_id, amount_cents, currency, status, data)
    values (o.org_id, v_entity, 'receipt', 'RCT-' || upper(substr(v_pay::text,1,8)), p_order, p_amount, o.currency, 'paid',
            jsonb_build_object('method', p_method, 'reference', p_reference, 'purpose', v_purpose, 'currency', o.currency));
  insert into public.order_events(order_id, org_id, kind, title, body) values (p_order, o.org_id, 'payment', 'Payment received',
    to_char(p_amount/100.0, 'FM999,999,990.00') || ' ' || o.currency || ' · ' || v_purpose);
  if o.status = 'deposit_pending' and o.paid_cents + p_amount >= o.deposit_cents then
    update public.orders set status = 'deposit_paid' where id = p_order;
    perform log_status('order', p_order, 'deposit_pending', 'deposit_paid', 'deposit matched');
  elsif o.status = 'balance_pending' and o.paid_cents + p_amount >= o.total_cents then
    update public.orders set status = 'balance_paid' where id = p_order;
    update public.documents set status = 'paid' where order_id = p_order and doc_type in ('commercial_invoice','proforma_invoice');
    perform log_status('order', p_order, 'balance_pending', 'balance_paid', 'balance matched');
  end if;
  perform emit_event('payment.confirmed', 'payment', v_pay, jsonb_build_object('org_id', o.org_id, 'order_id', p_order));
  return v_pay;
end $function$;

revoke all on function public.record_payment(uuid, bigint, text, text, text) from public, anon;
grant execute on function public.record_payment(uuid, bigint, text, text, text) to authenticated, service_role;

-- ── 5. Idempotency-after-insert + NULL-price (QUOTE_REQUIRED) vs explicit 0 (FREE) fixes ───────────────────────
alter table public.rfqs
  add column if not exists idempotency_key text,
  add column if not exists pricing_status text not null default 'PRICED' check (pricing_status in ('PRICED', 'FREE', 'QUOTE_REQUIRED')),
  add column if not exists paid_via text;

create unique index if not exists rfqs_org_idem_uq
  on public.rfqs (org_id, idempotency_key)
  where idempotency_key is not null;

-- Keep rfqs.idempotency_key internal (matching service_requests); grant customer-safe read on pricing_status & paid_via
grant select (pricing_status, paid_via) on public.rfqs to authenticated;

alter table public.service_requests
  add column if not exists pricing_status text not null default 'PRICED' check (pricing_status in ('PRICED', 'FREE', 'QUOTE_REQUIRED'));

grant select (pricing_status) on public.service_requests to authenticated;

alter table public.saas_subscriptions
  add column if not exists idempotency_key text;

create unique index if not exists saas_subscriptions_org_idem_uq
  on public.saas_subscriptions (org_id, idempotency_key)
  where idempotency_key is not null;

create or replace function public.subscribe_saas_plan(
  p_org uuid,
  p_plan_code text,
  p_payment_option text default 'pay_now'::text,
  p_method_kind text default 'card'::text,
  p_idempotency_key text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  pl public.saas_plans;
  v_idem text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_existing_sub public.saas_subscriptions;
  v_existing_doc public.documents;
  v_existing_chk public.payment_checkouts;
  v_sub_id uuid;
  v_period_end timestamptz;
  v_div uuid := division_id_of('SRC');
  v_entity uuid := current_legal_entity_id(now());
  v_vat record;
  v_total bigint;
  v_res jsonb;
  v_inv_no text;
  v_inv_id uuid;
  v_j uuid;
  v_entries jsonb;
begin
  if p_org is null then raise exception 'NO_ORG'; end if;
  if auth.uid() is not null and not (p_org in (select my_org_ids()) or is_staff()) then
    raise exception 'FORBIDDEN';
  end if;

  if v_idem is not null then
    perform pg_advisory_xact_lock(hashtext('saas_sub_idem:' || p_org::text || ':' || v_idem));
    select * into v_existing_sub
      from public.saas_subscriptions
     where org_id = p_org and idempotency_key = v_idem
     limit 1;
    if v_existing_sub.id is not null then
      select * into v_existing_doc from public.documents where id = v_existing_sub.current_document_id;
      select * into v_existing_chk
        from public.payment_checkouts
       where org_id = p_org and target_type = 'saas_subscription' and target_id = v_existing_sub.id
       order by created_at desc limit 1;
      if v_existing_sub.payment_option = 'pay_now' and v_existing_chk.id is not null and v_existing_sub.current_document_id is null then
        return jsonb_build_object(
          'idempotent', true,
          'repeated', true,
          'checkout_id', v_existing_chk.id,
          'provider', v_existing_chk.provider,
          'base_amount_cents', v_existing_chk.base_amount_cents,
          'surcharge_cents', v_existing_chk.surcharge_cents,
          'total_amount_cents', v_existing_chk.total_amount_cents,
          'currency', trim(v_existing_chk.currency),
          'subscription_id', v_existing_sub.id,
          'plan_code', v_existing_sub.plan_code,
          'status', v_existing_sub.status
        );
      end if;
      return jsonb_build_object(
        'idempotent', true,
        'repeated', true,
        'subscription_id', v_existing_sub.id,
        'plan_code', v_existing_sub.plan_code,
        'invoice_id', v_existing_sub.current_document_id,
        'invoice_number', v_existing_doc.number,
        'status', v_existing_sub.status,
        'subtotal_cents', v_existing_doc.subtotal_cents,
        'vat_cents', v_existing_doc.vat_cents,
        'total_cents', v_existing_doc.amount_cents
      );
    end if;
  end if;

  if p_payment_option = 'pay_later' then
    if not exists (select 1 from public.organizations where id = p_org and credit_eligible is true) then
      raise exception 'CREDIT_NOT_ELIGIBLE: Organization is not eligible for Pay later';
    end if;
  end if;

  select * into pl from public.saas_plans where code = p_plan_code and active;
  if pl.code is null then raise exception 'PLAN_NOT_FOUND'; end if;

  if pl.price_cents is null then
    raise exception 'RATE_UNSET: plan % has no price configured', pl.code;
  end if;

  select * into v_vat from public.compute_uae_vat(v_entity, p_org, pl.price_cents);
  v_total := v_vat.total_cents;
  v_period_end := case when pl.billing_interval = 'annual' then now() + interval '1 year' else now() + interval '1 month' end;

  -- Check controls & wallet balance BEFORE inserting subscription/invoice rows
  if p_payment_option = 'pay_now' and p_method_kind = 'wallet' then
    perform public.assert_wallet_debit_allowed();
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, pl.currency)));
    if v_total > 0 and wallet_available(p_org, pl.currency) < v_total then
      raise exception 'WALLET_INSUFFICIENT: available % needed %', wallet_available(p_org, pl.currency), v_total;
    end if;
  end if;

  insert into public.saas_subscriptions (
    org_id, division_id, plan_code, status, payment_option,
    current_period_start, current_period_end, idempotency_key, created_by
  )
  values (p_org, v_div, pl.code, 'trialing', p_payment_option, now(), v_period_end, v_idem, auth.uid())
  returning id into v_sub_id;

  if p_payment_option = 'pay_later' then
    v_res := checkout_pay_later(p_org, 'saas', 'saas_subscription', v_sub_id, v_total, pl.currency, coalesce(v_idem, 'saas-pl:' || v_sub_id::text));
    update public.saas_subscriptions
       set status = 'active', current_document_id = (v_res ->> 'invoice_id')::uuid, updated_at = now()
     where id = v_sub_id;
    return v_res || jsonb_build_object('subscription_id', v_sub_id, 'plan_code', pl.code, 'subtotal_cents', pl.price_cents, 'vat_cents', v_vat.vat_cents, 'total_cents', v_total);
  elsif p_payment_option = 'pay_now' and p_method_kind = 'wallet' then
    v_inv_no := next_document_number('invoice', v_div, now(), v_entity);
    insert into public.documents (
      org_id, division_id, legal_entity_id, doc_type, number,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency, status, payment_option, data
    )
    values (
      p_org, v_div, v_entity, 'commercial_invoice', v_inv_no,
      pl.price_cents, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total, v_total, pl.currency, 'paid', 'pay_now',
      jsonb_build_object('service', 'saas', 'subscription_id', v_sub_id, 'plan_code', pl.code, 'title', pl.name)
      || public.uae_vat_json(v_entity, pl.price_cents, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
    )
    returning id into v_inv_id;

    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_inv_id, 'saas', pl.name, 1, pl.price_cents, pl.price_cents, 'saas_subscription', v_sub_id::text);
    if v_vat.vat_cents > 0 then
      insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
      values (v_inv_id, 'saas', coalesce(v_vat.vat_label, 'UAE VAT (5%)'), 1, v_vat.vat_cents, v_vat.vat_cents, 'vat', v_sub_id::text);
    end if;

    if v_total > 0 then
      v_entries := jsonb_build_array(
        jsonb_build_object('account', wallet_account(p_org, pl.currency), 'debit', v_total, 'credit', 0, 'org', p_org),
        jsonb_build_object('account', revenue_account('service_fees', pl.currency), 'debit', 0, 'credit', pl.price_cents)
      );
      if v_vat.vat_cents > 0 then
        v_entries := v_entries || jsonb_build_array(
          jsonb_build_object('account', public.vat_output_account(pl.currency), 'debit', 0, 'credit', v_vat.vat_cents)
        );
      end if;
      v_j := post_journal('SaaS subscription (' || pl.name || ') · Wallet', v_entries, coalesce(v_idem, 'saas-wal:' || v_sub_id::text), 'service_fees', 'document', v_inv_id);
      update public.journals set division_id = v_div where id = v_j;
      update public.ledger_entries set division_id = v_div where journal_id = v_j;
    end if;

    insert into public.billable_events (
      event_key, org_id, division_id, currency, service_code, stream, kind, mode,
      amount_minor, status, journal_id, document_id, ref_type, ref_id, memo, created_by
    )
    values (
      'saas:' || coalesce(p_org::text || ':' || v_idem, v_sub_id::text),
      p_org, v_div, pl.currency, 'saas', 'service_fees', 'subscription', 'explicit',
      v_total, 'captured', v_j, v_inv_id, 'saas_subscription', v_sub_id,
      'SaaS subscription (' || pl.name || ')', auth.uid()
    )
    on conflict (event_key) do nothing;

    update public.saas_subscriptions set status = 'active', current_document_id = v_inv_id, updated_at = now() where id = v_sub_id;
    return jsonb_build_object('subscription_id', v_sub_id, 'invoice_id', v_inv_id, 'invoice_number', v_inv_no, 'status', 'active', 'subtotal_cents', pl.price_cents, 'vat_cents', v_vat.vat_cents, 'total_cents', v_total);
  else
    v_res := create_payment_checkout(
      p_org, 'saas', p_payment_option, 'saas_subscription', v_sub_id,
      v_total, pl.currency, p_method_kind, null, true,
      coalesce(v_idem, 'saas-chk:' || v_sub_id::text)
    );
    return v_res || jsonb_build_object('subscription_id', v_sub_id, 'plan_code', pl.code, 'subtotal_cents', pl.price_cents, 'vat_cents', v_vat.vat_cents);
  end if;
end $function$;

revoke all on function public.subscribe_saas_plan(uuid, text, text, text, text) from public, anon;
grant execute on function public.subscribe_saas_plan(uuid, text, text, text, text) to authenticated, service_role;

create or replace function public.core_submit_rfq(
  p_org uuid,
  p_actor uuid,
  p_title text,
  p_quantity integer,
  p_details text,
  p_product uuid,
  p_destination_country text,
  p_destination_city text,
  p_target_price_minor bigint,
  p_incoterm text,
  p_idem text,
  p_source text default null::text,
  p_needed_by date default null::date
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_cur text := current_platform_currency();
  v_idem text := nullif(btrim(coalesce(p_idem, '')), '');
  v_raw_fee bigint;
  v_fee bigint;
  v_pricing_status text;
  v_paid_via text;
  v_id uuid;
  v_unit text;
  v_ev_key text;
begin
  if p_org is null or not exists(select 1 from organizations where id = p_org and archived_at is null) then raise exception 'NO_ORG'; end if;

  if v_idem is not null then
    perform pg_advisory_xact_lock(hashtext('rfq_idem:' || p_org::text || ':' || v_idem));
    select id into v_id from public.rfqs where org_id = p_org and idempotency_key = v_idem;
    if v_id is not null then
      insert into public.idempotency_hits(scope, key, original_trace_id, detail)
        select 'submit_rfq', v_idem, trace_id, jsonb_build_object('rfq_id', id) from public.rfqs where id = v_id;
      return v_id;
    end if;
  end if;

  if p_quantity is null or p_quantity <= 0 then raise exception 'INVALID_QUANTITY'; end if;
  if p_needed_by is not null and p_needed_by < (now() at time zone 'Etc/GMT+12')::date then
    raise exception 'NEEDED_BY_PAST';
  end if;
  if p_product is not null and not exists(select 1 from products where id = p_product and status = 'live' and archived_at is null) then
    raise exception 'NOT_FOUND: product';
  end if;
  select unit into v_unit from products where id = p_product;

  v_raw_fee := public.current_service_price('rfq', v_cur);
  if v_raw_fee is null then
    v_fee := 0;
    v_pricing_status := 'QUOTE_REQUIRED';
    v_paid_via := 'quote_required';
  elsif v_raw_fee = 0 then
    v_fee := 0;
    v_pricing_status := 'FREE';
    v_paid_via := 'free';
  else
    v_fee := v_raw_fee;
    v_pricing_status := 'PRICED';
    v_paid_via := case when public.setting_bool('wallet_enabled') then 'wallet' else 'invoice' end;
  end if;

  insert into public.rfqs(
    org_id, product_id, title, details, quantity, unit, destination_country, destination_city,
    target_price_cents, incoterm, needed_by, status, fee_minor, currency, expires_at,
    created_by, category_id, idempotency_key, pricing_status, paid_via
  )
  values (
    p_org, p_product, p_title, p_details, p_quantity, coalesce(v_unit, 'pcs'), p_destination_country, p_destination_city,
    p_target_price_minor, p_incoterm, p_needed_by, 'submitted', v_fee, v_cur, now() + interval '14 days',
    p_actor, (select category_id from products where id = p_product), v_idem, v_pricing_status, v_paid_via
  )
  returning id into v_id;

  v_ev_key := 'rfq:' || coalesce(p_org::text || ':' || v_idem, v_id::text);

  if v_pricing_status = 'QUOTE_REQUIRED' then
    perform public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, 'rfq', null, 'quote', 'rfq', v_id, 'RFQ quote required', 'rfq_fees', division_id_of('SRC')
    );
    perform public.staff_notify(
      null, 'operations', 'pricing.quote_required',
      'RFQ submitted without set rate (Quote required)',
      'RFQ ' || p_title || ' accepted as QUOTE_REQUIRED because the rfq service price is unset.',
      '/office/rfqs/' || v_id::text, 'rfq', v_id::text, 'quote-req:rfq:' || v_id::text
    );
  elsif v_pricing_status = 'FREE' then
    perform public.pay_event(
      v_ev_key, p_org, v_cur, 'rfq', 0, 'explicit', 'rfq', v_id, 'RFQ fee (Free)', 'usage', 'rfq_fees', division_id_of('SRC')
    );
  elsif v_paid_via = 'wallet' then
    perform public.pay_event(
      v_ev_key, p_org, v_cur, 'rfq', v_fee, 'explicit', 'rfq', v_id, 'RFQ fee', 'usage', 'rfq_fees', division_id_of('SRC')
    );
  else
    perform public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, 'rfq', v_fee, 'usage', 'rfq', v_id, 'RFQ fee (awaiting invoice)', 'rfq_fees', division_id_of('SRC')
    );
  end if;

  perform log_status('rfq', v_id, null, 'submitted', p_source);
  perform emit_event('rfq.submitted', 'rfq', v_id, jsonb_build_object('org_id', p_org, 'pricing_status', v_pricing_status, 'source', coalesce(p_source,'web')));
  return v_id;
end $function$;

revoke all on function public.core_submit_rfq(uuid, uuid, text, integer, text, uuid, text, text, bigint, text, text, text, date) from public, anon, authenticated;
grant execute on function public.core_submit_rfq(uuid, uuid, text, integer, text, uuid, text, text, bigint, text, text, text, date) to service_role;

create or replace function public.core_request_service(
  p_org uuid,
  p_actor uuid,
  p_service text,
  p_details jsonb,
  p_product uuid,
  p_idem text,
  p_source text default null::text
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_cur text := current_platform_currency();
  v_idem text := nullif(btrim(coalesce(p_idem, '')), '');
  v_raw_fee bigint;
  v_fee bigint;
  v_id uuid;
  v_wallet boolean := setting_bool('wallet_enabled');
  v_status service_request_status;
  v_paid_via text;
  v_pricing_status text;
  v_date_raw text;
  v_date_val date;
  v_ev_key text;
  v_div uuid;
begin
  if p_org is null or not exists(select 1 from organizations where id = p_org and archived_at is null) then raise exception 'NO_ORG'; end if;
  if v_idem is not null then
    perform pg_advisory_xact_lock(hashtext('svc_idem:' || p_org::text || ':' || v_idem));
    -- replay of the same request: return it, charge nothing, emit nothing
    select id into v_id from service_requests where org_id = p_org and idempotency_key = v_idem;
    if v_id is not null then
      insert into idempotency_hits(scope, key, original_trace_id, detail)
        select 'request_service', v_idem, trace_id, jsonb_build_object('service_request_id', id) from service_requests where id = v_id;
      return v_id;
    end if;
  end if;
  if not exists(select 1 from services where code = p_service and active) then raise exception 'SERVICE_INACTIVE'; end if;
  for v_date_raw in
    select nullif(btrim(p_details ->> k), '')
      from unnest(array['inspection_date', 'audit_date']) k
  loop
    if v_date_raw is not null then
      if v_date_raw !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'INVALID_DATE'; end if;
      begin v_date_val := v_date_raw::date; exception when others then raise exception 'INVALID_DATE'; end;
      if v_date_val < (now() at time zone 'Etc/GMT+12')::date then raise exception 'NEEDED_BY_PAST'; end if;
    end if;
  end loop;

  v_raw_fee := public.current_service_price(p_service, v_cur);
  if v_raw_fee is null then
    v_fee := 0;
    v_pricing_status := 'QUOTE_REQUIRED';
    v_paid_via := 'quote_required';
    v_status := 'requested';
  elsif v_raw_fee = 0 then
    v_fee := 0;
    v_pricing_status := 'FREE';
    v_paid_via := 'free';
    v_status := 'paid';
  else
    v_fee := v_raw_fee;
    v_pricing_status := 'PRICED';
    if v_wallet then
      v_paid_via := 'wallet';
      v_status := 'paid';
    else
      v_paid_via := 'invoice';
      v_status := 'requested';
    end if;
  end if;

  insert into service_requests(
    org_id, service_code, product_id, details, fee_minor, currency, fx_rate_id,
    paid_via, pricing_status, status, created_by, idempotency_key
  )
  values (
    p_org, p_service, p_product, coalesce(p_details,'{}'), v_fee, v_cur, current_fx_rate_id(),
    v_paid_via, v_pricing_status, v_status, p_actor, v_idem
  )
  returning id, division_id into v_id, v_div;

  v_ev_key := 'svc:' || coalesce(p_org::text || ':' || v_idem, v_id::text);

  if v_pricing_status = 'QUOTE_REQUIRED' then
    perform public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, p_service, null, 'quote', 'service_request', v_id, 'Service quote required · ' || p_service, 'service_fees', v_div
    );
    perform public.staff_notify(
      null, 'operations', 'pricing.quote_required',
      'Service request needs pricing quote (' || p_service || ')',
      'Service request accepted as QUOTE_REQUIRED because the service price is unset.',
      '/office/services?f=open&r=' || v_id::text, 'service_request', v_id::text, 'quote-req:sr:' || v_id::text
    );
  elsif v_pricing_status = 'FREE' then
    perform public.pay_event(
      v_ev_key, p_org, v_cur, p_service, 0, 'explicit', 'service_request', v_id, 'Service fee (Free) · ' || p_service, 'usage', 'service_fees', v_div
    );
  elsif v_paid_via = 'wallet' then
    perform public.pay_event(
      v_ev_key, p_org, v_cur, p_service, v_fee, 'explicit', 'service_request', v_id, 'Service fee · ' || p_service, 'usage', 'service_fees', v_div
    );
  else
    perform public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, p_service, v_fee, 'usage', 'service_request', v_id, 'Service fee (awaiting invoice) · ' || p_service, 'service_fees', v_div
    );
  end if;

  perform log_status('service_request', v_id, null, v_status::text, p_source);
  perform emit_event('service_request.' || v_status, 'service_request', v_id, jsonb_build_object('org_id', p_org, 'service', p_service, 'pricing_status', v_pricing_status, 'source', coalesce(p_source,'web')));
  return v_id;
end $function$;

revoke all on function public.core_request_service(uuid, uuid, text, jsonb, uuid, text, text) from public, anon, authenticated;
grant execute on function public.core_request_service(uuid, uuid, text, jsonb, uuid, text, text) to service_role;

create or replace function public.create_dropship_product_request(
  p_title text,
  p_product_link text default null::text,
  p_category text default null::text,
  p_target_landed_cents bigint default null::bigint,
  p_monthly_volume_band text default null::text,
  p_ship_to_countries text[] default '{}'::text[],
  p_wants_brand boolean default false,
  p_notes text default null::text,
  p_images text[] default '{}'::text[],
  p_idem text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_title text := btrim(coalesce(p_title, ''));
  v_link text := nullif(btrim(coalesce(p_product_link, '')), '');
  v_cat text := nullif(btrim(coalesce(p_category, '')), '');
  v_band text := nullif(btrim(coalesce(p_monthly_volume_band, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_idem text := nullif(btrim(coalesce(p_idem, '')), '');
  v_rfq_idem text;
  v_countries text[];
  v_main_country text;
  v_qty integer;
  v_raw_fee bigint;
  v_fee bigint;
  v_pricing_status text;
  v_paid_via text;
  v_details text;
  v_rfq public.rfqs;
  v_ev_key text;
begin
  v_org := public.assert_dropship_new_activity();

  v_rfq_idem := case when v_idem is null then null else 'ds_req:' || v_idem end;
  if v_rfq_idem is not null then
    perform pg_advisory_xact_lock(hashtext('ds_req_idem:' || v_org::text || ':' || v_idem));
    select r.* into v_rfq
      from public.rfqs r
      join public.dropship_product_requests dpr on dpr.rfq_id = r.id
     where r.org_id = v_org and r.idempotency_key = v_rfq_idem
     limit 1;
    if v_rfq.id is not null then
      return jsonb_build_object(
        'ok', true,
        'idempotent', true,
        'rfq_id', v_rfq.id,
        'rfq_code', v_rfq.code,
        'fee_cents', v_rfq.fee_minor,
        'pricing_status', v_rfq.pricing_status
      );
    end if;
  end if;

  if length(v_title) < 2 or length(v_title) > 160 then
    raise exception 'INVALID_TITLE: Enter a product name between 2 and 160 characters.';
  end if;

  if v_link is not null and v_link !~* '^https?://' then
    raise exception 'INVALID_LINK: Product link must start with https:// or http://';
  end if;

  select coalesce(array_agg(distinct upper(btrim(c)) order by upper(btrim(c))), '{}'::text[])
    into v_countries
    from unnest(coalesce(p_ship_to_countries, '{}'::text[])) c
   where upper(btrim(c)) ~ '^[A-Z]{2}$';

  if coalesce(array_length(v_countries, 1), 0) = 0 then
    raise exception 'COUNTRY_REQUIRED: Choose at least one destination country.';
  end if;
  v_main_country := v_countries[1];

  v_qty := case v_band
    when 'Under 50' then 25
    when '50 to 200' then 100
    when '200 to 1,000' then 500
    when 'More than 1,000' then 1000
    else 50
  end;

  v_raw_fee := public.current_service_price('dropship_request', 'USD');
  if v_raw_fee is null then
    v_fee := 0;
    v_pricing_status := 'QUOTE_REQUIRED';
    v_paid_via := 'quote_required';
  elsif v_raw_fee = 0 then
    v_fee := 0;
    v_pricing_status := 'FREE';
    v_paid_via := 'free';
  else
    v_fee := v_raw_fee;
    v_pricing_status := 'PRICED';
    v_paid_via := case when public.setting_bool('wallet_enabled') then 'wallet' else 'invoice' end;
  end if;

  -- Free and unpriced quote requests remain unlocked for unverified orgs; paid requests enforce verified KYC before wallet charge.
  if v_fee > 0 then
    perform public.assert_org_kyc_verified(v_org, 'submit paid Dropship product requests');
  end if;

  v_details := array_to_string(
    array_remove(array[
      '[Dropship product request]',
      case when v_cat is not null then 'Category: ' || v_cat end,
      case when v_link is not null then 'Reference link: ' || v_link end,
      case when v_band is not null then 'Expected orders/month: ' || v_band end,
      'Ship to: ' || array_to_string(v_countries, ', '),
      case when coalesce(p_wants_brand, false) then 'Branding requested: Make My Brand (logo & packaging)' end,
      v_notes
    ], null),
    E'\n'
  );

  insert into public.rfqs (
    org_id,
    title,
    details,
    quantity,
    unit,
    destination_country,
    target_price_cents,
    incoterm,
    status,
    fee_minor,
    currency,
    expires_at,
    created_by,
    division_id,
    idempotency_key,
    pricing_status,
    paid_via
  ) values (
    v_org,
    v_title,
    v_details,
    v_qty,
    'pcs',
    v_main_country,
    case when p_target_landed_cents is not null and p_target_landed_cents >= 0 then p_target_landed_cents else null end,
    'DDP',
    'submitted',
    v_fee,
    'USD',
    now() + interval '14 days',
    v_uid,
    division_id_of('SRC'),
    v_rfq_idem,
    v_pricing_status,
    v_paid_via
  )
  returning * into v_rfq;

  insert into public.dropship_product_requests (
    rfq_id,
    org_id,
    product_link,
    category_label,
    monthly_volume_band,
    ship_to_countries,
    wants_brand,
    images
  ) values (
    v_rfq.id,
    v_org,
    v_link,
    v_cat,
    v_band,
    v_countries,
    coalesce(p_wants_brand, false),
    coalesce(p_images, '{}'::text[])
  );

  v_ev_key := 'ds_req:' || coalesce(v_org::text || ':' || v_idem, v_rfq.id::text);

  if v_pricing_status = 'QUOTE_REQUIRED' then
    perform public.record_pending_billable_event(
      v_ev_key, v_org, 'USD', 'dropship_request', null, 'quote', 'rfq', v_rfq.id, 'Dropship product request quote required', 'dropship_request_fees', division_id_of('SRC')
    );
    perform public.staff_notify(
      null, 'operations', 'pricing.quote_required',
      'Dropship product request needs pricing quote',
      'Dropship product request ' || v_title || ' accepted as QUOTE_REQUIRED because dropship_request price is unset.',
      '/office/rfqs/' || v_rfq.id::text, 'rfq', v_rfq.id::text, 'quote-req:ds-req:' || v_rfq.id::text
    );
  elsif v_pricing_status = 'FREE' then
    perform public.pay_event(
      v_ev_key, v_org, 'USD', 'dropship_request', 0, 'explicit', 'rfq', v_rfq.id, 'Dropship product request fee (Free)', 'usage', 'dropship_request_fees', division_id_of('SRC')
    );
  elsif v_paid_via = 'wallet' then
    perform public.pay_event(
      v_ev_key, v_org, 'USD', 'dropship_request', v_fee, 'explicit', 'rfq', v_rfq.id, 'Dropship product request fee', 'usage', 'dropship_request_fees', division_id_of('SRC')
    );
  else
    perform public.record_pending_billable_event(
      v_ev_key, v_org, 'USD', 'dropship_request', v_fee, 'usage', 'rfq', v_rfq.id, 'Dropship product request fee (awaiting invoice)', 'dropship_request_fees', division_id_of('SRC')
    );
  end if;

  perform public.log_status('rfq', v_rfq.id, null, 'submitted', 'dropship');
  perform public.emit_event('rfq.submitted', 'rfq', v_rfq.id, jsonb_build_object('org_id', v_org, 'source', 'dropship', 'code', v_rfq.code, 'pricing_status', v_pricing_status));

  return jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'rfq_id', v_rfq.id,
    'rfq_code', v_rfq.code,
    'fee_cents', v_fee,
    'pricing_status', v_pricing_status
  );
end $function$;

revoke all on function public.create_dropship_product_request(text, text, text, bigint, text, text[], boolean, text, text[], text) from public, anon;
grant execute on function public.create_dropship_product_request(text, text, text, bigint, text, text[], boolean, text, text[], text) to authenticated, service_role;
