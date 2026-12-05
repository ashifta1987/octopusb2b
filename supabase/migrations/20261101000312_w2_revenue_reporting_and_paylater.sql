-- 312 · Phase 0A (W2) · Revenue duplication, cost-centre KPI reporting, poolpi: double-booking, and Pay-later lifecycle fixes.
--
-- Addresses:
--  1. FIN-001: division_report() excludes cc: splits and any revenue journal already represented by a commercial_invoice /
--     credit_note in documents (Dropship wallet/pay_later/protection-release/reweigh/plan-billing, SaaS wallet/card/pay_later,
--     B2B paylater-ar / cancellations), and counts fully paid Pay-now B2B orders (SRC/MMB/TK/POOL) that settle via
--     pi:/poolpi: + receipts without an intermediate commercial_invoice. Also excludes poolcancel-*/pooldefault: AR reversals
--     matching excluded poolpi: and hides 'paid' proformas from pipeline.
--  2. FIN-002: admin_revenue_by_stream() excludes internal cost-centre reclassification journals (idempotency_key like 'cc:%')
--     so Finance KPIs and exports show 1x Gross Revenue and real Refunds only, while cc_report() keeps cost-centre splits.
--  3. FIN-004: New internal helper order_ar_posted(uuid) checks pi:, poolpi:<order_id/pledge_id>, and paylater-ar: across
--     confirm_aggregator_webhook() (ONLY that check changed; W3 owns webhook) and issue_pay_later_shipment_invoice().
--  4. FIN-015: trg_orders_pay_later_lifecycle() triggers on status in ('shipped', 'delivered'); ds_order_charge_core() guards
--     checkout_pay_later() via transaction GUC so order_confirmation trigger never double-invoices/double-books revenue;
--     direct checkout_pay_later(..., 'dropship_order', ...) delegates to ds_order_charge_core(); checkout_pay_later() avoids
--     duplicate commercial_invoice / missing AR on 'order' when trigger='order_confirmation'; cancel_store_order() releases
--     any open 'reserved' credit_reservations on dropship_order.
--
-- Down: supabase/migrations/down/20261101000312_w2_revenue_reporting_and_paylater.down.sql

-- 1. Helper: true if an AR/Revenue journal (pi:, poolpi:, or paylater-ar:) was already posted for this order
create or replace function public.order_ar_posted(p_order uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.journals j
     where (j.ref_type = 'order' and j.ref_id = p_order
            and coalesce(j.idempotency_key, '') ~ '^(pi|poolpi|paylater-ar):')
        or exists (
          select 1
            from public.orders o
           where o.id = p_order
             and o.pool_pledge_id is not null
             and j.idempotency_key = 'poolpi:' || o.pool_pledge_id::text
        )
  );
$$;
revoke all on function public.order_ar_posted(uuid) from public, anon, authenticated;
grant execute on function public.order_ar_posted(uuid) to service_role;

-- 2. FIN-002: admin_revenue_by_stream excludes internal cc: cost-centre reclassification journals
create or replace function public.admin_revenue_by_stream(
  p_from timestamp with time zone default null::timestamp with time zone,
  p_to timestamp with time zone default null::timestamp with time zone
)
returns table(month date, stream text, credit_cents bigint, debit_cents bigint, net_cents bigint, currency text, net_converted_minor bigint)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare v_cur text := current_platform_currency();
begin
  if not (can('finance','view') or can('dashboard','view')) then raise exception 'FORBIDDEN'; end if;
  return query
    select x.m, x.s, x.c, x.d, x.n, x.cur, convert_amount(x.n, x.cur, v_cur)
    from (
      select date_trunc('month', j.created_at)::date m, coalesce(j.stream, split_part(replace(la.code, 'rev:', ''), ':', 1)) s,
             sum(le.credit_cents)::bigint c, sum(le.debit_cents)::bigint d, sum(le.credit_cents - le.debit_cents)::bigint n, la.currency::text cur
      from ledger_entries le join ledger_accounts la on la.id = le.account_id and la.kind = 'revenue' join journals j on j.id = le.journal_id
      where not j.is_seed
        and coalesce(j.idempotency_key, '') not like 'cc:%'
        and (p_from is null or j.created_at >= p_from)
        and (p_to is null or j.created_at < p_to)
      group by 1, 2, la.currency) x
    order by 1 desc, 5 desc;
end $function$;
revoke all on function public.admin_revenue_by_stream(timestamp with time zone, timestamp with time zone) from public, anon;
grant execute on function public.admin_revenue_by_stream(timestamp with time zone, timestamp with time zone) to authenticated, service_role;

