-- 339 · Pricing v2 regression fix: keep wipe_demo_data() working when append-only staff_approvals
-- or PV2 wallet/billing rows exist for demo users or synthetic demo organisations.
--
-- Root cause:
--  1. Migration 323 (wallet_adjustments) + 335 (issue_payment_refund) write append-only rows in
--     public.staff_approvals (migration 255: trg_staff_approvals_guard refuses DELETE with
--     APPROVALS_APPEND_ONLY and refuses any UPDATE to request columns incl. org_id).
--  2. When @demo.octopusb2b.com users appear in staff_approvals (e.g. PV2 E2E on staging),
--     wipe_demo_data()'s generic auth.users FK cleanup loop tried DELETE FROM staff_approvals
--     and raised APPROVALS_APPEND_ONLY.
--  3. For a synthetic demo org (is_seed = true) with wallet_adjustments / staff_approvals /
--     billable_events / wallet_mandates:
--       - staff_approvals_org_id_fkey ON DELETE SET NULL updates staff_approvals.org_id to NULL
--         when the demo org is deleted, which staff_approvals_guard() previously blocked.
--       - wallet_adjustments, billable_events, billable_event_refunds, charge_event_keys,
--         document_payments, escrow_holds have ON DELETE RESTRICT to organizations / journals / documents.
--       - wallet_mandates.accepted_by has ON DELETE RESTRICT to auth.users.
--
-- Fix (reversible, migration-278 grants preserved):
--  - staff_approvals_guard(): permit ON DELETE SET NULL on org_id ONLY when the referenced
--    organizations row no longer exists and no other column changed (mirrors 330/333 guards).
--  - wipe_demo_data(): keep @demo.octopusb2b.com users referenced by append-only staff_approvals
--    (and non-seed wallet_adjustments / wallet_mandates); exclude those tables from the generic
--    auth.users FK loop; delete seed PV2 child rows before journals / documents / organizations.
--
-- Down: supabase/migrations/down/20261101000339_pv2_demo_wipe_approvals_compat.down.sql

create or replace function public.staff_approvals_guard()
returns trigger
language plpgsql
set search_path = public
as $function$
begin
  if tg_op = 'DELETE' then raise exception 'APPROVALS_APPEND_ONLY: approvals are never deleted'; end if;
  if tg_op = 'UPDATE'
     and old.org_id is not null
     and new.org_id is null
     and (to_jsonb(new) - 'org_id') is not distinct from (to_jsonb(old) - 'org_id')
     and not exists (select 1 from public.organizations o where o.id = old.org_id) then
    return new;
  end if;
  if (new.code, new.kind, new.amount_minor, new.currency, new.amount_usd_minor, new.limit_usd_minor, new.reason, new.org_id, new.ref_type,
      new.ref_id, new.details, new.requested_by, new.requested_at, new.requested_ip)
     is distinct from
     (old.code, old.kind, old.amount_minor, old.currency, old.amount_usd_minor, old.limit_usd_minor, old.reason, old.org_id, old.ref_type,
      old.ref_id, old.details, old.requested_by, old.requested_at, old.requested_ip) then
    raise exception 'APPROVAL_DECIDED: the request itself cannot be changed';
  end if;
  if old.status <> 'waiting' and (new.status, new.approved_by, new.decided_at, new.decided_ip, new.decision_note)
       is distinct from (old.status, old.approved_by, old.decided_at, old.decided_ip, old.decision_note) then
    raise exception 'APPROVAL_DECIDED: a decision cannot be changed';
  end if;
  if old.executed_at is not null and (new.executed_at, new.executed_by) is distinct from (old.executed_at, old.executed_by) then
    raise exception 'APPROVAL_DECIDED: already used';
  end if;
  return new;
end $function$;

revoke all on function public.staff_approvals_guard() from public, anon, authenticated;
grant execute on function public.staff_approvals_guard() to service_role;

