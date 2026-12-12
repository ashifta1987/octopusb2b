create schema if not exists auth;
create table if not exists auth._ctx(uid uuid, role text);
insert into auth._ctx values ('00000000-0000-0000-0000-0000000000aa','authenticated');
create or replace function auth.uid() returns uuid language sql stable as $$ select uid from auth._ctx limit 1 $$;
create or replace function auth.role() returns text language sql stable as $$ select role from auth._ctx limit 1 $$;

create table public.legal_entities(id uuid primary key default gen_random_uuid(), code text, legal_name text,
  default_currency char(3) default 'USD', active_from timestamptz default now()-interval '2 years', is_default boolean default true, status text default 'active');
create table public.ledger_accounts(id uuid primary key default gen_random_uuid(), code text unique not null, name text, kind text not null
  check (kind in ('asset','liability','revenue','expense','equity')), org_id uuid, currency char(3) default 'USD' check (currency in ('USD','CNY')));
create table public.journals(id uuid primary key default gen_random_uuid(), number text unique, memo text,
  idempotency_key text unique, stream text, ref_type text, ref_id uuid, created_by uuid, created_at timestamptz not null default now(),
  division_id uuid, is_seed boolean default false);
create table public.ledger_entries(id bigserial primary key, journal_id uuid not null references public.journals(id),
  account_id uuid not null references public.ledger_accounts(id), org_id uuid, debit_cents bigint not null default 0 check (debit_cents>=0),
  credit_cents bigint not null default 0 check (credit_cents>=0), memo text, currency char(3) default 'USD', created_at timestamptz not null default now(),
  is_seed boolean default false, check ((debit_cents=0) <> (credit_cents=0)));

create or replace function public.current_legal_entity_id(p_at timestamptz) returns uuid
language sql stable as $$ select id from public.legal_entities where active_from <= p_at order by active_from desc limit 1 $$;
-- permissive stubs: the real can()/audit() live in earlier migrations
create or replace function public.can(p_area text, p_action text) returns boolean language sql stable as $$ select true $$;
create table public.audit_log(id bigserial primary key, action text, details jsonb, at timestamptz default now());
create or replace function public.audit(p_action text, p_org uuid, p_service text, p_ref_type text, p_ref_id text, p_before jsonb, p_after jsonb)
returns void language sql as $$ insert into public.audit_log(action, details) values (p_action, p_after) $$;

-- the exact pre-398 post_journal body, as measured on live and staging
create or replace function public.post_journal(p_memo text, p_entries jsonb, p_idem text DEFAULT NULL::text, p_stream text DEFAULT NULL::text, p_ref_type text DEFAULT NULL::text, p_ref_id uuid DEFAULT NULL::uuid)
returns uuid language plpgsql security definer set search_path to 'public' as $function$
declare v_j uuid; e jsonb; v_bad text; v_total bigint;
begin
  if p_idem is not null then
    select id into v_j from journals where idempotency_key = p_idem;
    if v_j is not null then return v_j; end if;
  end if;
  select coalesce(sum((x->>'debit')::bigint),0) into v_total from jsonb_array_elements(p_entries) x;
  select string_agg(cur || ' ' || d || '/' || c, ', ') into v_bad from (
    select la.currency cur, sum(coalesce((x->>'debit')::bigint,0)) d, sum(coalesce((x->>'credit')::bigint,0)) c
    from jsonb_array_elements(p_entries) x join ledger_accounts la on la.id = (x->>'account')::uuid
    group by la.currency having sum(coalesce((x->>'debit')::bigint,0)) <> sum(coalesce((x->>'credit')::bigint,0))) b;
  if v_bad is not null or v_total = 0 then
    raise exception 'LEDGER_UNBALANCED: %', coalesce(v_bad, 'empty journal') using errcode = 'P0001';
  end if;
  insert into journals(memo, idempotency_key, stream, ref_type, ref_id, created_by)
    values (p_memo, p_idem, p_stream, p_ref_type, p_ref_id, auth.uid()) returning id into v_j;
  for e in select * from jsonb_array_elements(p_entries) loop
    insert into ledger_entries(journal_id, account_id, org_id, debit_cents, credit_cents, memo)
    values (v_j, (e->>'account')::uuid, nullif(e->>'org','')::uuid,
            coalesce((e->>'debit')::bigint,0), coalesce((e->>'credit')::bigint,0), coalesce(e->>'memo', p_memo));
  end loop;
  return v_j;
end $function$;

insert into public.legal_entities(code, legal_name) values ('HK-SANFORD','Sanford China Co., Limited');
insert into public.ledger_accounts(code,name,kind) values
  ('cash:bank','Bank / payment partner','asset'), ('inv:stock','Stock at cost','asset'),
  ('rev:orders','Order revenue','revenue'), ('exp:shipping','Shipping cost','expense');