-- 3. FIN-001: division_report() single-counts invoiced, uninvoiced-ledger, and Pay-now B2B order revenue
create or replace function public.division_report(
  p_from timestamp with time zone default null::timestamp with time zone,
  p_to timestamp with time zone default null::timestamp with time zone,
  p_include_test boolean default false
)
returns table(
  line text, division_code text, division_name text, sort_order integer,
  revenue_by_currency jsonb, revenue_converted_minor bigint,
  orders_count integer, orders_by_currency jsonb, orders_converted_minor bigint,
  open_work integer, open_detail jsonb,
  pipeline_count integer, pipeline_by_currency jsonb, pipeline_converted_minor bigint,
  deposits_by_currency jsonb, deposits_converted_minor bigint
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare v_cur text := current_platform_currency();
begin
  if not (can('finance', 'view') or can('dashboard', 'view')) then raise exception 'FORBIDDEN'; end if;
  return query
  with rev_raw as (
    select case when j.division_id is not null then 'division' when j.report_line = 'advertising' then 'advertising' else 'company' end as ln,
           j.division_id as div, la.currency::text as cur, (le.credit_cents - le.debit_cents)::bigint as amt
      from ledger_entries le
      join ledger_accounts la on la.id = le.account_id and la.kind = 'revenue'
      join journals j on j.id = le.journal_id
     where (p_include_test or not j.is_seed)
       and (p_from is null or j.created_at >= p_from)
       and (p_to is null or j.created_at < p_to)
       and coalesce(j.idempotency_key, '') !~ '^(pi|poolpi|doc-ar|doc-void|poolcancel-ar|poolcancel-refund|pooldefault|escrow-pi-rev|cc):'
       and not (
         j.ref_type = 'document'
         and exists (
           select 1 from documents x
            where x.id = j.ref_id
              and (x.doc_type = 'proforma_invoice'
                   or (x.doc_type in ('commercial_invoice', 'credit_note') and coalesce(x.status, '') not in ('void', 'cancelled')))
         )
       )
       and not (
         j.ref_type = 'order'
         and exists (
           select 1 from documents x
            where x.order_id = j.ref_id
              and x.doc_type = 'commercial_invoice'
              and coalesce(x.status, '') not in ('void', 'cancelled')
         )
       )
       and not (
         j.ref_type = 'store_order'
         and (
           (coalesce(j.idempotency_key, '') ~ '^(ds-charge|ds-paylater-ar|pay-ds-agg):'
            and exists (
              select 1 from dropship_order_intake x
              join documents d on d.id = x.invoice_id
              where x.store_order_id = j.ref_id
                and d.doc_type = 'commercial_invoice'
                and coalesce(d.status, '') not in ('void', 'cancelled')
            ))
           or (coalesce(j.idempotency_key, '') ~ '^ds-refund:'
            and exists (
              select 1 from dropship_order_intake x
              join documents d on d.id = x.credit_document_id
              where x.store_order_id = j.ref_id
                and d.doc_type = 'credit_note'
                and coalesce(d.status, '') not in ('void', 'cancelled')
            ))
           or (coalesce(j.idempotency_key, '') ~ '^ds10-reweigh:'
            and exists (
              select 1 from dropship_reweighs rw
              join documents d on d.id = rw.invoice_id
              where rw.store_order_id = j.ref_id
                and d.doc_type = 'commercial_invoice'
                and coalesce(d.status, '') not in ('void', 'cancelled')
            ))
           or (coalesce(j.idempotency_key, '') ~ '^ds10-reweigh-refund:'
            and exists (
              select 1 from dropship_reweighs rw
              join documents d on d.id = rw.credit_document_id
              where rw.store_order_id = j.ref_id
                and d.doc_type = 'credit_note'
                and coalesce(d.status, '') not in ('void', 'cancelled')
            ))
         )
       )
       and not (
         j.ref_type = 'wallet_hold'
         and exists (
           select 1 from escrow_holds h
           join documents d on d.id = h.invoice_id
           where h.id = j.ref_id
             and d.doc_type = 'commercial_invoice'
             and coalesce(d.status, '') not in ('void', 'cancelled')
         )
       )
       and not (
         j.ref_type = 'dropship_plan_charge'
         and exists (
           select 1 from dropship_plan_charges c
           join documents d on d.id = c.invoice_id
           where c.id = j.ref_id
             and d.doc_type = 'commercial_invoice'
             and coalesce(d.status, '') not in ('void', 'cancelled')
         )
       )
       and not (
         j.ref_type = 'payment'
         and (
           exists (
             select 1 from payment_checkouts chk
             join documents d on d.doc_type = 'commercial_invoice'
              and coalesce(d.status, '') not in ('void', 'cancelled')
              and chk.target_type = 'saas_subscription'
              and d.data ->> 'subscription_id' = chk.target_id::text
             where chk.id = j.ref_id
           )
           or exists (
             select 1 from payments p
             join documents d on d.order_id = p.order_id
              and d.doc_type = 'commercial_invoice'
              and coalesce(d.status, '') not in ('void', 'cancelled')
             where p.id = j.ref_id
           )
         )
       )
    union all
    select case when d.division_id is not null then 'division' else 'company' end, d.division_id, coalesce(d.currency, 'USD')::text,
           (case d.doc_type when 'credit_note' then -1 else 1 end * coalesce(d.subtotal_cents, greatest(0::bigint, coalesce(d.amount_cents, 0) - coalesce(d.vat_cents, 0)), 0))::bigint
      from documents d
     where d.doc_type in ('commercial_invoice', 'credit_note') and coalesce(d.status, '') not in ('void', 'cancelled')
       and (p_include_test or not d.is_seed) and (p_from is null or d.created_at >= p_from) and (p_to is null or d.created_at < p_to)
    union all
    select case when o.division_id is not null then 'division' else 'company' end, o.division_id, coalesce(o.currency, 'USD')::text,
           coalesce(o.subtotal_cents, greatest(0::bigint, coalesce(o.total_cents, 0) - coalesce(o.vat_cents, 0)), 0)::bigint
      from orders o
     where o.status <> 'cancelled'
       and o.total_cents > 0
       and o.paid_cents >= o.total_cents
       and (p_include_test or not o.is_seed)
       and (
         p_from is null
         or coalesce((select max(coalesce(p.confirmed_at, p.created_at)) from payments p where p.order_id = o.id and p.status = 'confirmed'), o.updated_at, o.created_at) >= p_from
       )
       and (
         p_to is null
         or coalesce((select max(coalesce(p.confirmed_at, p.created_at)) from payments p where p.order_id = o.id and p.status = 'confirmed'), o.updated_at, o.created_at) < p_to
       )
       and not exists (
         select 1 from documents d
          where d.order_id = o.id
            and d.doc_type = 'commercial_invoice'
            and coalesce(d.status, '') not in ('void', 'cancelled')
       )
       and not exists (
         select 1 from payments p
         join journals j on j.ref_type = 'payment' and j.ref_id = p.id
         join ledger_entries le on le.journal_id = j.id
         join ledger_accounts la on la.id = le.account_id and la.kind = 'revenue'
         where p.order_id = o.id
       )
       and not exists (
         select 1 from journals j
         join ledger_entries le on le.journal_id = j.id
         join ledger_accounts la on la.id = le.account_id and la.kind = 'revenue'
         where j.ref_type = 'order' and j.ref_id = o.id
           and coalesce(j.idempotency_key, '') !~ '^(pi|poolpi|paylater-ar|poolcancel-ar|poolcancel-refund|pooldefault|escrow-pi-rev|cc):'
       )),
  rev as (select r.ln, r.div, r.cur, sum(r.amt)::bigint as net from rev_raw r group by 1, 2, 3),
  pipe as (
    select d.division_id as div, coalesce(d.currency, 'USD')::text as cur, count(*)::int as n, sum(coalesce(d.amount_cents, 0) - coalesce(d.paid_cents, 0))::bigint as v
      from documents d
     where d.doc_type = 'proforma_invoice' and coalesce(d.status, '') not in ('void', 'cancelled', 'invoiced', 'paid')
       and (p_include_test or not d.is_seed) and (p_from is null or d.created_at >= p_from) and (p_to is null or d.created_at < p_to)
       and not (d.order_id is not null and exists (select 1 from documents i where i.order_id = d.order_id and i.doc_type = 'commercial_invoice' and coalesce(i.status, '') not in ('void', 'cancelled')))
     group by 1, 2),
  dep as (
    select d.division_id as div, p.currency::text as cur, sum(p.amount_cents)::bigint as v
      from document_payments p join documents d on d.id = p.document_id
     where p.invoice_id is null and (p_include_test or not d.is_seed) and (p_from is null or p.created_at >= p_from) and (p_to is null or p.created_at < p_to)
     group by 1, 2),
  ord as (
    select o.division_id as div, o.currency::text as cur, count(*)::int as n, sum(o.total_cents)::bigint as v
      from orders o
     where o.status <> 'cancelled' and (p_include_test or not o.is_seed) and (p_from is null or o.created_at >= p_from) and (p_to is null or o.created_at < p_to)
     group by 1, 2),
  work as (
    select division_id as div, 'rfqs' as k, count(*)::int as n from rfqs where status in ('submitted', 'assigned', 'quoting') and (p_include_test or not is_seed) group by 1
    union all select division_id, 'service_requests', count(*)::int from service_requests where status in ('requested', 'paid', 'accepted', 'in_progress', 'report_ready') and (p_include_test or not is_seed) group by 1
    union all select division_id, 'orders', count(*)::int from orders where status not in ('delivered', 'closed', 'cancelled') and (p_include_test or not is_seed) group by 1
    union all select division_id, 'brand_projects', count(*)::int from brand_projects b where status <> 'closed' and (p_include_test or not exists (select 1 from organizations g where g.id = b.org_id and g.is_seed)) group by 1
    union all select division_id, 'pools', count(*)::int from pools where status in ('open', 'locked', 'confirmed', 'shipped') and (p_include_test or not is_seed) group by 1
    union all select p.division_id, 'turnkey_projects', count(*)::int from tk_client_projects p where p.status in ('open', 'on_hold')
      and (p_include_test or (not exists (select 1 from tk_client_project_staff s where s.project_id = p.id and s.is_seed)
                              and not exists (select 1 from organizations g where g.id = p.org_id and g.is_seed))) group by 1
    union all select division_id, 'shipments', count(*)::int from shipments where status not in ('delivered', 'returned') and (p_include_test or not is_seed) group by 1),
  divs as (select d.id, d.code, d.name, d.sort_order from divisions d where in_division(d.id)),
  company_wide as (select in_division(null) as ok)
  select 'division'::text, d.code, d.name, d.sort_order,
         coalesce((select jsonb_object_agg(r.cur, r.net) from rev r where r.ln = 'division' and r.div = d.id), '{}'::jsonb),
         coalesce((select sum(convert_amount(r.net, r.cur, v_cur)) from rev r where r.ln = 'division' and r.div = d.id), 0)::bigint,
         coalesce((select sum(o.n) from ord o where o.div = d.id), 0)::int,
         coalesce((select jsonb_object_agg(o.cur, o.v) from ord o where o.div = d.id), '{}'::jsonb),
         coalesce((select sum(convert_amount(o.v, o.cur, v_cur)) from ord o where o.div = d.id), 0)::bigint,
         coalesce((select sum(w.n) from work w where w.div = d.id), 0)::int,
         coalesce((select jsonb_object_agg(w.k, w.n) from work w where w.div = d.id), '{}'::jsonb),
         coalesce((select sum(p.n) from pipe p where p.div = d.id), 0)::int,
         coalesce((select jsonb_object_agg(p.cur, p.v) from pipe p where p.div = d.id), '{}'::jsonb),
         coalesce((select sum(convert_amount(p.v, p.cur, v_cur)) from pipe p where p.div = d.id), 0)::bigint,
         coalesce((select jsonb_object_agg(x.cur, x.v) from dep x where x.div = d.id), '{}'::jsonb),
         coalesce((select sum(convert_amount(x.v, x.cur, v_cur)) from dep x where x.div = d.id), 0)::bigint
    from divs d
  union all
  select l.ln, null, case l.ln when 'advertising' then 'Advertising' else 'Company-wide (other)' end, case l.ln when 'advertising' then 98 else 99 end,
         coalesce((select jsonb_object_agg(r.cur, r.net) from rev r where r.ln = l.ln), '{}'::jsonb),
         coalesce((select sum(convert_amount(r.net, r.cur, v_cur)) from rev r where r.ln = l.ln), 0)::bigint,
         0, '{}'::jsonb, 0::bigint, 0, '{}'::jsonb,
         case when l.ln = 'company' then coalesce((select sum(p.n) from pipe p where p.div is null), 0)::int else 0 end,
         case when l.ln = 'company' then coalesce((select jsonb_object_agg(p.cur, p.v) from pipe p where p.div is null), '{}'::jsonb) else '{}'::jsonb end,
         case when l.ln = 'company' then coalesce((select sum(convert_amount(p.v, p.cur, v_cur)) from pipe p where p.div is null), 0)::bigint else 0::bigint end,
         case when l.ln = 'company' then coalesce((select jsonb_object_agg(x.cur, x.v) from dep x where x.div is null), '{}'::jsonb) else '{}'::jsonb end,
         case when l.ln = 'company' then coalesce((select sum(convert_amount(x.v, x.cur, v_cur)) from dep x where x.div is null), 0)::bigint else 0::bigint end
    from (values ('advertising'), ('company')) l(ln), company_wide cw
   where cw.ok
  order by 4;
end $function$;
revoke all on function public.division_report(timestamp with time zone, timestamp with time zone, boolean) from public, anon;
grant execute on function public.division_report(timestamp with time zone, timestamp with time zone, boolean) to authenticated, service_role;

-- 4. FIN-004 (webhook check ONLY — W3 owns remaining webhook changes): check order_ar_posted(v_ord.id) instead of only 'pi:'
create or replace function public.confirm_aggregator_webhook(
  p_provider text, p_event_id text, p_event_type text, p_checkout_id uuid, p_amount_cents bigint, p_currency text,
  p_provider_payment_id text default null::text, p_provider_customer_id text default null::text,
  p_provider_payment_method_id text default null::text, p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing public.payment_webhook_events;
  chk public.payment_checkouts;
  v_j uuid;
  v_hold_id uuid;
  v_pay_id uuid;
  v_pledge public.pool_pledges;
  v_pool public.pools;
begin
  if btrim(coalesce(p_event_id, '')) = '' then raise exception 'EVENT_ID_REQUIRED'; end if;

  select * into v_existing from public.payment_webhook_events where provider = p_provider and event_id = p_event_id;
  if v_existing.id is not null then
    return jsonb_build_object('webhook_event_id', v_existing.id, 'checkout_id', v_existing.checkout_id, 'journal_id', v_existing.journal_id, 'repeated', true);
  end if;

  select * into chk from public.payment_checkouts where id = p_checkout_id for update;
  if chk.id is null then raise exception 'CHECKOUT_NOT_FOUND'; end if;

  if p_amount_cents is distinct from chk.total_amount_cents then
    raise exception 'WEBHOOK_AMOUNT_MISMATCH: checkout expects % cents, webhook reported % cents', chk.total_amount_cents, p_amount_cents;
  end if;
  if upper(btrim(coalesce(p_currency, ''))) is distinct from btrim(chk.currency) then
    raise exception 'WEBHOOK_CURRENCY_MISMATCH: checkout expects %, webhook reported %', chk.currency, p_currency;
  end if;

  if chk.status = 'paid' then
    insert into public.payment_webhook_events (provider, event_id, event_type, checkout_id, amount_cents, currency, journal_id, payload)
    values (p_provider, p_event_id, p_event_type, chk.id, p_amount_cents, chk.currency, chk.journal_id, coalesce(p_payload, '{}'::jsonb));
    return jsonb_build_object('checkout_id', chk.id, 'journal_id', chk.journal_id, 'hold_id', chk.hold_id, 'repeated', true);
  end if;

  if chk.save_payment_method and nullif(btrim(coalesce(p_provider_customer_id, '')), '') is not null
     and nullif(btrim(coalesce(p_provider_payment_method_id, '')), '') is not null then
    insert into public.customer_payment_methods (
      org_id, provider, provider_customer_id, provider_payment_method_id,
      method_kind, label, consented_for_recurring, consented_at, is_default
    )
    values (chk.org_id, p_provider, btrim(p_provider_customer_id), btrim(p_provider_payment_method_id), chk.method_kind, initcap(p_provider) || ' ' || chk.method_kind, true, now(), true)
    on conflict (org_id, provider, provider_payment_method_id) do update
      set consented_for_recurring = true, consented_at = now(), is_default = true;
  end if;

  if chk.payment_option = 'payment_protection' then
    v_hold_id := create_escrow_hold_internal(
      chk.org_id, chk.division_id, chk.service, chk.target_type, chk.target_id,
      'aggregator', chk.base_amount_cents, chk.currency, 'chk-hold:' || chk.id::text, chk.id
    );
    select hold_journal_id into v_j from public.escrow_holds where id = v_hold_id;

    if chk.surcharge_cents > 0 then
      perform post_journal(
        'Payment aggregator surcharge · ' || chk.id::text,
        jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.surcharge_cents, 'credit', 0),
          jsonb_build_object('account', revenue_account('service_fees', chk.currency), 'debit', 0, 'credit', chk.surcharge_cents)
        ),
        'chk-surcharge:' || chk.id::text, 'service_fees', 'payment', chk.id
      );
    end if;

    if chk.target_type = 'pool_pledge' then
      update public.pool_pledges set status = 'paid', paid_at = now(), updated_at = now() where id = chk.target_id;
    end if;
  else
    if chk.target_type = 'order' then
      declare
        v_ord public.orders;
        v_pay_j uuid;
        v_new_paid bigint;
        v_new_st order_status;
        v_has_pi boolean;
        v_sub bigint;
        v_vat bigint;
        v_entries jsonb;
      begin
        select * into v_ord from public.orders where id = coalesce(chk.order_id, chk.target_id) for update;
        if v_ord.id is null then raise exception 'ORDER_NOT_FOUND'; end if;
        insert into public.payments (order_id, org_id, division_id, legal_entity_id, purpose, method, amount_cents, currency, status, reference, provider_event_id, confirmed_at)
        values (
          v_ord.id, chk.org_id, coalesce(v_ord.division_id, chk.division_id), chk.legal_entity_id,
          case when v_ord.paid_cents < v_ord.deposit_cents then 'deposit' else 'balance' end,
          p_provider, chk.base_amount_cents, chk.currency, 'confirmed',
          coalesce(p_provider_payment_id, p_event_id), p_provider || ':' || p_event_id, now()
        )
        returning id into v_pay_id;

        v_has_pi := public.order_ar_posted(v_ord.id);
        if v_has_pi then
          v_entries := jsonb_build_array(
            jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
            jsonb_build_object('account', receivable_account(chk.org_id, chk.currency), 'debit', 0, 'credit', chk.base_amount_cents, 'org', chk.org_id::text)
          );
        else
          select s.subtotal_part, s.vat_part into v_sub, v_vat
            from public.split_vat_inclusive(chk.base_amount_cents, coalesce(v_ord.subtotal_cents, greatest(0::bigint, v_ord.total_cents - coalesce(v_ord.vat_cents, 0))), coalesce(v_ord.vat_cents, 0)) s;
          v_entries := jsonb_build_array(
            jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
            jsonb_build_object('account', revenue_account('orders', chk.currency), 'debit', 0, 'credit', v_sub)
          );
          if v_vat > 0 then
            v_entries := v_entries || jsonb_build_array(
              jsonb_build_object('account', public.vat_output_account(chk.currency), 'debit', 0, 'credit', v_vat)
            );
          end if;
        end if;
        v_pay_j := post_journal('Order payment (' || p_provider || ') · ' || coalesce(v_ord.code, v_ord.id::text), v_entries, 'pay:' || v_pay_id::text, 'orders', 'payment', v_pay_id);
        update public.journals set division_id = coalesce(v_ord.division_id, chk.division_id) where id = v_pay_j;
        update public.ledger_entries set division_id = coalesce(v_ord.division_id, chk.division_id) where journal_id = v_pay_j;
        v_j := v_pay_j;

        v_new_paid := v_ord.paid_cents + chk.base_amount_cents;
        v_new_st := v_ord.status;
        if v_ord.status in ('pi_issued', 'deposit_pending') and v_new_paid >= v_ord.deposit_cents then
          v_new_st := 'deposit_paid';
        elsif v_ord.status = 'balance_pending' and v_new_paid >= v_ord.total_cents then
          v_new_st := 'balance_paid';
        end if;
        update public.orders set paid_cents = v_new_paid, status = v_new_st, payment_option = 'pay_now', updated_at = now() where id = v_ord.id;
        insert into public.order_events (order_id, org_id, kind, title, body)
        values (v_ord.id, chk.org_id, 'payment', 'Paid via ' || initcap(p_provider), ((chk.base_amount_cents / 100.0)::numeric(12,2)) || ' ' || chk.currency);
      end;
    elsif chk.target_type = 'dropship_order' then
      declare
        v_so public.store_orders;
        v_pay_j uuid;
        v_sub bigint;
        v_vat bigint;
        v_entries jsonb;
      begin
        select * into v_so from public.store_orders where id = coalesce(chk.store_order_id, chk.target_id) for update;
        if v_so.id is null or v_so.org_id <> chk.org_id then raise exception 'STORE_ORDER_NOT_FOUND'; end if;
        if v_so.cancelled_at is not null then raise exception 'ORDER_CANCELLED'; end if;
        if v_so.payment_state <> 'unpaid' then raise exception 'ORDER_ALREADY_PAID'; end if;

        select s.subtotal_part, s.vat_part into v_sub, v_vat
          from public.split_vat_inclusive(chk.base_amount_cents, coalesce(v_so.subtotal_cents, greatest(0::bigint, coalesce(v_so.total_cents, chk.base_amount_cents) - coalesce(v_so.vat_cents, 0))), coalesce(v_so.vat_cents, 0)) s;
        v_entries := jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
          jsonb_build_object('account', revenue_account('dropship', chk.currency), 'debit', 0, 'credit', v_sub)
        );
        if v_vat > 0 then
          v_entries := v_entries || jsonb_build_array(
            jsonb_build_object('account', public.vat_output_account(chk.currency), 'debit', 0, 'credit', v_vat)
          );
        end if;
        v_pay_j := post_journal('Dropship order payment (' || p_provider || ') · ' || coalesce(v_so.order_number, v_so.id::text), v_entries, 'pay-ds-agg:' || chk.id::text, 'dropship', 'store_order', v_so.id);
        update public.journals set division_id = division_id_of('DS') where id = v_pay_j;
        update public.ledger_entries set division_id = division_id_of('DS') where journal_id = v_pay_j;
        v_j := v_pay_j;
        perform public.mark_store_order_paid(v_so.id, null, null);
      end;
    elsif chk.target_type = 'proforma' then
      declare
        v_pf public.documents;
        v_pf_new_paid bigint;
        v_pf_st text;
        v_inv_id uuid;
        v_inv_no text;
      begin
        select * into v_pf from public.documents where id = chk.target_id for update;
        if v_pf.id is null then raise exception 'DOCUMENT_NOT_FOUND'; end if;
        v_j := post_journal(
          'Proforma ' || v_pf.number || ' paid via ' || p_provider,
          jsonb_build_array(
            jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
            jsonb_build_object('account', receivable_account(chk.org_id, chk.currency), 'debit', 0, 'credit', chk.base_amount_cents, 'org', chk.org_id)
          ),
          'chk-pf:' || chk.id::text, coalesce(v_pf.data ->> 'stream', 'service_fees'), 'document', v_pf.id
        );
        update public.journals set division_id = v_pf.division_id where id = v_j;
        update public.ledger_entries set division_id = v_pf.division_id where journal_id = v_j;

        insert into public.document_payments (document_id, org_id, legal_entity_id, method, amount_cents, currency, reference, journal_id, idempotency_key)
        values (v_pf.id, chk.org_id, coalesce(v_pf.legal_entity_id, chk.legal_entity_id), 'bank_transfer', chk.base_amount_cents, chk.currency, coalesce(p_provider_payment_id, p_event_id), v_j, 'chk-pf:' || chk.id::text);

        v_pf_new_paid := coalesce(v_pf.paid_cents, 0) + chk.base_amount_cents;
        v_pf_st := case when v_pf_new_paid >= v_pf.amount_cents then 'invoiced' else 'part_paid' end;
        update public.documents set paid_cents = v_pf_new_paid, status = v_pf_st, payment_option = 'pay_now' where id = v_pf.id;

        if v_pf_st = 'invoiced' then
          v_inv_no := next_document_number('invoice', v_pf.division_id, now(), v_pf.legal_entity_id);
          insert into public.documents (
            org_id, division_id, legal_entity_id, doc_type, number, order_id,
            subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents,
            currency, status, payment_option, from_proforma_id, data
          )
          values (
            v_pf.org_id, v_pf.division_id, v_pf.legal_entity_id, 'commercial_invoice', v_inv_no, v_pf.order_id,
            coalesce(v_pf.subtotal_cents, greatest(0::bigint, coalesce(v_pf.amount_cents, 0) - coalesce(v_pf.vat_cents, 0))),
            coalesce(v_pf.vat_rate_bp, 0), coalesce(v_pf.vat_cents, 0), v_pf.vat_label,
            v_pf.amount_cents, v_pf_new_paid, v_pf.currency, 'paid', 'pay_now', v_pf.id,
            coalesce(v_pf.data, '{}'::jsonb) || jsonb_build_object('from_proforma', v_pf.number, 'paid_cents', v_pf_new_paid, 'balance_cents', 0)
          )
          returning id into v_inv_id;
          insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
          select v_inv_id, l.service, l.description, l.qty, l.unit_cents, l.amount_cents, l.ref_type, l.ref_id
            from public.invoice_lines l where l.document_id = v_pf.id order by l.created_at;
        end if;
      end;
    elsif chk.target_type = 'pool_pledge' then
      select * into v_pledge from public.pool_pledges where id = chk.target_id for update;
      select * into v_pool from public.pools where id = v_pledge.pool_id;
      v_j := post_journal(
        'Group-buy deposit (' || p_provider || ') · ' || coalesce(v_pool.code, ''),
        jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
          jsonb_build_object('account', escrow_account(chk.currency), 'debit', 0, 'credit', chk.base_amount_cents)
        ),
        'pooldep-agg:' || chk.id::text, 'pools', 'pool_pledge', chk.target_id
      );
      update public.journals set division_id = division_id_of('POOL') where id = v_j;
      update public.ledger_entries set division_id = division_id_of('POOL') where journal_id = v_j;
      update public.pool_pledges set status = 'paid', paid_at = now(), updated_at = now() where id = chk.target_id;
    elsif chk.target_type = 'wallet_topup' then
      v_j := post_journal(
        'Wallet top-up (' || p_provider || ') · ' || coalesce(p_provider_payment_id, p_event_id),
        jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
          jsonb_build_object('account', wallet_account(chk.org_id, chk.currency), 'debit', 0, 'credit', chk.base_amount_cents, 'org', chk.org_id)
        ),
        'topup-agg:' || chk.id::text, 'topup', 'wallet_topup', chk.id
      );
    else
      declare
        v_sub bigint;
        v_vat bigint;
        v_entries jsonb;
        v_stream text := case chk.service when 'advertising' then 'ads' when 'saas' then 'service_fees' else chk.service end;
      begin
        select s.subtotal_part, s.vat_part into v_sub, v_vat
          from public.split_vat_inclusive(chk.base_amount_cents, coalesce(chk.subtotal_cents, greatest(0::bigint, chk.base_amount_cents - coalesce(chk.vat_cents, 0))), coalesce(chk.vat_cents, 0)) s;
        v_entries := jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.base_amount_cents, 'credit', 0),
          jsonb_build_object('account', revenue_account(v_stream, chk.currency), 'debit', 0, 'credit', v_sub)
        );
        if v_vat > 0 then
          v_entries := v_entries || jsonb_build_array(
            jsonb_build_object('account', public.vat_output_account(chk.currency), 'debit', 0, 'credit', v_vat)
          );
        end if;
        v_j := post_journal(
          initcap(chk.service) || ' payment (' || p_provider || ') · ' || coalesce(p_provider_payment_id, p_event_id),
          v_entries, 'pay-agg:' || chk.id::text, v_stream, 'payment', chk.id
        );
        if chk.division_id is not null then
          update public.journals set division_id = chk.division_id where id = v_j;
          update public.ledger_entries set division_id = chk.division_id where journal_id = v_j;
        end if;

        if chk.target_type = 'saas_subscription' then
          declare
            v_sub_row public.saas_subscriptions;
            v_inv_no text := next_document_number('invoice', chk.division_id, now(), chk.legal_entity_id);
            v_inv_id uuid;
            v_plan_name text;
          begin
            select * into v_sub_row from public.saas_subscriptions where id = chk.target_id;
            select name into v_plan_name from public.saas_plans where code = v_sub_row.plan_code;
            insert into public.documents (
              org_id, division_id, legal_entity_id, doc_type, number,
              subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents,
              currency, status, payment_option, data
            )
            values (
              chk.org_id, chk.division_id, chk.legal_entity_id, 'commercial_invoice', v_inv_no,
              v_sub, coalesce(chk.vat_rate_bp, 0), v_vat, chk.vat_label, chk.base_amount_cents, chk.base_amount_cents, chk.currency, 'paid', 'pay_now',
              jsonb_build_object('service', 'saas', 'subscription_id', chk.target_id, 'plan_code', v_sub_row.plan_code, 'title', coalesce(v_plan_name, v_sub_row.plan_code))
                || public.uae_vat_json(chk.legal_entity_id, v_sub, coalesce(chk.vat_rate_bp, 0), v_vat, chk.vat_label)
            )
            returning id into v_inv_id;
            insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
            values (v_inv_id, 'saas', coalesce(v_plan_name, 'SaaS plan'), 1, v_sub, v_sub, 'saas_subscription', chk.target_id::text);
            if v_vat > 0 then
              insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
              values (v_inv_id, 'saas', coalesce(chk.vat_label, 'UAE VAT (5%)'), 1, v_vat, v_vat, 'vat', chk.target_id::text);
            end if;
            update public.saas_subscriptions set status = 'active', current_document_id = v_inv_id, updated_at = now() where id = chk.target_id;
          end;
        end if;
      end;
    end if;

    if chk.surcharge_cents > 0 then
      perform post_journal(
        'Payment aggregator surcharge · ' || chk.id::text,
        jsonb_build_array(
          jsonb_build_object('account', cash_account(chk.currency), 'debit', chk.surcharge_cents, 'credit', 0),
          jsonb_build_object('account', revenue_account('service_fees', chk.currency), 'debit', 0, 'credit', chk.surcharge_cents)
        ),
        'chk-surcharge:' || chk.id::text, 'service_fees', 'payment', chk.id
      );
    end if;
  end if;

  update public.payment_checkouts
     set status = 'paid', provider_payment_id = coalesce(p_provider_payment_id, p_event_id),
         journal_id = v_j, hold_id = v_hold_id, paid_at = now(), updated_at = now()
   where id = chk.id;

  insert into public.payment_webhook_events (provider, event_id, event_type, checkout_id, amount_cents, currency, journal_id, payload)
  values (p_provider, p_event_id, p_event_type, chk.id, p_amount_cents, chk.currency, v_j, coalesce(p_payload, '{}'::jsonb));

  insert into public.payment_settlements (provider, provider_payment_id, checkout_id, gross_amount_cents, fee_amount_cents, net_amount_cents, currency)
  values (p_provider, coalesce(p_provider_payment_id, p_event_id), chk.id, chk.total_amount_cents, chk.provider_fee_cents, chk.total_amount_cents - chk.provider_fee_cents, chk.currency)
  on conflict (provider, provider_payment_id) do nothing;

  perform write_audit('payment.webhook_confirmed', 'payment_checkouts', chk.id::text,
    jsonb_build_object('provider', p_provider, 'event_id', p_event_id, 'payment_option', chk.payment_option, 'target_type', chk.target_type,
                       'target_id', chk.target_id, 'order_id', chk.order_id, 'store_order_id', chk.store_order_id, 'amount_cents', chk.total_amount_cents, 'journal_id', v_j, 'hold_id', v_hold_id));

  return jsonb_build_object('checkout_id', chk.id, 'journal_id', v_j, 'hold_id', v_hold_id, 'status', 'paid', 'repeated', false);