create or replace function public.wipe_demo_data(p_confirm text, p_operator uuid default null::uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'auth'
as $function$
declare
  v_ref text := 'ydbxqrizjxpduqbgnwxg';                     -- the STAGING project (19 Nov 2026: staging only)
  v_counts jsonb := '{}';
  v_users uuid[];
  n bigint;
  fk record;
  s record;
  v_bad text := '';
  v_real_wallets jsonb;
  v_kept uuid[];
begin
  if p_confirm is distinct from 'DELETE DEMO DATA FOR ' || v_ref then
    raise exception 'WIPE_REFUSED: type exactly "DELETE DEMO DATA FOR %"', v_ref using errcode = 'P0001';
  end if;
  -- staging only (19 Nov 2026): refuse on any database not marked staging (live is 'production')
  if coalesce((select value #>> '{}' from site_settings where key = 'app_environment'), '') <> 'staging' then
    raise exception 'WIPE_REFUSED: demo data can only be wiped on the staging project' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('wipe_demo_data'));
  perform tag_seed_rows();   -- pick up anything created on demo rows since the migration
  -- real (not demo/test) customers' wallet balances, to prove the wipe did not change them
  select coalesce(jsonb_object_agg(w.account_id, w.balance_minor), '{}') into v_real_wallets
    from wallets w join organizations o on o.id = w.org_id where not o.is_seed;

  -- demo staff + demo buyer (admin@demo.octopusb2b.com is KEPT until the owner creates a real admin — owner decision)
  select coalesce(array_agg(id), '{}') into v_users from auth.users
   where email like '%@demo.octopusb2b.com' and email <> 'admin@demo.octopusb2b.com';
  -- Keep demo users referenced by append-only tables or non-seed records that FK-restrict auth.users:
  --  · fee_versions (211/219), warehouse_stock_movements (236), staff_approvals (255/323/335)
  --  · non-seed wallet_adjustments (323) and non-seed wallet_mandates (323/338)
  select coalesce(array_agg(u), '{}') into v_kept from unnest(v_users) u
   where exists (select 1 from fee_versions f where f.proposed_by = u or f.approved_by = u)
      or exists (select 1 from warehouse_stock_movements m where m.actor_id = u)
      or exists (select 1 from staff_approvals sa where sa.requested_by = u or sa.approved_by = u or sa.executed_by = u)
      or exists (
        select 1 from wallet_adjustments wa join organizations o on o.id = wa.org_id
         where not o.is_seed and (wa.requested_by = u or wa.approved_by = u)
      )
      or exists (
        select 1 from wallet_mandates wm join organizations o on o.id = wm.org_id
         where not o.is_seed and wm.accepted_by = u
      );
  v_users := array(select u from unnest(v_users) u where u <> all (v_kept));

  -- references to those users that don't cascade: null them (or drop the row when the column is NOT NULL),
  -- skipping append-only / org-scoped PV2 tables handled below
  for fk in
    select conrelid::regclass::text tbl, a.attname col, a.attnotnull nn
      from pg_constraint k join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
     where k.contype = 'f' and k.confrelid = 'auth.users'::regclass and k.confdeltype in ('a', 'r')
       and k.connamespace = 'public'::regnamespace
       and k.conrelid not in (
         'public.fee_versions'::regclass,
         'public.staff_approvals'::regclass,
         'public.wallet_adjustments'::regclass,
         'public.wallet_mandates'::regclass
       )
  loop
    if fk.nn then execute format('delete from %s where %I = any($1)', fk.tbl, fk.col) using v_users;
    else execute format('update %s set %I = null where %I = any($1)', fk.tbl, fk.col, fk.col) using v_users; end if;
  end loop;

  -- seed rows, children before parents. Every FK into these tables is NO ACTION / RESTRICT, so links from rows that stay
  -- (or that are deleted later in this list) are cleared first.
  update finance_approvals set executed_journal_id = null where executed_journal_id in (select id from journals where is_seed);
  delete from finance_approvals where order_id in (select id from orders where is_seed)
     or org_id in (select id from organizations where is_seed) or supplier_id in (select id from suppliers where is_seed);
  -- Pricing v2 (322-338): wallet_adjustments, billable_events, refunds, charge keys, document_payments, escrow_holds, mandates
  update store_orders set wallet_hold_id = null where org_id in (select id from organizations where is_seed);
  update escrow_holds set hold_journal_id = null where hold_journal_id in (select id from journals where is_seed);
  delete from escrow_holds where org_id in (select id from organizations where is_seed);
  delete from wallet_holds where org_id in (select id from organizations where is_seed);   get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('wallet_holds', n);
  delete from billable_event_refunds where org_id in (select id from organizations where is_seed)
     or journal_id in (select id from journals where is_seed)
     or billable_event_id in (
       select id from billable_events
        where org_id in (select id from organizations where is_seed)
           or journal_id in (select id from journals where is_seed)
           or document_id in (select id from documents where is_seed)
     );
  delete from charge_event_keys where org_id in (select id from organizations where is_seed)
     or billable_event_id in (
       select id from billable_events
        where org_id in (select id from organizations where is_seed)
           or journal_id in (select id from journals where is_seed)
           or document_id in (select id from documents where is_seed)
     );
  delete from failed_charges where org_id in (select id from organizations where is_seed)
     or resolved_journal_id in (select id from journals where is_seed);
  delete from billable_events where org_id in (select id from organizations where is_seed)
     or journal_id in (select id from journals where is_seed)
     or document_id in (select id from documents where is_seed);
  delete from document_payments where org_id in (select id from organizations where is_seed)
     or journal_id in (select id from journals where is_seed)
     or document_id in (select id from documents where is_seed)
     or invoice_id in (select id from documents where is_seed);
  delete from wallet_adjustments where org_id in (select id from organizations where is_seed)
     or journal_id in (select id from journals where is_seed);
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('wallet_adjustments', n);
  delete from wallet_mandates where org_id in (select id from organizations where is_seed);
  delete from ledger_entries where is_seed;                   get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('ledger_entries', n);
  delete from journals where is_seed;                         get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('journals', n);
  delete from assistant_messages where is_seed;               get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('assistant_messages', n);
  delete from assistant_sessions where is_seed;               get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('assistant_sessions', n);
  delete from ad_campaigns where is_seed;                     get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('ad_campaigns', n);
  update escalations set ticket_id = null where ticket_id in (select id from tickets where is_seed);
  delete from tickets where is_seed;                          get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('tickets', n);
  delete from shipments where is_seed;                        get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('shipments', n);
  delete from wallet_topups where is_seed;                    get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('wallet_topups', n);
  update wallet_topups set payment_id = null where payment_id in (select id from payments where is_seed);
  delete from payments where is_seed;                         get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('payments', n);
  -- Turnkey T2–T6 client projects of demo / test companies (migration T6: moved before documents — their fee, deposit,
  -- balance, inspection and trip proformas point at documents with FK restrict; those rows go with the project)
  delete from tk_client_projects p where p.org_id in (select id from organizations where is_seed)
     or exists (select 1 from tk_client_project_staff tps where tps.project_id = p.id and tps.is_seed);
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('tk_client_projects', n);
  delete from documents where is_seed;                        get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('documents', n);
  delete from proforma_invoices where is_seed;                get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('proforma_invoices', n);
  update orders set pool_pledge_id = null where pool_pledge_id in (select id from pool_pledges where is_seed);
  update pool_pledges set order_id = null where order_id in (select id from orders where is_seed);
  delete from pool_pledges where is_seed;                     get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('pool_pledges', n);
  delete from orders where is_seed;                           get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('orders', n);
  delete from quotes where is_seed;                           get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('quotes', n);
  delete from rfqs where is_seed;                             get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('rfqs', n);
  delete from service_requests where is_seed;                 get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('service_requests', n);
  delete from pools where is_seed;                            get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('pools', n);
  update import_rows set product_id = null where product_id in (select id from products where is_seed);
  delete from products where is_seed;                         get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('products', n);
  update import_jobs set supplier_id = null where supplier_id in (select id from suppliers where is_seed);
  update payouts set supplier_id = null where supplier_id in (select id from suppliers where is_seed);
  delete from suppliers where is_seed;                        get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('suppliers', n);
  -- Warehouse OS W1–W2b rows of demo / test companies (migration 230; Turnkey projects go before documents since T6); stock movements are never deleted
  delete from wh_clients where org_id in (select id from organizations where is_seed);
  -- Warehouse OS W3a (migration W3a): warehouse orders of demo / test companies (and Dropship orders of their store orders) —
  -- lines, picks, scans, photo records and override attempts go with them — before their lots (pick records point at lots).
  -- Stock movements are never deleted (their wh_order_id has no foreign key); packing photos stay in storage until the
  -- retention job (W6) removes them.
  delete from wh_orders where org_id in (select id from organizations where is_seed)
     or store_order_id in (select so.id from store_orders so where so.org_id in (select id from organizations where is_seed));
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('wh_orders', n);
  delete from wh_location_moves where lot_id in (select id from wh_lots where org_id in (select id from organizations where is_seed))
     or pallet_id in (select id from wh_pallets where org_id in (select id from organizations where is_seed));
  delete from wh_transfer_picks where lot_id in (select id from wh_lots where org_id in (select id from organizations where is_seed))
     or pallet_id in (select id from wh_pallets where org_id in (select id from organizations where is_seed));
  delete from wh_bin_stock where lot_id in (select id from wh_lots where org_id in (select id from organizations where is_seed))
     or pallet_id in (select id from wh_pallets where org_id in (select id from organizations where is_seed));
  update wh_transfer_lines set dest_lot_id = null where dest_lot_id in (select id from wh_lots where org_id in (select id from organizations where is_seed));
  delete from wh_pallets where org_id in (select id from organizations where is_seed);
  delete from wh_lots where org_id in (select id from organizations where is_seed);
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('wh_lots', n);
  delete from wh_asns where org_id in (select id from organizations where is_seed);
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('wh_asns', n);
  delete from wh_client_skus where org_id in (select id from organizations where is_seed);
  delete from wallet_withdrawals where org_id in (select id from organizations where is_seed);
  delete from ledger_accounts where org_id in (select id from organizations where is_seed);
  delete from organizations where is_seed;                    get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('organizations', n);
  delete from auth.users where id = any(v_users);             get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('demo_users', n);
  v_counts := v_counts || jsonb_build_object('demo_users_kept_fee_history', coalesce(array_length(v_kept, 1), 0));

  -- (19 Nov 2026) real customers' notifications are no longer touched: the wipe deletes only rows marked as demo/test

  -- human codes restart at 1001 (or after the highest code that still exists)
  for s in select * from (values
      ('seq_supplier_code', 'suppliers', 'code', '^OCT-(\d+)$'),
      ('seq_rfq', 'rfqs', 'code', '^RFQ-(\d+)$'),
      ('seq_order', 'orders', 'code', '^ORD-(\d+)$'),
      ('seq_shipment', 'shipments', 'code', '^SHP-(\d+)$'),
      ('seq_ticket', 'tickets', 'code', '^TKT-(\d+)$'),
      ('seq_pool', 'pools', 'code', '^POOL-(\d+)$'),
      ('seq_service_request', 'service_requests', 'code', '^SRV-(\d+)$'),
      ('seq_export', 'data_exports', 'code', '^EX-(\d+)$'),
      ('seq_restore', 'restore_requests', 'code', '^RS-(\d+)$'),
      ('seq_journal', 'journals', 'number', '^JRN-(\d+)$'),
      ('seq_pi', 'proforma_invoices', 'number', '^PI-\d{4}-(\d+)$'),
      ('seq_invoice', 'documents', 'number', '^INV-\d{4}-(\d+)$'),
      ('seq_quote', 'quotes', 'code', '^QT-(\d+)$'),
      ('seq_buyer_code', 'organizations', 'buyer_code', '^BUYER-(\d+)$')
    ) v(seq, tbl, col, rx)
  loop
    if to_regclass('public.' || s.seq) is null then continue; end if;
    execute format('select coalesce(max((substring(%I from %L))::bigint), 0) from %I', s.col, s.rx, s.tbl) into n;
    perform setval(s.seq, greatest(1000, n), true);
  end loop;

  -- launch defaults (audit C3 / K7)
  update site_settings set value = jsonb_set(coalesce(value, '{}'), '{amount_minor}', '0') || '{"verified_only": true}'::jsonb, updated_at = now()
   where key = 'wallet_credit_default';
  update site_settings set value = 'false'::jsonb, updated_at = now() where key = 'supplier_portal_enabled';
  update site_settings set value = 'true'::jsonb, updated_at = now() where key = 'pool_enabled';
  -- category names: capitalise the first letter of hand-typed lowercase names ("kitchen utensils" → "Kitchen utensils")
  update categories set name = upper(left(name, 1)) || substr(name, 2) where name ~ '^[a-z]';

  -- verify
  select string_agg(t, ', ') into v_bad from (
    select 'organizations' t where exists (select 1 from organizations where is_seed) union all
    select 'suppliers' where exists (select 1 from suppliers where is_seed) union all
    select 'products' where exists (select 1 from products where is_seed) union all
    select 'orders' where exists (select 1 from orders where is_seed) union all
    select 'journals' where exists (select 1 from journals where is_seed) union all
    select 'ledger_entries' where exists (select 1 from ledger_entries where is_seed) union all
    select 'pools' where exists (select 1 from pools where is_seed) union all
    select 'demo users' where exists (select 1 from auth.users where email like '%@demo.octopusb2b.com' and email <> 'admin@demo.octopusb2b.com' and id <> all (v_kept)) union all
    select 'ledger not balanced' where coalesce((select sum(debit_cents - credit_cents) from ledger_entries), 0) <> 0 union all
    -- 19 Nov 2026: real customers may hold money (e.g. on staging); the check is that their balances did not change
    select 'real wallet balance changed' where v_real_wallets is distinct from
      (select coalesce(jsonb_object_agg(w.account_id, w.balance_minor), '{}') from wallets w join organizations o on o.id = w.org_id where not o.is_seed) union all
    select 'open pools' where exists (select 1 from pools where status in ('open', 'locked'))) x;
  if v_bad is not null then raise exception 'WIPE_VERIFY_FAILED: %', v_bad; end if;

  insert into audit_log(actor_id, action, entity, entity_id, details)
    values (p_operator, 'demo_data_wiped', 'database', v_ref, jsonb_build_object('counts', v_counts, 'at', now()));
  insert into site_settings(key, value, description) values ('demo_wipe',
      jsonb_build_object('at', now(), 'by', p_operator, 'by_name', (select full_name from profiles where id = p_operator), 'counts', v_counts),
      'When the demo dataset was removed (ADDON-24). Drives the one-time "Add your first supplier" banner on /admin.')
    on conflict (key) do update set value = excluded.value, updated_at = now();
  return v_counts;
end $function$;

revoke all on function public.wipe_demo_data(text, uuid) from public, anon, authenticated;
grant execute on function public.wipe_demo_data(text, uuid) to service_role;