end $function$;
revoke all on function public.confirm_aggregator_webhook(text, text, text, uuid, bigint, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.confirm_aggregator_webhook(text, text, text, uuid, bigint, text, text, text, text, jsonb) to service_role;

-- 5. FIN-004: issue_pay_later_shipment_invoice uses order_ar_posted(p_order) so poolpi: is never double-booked
create or replace function public.issue_pay_later_shipment_invoice(p_order uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  o public.orders;
  r public.credit_reservations;
  v_inv_id uuid;
  v_inv_no text;
  v_due timestamptz;
  v_entity uuid;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;

  select * into r
    from public.credit_reservations
   where (order_id = p_order or (target_type = 'order' and target_id = p_order))
     and status = 'reserved'
   order by created_at desc
   limit 1
   for update;

  if r.id is null then return null; end if;

  select id into v_inv_id
    from public.documents
   where order_id = p_order and doc_type = 'commercial_invoice' and coalesce(status, '') not in ('void', 'cancelled')
   limit 1;

  v_due := now() + make_interval(days => r.net_days);
  v_entity := coalesce((select legal_entity_id from public.proforma_invoices where order_id = p_order order by issued_at desc limit 1), current_legal_entity_id(now()));
  select s.subtotal_part, s.vat_part into v_sub, v_vat
    from public.split_vat_inclusive(r.amount_cents, coalesce(o.subtotal_cents, greatest(0::bigint, o.total_cents - coalesce(o.vat_cents, 0))), coalesce(o.vat_cents, 0)) s;

  if v_inv_id is null then
    v_inv_no := next_document_number('invoice', coalesce(o.division_id, r.division_id), now(), v_entity);
    insert into public.documents (
      org_id, division_id, legal_entity_id, doc_type, number, order_id,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency,
      status, due_at, payment_option, credit_terms_days, data
    )
    values (
      o.org_id, coalesce(o.division_id, r.division_id), v_entity, 'commercial_invoice', v_inv_no, p_order,
      v_sub, coalesce(o.vat_rate_bp, 0), v_vat, o.vat_label, r.amount_cents, o.paid_cents, o.currency,
      'awaiting_payment', v_due, 'pay_later', r.net_days,
      jsonb_build_object(
        'title', o.title, 'qty', o.quantity, 'unit_price_cents', o.unit_price_cents, 'shipping_cents', o.shipping_cents,
        'paid_cents', o.paid_cents, 'balance_cents', r.amount_cents - o.paid_cents, 'incoterm', o.incoterm, 'currency', o.currency,
        'payment_option', 'pay_later', 'net_days', r.net_days, 'due_at', v_due
      ) || public.uae_vat_json(v_entity, v_sub, coalesce(o.vat_rate_bp, 0), v_vat, o.vat_label)
    )
    returning id into v_inv_id;

    if not public.order_ar_posted(p_order) then
      v_entries := jsonb_build_array(
        jsonb_build_object('account', receivable_account(o.org_id, o.currency), 'debit', r.amount_cents, 'credit', 0, 'org', o.org_id),
        jsonb_build_object('account', revenue_account('orders', o.currency), 'debit', 0, 'credit', v_sub)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(
          jsonb_build_object('account', public.vat_output_account(o.currency), 'debit', 0, 'credit', v_vat)
        );
      end if;
      perform post_journal('Pay-later shipment invoice ' || v_inv_no || ' · ' || o.code, v_entries, 'paylater-ar:' || p_order::text, 'orders', 'order', p_order);
    end if;
  else
    update public.documents
       set due_at = coalesce(due_at, v_due),
           payment_option = 'pay_later',
           credit_terms_days = r.net_days
     where id = v_inv_id;
  end if;

  update public.credit_reservations
     set status = 'invoiced', invoice_id = v_inv_id, invoiced_at = now()
   where id = r.id;

  perform write_audit(
    'pay_later.invoiced_on_shipment',
    'documents',
    v_inv_id::text,
    jsonb_build_object('order_id', p_order, 'reservation_id', r.id, 'due_at', v_due, 'net_days', r.net_days)
  );
  return v_inv_id;
end $function$;
revoke all on function public.issue_pay_later_shipment_invoice(uuid) from public, anon, authenticated;
grant execute on function public.issue_pay_later_shipment_invoice(uuid) to service_role;

-- 6. FIN-015: trg_orders_pay_later_lifecycle triggers on shipped OR delivered
create or replace function public.trg_orders_pay_later_lifecycle()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.status in ('shipped', 'delivered') and old.status is distinct from new.status then
    perform issue_pay_later_shipment_invoice(new.id);
  elsif new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    update credit_reservations
       set status = 'released', released_at = now()
     where (order_id = new.id or (target_type = 'order' and target_id = new.id))
       and status = 'reserved';
  end if;
  return new;
end $function$;
revoke all on function public.trg_orders_pay_later_lifecycle() from public, anon, authenticated;
grant execute on function public.trg_orders_pay_later_lifecycle() to service_role;

-- 7. FIN-015: ds_order_charge_core signals checkout_pay_later via transaction-local GUC
create or replace function public.ds_order_charge_core(p_so uuid, p_option text, p_mode text)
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
  v_vat_rate_bp int;
  v_vat_label text;
  v_avail bigint;
  v_inv_id uuid;
  v_inv_no text;
  v_j uuid;
  v_hold uuid;
  v_res jsonb;
  v_net int;
  v_due timestamptz;
  v_items text;
  v_units int;
  v_inv_status text;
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
  v_vat_rate_bp := coalesce(so.vat_rate_bp, 0);
  v_vat_label := so.vat_label;
  v_sub := coalesce(so.subtotal_cents, greatest(0::bigint, v_amt - v_vat));

  if v_opt in ('wallet', 'protection') then
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || so.org_id, 'USD')));
    v_avail := wallet_balance(so.org_id, 'USD');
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

  select string_agg(i.qty || ' × ' || i.model_no || ' ' || i.title_snapshot || coalesce(' (' || nullif(btrim(i.variant_label), '') || ')', ''), '; ' order by i.created_at, i.id),
         coalesce(sum(i.qty), 0)::int
    into v_items, v_units
    from public.store_order_items i where i.store_order_id = so.id;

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
      v_inv_status := 'awaiting_payment';
    else
      v_inv_status := 'paid';
    end if;
    v_inv_no := next_document_number('invoice', v_div, now(), v_entity);
    insert into public.documents (
      org_id, division_id, legal_entity_id, doc_type, number,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency, status,
      payment_option, due_at, credit_terms_days, data
    )
    values (
      so.org_id, v_div, v_entity, 'commercial_invoice', v_inv_no,
      v_sub, v_vat_rate_bp, v_vat, v_vat_label, v_amt, case when v_opt = 'wallet' then v_amt else 0 end, 'USD', v_inv_status,
      case when v_opt = 'wallet' then 'pay_now' else 'pay_later' end, v_due, v_net,
      jsonb_build_object(
        'service', 'dropship', 'store_order_id', so.id, 'order_number', so.order_number,
        'external_order_name', so.external_order_name, 'title', 'Dropship order ' || so.order_number,
        'payment_option', case when v_opt = 'wallet' then 'wallet' else 'pay_later' end,
        'product_cents', so.product_cents, 'processing_cents', so.processing_cents, 'shipping_cents', so.shipping_cents,
        'incoterm', so.incoterm, 'destination_country', so.destination_country,
        'shipping_method', so.shipping_method, 'billed_weight_g', so.billed_weight_g,
        'buyer_currency', so.buyer_currency, 'fx_rate_to_usd', so.fx_rate_to_usd, 'net_days', v_net, 'due_at', v_due
      ) || public.uae_vat_json(v_entity, v_sub, v_vat_rate_bp, v_vat, v_vat_label)
    )
    returning id into v_inv_id;

    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    select v_inv_id, 'dropship', l.d, 1, l.c, l.c, 'store_order', so.id::text
      from (values
        (1, left('Products: ' || coalesce(v_items, ''), 500), so.product_cents),
        (2, 'Processing (pick, pack and packaging) · ' || v_units || ' item' || case when v_units = 1 then '' else 's' end, so.processing_cents),
        (3, 'Shipping · ' || so.shipping_method || coalesce(' · ' || so.billed_weight_g || ' g billed', '') || ' · ' || so.destination_country, so.shipping_cents),
        (5, coalesce(v_vat_label, 'UAE VAT (5%)'), case when v_vat > 0 then v_vat end)
      ) as l(n, d, c)
     where l.c is not null
     order by l.n;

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

  update public.dropship_order_intake
     set payment_option = v_opt, charged_cents = v_amt, charged_at = now(), charge_journal_id = v_j, invoice_id = v_inv_id,
         legal_entity_id = v_entity, last_charge_error = null, updated_at = now()
   where store_order_id = so.id;
  select * into so from public.store_orders where id = so.id;
  perform public.ds_order_event(so.id, so.org_id, 'charged',
    case v_opt when 'wallet' then 'Paid from your wallet' when 'protection' then 'Paid with payment protection' else 'Pay later' end,
    case v_opt when 'wallet' then format('%s charged. Invoice %s.', public.ds_order_usd(v_amt), v_inv_no)
               when 'protection' then format('%s held until 7 days after delivery, then released. The invoice is issued on release.', public.ds_order_usd(v_amt))
               else format('%s on invoice %s, due %s.', public.ds_order_usd(v_amt), v_inv_no, to_char(v_due at time zone 'UTC', 'DD Mon YYYY')) end,
    v_amt);
  if so.staff_stage in ('packing', 'sourcing', 'paid_to_assign') then
    perform public.ds_order_event(so.id, so.org_id, 'handed_to_warehouse', 'Sent to the warehouse',
      case when so.staff_stage = 'sourcing' then 'Some items are being sourced first; packing starts when they arrive.' else 'Stock is reserved; the warehouse picks and packs it.' end);
  elsif so.hold_reason = 'stock_shortage' then
    update public.dropship_order_intake set hold_code = 'stock_shortage', hold_message = 'Paid. Waiting for stock before packing.', updated_at = now() where store_order_id = so.id;
  end if;
  perform write_audit('ds_order.charged', 'store_orders', so.id::text,
    jsonb_build_object('org_id', so.org_id, 'order_number', so.order_number, 'option', v_opt, 'subtotal_cents', v_sub, 'vat_cents', v_vat,
                       'amount_cents', v_amt, 'invoice', v_inv_no, 'journal_id', v_j, 'hold_id', v_hold, 'mode', p_mode, 'legal_entity_id', v_entity));
  return jsonb_build_object('ok', true, 'store_order_id', so.id, 'order_number', so.order_number, 'option', v_opt,
    'subtotal_cents', v_sub, 'vat_cents', v_vat, 'amount_cents', v_amt,
    'invoice_number', v_inv_no, 'payment_state', so.payment_state, 'merchant_status', so.merchant_status);
end $function$;
revoke all on function public.ds_order_charge_core(uuid, text, text) from public, anon, authenticated;
grant execute on function public.ds_order_charge_core(uuid, text, text) to service_role;

-- 8. FIN-015: checkout_pay_later prevents double invoicing on order_confirmation & handles dropship_order cleanly
create or replace function public.checkout_pay_later(
  p_org uuid, p_service text, p_target_type text, p_target_id uuid, p_amount_cents bigint,
  p_currency text default 'USD'::text, p_idempotency_key text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_key text := coalesce(nullif(btrim(coalesce(p_idempotency_key, '')), ''), 'paylater:' || p_target_type || ':' || p_target_id::text);
  v_existing public.credit_reservations;
  o public.organizations;
  t public.customer_credit_terms;
  m public.payment_option_settings;
  v_div uuid;
  v_unpaid bigint;
  v_reserved bigint;
  v_avail bigint;
  v_grace int := coalesce((select (value #>> '{}')::int from public.site_settings where key = 'payments.pay_later_grace_days'), 7);
  v_trigger text;
  v_res_id uuid;
  v_inv_id uuid;
  v_inv_no text;
  v_due timestamptz;
  v_order public.orders;
  v_doc public.documents;
  v_so public.store_orders;
  v_charge jsonb;
  v_entity uuid := current_legal_entity_id(now());
  v_sub bigint;
  v_vat_rate_bp int := 0;
  v_vat bigint := 0;
  v_vat_label text := null;
  v_vat_rec record;
  v_cur text := upper(coalesce(p_currency, 'USD'));
  v_entries jsonb;
  v_in_ds_charge boolean := false;
begin
  if p_org is null then raise exception 'NO_ORG'; end if;
  if auth.uid() is not null and not (p_org in (select my_org_ids()) or is_staff()) then
    raise exception 'FORBIDDEN';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;

  select * into v_existing from public.credit_reservations where idempotency_key = v_key;
  if v_existing.id is not null then
    return jsonb_build_object(
      'reservation_id', v_existing.id,
      'invoice_id', v_existing.invoice_id,
      'status', v_existing.status,
      'net_days', v_existing.net_days,
      'repeated', true
    );
  end if;

  select * into o from public.organizations where id = p_org for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if o.credit_eligible is not true then
    raise exception 'CREDIT_NOT_ELIGIBLE: Organization is not eligible for Pay later';
  end if;
  if o.kyc_status <> 'verified' then
    raise exception 'KYC_NOT_VERIFIED: Pay later requires verified company KYC';
  end if;

  select * into m from public.payment_option_settings where service = p_service and option = 'pay_later';
  if m.service is null or not m.enabled then
    raise exception 'OPTION_DISABLED: Pay later is not enabled for %', p_service;
  end if;
  if p_amount_cents < m.min_amount_cents or (m.max_amount_cents is not null and p_amount_cents > m.max_amount_cents) then
    raise exception 'AMOUNT_OUT_OF_RANGE: Pay later for % allows %..%', p_service, m.min_amount_cents, coalesce(m.max_amount_cents::text, 'unlimited');
  end if;

  if p_target_type = 'dropship_order' then
    v_in_ds_charge := coalesce(current_setting('octopus.in_ds_order_charge_core', true), '') = p_target_id::text;
    select * into v_so from public.store_orders where id = p_target_id for update;
    if v_so.id is null or v_so.org_id <> p_org then raise exception 'STORE_ORDER_NOT_FOUND'; end if;
    if coalesce(v_so.kind, 'store') = 'sample' then raise exception 'SAMPLE_ORDER: Sample orders are paid when they are placed.'; end if;
    if v_so.cancelled_at is not null then raise exception 'ORDER_CANCELLED'; end if;
    if v_cur <> 'USD' then raise exception 'CURRENCY_MISMATCH: Dropship orders settle in USD'; end if;
    if p_amount_cents <> v_so.total_cents then
      raise exception 'AMOUNT_MISMATCH: order total % cents, requested % cents', v_so.total_cents, p_amount_cents;
    end if;

    if not v_in_ds_charge then
      if v_so.payment_state <> 'unpaid' then
        select * into v_existing
          from public.credit_reservations
         where target_type = 'dropship_order' and target_id = p_target_id
         order by created_at desc limit 1;
        if v_existing.id is not null then
          return jsonb_build_object(
            'reservation_id', v_existing.id,
            'invoice_id', v_existing.invoice_id,
            'status', v_existing.status,
            'net_days', v_existing.net_days,
            'repeated', true
          );
        end if;
        raise exception 'ORDER_ALREADY_PAID';
      end if;

      v_charge := public.ds_order_charge_core(p_target_id, 'pay_later', 'merchant');
      select * into v_existing
        from public.credit_reservations
       where target_type = 'dropship_order' and target_id = p_target_id
       order by created_at desc limit 1;
      select number, due_at into v_inv_no, v_due from public.documents where id = v_existing.invoice_id;
      select * into t from public.customer_credit_terms where id = v_existing.credit_terms_id;
      select coalesce(sum(greatest(0, coalesce(d.amount_cents, 0) - coalesce(d.paid_cents, 0))), 0)::bigint
        into v_unpaid
        from public.documents d
       where d.org_id = p_org and d.doc_type = 'commercial_invoice'
         and coalesce(d.status, '') not in ('paid', 'void', 'cancelled')
         and (t.division_id is null or d.division_id = t.division_id);
      select coalesce(sum(r.amount_cents), 0)::bigint
        into v_reserved
        from public.credit_reservations r
       where r.org_id = p_org and r.status = 'reserved'
         and (t.division_id is null or r.division_id = t.division_id);
      return jsonb_build_object(
        'reservation_id', v_existing.id,
        'invoice_id', v_existing.invoice_id,
        'invoice_number', v_inv_no,
        'due_at', v_due,
        'status', coalesce(v_existing.status, 'invoiced'),
        'net_days', coalesce(v_existing.net_days, t.net_days),
        'available_after_cents', coalesce(t.credit_limit_cents, 0) - v_unpaid - v_reserved,
        'repeated', false
      );
    end if;
  end if;

  v_div := payment_division_for_service(p_service);
  v_sub := p_amount_cents;
  if p_target_type = 'order' then
    select * into v_order from public.orders where id = p_target_id for update;
    if v_order.id is null or v_order.org_id <> p_org then raise exception 'ORDER_NOT_FOUND'; end if;
    v_div := coalesce(v_order.division_id, v_div);
    v_entity := coalesce((select legal_entity_id from public.proforma_invoices where order_id = v_order.id order by issued_at desc limit 1), v_entity);
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(p_amount_cents, coalesce(v_order.subtotal_cents, greatest(0::bigint, v_order.total_cents - coalesce(v_order.vat_cents, 0))), coalesce(v_order.vat_cents, 0)) s;
    v_vat_rate_bp := coalesce(v_order.vat_rate_bp, 0);
    v_vat_label := v_order.vat_label;
  elsif p_target_type = 'proforma' then
    select * into v_doc from public.documents where id = p_target_id for update;
    if v_doc.id is null or v_doc.org_id <> p_org then raise exception 'DOCUMENT_NOT_FOUND'; end if;
    if coalesce(v_doc.status, '') in ('invoiced', 'paid')
       or exists (select 1 from public.documents x where x.from_proforma_id = v_doc.id and x.doc_type = 'commercial_invoice' and coalesce(x.status, '') not in ('void', 'cancelled')) then
      raise exception 'PROFORMA_ALREADY_INVOICED';
    end if;
    v_div := coalesce(v_doc.division_id, v_div);
    v_entity := coalesce(v_doc.legal_entity_id, v_entity);
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(p_amount_cents, coalesce(v_doc.subtotal_cents, greatest(0::bigint, coalesce(v_doc.amount_cents, 0) - coalesce(v_doc.vat_cents, 0))), coalesce(v_doc.vat_cents, 0)) s;
    v_vat_rate_bp := coalesce(v_doc.vat_rate_bp, 0);
    v_vat_label := v_doc.vat_label;
  elsif p_target_type = 'dropship_order' then
    v_sub := coalesce(v_so.subtotal_cents, greatest(0::bigint, v_so.total_cents - coalesce(v_so.vat_cents, 0)));
    v_vat := coalesce(v_so.vat_cents, 0);
    v_vat_rate_bp := coalesce(v_so.vat_rate_bp, 0);
    v_vat_label := v_so.vat_label;
  else
    select * into v_vat_rec from public.compute_uae_vat(v_entity, p_org, p_amount_cents);
    if v_vat_rec.vat_rate_bp > 0 then
      if p_target_type = 'saas_subscription' then
        select sp.price_cents into v_sub
          from public.saas_subscriptions sub join public.saas_plans sp on sp.code = sub.plan_code
         where sub.id = p_target_id;
        if v_sub is not null and v_sub < p_amount_cents then
          v_vat := p_amount_cents - v_sub;
          v_vat_rate_bp := v_vat_rec.vat_rate_bp;
          v_vat_label := v_vat_rec.vat_label;
        else
          select s.subtotal_part, s.vat_part into v_sub, v_vat from public.split_vat_inclusive(p_amount_cents, round(p_amount_cents::numeric / 1.05)::bigint, p_amount_cents - round(p_amount_cents::numeric / 1.05)::bigint) s;
          v_vat_rate_bp := v_vat_rec.vat_rate_bp;
          v_vat_label := v_vat_rec.vat_label;
        end if;
      else
        select s.subtotal_part, s.vat_part into v_sub, v_vat
          from public.split_vat_inclusive(p_amount_cents, round(p_amount_cents::numeric / 1.05)::bigint, p_amount_cents - round(p_amount_cents::numeric / 1.05)::bigint) s;
        v_vat_rate_bp := v_vat_rec.vat_rate_bp;
        v_vat_label := v_vat_rec.vat_label;
      end if;
    elsif v_vat_rec.vat_label is not null then
      v_vat_label := v_vat_rec.vat_label;
    end if;
  end if;

  select * into t
    from public.customer_credit_terms
   where org_id = p_org
     and status = 'active'
     and (division_id = v_div or division_id is null)
   order by (division_id is not null) desc, updated_at desc
   limit 1
   for update;

  if t.id is null or t.credit_limit_cents <= 0 then
    raise exception 'NO_CREDIT_TERMS: No active credit terms';
  end if;

  if t.overdue_blocked or exists (
    select 1 from public.documents d
     where d.org_id = p_org
       and d.doc_type = 'commercial_invoice'
       and coalesce(d.status, '') not in ('paid', 'void', 'cancelled')
       and coalesce(d.amount_cents, 0) > coalesce(d.paid_cents, 0)
       and d.due_at is not null
       and d.due_at + make_interval(days => v_grace) < now()
  ) then
    raise exception 'CREDIT_OVERDUE_BLOCKED: Pay-later is paused because an invoice is overdue past the grace period';
  end if;

  select coalesce(sum(greatest(0, coalesce(d.amount_cents, 0) - coalesce(d.paid_cents, 0))), 0)::bigint
    into v_unpaid
    from public.documents d
   where d.org_id = p_org
     and d.doc_type = 'commercial_invoice'
     and coalesce(d.status, '') not in ('paid', 'void', 'cancelled')
     and (t.division_id is null or d.division_id = t.division_id);

  select coalesce(sum(r.amount_cents), 0)::bigint
    into v_reserved
    from public.credit_reservations r
   where r.org_id = p_org
     and r.status = 'reserved'
     and (t.division_id is null or r.division_id = t.division_id);

  v_avail := t.credit_limit_cents - v_unpaid - v_reserved;
  if p_amount_cents > v_avail then
    raise exception 'CREDIT_LIMIT_EXCEEDED: available credit % cents, requested % cents', greatest(0, v_avail), p_amount_cents;
  end if;

  v_trigger := coalesce(m.pay_later_invoice_trigger, 'shipment');

  insert into public.credit_reservations (
    org_id, division_id, credit_terms_id, service, target_type, target_id,
    order_id, amount_cents, currency, net_days, invoice_trigger, status, idempotency_key, created_by
  )
  values (
    p_org, v_div, t.id, p_service, p_target_type, p_target_id,
    case when p_target_type = 'order' then p_target_id else v_doc.order_id end,
    p_amount_cents, v_cur::char(3), t.net_days, v_trigger, 'reserved', v_key, auth.uid()
  )
  returning id into v_res_id;

  if p_target_type = 'order' and v_order.id is not null then
    update public.orders
       set payment_option = 'pay_later',
           status = case when status in ('pi_issued', 'deposit_pending') then 'confirmed'::order_status else status end
     where id = v_order.id;
    insert into public.order_events (order_id, org_id, kind, title, body, created_by)
    values (
      v_order.id, p_org, 'payment', 'Pay later (Net ' || t.net_days || ') reserved',
      'Reserved against credit limit · Tax invoice (OCT-) issues at ' || replace(v_trigger, '_', ' '),
      auth.uid()
    );
  end if;

  if (v_trigger in ('order_confirmation', 'cycle_start') or p_target_type in ('proforma', 'saas_subscription'))
     and p_target_type <> 'dropship_order' then
    v_due := now() + make_interval(days => t.net_days);

    if p_target_type = 'order' then
      select id, number into v_inv_id, v_inv_no
        from public.documents
       where order_id = p_target_id and doc_type = 'commercial_invoice' and coalesce(status, '') not in ('void', 'cancelled')
       limit 1;
      if v_inv_id is not null then
        update public.documents
           set due_at = coalesce(due_at, v_due),
               payment_option = 'pay_later',
               credit_terms_days = t.net_days
         where id = v_inv_id;
      end if;
    end if;

    if v_inv_id is null then
      v_inv_no := next_document_number('invoice', v_div, now(), v_entity);
      insert into public.documents (
        org_id, division_id, legal_entity_id, doc_type, number, order_id,
        subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents, currency,
        status, due_at, payment_option, credit_terms_days, from_proforma_id, data
      )
      values (
        p_org, v_div, v_entity, 'commercial_invoice', v_inv_no,
        case when p_target_type = 'order' then p_target_id else v_doc.order_id end,
        v_sub, v_vat_rate_bp, v_vat, v_vat_label, p_amount_cents, 0, v_cur::char(3),
        'awaiting_payment', v_due, 'pay_later', t.net_days,
        case when p_target_type = 'proforma' then p_target_id else null end,
        jsonb_build_object(
          'service', p_service,
          'payment_option', 'pay_later',
          'net_days', t.net_days,
          'due_at', v_due,
          'title', coalesce(v_order.title, v_doc.data ->> 'title', initcap(p_service) || ' invoice')
        ) || public.uae_vat_json(v_entity, v_sub, v_vat_rate_bp, v_vat, v_vat_label)
      )
      returning id into v_inv_id;

      if p_target_type = 'proforma' and v_doc.id is not null then
        insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
        select v_inv_id, l.service, l.description, l.qty, l.unit_cents, l.amount_cents, l.ref_type, l.ref_id
          from public.invoice_lines l where l.document_id = v_doc.id order by l.created_at;
        update public.documents set status = 'invoiced', payment_option = 'pay_later' where id = v_doc.id;
      elsif p_target_type = 'saas_subscription' then
        insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
        values (v_inv_id, 'saas', coalesce((select name from public.saas_plans where code = (select plan_code from public.saas_subscriptions where id = p_target_id)), 'SaaS plan'),
                1, v_sub, v_sub, 'saas_subscription', p_target_id::text);
        if v_vat > 0 then
          insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
          values (v_inv_id, 'saas', coalesce(v_vat_label, 'UAE VAT (5%)'), 1, v_vat, v_vat, 'vat', p_target_id::text);
        end if;
      end if;

      if p_target_type = 'order' then
        if not public.order_ar_posted(p_target_id) then
          v_entries := jsonb_build_array(
            jsonb_build_object('account', receivable_account(p_org, v_cur), 'debit', p_amount_cents, 'credit', 0, 'org', p_org),
            jsonb_build_object('account', revenue_account('orders', v_cur), 'debit', 0, 'credit', v_sub)
          );
          if v_vat > 0 then
            v_entries := v_entries || jsonb_build_array(
              jsonb_build_object('account', public.vat_output_account(v_cur), 'debit', 0, 'credit', v_vat)
            );
          end if;
          perform post_journal('Pay-later invoice ' || v_inv_no || ' (Net ' || t.net_days || ')', v_entries, 'paylater-ar:' || p_target_id::text, 'orders', 'order', p_target_id);
        end if;
      elsif p_target_type <> 'proforma' then
        v_entries := jsonb_build_array(
          jsonb_build_object('account', receivable_account(p_org, v_cur), 'debit', p_amount_cents, 'credit', 0, 'org', p_org),
          jsonb_build_object('account', revenue_account(case p_service when 'advertising' then 'ads' when 'saas' then 'service_fees' else p_service end, v_cur), 'debit', 0, 'credit', v_sub)
        );
        if v_vat > 0 then
          v_entries := v_entries || jsonb_build_array(
            jsonb_build_object('account', public.vat_output_account(v_cur), 'debit', 0, 'credit', v_vat)
          );
        end if;
        perform post_journal(
          'Pay-later invoice ' || v_inv_no || ' (Net ' || t.net_days || ')',
          v_entries,
          'paylater-inv:' || v_inv_id::text,
          case p_service when 'advertising' then 'ads' else p_service end,
          'document',
          v_inv_id
        );
      end if;
    end if;

    update public.credit_reservations
       set status = 'invoiced', invoice_id = v_inv_id, invoiced_at = now()
     where id = v_res_id;
  end if;

  perform write_audit(
    'pay_later.reserved',
    'credit_reservations',
    v_res_id::text,
    jsonb_build_object('org_id', p_org, 'service', p_service, 'target_type', p_target_type, 'target_id', p_target_id, 'amount_cents', p_amount_cents, 'net_days', t.net_days, 'trigger', v_trigger, 'invoice_id', v_inv_id)
  );

  return jsonb_build_object(
    'reservation_id', v_res_id,
    'invoice_id', v_inv_id,
    'invoice_number', v_inv_no,
    'due_at', v_due,
    'status', case when v_inv_id is not null then 'invoiced' else 'reserved' end,
    'net_days', t.net_days,
    'available_after_cents', v_avail - p_amount_cents,
    'repeated', false
  );
end $function$;
revoke all on function public.checkout_pay_later(uuid, text, text, uuid, bigint, text, text) from public, anon;
grant execute on function public.checkout_pay_later(uuid, text, text, uuid, bigint, text, text) to authenticated, service_role;

-- 9. FIN-015: cancel_store_order releases any open 'reserved' credit_reservations on dropship_order
create or replace function public.cancel_store_order(p_store_order_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (v_uid is not null and is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS')));
  v_so public.store_orders;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_reason is null then
    raise exception 'REASON_REQUIRED';
  end if;
  select * into v_so from public.store_orders where id = p_store_order_id for update;
  if v_so.id is null then
    raise exception 'NOT_FOUND';
  end if;
  if not v_is_staff and v_so.org_id not in (select my_org_ids()) then
    raise exception 'FORBIDDEN';
  end if;
  if v_so.staff_stage in ('handed_over', 'delivered') then
    raise exception 'CANNOT_CANCEL_SHIPPED_ORDER';
  end if;

  update public.store_orders
     set cancel_reason = v_reason,
         cancelled_at = coalesce(cancelled_at, now()),
         updated_at = now()
   where id = p_store_order_id;

  update public.credit_reservations
     set status = 'released',
         released_at = now()
   where target_type = 'dropship_order'
     and target_id = v_so.id
     and status = 'reserved';

  perform public.emit_dropship_domain_event(
    'store_order.cancelled',
    'store_order',
    v_so.id,
    'store_order:' || v_so.id::text || ':cancelled',
    jsonb_build_object('store_order_id', v_so.id, 'reason', v_reason),
    division_id_of('DS'),
    false
  );

  perform public.process_dropship_domain_events(25);
  select * into v_so from public.store_orders where id = p_store_order_id;

  perform write_audit('dropship.store_order_cancelled', 'store_orders', v_so.id::text, jsonb_build_object('reason', v_reason));

  return jsonb_build_object(
    'ok', true,
    'store_order_id', v_so.id,
    'merchant_status', v_so.merchant_status,
    'staff_stage', v_so.staff_stage
  );
end $function$;
revoke all on function public.cancel_store_order(uuid, text) from public, anon;
grant execute on function public.cancel_store_order(uuid, text) to authenticated, service_role;
