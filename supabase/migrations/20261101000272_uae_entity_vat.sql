-- 20261101000272_uae_entity_vat.sql
-- Owner decisions (29 Nov 2026):
--   Sanford Middle East DWC LLC (Dubai Aviation City Corporation Licence 1156, TRN 100074493600003)
--   + UAE 5% VAT calculation & ledger accounting (standard 5% for buyer organizations in AE; 0% Zero-rated export outside AE).
--
-- IMPORTANT: Schema, column defaults, VAT helpers, and RPC logic ONLY. Does NOT switch the default entity yet.
-- The idempotent data switch runs via `scripts/switch-to-uae-entity.mjs --staging` / `--live`.
-- Down: supabase/migrations/down/20261101000272_uae_entity_vat.down.sql

-- ───────── 1. Entity profile & VAT columns ─────────
alter table public.legal_entities
  add column if not exists legal_name_ar text,
  add column if not exists phone text;

alter table public.company_profile
  add column if not exists legal_name_ar text;

alter table public.orders
  add column if not exists subtotal_cents bigint,
  add column if not exists vat_rate_bp integer not null default 0 check (vat_rate_bp >= 0 and vat_rate_bp <= 10000),
  add column if not exists vat_cents bigint not null default 0 check (vat_cents >= 0),
  add column if not exists vat_label text;

alter table public.proforma_invoices
  add column if not exists subtotal_cents bigint,
  add column if not exists vat_rate_bp integer not null default 0 check (vat_rate_bp >= 0 and vat_rate_bp <= 10000),
  add column if not exists vat_cents bigint not null default 0 check (vat_cents >= 0),
  add column if not exists vat_label text;

alter table public.documents
  add column if not exists subtotal_cents bigint,
  add column if not exists vat_rate_bp integer not null default 0 check (vat_rate_bp >= 0 and vat_rate_bp <= 10000),
  add column if not exists vat_cents bigint not null default 0 check (vat_cents >= 0),
  add column if not exists vat_label text;

alter table public.payment_checkouts
  add column if not exists subtotal_cents bigint,
  add column if not exists vat_rate_bp integer not null default 0 check (vat_rate_bp >= 0 and vat_rate_bp <= 10000),
  add column if not exists vat_cents bigint not null default 0 check (vat_cents >= 0),
  add column if not exists vat_label text;

alter table public.store_orders
  add column if not exists subtotal_cents bigint,
  add column if not exists vat_rate_bp integer not null default 0 check (vat_rate_bp >= 0 and vat_rate_bp <= 10000),
  add column if not exists vat_cents bigint not null default 0 check (vat_cents >= 0),
  add column if not exists vat_label text;

-- Customer-safe column grants (mirrors migrations 195, 206, 207, 212)
grant select (subtotal_cents, vat_rate_bp, vat_cents, vat_label) on public.documents to anon, authenticated;
grant select (subtotal_cents, vat_rate_bp, vat_cents, vat_label) on public.orders to authenticated;
grant select (subtotal_cents, vat_rate_bp, vat_cents, vat_label) on public.proforma_invoices to authenticated;
grant select (subtotal_cents, vat_rate_bp, vat_cents, vat_label) on public.payment_checkouts to authenticated;
grant select (subtotal_cents, vat_rate_bp, vat_cents, vat_label) on public.store_orders to authenticated;

-- Allow 'saas' and 'advertising' invoice lines (so SaaS VAT invoices get itemized lines too)
alter table public.invoice_lines drop constraint if exists invoice_lines_service_check;
alter table public.invoice_lines add constraint invoice_lines_service_check
  check (service = any (array['sourcing'::text, 'dropship'::text, 'warehouse'::text, 'brand'::text, 'wallet'::text, 'turnkey'::text, 'saas'::text, 'advertising'::text]));

-- Fix migration 206/207 hard-coded '...0001' defaults so new rows default to current_legal_entity_id()
alter table public.company_bank_accounts alter column legal_entity_id set default public.current_legal_entity_id();
alter table public.documents alter column legal_entity_id set default public.current_legal_entity_id();
alter table public.proforma_invoices alter column legal_entity_id set default public.current_legal_entity_id();
alter table public.payments alter column legal_entity_id set default public.current_legal_entity_id();
alter table public.document_payments alter column legal_entity_id set default public.current_legal_entity_id();
alter table public.payment_checkouts alter column legal_entity_id set default public.current_legal_entity_id();
alter table public.payment_provider_settings alter column legal_entity_id set default public.current_legal_entity_id();
alter table public.escrow_holds alter column legal_entity_id set default public.current_legal_entity_id();

-- Guard legal_name_ar on company_profile as admin-only legal data
create or replace function public.company_legal_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.legal_name, new.legal_name_cn, new.legal_name_ar, new.registration_no, new.tax_id, new.address, new.address_cn, new.registered_in, new.governing_law)
     is distinct from
     (old.legal_name, old.legal_name_cn, old.legal_name_ar, old.registration_no, old.tax_id, old.address, old.address_cn, old.registered_in, old.governing_law)
     and coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role'
     and not is_admin() then
    raise exception 'COMPANY_LEGAL_ADMIN_ONLY: only a company-wide Admin can change the legal company details' using errcode = '42501';
  end if;
  return new;
end $$;

-- ───────── 2. VAT Ledger Account & Pure Helpers ─────────
create or replace function public.vat_output_account(p_currency text default 'USD')
returns uuid
language sql
security definer
set search_path = public
as $$
  select public.ledger_account(
    public.acct_code('vat:output', upper(coalesce(nullif(btrim(p_currency), ''), 'USD'))),
    'UAE VAT payable · ' || upper(coalesce(nullif(btrim(p_currency), ''), 'USD')),
    'liability',
    null,
    upper(coalesce(nullif(btrim(p_currency), ''), 'USD'))
  );
$$;
revoke all on function public.vat_output_account(text) from public, anon;
grant execute on function public.vat_output_account(text) to authenticated, service_role;

create or replace function public.is_uae_vat_entity(p_entity uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.legal_entities e
     where e.id = p_entity
       and (upper(btrim(coalesce(e.registered_in, ''))) in ('AE', 'UAE', 'UNITED ARAB EMIRATES')
            or coalesce(e.registered_in, '') ~* '\mDubai\M')
       and nullif(btrim(coalesce(e.tax_id, '')), '') is not null
  );
$$;
revoke all on function public.is_uae_vat_entity(uuid) from public;
grant execute on function public.is_uae_vat_entity(uuid) to anon, authenticated, service_role;

create or replace function public.compute_uae_vat(p_entity uuid, p_org uuid, p_subtotal_cents bigint)
returns table(
  applies boolean,
  vat_rate_bp integer,
  vat_cents bigint,
  total_cents bigint,
  vat_label text,
  buyer_country text,
  trn text
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_eid uuid := coalesce(p_entity, public.current_legal_entity_id(now()));
  v_ent public.legal_entities;
  v_country text := nullif(upper(btrim(coalesce((select o.country::text from public.organizations o where o.id = p_org), ''))), '');
  v_sub bigint := p_subtotal_cents;
  v_uae boolean;
begin
  select * into v_ent from public.legal_entities where id = v_eid;
  v_uae := public.is_uae_vat_entity(v_eid);
  if v_sub is null or v_sub <= 0 then
    applies := v_uae;
    vat_rate_bp := 0;
    vat_cents := 0;
    total_cents := v_sub;
    vat_label := null;
    buyer_country := v_country;
    trn := v_ent.tax_id;
    return next;
    return;
  end if;

  if v_uae then
    applies := true;
    buyer_country := v_country;
    trn := v_ent.tax_id;
    if v_country = 'AE' then
      vat_rate_bp := 500;
      vat_cents := round((v_sub * 500)::numeric / 10000.0)::bigint;
      total_cents := v_sub + vat_cents;
      vat_label := 'UAE VAT (5%)';
    else
      vat_rate_bp := 0;
      vat_cents := 0;
      total_cents := v_sub;
      vat_label := 'Zero-rated export';
    end if;
  else
    applies := false;
    vat_rate_bp := 0;
    vat_cents := 0;
    total_cents := v_sub;
    vat_label := null;
    buyer_country := v_country;
    trn := v_ent.tax_id;
  end if;
  return next;
end $$;
revoke all on function public.compute_uae_vat(uuid, uuid, bigint) from public;
grant execute on function public.compute_uae_vat(uuid, uuid, bigint) to authenticated, service_role;

create or replace function public.split_vat_inclusive(p_gross_cents bigint, p_doc_subtotal bigint, p_doc_vat bigint)
returns table(subtotal_part bigint, vat_part bigint)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_gross bigint := coalesce(p_gross_cents, 0);
  v_sub bigint := coalesce(p_doc_subtotal, 0);
  v_vat bigint := coalesce(p_doc_vat, 0);
  v_tot bigint := v_sub + v_vat;
begin
  if v_gross <= 0 or v_vat <= 0 or v_sub <= 0 or v_tot <= 0 then
    subtotal_part := v_gross;
    vat_part := 0;
  elsif v_gross = v_tot then
    subtotal_part := v_sub;
    vat_part := v_vat;
  else
    vat_part := least(v_gross, greatest(0::bigint, round((v_gross::numeric * v_vat::numeric) / v_tot::numeric)::bigint));
    subtotal_part := v_gross - vat_part;
  end if;
  return next;
end $$;
revoke all on function public.split_vat_inclusive(bigint, bigint, bigint) from public;
grant execute on function public.split_vat_inclusive(bigint, bigint, bigint) to anon, authenticated, service_role;

create or replace function public.uae_vat_json(p_entity uuid, p_sub bigint, p_rate_bp integer, p_vat bigint, p_label text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'subtotal_cents', p_sub,
    'vat_rate_bp', coalesce(p_rate_bp, 0),
    'vat_cents', coalesce(p_vat, 0),
    'vat_label', nullif(btrim(coalesce(p_label, '')), ''),
    'vat_trn', case when p_label is not null then (select nullif(btrim(e.tax_id), '') from public.legal_entities e where e.id = p_entity) else null end
  ));
$$;
revoke all on function public.uae_vat_json(uuid, bigint, integer, bigint, text) from public;
grant execute on function public.uae_vat_json(uuid, bigint, integer, bigint, text) to anon, authenticated, service_role;

-- ───────── 3. Document Entity Stamp & Company Bank Account Saving ─────────
create or replace function public.trg_stamp_document_entity() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_ent public.legal_entities;
begin
  if new.legal_entity_id is null then
    new.legal_entity_id := public.current_legal_entity_id(coalesce(new.created_at, now()));
  end if;
  select * into v_ent from public.legal_entities where id = new.legal_entity_id;
  if v_ent.id is not null and jsonb_typeof(coalesce(new.data, '{}'::jsonb)) = 'object' then
    if (new.data ->> 'issuer') is null then
      new.data := coalesce(new.data, '{}'::jsonb) || jsonb_build_object('issuer', v_ent.legal_name, 'legal_entity_code', v_ent.code);
    elsif (new.data ->> 'legal_entity_code') is null then
      new.data := coalesce(new.data, '{}'::jsonb) || jsonb_build_object('legal_entity_code', v_ent.code);
    end if;
    if new.subtotal_cents is null and new.amount_cents is not null then
      new.subtotal_cents := greatest(0::bigint, new.amount_cents - coalesce(new.vat_cents, 0));
    end if;
    if new.vat_label is not null and (new.data ->> 'vat_label') is null then
      new.data := coalesce(new.data, '{}'::jsonb) || public.uae_vat_json(v_ent.id, new.subtotal_cents, new.vat_rate_bp, new.vat_cents, new.vat_label);
    end if;
  end if;
  return new;
end $$;

create or replace function public.save_company_bank_account(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := nullif(p->>'id', '')::uuid;
  v_old jsonb;
  v_new jsonb;
  v_cur text := upper(btrim(coalesce(p->>'currency', '')));
  v_entity uuid := nullif(btrim(coalesce(p->>'legal_entity_id', '')), '')::uuid;
begin
  if not (is_admin() or can('finance', 'edit')) then raise exception 'FORBIDDEN: only finance or the owner can change the company bank accounts'; end if;
  if not mfa_fresh() then raise exception 'STEP_UP_REQUIRED'; end if;
  if coalesce((p->>'active')::boolean, true) then
    update company_bank_accounts set active = false, updated_at = now(), updated_by = auth.uid()
     where currency = v_cur and active and id is distinct from v_id;
  end if;
  if v_id is null then
    v_entity := coalesce(v_entity, current_legal_entity_id(now()));
    insert into company_bank_accounts(currency, bank_name, account_holder, account_number, swift, routing_code, bank_address, intermediary, notes, active, legal_entity_id, updated_by)
      values (v_cur, btrim(p->>'bank_name'), btrim(p->>'account_holder'), upper(regexp_replace(btrim(p->>'account_number'), '\s+', ' ', 'g')),
              nullif(upper(btrim(p->>'swift')), ''), nullif(btrim(p->>'routing_code'), ''), nullif(btrim(p->>'bank_address'), ''),
              nullif(btrim(p->>'intermediary'), ''), nullif(btrim(p->>'notes'), ''), coalesce((p->>'active')::boolean, true), v_entity, auth.uid())
      returning id, to_jsonb(company_bank_accounts.*) into v_id, v_new;
    perform write_audit('company_bank_account.created', 'company_bank_accounts', v_id::text, jsonb_build_object('new', v_new - 'updated_by'));
  else
    select to_jsonb(c.*) into v_old from company_bank_accounts c where id = v_id for update;
    if v_old is null then raise exception 'NOT_FOUND'; end if;
    update company_bank_accounts set currency = v_cur, bank_name = btrim(p->>'bank_name'), account_holder = btrim(p->>'account_holder'),
      account_number = upper(regexp_replace(btrim(p->>'account_number'), '\s+', ' ', 'g')), swift = nullif(upper(btrim(p->>'swift')), ''),
      routing_code = nullif(btrim(p->>'routing_code'), ''), bank_address = nullif(btrim(p->>'bank_address'), ''),
      intermediary = nullif(btrim(p->>'intermediary'), ''), notes = nullif(btrim(p->>'notes'), ''),
      active = coalesce((p->>'active')::boolean, true),
      legal_entity_id = coalesce(v_entity, legal_entity_id),
      updated_at = now(), updated_by = auth.uid()
     where id = v_id returning to_jsonb(company_bank_accounts.*) into v_new;
    perform write_audit('company_bank_account.updated', 'company_bank_accounts', v_id::text,
      jsonb_build_object('old', v_old - 'updated_by' - 'updated_at', 'new', v_new - 'updated_by' - 'updated_at'));
  end if;
  return v_id;
end $$;

-- ───────── 4. Service Proformas, Payments, Tax Invoices & Receivables ─────────
create or replace function public.post_document_receivable(p_doc uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  d public.documents;
  v_stream text;
  v_cur text;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  select * into d from public.documents where id = p_doc;
  if d.id is null then raise exception 'NOT_FOUND'; end if;
  if d.doc_type <> 'proforma_invoice' or d.order_id is not null then raise exception 'NOT_A_SERVICE_PROFORMA'; end if;
  if coalesce(d.amount_cents, 0) <= 0 then raise exception 'INVALID_AMOUNT'; end if;
  v_stream := coalesce(nullif(d.data ->> 'service', ''), 'service_fees');
  v_cur := coalesce(d.currency, 'USD');
  v_vat := coalesce(d.vat_cents, 0);
  v_sub := coalesce(d.subtotal_cents, greatest(0::bigint, d.amount_cents - v_vat));
  v_entries := jsonb_build_array(
    jsonb_build_object('account', receivable_account(d.org_id, v_cur), 'debit', d.amount_cents, 'credit', 0, 'org', d.org_id),
    jsonb_build_object('account', revenue_account(v_stream, v_cur), 'debit', 0, 'credit', v_sub)
  );
  if v_vat > 0 then
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', public.vat_output_account(v_cur), 'debit', 0, 'credit', v_vat)
    );
  end if;
  return post_journal(
    'Proforma ' || d.number || coalesce(' · ' || nullif(svc_label(d.data ->> 'service'), '') || ' ' || coalesce(d.data ->> 'ref', ''), ''),
    v_entries,
    'doc-ar:' || d.id,
    v_stream,
    'document',
    d.id
  );
end $$;

create or replace function public.issue_service_proforma(
  p_org uuid, p_service text, p_ref_type text, p_ref text, p_title text, p_lines jsonb, p_currency text default 'USD'
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_doc uuid;
  v_sub bigint;
  v_total bigint;
  v_no text;
  l jsonb;
  v_entity uuid := current_legal_entity_id(now());
  v_ent public.legal_entities;
  v_vat record;
begin
  if not (auth.role() = 'service_role' or can('finance', 'create') or is_my_customer(p_org)) then raise exception 'FORBIDDEN'; end if;
  if p_service not in ('sourcing', 'dropship', 'warehouse', 'brand') then raise exception 'BAD_SERVICE'; end if;
  select coalesce(sum((x ->> 'amount_cents')::bigint), 0) into v_sub from jsonb_array_elements(p_lines) x;
  if v_sub <= 0 then raise exception 'INVALID_AMOUNT'; end if;

  select * into v_ent from public.legal_entities where id = v_entity;
  select * into v_vat from public.compute_uae_vat(v_entity, p_org, v_sub);
  v_total := v_vat.total_cents;
  v_no := next_document_number('proforma', null, now(), v_entity);

  insert into public.documents(
    org_id, legal_entity_id, doc_type, number, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data
  )
  values (
    p_org, v_entity, 'proforma_invoice', v_no, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total, p_currency, 'awaiting_payment',
    jsonb_build_object(
      'service', p_service, 'ref_type', p_ref_type, 'ref', p_ref, 'title', p_title,
      'issuer', coalesce(v_ent.legal_name, (select legal_name from public.company_profile where id = 1)),
      'legal_entity_code', v_ent.code
    ) || public.uae_vat_json(v_entity, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
  )
  returning id into v_doc;

  for l in select * from jsonb_array_elements(p_lines) loop
    insert into public.invoice_lines(document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_doc, p_service, l ->> 'description', coalesce((l ->> 'qty')::numeric, 1), coalesce((l ->> 'unit_cents')::bigint, (l ->> 'amount_cents')::bigint), (l ->> 'amount_cents')::bigint, p_ref_type, p_ref);
  end loop;
  if v_vat.vat_cents > 0 then
    insert into public.invoice_lines(document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_doc, p_service, coalesce(v_vat.vat_label, 'UAE VAT (5%)'), 1, v_vat.vat_cents, v_vat.vat_cents, 'vat', p_ref);
  end if;

  perform post_document_receivable(v_doc);
  perform audit('invoice.issue', p_org, p_service, 'document', v_doc::text, null,
    jsonb_build_object('number', v_no, 'subtotal_cents', v_sub, 'vat_cents', v_vat.vat_cents, 'amount_cents', v_total, 'ref', p_ref, 'legal_entity_id', v_entity));
  return v_doc;
end $$;

create or replace function public.issue_proforma_tax_invoice(p_proforma uuid, p_amount bigint, p_kind text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  d public.documents;
  v_inv uuid;
  v_entity uuid;
  v_ent public.legal_entities;
  v_sub bigint;
  v_vat bigint;
  v_pf_sub bigint;
begin
  select * into d from public.documents where id = p_proforma;
  if d.division_id is null then raise exception 'DOCUMENT_NEEDS_DIVISION: the proforma has no division'; end if;
  v_entity := coalesce(d.legal_entity_id, current_legal_entity_id(d.created_at));
  select * into v_ent from public.legal_entities where id = v_entity;
  v_pf_sub := coalesce(d.subtotal_cents, greatest(0::bigint, coalesce(d.amount_cents, 0) - coalesce(d.vat_cents, 0)));
  select s.subtotal_part, s.vat_part into v_sub, v_vat
    from public.split_vat_inclusive(p_amount, v_pf_sub, coalesce(d.vat_cents, 0)) s;

  insert into public.documents(
    org_id, legal_entity_id, doc_type, number, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data, division_id, from_proforma_id, paid_cents, is_seed
  )
  values (
    d.org_id, v_entity, 'commercial_invoice', next_document_number('invoice', d.division_id, now(), v_entity),
    v_sub, coalesce(d.vat_rate_bp, 0), v_vat, d.vat_label, p_amount, d.currency, 'paid',
    jsonb_build_object(
      'title', coalesce(d.data ->> 'title', 'Services'), 'service', d.data ->> 'service', 'ref_type', d.data ->> 'ref_type', 'ref', d.data ->> 'ref',
      'from_proforma', d.number, 'invoice_kind', p_kind, 'currency', d.currency,
      'issuer', coalesce(v_ent.legal_name, d.data ->> 'issuer', (select legal_name from public.company_profile where id = 1)),
      'legal_entity_code', v_ent.code
    ) || public.uae_vat_json(v_entity, v_sub, coalesce(d.vat_rate_bp, 0), v_vat, d.vat_label),
    d.division_id, d.id, p_amount, d.is_seed
  )
  returning id into v_inv;

  if p_kind = 'full' then
    insert into public.invoice_lines(document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    select v_inv, l.service, l.description, l.qty, l.unit_cents, l.amount_cents, l.ref_type, l.ref_id
      from public.invoice_lines l where l.document_id = d.id order by l.created_at;
    if not found then
      insert into public.invoice_lines(document_id, service, description, qty, unit_cents, amount_cents)
      values (v_inv, d.data ->> 'service', coalesce(d.data ->> 'title', 'Services'), 1, v_sub, v_sub);
      if v_vat > 0 then
        insert into public.invoice_lines(document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
        values (v_inv, d.data ->> 'service', coalesce(d.vat_label, 'UAE VAT (5%)'), 1, v_vat, v_vat, 'vat', d.id::text);
      end if;
    end if;
  else
    insert into public.invoice_lines(document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_inv, d.data ->> 'service', 'Payment towards proforma ' || d.number || coalesce(' · ' || (d.data ->> 'title'), ''), 1, v_sub, v_sub, 'document', d.id::text);
    if v_vat > 0 then
      insert into public.invoice_lines(document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
      values (v_inv, d.data ->> 'service', coalesce(d.vat_label, 'UAE VAT (5%)'), 1, v_vat, v_vat, 'vat', d.id::text);
    end if;
  end if;

  perform emit_event('invoice.issued', 'document', v_inv, jsonb_build_object('org_id', d.org_id, 'from_proforma', d.number));
  return v_inv;
end $$;

create or replace function public.pay_service_proforma(
  p_document uuid, p_amount bigint, p_method text, p_reference text default null, p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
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
    if not setting_bool('wallet_enabled') then raise exception 'WALLET_DISABLED'; end if;
  else
    if not (v_service_role or can('finance', 'approve')) then raise exception 'FORBIDDEN'; end if;
    perform require_step_up();
  end if;
  if coalesce(d.status, '') in ('invoiced', 'paid') then raise exception 'PROFORMA_ALREADY_PAID: % is already paid', d.number; end if;
  if coalesce(d.status, '') in ('void', 'cancelled') then raise exception 'PROFORMA_CANCELLED'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > coalesce(d.amount_cents, 0) - d.paid_cents then
    raise exception 'INVALID_AMOUNT: % is more than the % still to pay', p_amount, coalesce(d.amount_cents, 0) - d.paid_cents;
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
end $$;

-- ───────── 5. Warehouse (3PL) Monthly Invoicing & Turnkey Proformas/Void ─────────
create or replace function public.wh_invoice_issue(p_org uuid, p_month date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_period date := public.wh_month_start(p_month);
  i public.wh_invoices;
  v jsonb;
  l jsonb;
  n integer := 0;
  v_no text;
  v_doc uuid;
  v_inv uuid;
  v_line uuid;
  v_dline uuid;
  v_sub bigint;
  v_total bigint;
  v_entity uuid := current_legal_entity_id(now());
  v_ent public.legal_entities;
  v_vat record;
begin
  if not public.wh_invoice_can_issue() then raise exception 'FORBIDDEN: Finance issues 3PL invoices'; end if;
  if p_org is null or p_month is null then raise exception 'INVALID_INPUT'; end if;
  if (v_period + interval '1 month')::timestamp at time zone 'Asia/Shanghai' > now() then
    raise exception 'MONTH_NOT_OVER: % can be invoiced from the first day of the next month (China time)', to_char(v_period, 'FMMonth YYYY');
  end if;
  perform pg_advisory_xact_lock(hashtext('wh_invoice:' || p_org::text || ':' || v_period::text));
  select * into i from public.wh_invoices where org_id = p_org and period = v_period;
  if i.id is not null then
    return jsonb_build_object('id', i.id, 'document_id', i.document_id, 'number', (select number from public.documents where id = i.document_id),
                              'total_cents', (select coalesce(amount_cents, i.total_cents) from public.documents where id = i.document_id), 'repeated', true);
  end if;
  v := public.wh_invoice_compute(p_org, v_period);
  v_sub := (v ->> 'total_cents')::bigint;
  if v_sub <= 0 then raise exception 'NOTHING_TO_BILL: there are no charges for % (fees that are not set are never billed)', to_char(v_period, 'FMMonth YYYY'); end if;

  select * into v_ent from public.legal_entities where id = v_entity;
  select * into v_vat from public.compute_uae_vat(v_entity, p_org, v_sub);
  v_total := v_vat.total_cents;
  v_no := next_document_number('proforma', null, now(), v_entity);

  insert into public.documents (
    org_id, legal_entity_id, doc_type, number, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data
  )
  values (
    p_org, v_entity, 'proforma_invoice', v_no, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total, 'USD', 'awaiting_payment',
    jsonb_build_object(
      'service', 'warehouse', 'ref_type', 'wh_invoice', 'ref', to_char(v_period, 'YYYY-MM'),
      'title', '3PL warehouse · ' || to_char(v_period, 'FMMonth YYYY'),
      'issuer', coalesce(v_ent.legal_name, (select legal_name from public.company_profile where id = 1)),
      'legal_entity_code', v_ent.code
    ) || public.uae_vat_json(v_entity, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
  )
  returning id into v_doc;

  -- wh_invoices keeps the net 3PL fee breakdown matching wh_invoice_lines (v_sub)
  insert into public.wh_invoices (org_id, period, document_id, plan_code, subtotal_cents, minimum_cents, topup_cents, total_cents, issued_by)
  values (p_org, v_period, v_doc, v ->> 'plan', (v ->> 'subtotal_cents')::bigint, (v -> 'minimum' ->> 'cents')::bigint,
          (v ->> 'topup_cents')::bigint, v_sub, auth.uid())
  returning id into v_inv;

  for l in select x from jsonb_array_elements(v -> 'lines') x where x ->> 'status' = 'billable' and (x ->> 'amount_cents')::bigint > 0 loop
    n := n + 1;
    v_line := gen_random_uuid();
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_doc, 'warehouse', l ->> 'description', (l ->> 'qty')::numeric, (l ->> 'unit_cents')::bigint, (l ->> 'amount_cents')::bigint,
            'wh_invoice_line', v_line::text)
    returning id into v_dline;
    insert into public.wh_invoice_lines (id, invoice_id, seq, kind, warehouse_code, description, unit_label, qty, unit_cents, amount_cents,
                                         rate_version_id, rate_version, refs, document_line_id)
    values (v_line, v_inv, n, l ->> 'kind', l ->> 'warehouse_code', l ->> 'description', l ->> 'unit_label', (l ->> 'qty')::numeric,
            (l ->> 'unit_cents')::bigint, (l ->> 'amount_cents')::bigint, nullif(l ->> 'rate_version_id', '')::uuid,
            nullif(l ->> 'rate_version', '')::integer, coalesce(l -> 'refs', '[]'::jsonb), v_dline);
  end loop;
  if (select coalesce(sum(amount_cents), 0) from public.wh_invoice_lines where invoice_id = v_inv) <> v_sub then
    raise exception 'INVOICE_TOTAL_MISMATCH';
  end if;
  if v_vat.vat_cents > 0 then
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_doc, 'warehouse', coalesce(v_vat.vat_label, 'UAE VAT (5%)'), 1, v_vat.vat_cents, v_vat.vat_cents, 'vat', v_inv::text);
  end if;

  perform post_document_receivable(v_doc);
  update public.wh_material_usage set invoiced_at = now()
   where invoiced_at is null and id in (select (r ->> 'id')::uuid from public.wh_invoice_lines wl cross join lateral jsonb_array_elements(wl.refs) r
                                         where wl.invoice_id = v_inv and wl.kind = 'materials');
  update public.wh_returns set invoiced_at = now()
   where invoiced_at is null and id in (select (r ->> 'id')::uuid from public.wh_invoice_lines wl cross join lateral jsonb_array_elements(wl.refs) r
                                         where wl.invoice_id = v_inv and wl.kind = 'returns');
  perform audit('invoice.issue', p_org, 'warehouse', 'document', v_doc::text, null,
                jsonb_build_object('number', v_no, 'subtotal_cents', v_sub, 'vat_cents', v_vat.vat_cents, 'amount_cents', v_total, 'ref', to_char(v_period, 'YYYY-MM'), 'legal_entity_id', v_entity));
  perform write_audit('wh_invoice.issued', 'wh_invoices', v_inv::text,
    jsonb_build_object('org_id', p_org, 'period', v_period, 'number', v_no, 'subtotal_cents', v_sub, 'vat_cents', v_vat.vat_cents, 'total_cents', v_total, 'lines', n, 'topup_cents', (v ->> 'topup_cents')::bigint));
  return jsonb_build_object('id', v_inv, 'document_id', v_doc, 'number', v_no, 'subtotal_cents', v_sub, 'vat_cents', v_vat.vat_cents, 'total_cents', v_total, 'repeated', false);
end $$;

create or replace function public.tk_issue_fee_proforma(p_project uuid, p_stage text, p_service text, p_amount_cents bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v public.tk_client_projects;
  v_stage_name text;
  v_label text;
  v_no text;
  v_doc uuid;
  v_entity uuid := current_legal_entity_id(now());
  v_ent public.legal_entities;
  v_vat record;
begin
  select * into v from public.tk_client_projects where id = p_project;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  if v.org_id is null then raise exception 'NO_CLIENT: this project is not linked to a client company'; end if;
  if p_amount_cents is null or p_amount_cents <= 0 then raise exception 'INVALID_AMOUNT'; end if;
  select name into v_stage_name from public.tk_stages where code = p_stage;
  v_label := coalesce((select s.name from public.tk_services s where s.code = p_service), v_stage_name || ' fee');

  select * into v_ent from public.legal_entities where id = v_entity;
  select * into v_vat from public.compute_uae_vat(v_entity, v.org_id, p_amount_cents);
  v_no := next_document_number('proforma', null, now(), v_entity);

  insert into public.documents (org_id, legal_entity_id, doc_type, number, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data)
  values (
    v.org_id, v_entity, 'proforma_invoice', v_no, p_amount_cents, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_vat.total_cents, 'USD', 'awaiting_payment',
    jsonb_build_object(
      'service', 'turnkey', 'ref_type', 'tk_project_fee', 'ref', v.code, 'title', 'Turnkey ' || v.code || ' · ' || v_label,
      'issuer', coalesce(v_ent.legal_name, (select legal_name from public.company_profile where id = 1)),
      'legal_entity_code', v_ent.code
    ) || public.uae_vat_json(v_entity, p_amount_cents, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
  )
  returning id into v_doc;

  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  values (v_doc, 'turnkey', v_label || ' · ' || v.title || ' (' || v.code || ', phase: ' || v_stage_name || ')', 1, p_amount_cents, p_amount_cents,
          'tk_project_fee', v.code);
  if v_vat.vat_cents > 0 then
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_doc, 'turnkey', coalesce(v_vat.vat_label, 'UAE VAT (5%)'), 1, v_vat.vat_cents, v_vat.vat_cents, 'vat', v.code);
  end if;

  perform post_document_receivable(v_doc);
  perform audit('invoice.issue', v.org_id, 'turnkey', 'document', v_doc::text, null,
    jsonb_build_object('number', v_no, 'subtotal_cents', p_amount_cents, 'vat_cents', v_vat.vat_cents, 'amount_cents', v_vat.total_cents, 'ref', v.code));
  return v_doc;
end $$;

create or replace function public.tk_issue_project_proforma(p_project uuid, p_stage text, p_label text, p_ref_type text, p_amount_cents bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v public.tk_client_projects;
  v_stage_name text;
  v_no text;
  v_doc uuid;
  v_entity uuid := current_legal_entity_id(now());
  v_ent public.legal_entities;
  v_vat record;
begin
  select * into v from public.tk_client_projects where id = p_project;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  if v.org_id is null then raise exception 'NO_CLIENT: this project is not linked to a client company'; end if;
  if p_amount_cents is null or p_amount_cents <= 0 then raise exception 'INVALID_AMOUNT'; end if;
  select name into v_stage_name from public.tk_stages where code = p_stage;

  select * into v_ent from public.legal_entities where id = v_entity;
  select * into v_vat from public.compute_uae_vat(v_entity, v.org_id, p_amount_cents);
  v_no := next_document_number('proforma', null, now(), v_entity);

  insert into public.documents (org_id, legal_entity_id, doc_type, number, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data)
  values (
    v.org_id, v_entity, 'proforma_invoice', v_no, p_amount_cents, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_vat.total_cents, 'USD', 'awaiting_payment',
    jsonb_build_object(
      'service', 'turnkey', 'ref_type', p_ref_type, 'ref', v.code, 'title', 'Turnkey ' || v.code || ' · ' || p_label,
      'issuer', coalesce(v_ent.legal_name, (select legal_name from public.company_profile where id = 1)),
      'legal_entity_code', v_ent.code
    ) || public.uae_vat_json(v_entity, p_amount_cents, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
  )
  returning id into v_doc;

  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  values (v_doc, 'turnkey', p_label || ' · ' || v.title || ' (' || v.code || ', phase: ' || coalesce(v_stage_name, p_stage) || ')', 1, p_amount_cents, p_amount_cents,
          p_ref_type, v.code);
  if v_vat.vat_cents > 0 then
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    values (v_doc, 'turnkey', coalesce(v_vat.vat_label, 'UAE VAT (5%)'), 1, v_vat.vat_cents, v_vat.vat_cents, 'vat', v.code);
  end if;

  perform post_document_receivable(v_doc);
  perform audit('invoice.issue', v.org_id, 'turnkey', 'document', v_doc::text, null,
    jsonb_build_object('number', v_no, 'subtotal_cents', p_amount_cents, 'vat_cents', v_vat.vat_cents, 'amount_cents', v_vat.total_cents, 'ref', v.code, 'ref_type', p_ref_type));
  return v_doc;
end $$;

create or replace function public.tk_void_fee_document(p_document uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  d public.documents;
  v_stream text;
  v_cur text;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  select * into d from public.documents where id = p_document for update;
  if d.id is null then return; end if;
  if d.doc_type <> 'proforma_invoice' or coalesce(d.data ->> 'service', '') <> 'turnkey' then raise exception 'NOT_A_TURNKEY_PROFORMA'; end if;
  if coalesce(d.status, '') in ('void', 'cancelled') then return; end if;
  if d.paid_cents > 0 or coalesce(d.status, '') <> 'awaiting_payment' then raise exception 'FEE_PAID_LOCKED: the client has already paid towards %', d.number; end if;
  v_stream := coalesce(nullif(d.data ->> 'service', ''), 'service_fees');
  v_cur := coalesce(d.currency, 'USD');
  v_vat := coalesce(d.vat_cents, 0);
  v_sub := coalesce(d.subtotal_cents, greatest(0::bigint, coalesce(d.amount_cents, 0) - v_vat));
  v_entries := jsonb_build_array(
    jsonb_build_object('account', revenue_account(v_stream, v_cur), 'debit', v_sub, 'credit', 0)
  );
  if v_vat > 0 then
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', public.vat_output_account(v_cur), 'debit', v_vat, 'credit', 0)
    );
  end if;
  v_entries := v_entries || jsonb_build_array(
    jsonb_build_object('account', receivable_account(d.org_id, v_cur), 'debit', 0, 'credit', d.amount_cents, 'org', d.org_id)
  );
  perform post_journal('Void proforma ' || d.number || ' · fee changed', v_entries, 'doc-void:' || d.id, v_stream, 'document', d.id);
  update public.documents set status = 'void' where id = d.id;
  perform write_audit('turnkey.fee_proforma_void', 'documents', d.id::text, jsonb_build_object('number', d.number, 'amount_cents', d.amount_cents, 'vat_cents', v_vat));
end $$;

-- ───────── 6. Sourcing Orders, Pools, Bank Transfers ─────────
create or replace function public.core_approve_quote(p_org uuid, p_quote uuid, p_terms_version uuid, p_source text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  q record;
  r record;
  v_order uuid;
  v_sub bigint;
  v_total bigint;
  v_dep bigint;
  v_pct int := coalesce((setting('deposit_pct'))::text::int, 30);
  v_pi text;
  v_terms uuid;
  v_code text;
  v_entity uuid := current_legal_entity_id(now());
  v_vat record;
  v_entries jsonb;
begin
  select * into q from public.quotes where id = p_quote for update;
  if q.id is null then raise exception 'NOT_FOUND'; end if;
  select * into r from public.rfqs where id = q.rfq_id for update;
  if r.org_id is distinct from p_org then raise exception 'NOT_FOUND'; end if;
  if q.status not in ('sent','viewed') then raise exception 'QUOTE_NOT_APPROVABLE: %', q.status; end if;
  if q.valid_until < now() then raise exception 'QUOTE_EXPIRED'; end if;
  if p_terms_version is not null and not exists(select 1 from public.terms_versions where id = p_terms_version and status = 'published' and kind = 'general') then
    raise exception 'TERMS_NOT_CURRENT';
  end if;
  v_terms := coalesce(p_terms_version, (select id from public.terms_versions where status = 'published' and kind = 'general' order by published_at desc limit 1));
  v_sub := q.unit_price_cents * q.quantity + q.shipping_cents;
  select * into v_vat from public.compute_uae_vat(v_entity, r.org_id, v_sub);
  v_total := v_vat.total_cents;
  v_dep := round(v_total * v_pct / 100.0);

  update public.quotes set status = 'approved' where id = p_quote;
  update public.quotes set status = 'superseded' where rfq_id = q.rfq_id and id <> p_quote and status in ('sent','viewed');
  update public.rfqs set status = 'accepted' where id = q.rfq_id;

  insert into public.orders(
    org_id, quote_id, rfq_id, supplier_id, status, title, quantity, unit_price_cents, shipping_cents,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents,
    deposit_pct, deposit_cents, incoterm, terms_version_id, currency, fx_rate_id
  )
  values (
    r.org_id, p_quote, q.rfq_id, q.supplier_id, 'deposit_pending', r.title, q.quantity, q.unit_price_cents, q.shipping_cents,
    v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total,
    v_pct, v_dep, q.incoterm, v_terms, q.currency, q.fx_rate_id
  )
  returning id, code into v_order, v_code;

  v_pi := next_document_number('proforma', null, now(), v_entity);
  insert into public.proforma_invoices(
    number, order_id, org_id, legal_entity_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents, deposit_cents, currency, fx_rate_id
  )
  values (v_pi, v_order, r.org_id, v_entity, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total, v_dep, q.currency, q.fx_rate_id);

  insert into public.documents(
    org_id, legal_entity_id, doc_type, number, order_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data
  )
  values (
    r.org_id, v_entity, 'proforma_invoice', v_pi, v_order, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total, q.currency, 'awaiting_payment',
    jsonb_build_object(
      'quote', q.code, 'rfq', r.code, 'title', r.title, 'qty', q.quantity, 'unit_price_cents', q.unit_price_cents,
      'shipping_cents', q.shipping_cents, 'deposit_pct', v_pct, 'deposit_cents', v_dep, 'incoterm', q.incoterm,
      'unit', r.unit, 'lead_time_days', q.lead_time_days, 'currency', q.currency
    ) || public.uae_vat_json(v_entity, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
  );

  v_entries := jsonb_build_array(
    jsonb_build_object('account', receivable_account(r.org_id, q.currency), 'debit', v_total, 'credit', 0, 'org', r.org_id),
    jsonb_build_object('account', revenue_account('orders', q.currency), 'debit', 0, 'credit', v_sub)
  );
  if v_vat.vat_cents > 0 then
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', public.vat_output_account(q.currency), 'debit', 0, 'credit', v_vat.vat_cents)
    );
  end if;
  perform post_journal('PI ' || v_pi || ' issued', v_entries, 'pi:' || v_order, 'orders', 'order', v_order);

  insert into public.order_events(order_id, org_id, kind, title, body) values
    (v_order, r.org_id, 'status', 'Proforma invoice issued', v_pi || ' · deposit ' || v_pct || '% due' || coalesce(' · ' || p_source, ''));
  perform log_status('order', v_order, null, 'deposit_pending', p_source);
  perform emit_event('quote.approved', 'order', v_order, jsonb_build_object('org_id', r.org_id, 'pi', v_pi, 'source', coalesce(p_source,'web')));
  return jsonb_build_object('order_id', v_order, 'order_code', v_code, 'pi_number', v_pi, 'currency', q.currency, 'subtotal_cents', v_sub, 'vat_cents', v_vat.vat_cents, 'total_cents', v_total);
end $$;

create or replace function public.settle_pool(p_pool uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p public.pools;
  pr public.products;
  pl public.pool_pledges;
  v_price bigint;
  v_sub bigint;
  v_total bigint;
  v_order uuid;
  v_code text;
  v_pi text;
  v_qty int;
  v_n int := 0;
  v_po uuid;
  v_cost bigint;
  v_due timestamptz;
  v_entity uuid := current_legal_entity_id(now());
  v_vat record;
  v_entries jsonb;
begin
  if not (can('orders','edit') or auth.role() = 'service_role' or auth.uid() is null) then raise exception 'FORBIDDEN'; end if;
  select * into p from public.pools where id = p_pool for update;
  if p.id is null then raise exception 'NOT_FOUND'; end if;
  if p.status <> 'open' then return jsonb_build_object('ok', true, 'idempotent', true, 'status', p.status); end if;

  for pl in select * from public.pool_pledges where pool_id = p_pool and status = 'pending' for update loop
    update public.pool_pledges set status = 'withdrawn', withdrawn_at = now() where id = pl.id;
    perform pool_log(p_pool, 'lapsed', 'Unpaid pledge lapsed', null, -pl.qty);
  end loop;
  select coalesce(sum(qty),0) into v_qty from public.pool_pledges where pool_id = p_pool and status = 'paid';
  if v_qty < p.target_qty then
    update public.pools set filled_qty = v_qty where id = p_pool;
    raise exception 'POOL_NOT_FILLED: % of %', v_qty, p.target_qty;
  end if;
  select * into pr from public.products where id = p.product_id;
  v_price := pool_unit_price(p.product_id, v_qty, p.currency, p.fx_rate_id);
  v_due := now() + make_interval(hours => pool_setting_int('pool_balance_hours', 48));

  for pl in select * from public.pool_pledges where pool_id = p_pool and status = 'paid' order by joined_at for update loop
    v_sub := v_price * pl.qty;
    select * into v_vat from public.compute_uae_vat(v_entity, pl.org_id, v_sub);
    v_total := v_vat.total_cents;

    insert into public.orders(
      org_id, supplier_id, status, title, quantity, unit_price_cents, shipping_cents,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents,
      deposit_pct, deposit_cents, paid_cents, incoterm, terms_version_id, currency, fx_rate_id, pool_id, pool_pledge_id
    )
    values (
      pl.org_id, p.supplier_id, 'balance_pending', 'Group buy ' || p.code || ' · ' || pr.title, pl.qty, v_price, 0,
      v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total,
      p.deposit_pct, least(pl.deposit_minor, v_total), least(pl.deposit_minor, v_total), pr.incoterm, pl.terms_version_id, p.currency, p.fx_rate_id, p_pool, pl.id
    )
    returning id, code into v_order, v_code;

    v_pi := next_document_number('proforma', null, now(), v_entity);
    insert into public.proforma_invoices(
      number, order_id, org_id, legal_entity_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents, deposit_cents, currency, fx_rate_id, pool_id
    )
    values (v_pi, v_order, pl.org_id, v_entity, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total, least(pl.deposit_minor, v_total), p.currency, p.fx_rate_id, p_pool);

    insert into public.documents(
      org_id, legal_entity_id, doc_type, number, order_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data
    )
    values (
      pl.org_id, v_entity, 'proforma_invoice', v_pi, v_order, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label, v_total, p.currency, 'awaiting_payment',
      jsonb_build_object(
        'pool', p.code, 'title', pr.title, 'qty', pl.qty, 'unit_price_cents', v_price, 'unit', pr.unit,
        'deposit_cents', least(pl.deposit_minor, v_total), 'balance_cents', v_total - least(pl.deposit_minor, v_total),
        'balance_due_at', v_due, 'currency', p.currency, 'shipping', 'Freight charged per buyer at balance time'
      ) || public.uae_vat_json(v_entity, v_sub, v_vat.vat_rate_bp, v_vat.vat_cents, v_vat.vat_label)
    );

    v_entries := jsonb_build_array(
      jsonb_build_object('account', receivable_account(pl.org_id, p.currency), 'debit', v_total, 'credit', 0, 'org', pl.org_id),
      jsonb_build_object('account', revenue_account('orders', p.currency), 'debit', 0, 'credit', v_sub)
    );
    if v_vat.vat_cents > 0 then
      v_entries := v_entries || jsonb_build_array(
        jsonb_build_object('account', public.vat_output_account(p.currency), 'debit', 0, 'credit', v_vat.vat_cents)
      );
    end if;
    perform post_journal('PI ' || v_pi || ' issued · ' || p.code, v_entries, 'poolpi:' || pl.id, 'orders', 'order', v_order);

    if least(pl.deposit_minor, v_total) > 0 then
      perform post_journal('Group-buy deposit applied · ' || v_pi, jsonb_build_array(
        jsonb_build_object('account', escrow_account(p.currency), 'debit', least(pl.deposit_minor, v_total), 'credit', 0),
        jsonb_build_object('account', receivable_account(pl.org_id, p.currency), 'debit', 0, 'credit', least(pl.deposit_minor, v_total), 'org', pl.org_id)
      ), 'pooldepapply:' || pl.id, 'pools', 'order', v_order);
      if pl.deposit_minor > v_total then
        perform post_journal('Group-buy deposit excess refunded · ' || v_pi, jsonb_build_array(
          jsonb_build_object('account', escrow_account(p.currency), 'debit', pl.deposit_minor - v_total, 'credit', 0),
          jsonb_build_object('account', wallet_account(pl.org_id, p.currency), 'debit', 0, 'credit', pl.deposit_minor - v_total, 'org', pl.org_id)
        ), 'pooldepexcess:' || pl.id, 'pools', 'order', v_order);
      end if;
    end if;
    update public.pool_pledges set balance_minor = v_total - least(pl.deposit_minor, v_total), order_id = v_order where id = pl.id;
    insert into public.order_events(order_id, org_id, kind, title, body) values (v_order, pl.org_id, 'status', 'Group buy filled',
      p.code || ' · PI ' || v_pi || ' · balance due by ' || to_char(v_due at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC');
    perform log_status('order', v_order, null, 'balance_pending', 'pool ' || p.code);
    perform emit_event('pi.created', 'order', v_order, jsonb_build_object('org_id', pl.org_id, 'pi', v_pi, 'pool', p.code));
    v_n := v_n + 1;
  end loop;

  select supplier_cost_cents into v_cost from public.product_costs where product_id = p.product_id;
  insert into public.documents(org_id, supplier_id, legal_entity_id, doc_type, number, amount_cents, currency, status, data)
    values (null, p.supplier_id, v_entity, 'purchase_order', 'PO-' || p.code, case when v_cost is not null then v_cost * v_qty end, 'USD', 'awaiting_balance',
            jsonb_build_object('pool', p.code, 'product', pr.title, 'aggregate_qty', v_qty, 'unit', pr.unit, 'buyers', v_n,
                               'note', 'Confirmed after balance payments; ship to Octopus consolidation for split shipments'))
    returning id into v_po;
  update public.pools set status = 'locked', filled_qty = v_qty, final_price_minor = v_price, pool_price_minor = v_price, filled_at = now(),
                   balance_due_at = v_due, settled_at = now(), po_document_id = v_po where id = p_pool;
  perform pool_log(p_pool, 'filled', 'Pool filled', v_n || ' buyers · ' || v_qty || ' ' || pr.unit || ' · balance due in ' || pool_setting_int('pool_balance_hours', 48) || ' h', v_qty);
  perform log_status('pool', p_pool, 'open', 'locked', 'filled');
  perform emit_event('pool.filled', 'pool', p_pool, jsonb_build_object('qty', v_qty, 'buyers', v_n, 'price_minor', v_price, 'currency', p.currency));
  perform emit_event('po.created', 'pool', p_pool, jsonb_build_object('document_id', v_po, 'qty', v_qty));
  return jsonb_build_object('ok', true, 'orders', v_n, 'qty', v_qty, 'unit_price_minor', v_price, 'po_document_id', v_po);
end $$;

create or replace function public.transition_order(p_order uuid, p_to order_status, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_inv text;
  v_inco text;
  v_claim_days integer;
  v_div uuid;
  v_entity uuid;
  v_sub bigint;
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if not (can('orders', 'edit') or (p_to = 'cancelled' and o.org_id in (select my_org_ids()))) then
    raise exception 'FORBIDDEN';
  end if;
  if not order_transition_allowed(o.status, p_to) then
    raise exception 'INVALID_TRANSITION: % → %', o.status, p_to;
  end if;
  if p_to = 'balance_paid' and o.paid_cents < o.total_cents then
    raise exception 'BALANCE_NOT_PAID';
  end if;
  if p_to = 'confirmed' and o.paid_cents < o.deposit_cents then
    raise exception 'DEPOSIT_NOT_PAID';
  end if;

  if o.inspection_status = 'defect_raised' and p_to in ('balance_pending', 'ready_to_ship', 'shipped') then
    raise exception 'DEFECT_UNRESOLVED: Resolve the open inspection defect before advancing to %', p_to;
  end if;

  v_inco := public.order_incoterm_code(o.incoterm);
  if p_to in ('ready_to_ship', 'shipped') and v_inco = 'DDP' and not public.order_balance_cleared(o) then
    raise exception 'BALANCE_NOT_PAID: DDP orders require full balance payment cleared before booking or dispatching shipment';
  end if;
  if o.status = 'balance_pending' and p_to = 'ready_to_ship'
     and coalesce(o.payment_option, '') <> 'pay_later'
     and not public.order_balance_cleared(o)
     and v_inco not in ('FOB', 'CIF') then
    raise exception 'BALANCE_NOT_PAID: Balance must be paid before moving to ready to ship';
  end if;

  v_claim_days := public.order_setting_days('orders.claim_window_days', coalesce(o.claim_window_days, 30));

  update public.orders
     set status = p_to,
         balance_due_at = case when p_to = 'balance_pending' then coalesce(balance_due_at, now()) else balance_due_at end,
         delivered_at = case when p_to = 'delivered' then now() else delivered_at end,
         claim_window_days = case when p_to = 'delivered' then v_claim_days else claim_window_days end,
         claim_window_ends_at = case when p_to = 'delivered' then now() + make_interval(days => v_claim_days) else claim_window_ends_at end,
         claim_visible_until = case when p_to = 'delivered' then now() + make_interval(days => coalesce((setting('claim_visible_days'))::text::int, 7)) else claim_visible_until end,
         claim_hidden_until = case when p_to = 'delivered' then now() + make_interval(days => greatest(v_claim_days, coalesce((setting('claim_hidden_days'))::text::int, 30))) else claim_hidden_until end
   where id = p_order;

  v_div := coalesce(o.division_id, division_id_of('SRC'));
  v_entity := coalesce((select legal_entity_id from public.proforma_invoices where order_id = p_order order by issued_at desc limit 1), current_legal_entity_id(now()));
  v_sub := coalesce(o.subtotal_cents, greatest(0::bigint, o.total_cents - coalesce(o.vat_cents, 0)));

  if p_to = 'balance_pending'
     and not exists (select 1 from public.documents d where d.order_id = p_order and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')) then
    v_inv := next_document_number('invoice', v_div, now(), v_entity);
    insert into public.documents(
      org_id, division_id, legal_entity_id, doc_type, number, order_id,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data
    )
    values (
      o.org_id, v_div, v_entity, 'commercial_invoice', v_inv, p_order,
      v_sub, coalesce(o.vat_rate_bp, 0), coalesce(o.vat_cents, 0), o.vat_label, o.total_cents, o.currency,
      case when o.paid_cents >= o.total_cents then 'paid' else 'awaiting_payment' end,
      jsonb_build_object('title', o.title, 'qty', o.quantity, 'unit_price_cents', o.unit_price_cents, 'shipping_cents', o.shipping_cents,
                         'paid_cents', o.paid_cents, 'balance_cents', o.total_cents - o.paid_cents, 'incoterm', o.incoterm, 'currency', o.currency,
                         'non_conformity_notice', 'Paying the balance is not an acceptance that the goods conform and does not affect your claim period.')
      || public.uae_vat_json(v_entity, v_sub, coalesce(o.vat_rate_bp, 0), coalesce(o.vat_cents, 0), o.vat_label)
    );
  elsif p_to = 'confirmed' then
    insert into public.documents(
      org_id, division_id, legal_entity_id, doc_type, number, order_id,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data
    )
    values (
      o.org_id, v_div, v_entity, 'confirmation', 'CNF-' || replace(o.code, 'ORD-', ''), p_order,
      v_sub, coalesce(o.vat_rate_bp, 0), coalesce(o.vat_cents, 0), o.vat_label, o.total_cents, o.currency, 'issued',
      jsonb_build_object('title', o.title, 'currency', o.currency)
      || public.uae_vat_json(v_entity, v_sub, coalesce(o.vat_rate_bp, 0), coalesce(o.vat_cents, 0), o.vat_label)
    );
  end if;

  insert into public.order_events(order_id, org_id, kind, title, body, created_by)
    values (p_order, o.org_id, 'status', initcap(replace(p_to::text, '_', ' ')), p_reason, auth.uid());
  perform log_status('order', p_order, o.status::text, p_to::text, p_reason);
  perform emit_event('order.' || p_to, 'order', p_order, jsonb_build_object('org_id', o.org_id));
end $$;
revoke all on function public.transition_order(uuid, order_status, text) from public, anon;
grant execute on function public.transition_order(uuid, order_status, text) to authenticated, service_role;

create or replace function public.system_transition_order(p_order uuid, p_to order_status, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.orders;
  v_inv text;
  v_inco text;
  v_claim_days integer;
  v_div uuid;
  v_entity uuid;
  v_sub bigint;
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if o.status = p_to then return; end if;
  if not order_transition_allowed(o.status, p_to) then
    raise exception 'INVALID_TRANSITION: % → %', o.status, p_to;
  end if;
  if p_to = 'balance_paid' and o.paid_cents < o.total_cents then
    raise exception 'BALANCE_NOT_PAID';
  end if;
  if p_to = 'confirmed' and o.paid_cents < o.deposit_cents then
    raise exception 'DEPOSIT_NOT_PAID';
  end if;

  if o.inspection_status = 'defect_raised' and p_to in ('balance_pending', 'ready_to_ship', 'shipped') then
    raise exception 'DEFECT_UNRESOLVED: Resolve the open inspection defect before advancing to %', p_to;
  end if;

  v_inco := public.order_incoterm_code(o.incoterm);
  if p_to in ('ready_to_ship', 'shipped') and v_inco = 'DDP' and not public.order_balance_cleared(o) then
    raise exception 'BALANCE_NOT_PAID: DDP orders require full balance payment cleared before booking or dispatching shipment';
  end if;
  if o.status = 'balance_pending' and p_to = 'ready_to_ship'
     and coalesce(o.payment_option, '') <> 'pay_later'
     and not public.order_balance_cleared(o)
     and v_inco not in ('FOB', 'CIF') then
    raise exception 'BALANCE_NOT_PAID: Balance must be paid before moving to ready to ship';
  end if;

  v_claim_days := public.order_setting_days('orders.claim_window_days', coalesce(o.claim_window_days, 30));

  update public.orders
     set status = p_to,
         balance_due_at = case when p_to = 'balance_pending' then coalesce(balance_due_at, now()) else balance_due_at end,
         delivered_at = case when p_to = 'delivered' then now() else delivered_at end,
         claim_window_days = case when p_to = 'delivered' then v_claim_days else claim_window_days end,
         claim_window_ends_at = case when p_to = 'delivered' then now() + make_interval(days => v_claim_days) else claim_window_ends_at end,
         claim_visible_until = case when p_to = 'delivered' then now() + make_interval(days => coalesce((setting('claim_visible_days'))::text::int, 7)) else claim_visible_until end,
         claim_hidden_until = case when p_to = 'delivered' then now() + make_interval(days => greatest(v_claim_days, coalesce((setting('claim_hidden_days'))::text::int, 30))) else claim_hidden_until end
   where id = p_order;

  v_div := coalesce(o.division_id, division_id_of('SRC'));
  v_entity := coalesce((select legal_entity_id from public.proforma_invoices where order_id = p_order order by issued_at desc limit 1), current_legal_entity_id(now()));
  v_sub := coalesce(o.subtotal_cents, greatest(0::bigint, o.total_cents - coalesce(o.vat_cents, 0)));

  if p_to = 'balance_pending'
     and not exists (select 1 from public.documents d where d.order_id = p_order and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')) then
    v_inv := next_document_number('invoice', v_div, now(), v_entity);
    insert into public.documents(
      org_id, division_id, legal_entity_id, doc_type, number, order_id,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data
    )
    values (
      o.org_id, v_div, v_entity, 'commercial_invoice', v_inv, p_order,
      v_sub, coalesce(o.vat_rate_bp, 0), coalesce(o.vat_cents, 0), o.vat_label, o.total_cents, o.currency,
      case when o.paid_cents >= o.total_cents then 'paid' else 'awaiting_payment' end,
      jsonb_build_object('title', o.title, 'qty', o.quantity, 'unit_price_cents', o.unit_price_cents, 'shipping_cents', o.shipping_cents,
                         'paid_cents', o.paid_cents, 'balance_cents', o.total_cents - o.paid_cents, 'incoterm', o.incoterm, 'currency', o.currency,
                         'non_conformity_notice', 'Paying the balance is not an acceptance that the goods conform and does not affect your claim period.')
      || public.uae_vat_json(v_entity, v_sub, coalesce(o.vat_rate_bp, 0), coalesce(o.vat_cents, 0), o.vat_label)
    );
  elsif p_to = 'confirmed' then
    insert into public.documents(
      org_id, division_id, legal_entity_id, doc_type, number, order_id,
      subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, currency, status, data
    )
    values (
      o.org_id, v_div, v_entity, 'confirmation', 'CNF-' || replace(o.code, 'ORD-', ''), p_order,
      v_sub, coalesce(o.vat_rate_bp, 0), coalesce(o.vat_cents, 0), o.vat_label, o.total_cents, o.currency, 'issued',
      jsonb_build_object('title', o.title, 'currency', o.currency)
      || public.uae_vat_json(v_entity, v_sub, coalesce(o.vat_rate_bp, 0), coalesce(o.vat_cents, 0), o.vat_label)
    );
  end if;

  insert into public.order_events(order_id, org_id, kind, title, body, created_by)
    values (p_order, o.org_id, 'status', initcap(replace(p_to::text, '_', ' ')), coalesce(p_reason, 'System'), null);
  perform log_status('order', p_order, o.status::text, p_to::text, coalesce(p_reason, 'system'));
  perform emit_event('order.' || p_to, 'order', p_order, jsonb_build_object('org_id', o.org_id, 'source', 'system'));
end $$;
revoke all on function public.system_transition_order(uuid, order_status, text) from public, anon, authenticated;
grant execute on function public.system_transition_order(uuid, order_status, text) to service_role;

create or replace function public.record_payment(p_order uuid, p_amount bigint, p_method text, p_reference text, p_provider_event text default null) returns uuid
language plpgsql security definer set search_path = public as $$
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
    if not setting_bool('wallet_enabled') then raise exception 'WALLET_DISABLED'; end if;
  elsif not can('finance','approve') then raise exception 'FORBIDDEN';
  end if;
  if p_provider_event is not null and exists(select 1 from public.payments where provider_event_id = p_provider_event) then
    return (select id from public.payments where provider_event_id = p_provider_event);
  end if;
  if p_amount <= 0 or o.paid_cents + p_amount > o.total_cents then raise exception 'INVALID_AMOUNT'; end if;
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
end $$;

-- Wallet top-ups are prepayments, NOT taxable sales -> 0 VAT, receipt stamped with current legal entity
create or replace function public.confirm_bank_transfer(
  p_topup uuid, p_amount_received_cents bigint, p_bank_ref text, p_note text default null, p_reason text default null, p_reason_text text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t public.wallet_topups;
  v_doc uuid;
  v_no text;
  v_reason text;
  v_text text;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_entity uuid := current_legal_entity_id(now());
  v_ent public.legal_entities;
begin
  perform require_step_up();
  if not can('wallet', 'approve') then raise exception 'FORBIDDEN'; end if;
  if p_amount_received_cents is null or p_amount_received_cents <= 0 then raise exception 'INVALID_AMOUNT'; end if;
  if coalesce(trim(p_bank_ref), '') = '' then raise exception 'BANK_REF_REQUIRED'; end if;
  select * into t from public.wallet_topups where id = p_topup for update;
  if t.id is null then raise exception 'NOT_FOUND'; end if;
  if t.status = 'credited' then return t.receipt_id; end if;
  if t.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  if p_amount_received_cents <> t.amount_cents then
    v_reason := nullif(trim(coalesce(p_reason, '')), '');
    if v_reason is null then raise exception 'DIFFERENCE_REASON_REQUIRED'; end if;
    if v_reason not in ('bank_charges', 'exchange_rate', 'partial_payment', 'other') then raise exception 'INVALID_REASON'; end if;
    if v_reason = 'other' then
      v_text := nullif(trim(coalesce(p_reason_text, '')), '');
      if v_text is null then raise exception 'REASON_TEXT_REQUIRED'; end if;
      if char_length(v_text) > 80 then raise exception 'REASON_TEXT_TOO_LONG'; end if;
    end if;
  end if;
  perform post_journal('Bank transfer ' || coalesce(t.reference, '') || ' · ' || trim(p_bank_ref), jsonb_build_array(
    jsonb_build_object('account', cash_account(t.currency), 'debit', p_amount_received_cents, 'credit', 0),
    jsonb_build_object('account', wallet_account(t.org_id, t.currency), 'debit', 0, 'credit', p_amount_received_cents, 'org', t.org_id)
  ), 'topup:' || p_topup, 'topup', 'wallet_topup', p_topup);

  select * into v_ent from public.legal_entities where id = v_entity;
  v_no := 'RCT-W-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('seq_invoice')::text, 5, '0');
  insert into public.documents(org_id, legal_entity_id, doc_type, number, amount_cents, currency, status, data)
  values (
    t.org_id, v_entity, 'receipt', v_no, p_amount_received_cents, t.currency, 'paid',
    jsonb_build_object(
      'kind', 'wallet_topup', 'service', 'wallet', 'ref', t.reference, 'topup_id', p_topup, 'bank_ref', trim(p_bank_ref),
      'claimed_cents', t.amount_cents, 'difference_reason', transfer_reason_label(v_reason, v_text),
      'issuer', coalesce(v_ent.legal_name, (select legal_name from public.company_profile where id = 1)),
      'legal_entity_code', v_ent.code
    )
  )
  returning id into v_doc;

  update public.wallet_topups set status = 'credited', amount_received_cents = p_amount_received_cents, bank_ref = trim(p_bank_ref),
         received_reason = v_reason, received_reason_text = v_text, received_note = v_note,
         confirmed_by = auth.uid(), confirmed_at = now(), receipt_id = v_doc where id = p_topup;
  perform log_status('wallet_topup', p_topup, 'pending', 'credited');
  perform audit('wallet.transfer_confirmed', t.org_id, 'wallet', 'wallet_topup', p_topup::text, jsonb_build_object('status', 'pending', 'claimed_cents', t.amount_cents),
                jsonb_build_object('status', 'credited', 'received_cents', p_amount_received_cents, 'bank_ref', trim(p_bank_ref),
                                   'customer_reason', transfer_reason_label(v_reason, v_text), 'internal_note', v_note, 'receipt', v_no));
  perform emit_event('wallet.updated', 'wallet_topup', p_topup, jsonb_build_object('org_id', t.org_id, 'currency', t.currency));
  return v_doc;
end $$;

-- ───────── 7. Payment Protection, Pay Later, SaaS & Aggregator Checkouts ─────────
create or replace function public.checkout_pay_later(
  p_org uuid, p_service text, p_target_type text, p_target_id uuid, p_amount_cents bigint, p_currency text default 'USD', p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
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
  v_entity uuid := current_legal_entity_id(now());
  v_sub bigint;
  v_vat_rate_bp int := 0;
  v_vat bigint := 0;
  v_vat_label text := null;
  v_vat_rec record;
  v_cur text := upper(coalesce(p_currency, 'USD'));
  v_entries jsonb;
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
    v_div := coalesce(v_doc.division_id, v_div);
    v_entity := coalesce(v_doc.legal_entity_id, v_entity);
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(p_amount_cents, coalesce(v_doc.subtotal_cents, greatest(0::bigint, coalesce(v_doc.amount_cents, 0) - coalesce(v_doc.vat_cents, 0))), coalesce(v_doc.vat_cents, 0)) s;
    v_vat_rate_bp := coalesce(v_doc.vat_rate_bp, 0);
    v_vat_label := v_doc.vat_label;
  else
    select * into v_vat_rec from public.compute_uae_vat(v_entity, p_org, p_amount_cents);
    if v_vat_rec.vat_rate_bp > 0 then
      -- Caller already included UAE VAT (e.g. subscribe_saas_plan or dropship_order); extract exact net & VAT parts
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
      elsif p_target_type = 'dropship_order' then
        select coalesce(so.subtotal_cents, greatest(0::bigint, so.total_cents - coalesce(so.vat_cents, 0))), coalesce(so.vat_cents, 0), coalesce(so.vat_rate_bp, 0), so.vat_label
          into v_sub, v_vat, v_vat_rate_bp, v_vat_label
          from public.store_orders so where so.id = p_target_id;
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

  if v_trigger in ('order_confirmation', 'cycle_start') or p_target_type in ('proforma', 'saas_subscription') then
    v_due := now() + make_interval(days => t.net_days);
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

    if p_target_type <> 'proforma' and p_target_type <> 'order' then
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
end $$;

create or replace function public.issue_pay_later_shipment_invoice(p_order uuid) returns uuid
language plpgsql security definer set search_path = public as $$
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

    if not exists (select 1 from public.journals where idempotency_key in ('pi:' || p_order::text, 'paylater-ar:' || p_order::text)) then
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
end $$;

create or replace function public.subscribe_saas_plan(
  p_org uuid, p_plan_code text, p_payment_option text default 'pay_now', p_method_kind text default 'card', p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pl public.saas_plans;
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
  if p_payment_option = 'pay_later' then
    if not exists (select 1 from public.organizations where id = p_org and credit_eligible is true) then
      raise exception 'CREDIT_NOT_ELIGIBLE: Organization is not eligible for Pay later';
    end if;
  end if;

  select * into pl from public.saas_plans where code = p_plan_code and active;
  if pl.code is null then raise exception 'PLAN_NOT_FOUND'; end if;

  select * into v_vat from public.compute_uae_vat(v_entity, p_org, pl.price_cents);
  v_total := v_vat.total_cents;
  v_period_end := case when pl.billing_interval = 'annual' then now() + interval '1 year' else now() + interval '1 month' end;

  insert into public.saas_subscriptions (
    org_id, division_id, plan_code, status, payment_option,
    current_period_start, current_period_end, created_by
  )
  values (p_org, v_div, pl.code, 'trialing', p_payment_option, now(), v_period_end, auth.uid())
  returning id into v_sub_id;

  if p_payment_option = 'pay_later' then
    v_res := checkout_pay_later(p_org, 'saas', 'saas_subscription', v_sub_id, v_total, pl.currency, coalesce(p_idempotency_key, 'saas-pl:' || v_sub_id::text));
    update public.saas_subscriptions
       set status = 'active', current_document_id = (v_res ->> 'invoice_id')::uuid, updated_at = now()
     where id = v_sub_id;
    return v_res || jsonb_build_object('subscription_id', v_sub_id, 'plan_code', pl.code, 'subtotal_cents', pl.price_cents, 'vat_cents', v_vat.vat_cents, 'total_cents', v_total);
  elsif p_payment_option = 'pay_now' and p_method_kind = 'wallet' then
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, pl.currency)));
    if wallet_balance(p_org, pl.currency) < v_total then
      raise exception 'WALLET_INSUFFICIENT: available % needed %', wallet_balance(p_org, pl.currency), v_total;
    end if;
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

    v_entries := jsonb_build_array(
      jsonb_build_object('account', wallet_account(p_org, pl.currency), 'debit', v_total, 'credit', 0, 'org', p_org),
      jsonb_build_object('account', revenue_account('service_fees', pl.currency), 'debit', 0, 'credit', pl.price_cents)
    );
    if v_vat.vat_cents > 0 then
      v_entries := v_entries || jsonb_build_array(
        jsonb_build_object('account', public.vat_output_account(pl.currency), 'debit', 0, 'credit', v_vat.vat_cents)
      );
    end if;
    v_j := post_journal('SaaS subscription (' || pl.name || ') · Wallet', v_entries, coalesce(p_idempotency_key, 'saas-wal:' || v_sub_id::text), 'service_fees', 'document', v_inv_id);
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    update public.saas_subscriptions set status = 'active', current_document_id = v_inv_id, updated_at = now() where id = v_sub_id;
    return jsonb_build_object('subscription_id', v_sub_id, 'invoice_id', v_inv_id, 'invoice_number', v_inv_no, 'status', 'active', 'subtotal_cents', pl.price_cents, 'vat_cents', v_vat.vat_cents, 'total_cents', v_total);
  else
    v_res := create_payment_checkout(
      p_org, 'saas', p_payment_option, 'saas_subscription', v_sub_id,
      v_total, pl.currency, p_method_kind, null, true,
      coalesce(p_idempotency_key, 'saas-chk:' || v_sub_id::text)
    );
    return v_res || jsonb_build_object('subscription_id', v_sub_id, 'plan_code', pl.code, 'subtotal_cents', pl.price_cents, 'vat_cents', v_vat.vat_cents);
  end if;
end $$;

create or replace function public.create_escrow_hold_internal(
  p_org uuid, p_division uuid, p_service text, p_target_type text, p_target_id uuid, p_funding_method text,
  p_amount_cents bigint, p_currency text, p_idempotency_key text, p_checkout_id uuid default null
) returns uuid
language plpgsql security definer set search_path = public as $$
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
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, p_currency)));
    if wallet_balance(p_org, p_currency) < p_amount_cents then
      raise exception 'WALLET_INSUFFICIENT: available % needed %', wallet_balance(p_org, p_currency), p_amount_cents;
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
end $$;

create or replace function public.execute_escrow_action_internal(
  p_hold_id uuid, p_action text, p_amount_cents bigint, p_reason text, p_actor uuid, p_refund_destination text default 'wallet'
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  h public.escrow_holds;
  v_rem bigint;
  v_new_rel bigint;
  v_new_ref bigint;
  v_status text;
  v_inv_id uuid;
  v_inv_no text;
  v_cn_id uuid;
  v_cn_no text;
  v_stream text;
  v_j uuid;
  v_dest_acct uuid;
  v_sub bigint;
  v_vat bigint := 0;
  v_vat_rate_bp int := 0;
  v_vat_label text := null;
  v_inv_doc public.documents;
  v_cn_sub bigint;
  v_cn_vat bigint;
begin
  select * into h from public.escrow_holds where id = p_hold_id for update;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  v_rem := h.amount_cents - h.released_cents - h.refunded_cents;
  if p_amount_cents <= 0 or p_amount_cents > v_rem then
    raise exception 'INVALID_AMOUNT: remaining held % cents, requested % cents', v_rem, p_amount_cents;
  end if;

  v_stream := case h.service when 'sourcing' then 'orders' when 'advertising' then 'ads' else h.service end;

  if p_action in ('release', 'partial_release') then
    v_new_rel := h.released_cents + p_amount_cents;
    v_new_ref := h.refunded_cents;
    v_status := case when v_new_rel + v_new_ref >= h.amount_cents then 'released' else 'partially_released' end;

    v_inv_id := h.invoice_id;
    if v_inv_id is null and h.order_id is not null then
      select id into v_inv_id from public.documents where order_id = h.order_id and doc_type = 'commercial_invoice' and coalesce(status, '') not in ('void', 'cancelled') limit 1;
    end if;

    if v_inv_id is null then
      v_sub := h.amount_cents;
      if h.store_order_id is not null then
        select coalesce(so.subtotal_cents, greatest(0::bigint, so.total_cents - coalesce(so.vat_cents, 0))), coalesce(so.vat_cents, 0), coalesce(so.vat_rate_bp, 0), so.vat_label
          into v_sub, v_vat, v_vat_rate_bp, v_vat_label
          from public.store_orders so where so.id = h.store_order_id;
      elsif h.order_id is not null then
        select coalesce(o.subtotal_cents, greatest(0::bigint, o.total_cents - coalesce(o.vat_cents, 0))), coalesce(o.vat_cents, 0), coalesce(o.vat_rate_bp, 0), o.vat_label
          into v_sub, v_vat, v_vat_rate_bp, v_vat_label
          from public.orders o where o.id = h.order_id;
      elsif h.document_id is not null then
        select coalesce(d.subtotal_cents, greatest(0::bigint, coalesce(d.amount_cents, 0) - coalesce(d.vat_cents, 0))), coalesce(d.vat_cents, 0), coalesce(d.vat_rate_bp, 0), d.vat_label
          into v_sub, v_vat, v_vat_rate_bp, v_vat_label
          from public.documents d where d.id = h.document_id;
      end if;
      select s.subtotal_part, s.vat_part into v_sub, v_vat from public.split_vat_inclusive(h.amount_cents, v_sub, v_vat) s;

      v_inv_no := next_document_number('invoice', h.division_id, now(), h.legal_entity_id);
      insert into public.documents (
        org_id, division_id, legal_entity_id, doc_type, number, order_id,
        subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents,
        currency, status, payment_option, from_proforma_id, data
      )
      values (
        h.org_id, h.division_id, h.legal_entity_id, 'commercial_invoice', v_inv_no, h.order_id,
        v_sub, v_vat_rate_bp, v_vat, v_vat_label, h.amount_cents, v_new_rel,
        h.currency, case when v_new_rel >= h.amount_cents then 'paid' else 'part_paid' end,
        'payment_protection', h.document_id,
        jsonb_build_object('service', h.service, 'hold_id', h.id, 'payment_option', 'payment_protection', 'released_cents', v_new_rel)
          || case when h.store_order_id is not null then jsonb_build_object('store_order_id', h.store_order_id) else '{}'::jsonb end
          || public.uae_vat_json(h.legal_entity_id, v_sub, v_vat_rate_bp, v_vat, v_vat_label)
      )
      returning id into v_inv_id;
    else
      update public.documents
         set paid_cents = least(amount_cents, coalesce(paid_cents, 0) + p_amount_cents),
             status = case when coalesce(paid_cents, 0) + p_amount_cents >= coalesce(amount_cents, 0) then 'paid' else 'part_paid' end
       where id = v_inv_id;
    end if;

    v_dest_acct := receivable_account(h.org_id, h.currency);
    v_j := post_journal(
      'Payment protection released · ' || coalesce(v_inv_no, h.id::text) || ' · ' || p_reason,
      jsonb_build_array(
        jsonb_build_object('account', protection_hold_account(h.org_id, h.currency), 'debit', p_amount_cents, 'credit', 0, 'org', h.org_id),
        jsonb_build_object('account', v_dest_acct, 'debit', 0, 'credit', p_amount_cents, 'org', h.org_id::text)
      ),
      'escrow-rel:' || h.id::text || ':' || v_new_rel::text, v_stream, 'wallet_hold', h.id
    );
    update public.journals set division_id = h.division_id where id = v_j;
    update public.ledger_entries set division_id = h.division_id where journal_id = v_j;

    update public.escrow_holds
       set released_cents = v_new_rel, status = v_status, invoice_id = v_inv_id,
           dispute_resolution = case when h.status = 'disputed' then p_reason else dispute_resolution end,
           dispute_resolved_by = case when h.status = 'disputed' then p_actor else dispute_resolved_by end,
           dispute_resolved_at = case when h.status = 'disputed' then now() else dispute_resolved_at end,
           updated_at = now()
     where id = p_hold_id;

    if h.order_id is not null then
      update public.orders set paid_cents = least(total_cents, paid_cents + p_amount_cents) where id = h.order_id;
    elsif v_status = 'released' and h.store_order_id is not null then
      update public.store_orders set payment_state = 'paid', updated_at = now() where id = h.store_order_id and payment_state = 'held';
    end if;

    insert into public.escrow_hold_events (hold_id, org_id, step, title, body, amount_cents, actor_id)
    values
      (p_hold_id, h.org_id, 'milestone_reached', 'Milestone reached', p_reason, p_amount_cents, p_actor),
      (p_hold_id, h.org_id, 'released', case when v_status = 'released' then 'Released in full' else 'Partly released' end, p_reason, p_amount_cents, p_actor);

    perform write_audit('payment_protection.released', 'escrow_holds', p_hold_id::text,
      jsonb_build_object('amount_cents', p_amount_cents, 'status', v_status, 'invoice_id', v_inv_id, 'store_order_id', h.store_order_id, 'reason', p_reason));
    return jsonb_build_object('hold_id', p_hold_id, 'status', v_status, 'released_cents', v_new_rel, 'invoice_id', v_inv_id);
  else
    v_new_rel := h.released_cents;
    v_new_ref := h.refunded_cents + p_amount_cents;
    v_status := case when v_new_rel + v_new_ref >= h.amount_cents then 'refunded' else h.status end;
    if v_status = 'disputed' and v_new_rel + v_new_ref < h.amount_cents then v_status := 'partially_released'; end if;

    v_dest_acct := case when coalesce(p_refund_destination, 'wallet') = 'wallet' then wallet_account(h.org_id, h.currency) else cash_account(h.currency) end;
    v_j := post_journal(
      'Payment protection refund · ' || h.id::text || ' · ' || p_reason,
      jsonb_build_array(
        jsonb_build_object('account', protection_hold_account(h.org_id, h.currency), 'debit', p_amount_cents, 'credit', 0, 'org', h.org_id),
        jsonb_build_object('account', v_dest_acct, 'debit', 0, 'credit', p_amount_cents, 'org', case when coalesce(p_refund_destination, 'wallet') = 'wallet' then h.org_id::text else '' end)
      ),
      'escrow-ref:' || h.id::text || ':' || v_new_ref::text, 'refunds', 'wallet_hold', h.id
    );
    update public.journals set division_id = h.division_id where id = v_j;
    update public.ledger_entries set division_id = h.division_id where journal_id = v_j;

    if h.invoice_id is not null then
      select * into v_inv_doc from public.documents where id = h.invoice_id;
      select s.subtotal_part, s.vat_part into v_cn_sub, v_cn_vat
        from public.split_vat_inclusive(p_amount_cents, coalesce(v_inv_doc.subtotal_cents, greatest(0::bigint, coalesce(v_inv_doc.amount_cents, 0) - coalesce(v_inv_doc.vat_cents, 0))), coalesce(v_inv_doc.vat_cents, 0)) s;
      v_cn_no := next_document_number('credit_note', h.division_id, now(), h.legal_entity_id);
      insert into public.documents (
        org_id, division_id, legal_entity_id, doc_type, number, order_id,
        subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
        currency, status, original_document_id, data
      )
      values (
        h.org_id, h.division_id, h.legal_entity_id, 'credit_note', v_cn_no, h.order_id,
        v_cn_sub, coalesce(v_inv_doc.vat_rate_bp, 0), v_cn_vat, v_inv_doc.vat_label, p_amount_cents,
        h.currency, 'issued', h.invoice_id,
        jsonb_build_object('reason', p_reason, 'hold_id', h.id, 'refund_destination', coalesce(p_refund_destination, 'wallet'))
          || case when h.store_order_id is not null then jsonb_build_object('store_order_id', h.store_order_id) else '{}'::jsonb end
          || public.uae_vat_json(h.legal_entity_id, v_cn_sub, coalesce(v_inv_doc.vat_rate_bp, 0), v_cn_vat, v_inv_doc.vat_label)
      )
      returning id into v_cn_id;
    end if;

    update public.escrow_holds
       set refunded_cents = v_new_ref, status = v_status,
           dispute_resolution = case when h.status = 'disputed' then p_reason else dispute_resolution end,
           dispute_resolved_by = case when h.status = 'disputed' then p_actor else dispute_resolved_by end,
           dispute_resolved_at = case when h.status = 'disputed' then now() else dispute_resolved_at end,
           updated_at = now()
     where id = p_hold_id;

    if v_status = 'refunded' and h.store_order_id is not null then
      update public.store_orders set payment_state = 'refunded', staff_stage = 'refunded', updated_at = now() where id = h.store_order_id;
    end if;

    insert into public.escrow_hold_events (hold_id, org_id, step, title, body, amount_cents, actor_id)
    values (p_hold_id, h.org_id, 'refunded', 'Refunded to ' || replace(coalesce(p_refund_destination, 'wallet'), '_', ' '), p_reason, p_amount_cents, p_actor);

    perform write_audit('payment_protection.refunded', 'escrow_holds', p_hold_id::text,
      jsonb_build_object('amount_cents', p_amount_cents, 'status', v_status, 'credit_note_id', v_cn_id, 'store_order_id', h.store_order_id, 'destination', coalesce(p_refund_destination, 'wallet'), 'reason', p_reason));
    return jsonb_build_object('hold_id', p_hold_id, 'status', v_status, 'refunded_cents', v_new_ref, 'credit_note_id', v_cn_id);
  end if;
end $$;

create or replace function public.issue_payment_refund(
  p_org uuid, p_invoice_id uuid, p_amount_cents bigint, p_reason text, p_destination text default 'wallet', p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  inv public.documents;
  v_key text := coalesce(nullif(btrim(coalesce(p_idempotency_key, '')), ''), 'cn-refund:' || coalesce(p_invoice_id::text, p_org::text) || ':' || p_amount_cents::text);
  v_existing_j uuid;
  v_cn_id uuid;
  v_cn_no text;
  v_j uuid;
  v_credit_acct uuid;
  v_already_credited bigint;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  if v_uid is not null and not (is_staff() and (can('finance', 'approve') or can('finance', 'edit') or is_admin())) then
    raise exception 'FORBIDDEN';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'REASON_REQUIRED'; end if;

  select id into v_existing_j from public.journals where idempotency_key = v_key;
  if v_existing_j is not null then
    select id, number into v_cn_id, v_cn_no from public.documents where original_document_id = p_invoice_id and doc_type = 'credit_note' order by created_at desc limit 1;
    return jsonb_build_object('credit_note_id', v_cn_id, 'credit_note_number', v_cn_no, 'journal_id', v_existing_j, 'repeated', true);
  end if;

  select * into inv from public.documents where id = p_invoice_id for update;
  if inv.id is null then raise exception 'DOCUMENT_NOT_FOUND'; end if;
  if inv.org_id <> p_org then raise exception 'ORG_MISMATCH'; end if;

  v_credit_acct := case when coalesce(p_destination, 'wallet') = 'wallet' then wallet_account(inv.org_id, inv.currency) else cash_account(inv.currency) end;

  if inv.doc_type = 'proforma_invoice' then
    if exists (select 1 from public.documents where from_proforma_id = inv.id and doc_type = 'commercial_invoice' and coalesce(status, '') not in ('void', 'cancelled')) then
      raise exception 'PROFORMA_ALREADY_INVOICED: refund against the issued commercial_invoice instead';
    end if;
    if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > coalesce(inv.paid_cents, 0) then
      raise exception 'INVALID_AMOUNT: proforma paid % cents, requested refund % cents', coalesce(inv.paid_cents, 0), p_amount_cents;
    end if;

    v_j := post_journal(
      'Deposit refund (pre-invoice) · Proforma ' || inv.number || ' · ' || btrim(p_reason),
      jsonb_build_array(
        jsonb_build_object('account', receivable_account(inv.org_id, inv.currency), 'debit', p_amount_cents, 'credit', 0, 'org', inv.org_id),
        jsonb_build_object('account', v_credit_acct, 'debit', 0, 'credit', p_amount_cents, 'org', case when coalesce(p_destination, 'wallet') = 'wallet' then inv.org_id::text else '' end)
      ),
      v_key, 'refunds', 'document', inv.id
    );
    update public.journals set division_id = inv.division_id where id = v_j;
    update public.ledger_entries set division_id = inv.division_id where journal_id = v_j;

    update public.documents
       set paid_cents = greatest(0, coalesce(paid_cents, 0) - p_amount_cents),
           status = case when greatest(0, coalesce(paid_cents, 0) - p_amount_cents) = 0 then 'awaiting_payment' else 'part_paid' end
     where id = inv.id;

    perform write_audit('payment.deposit_refund_no_invoice', 'documents', inv.id::text,
      jsonb_build_object('proforma', inv.number, 'amount_cents', p_amount_cents, 'destination', coalesce(p_destination, 'wallet'), 'reason', p_reason));
    return jsonb_build_object('credit_note_id', null, 'credit_note_number', null, 'journal_id', v_j, 'repeated', false);
  end if;

  if inv.doc_type <> 'commercial_invoice' then
    raise exception 'INVOICE_REQUIRED: a credit note refund must reference an issued commercial_invoice (or proforma_invoice for pre-invoice deposit reversal)';
  end if;

  select coalesce(sum(amount_cents), 0)::bigint into v_already_credited
    from public.documents
   where original_document_id = inv.id and doc_type = 'credit_note' and coalesce(status, '') not in ('void', 'cancelled');

  if p_amount_cents is null or p_amount_cents <= 0 or v_already_credited + p_amount_cents > inv.amount_cents then
    raise exception 'INVALID_AMOUNT: invoice % cents, already credited % cents, requested % cents', inv.amount_cents, v_already_credited, p_amount_cents;
  end if;

  select s.subtotal_part, s.vat_part into v_sub, v_vat
    from public.split_vat_inclusive(p_amount_cents, coalesce(inv.subtotal_cents, greatest(0::bigint, coalesce(inv.amount_cents, 0) - coalesce(inv.vat_cents, 0))), coalesce(inv.vat_cents, 0)) s;

  v_cn_no := next_document_number('credit_note', inv.division_id, now(), inv.legal_entity_id);
  insert into public.documents (
    org_id, division_id, legal_entity_id, doc_type, number, order_id,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
    currency, status, original_document_id, data
  )
  values (
    inv.org_id, inv.division_id, inv.legal_entity_id, 'credit_note', v_cn_no, inv.order_id,
    v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label, p_amount_cents,
    inv.currency, 'issued', inv.id,
    jsonb_build_object('reason', btrim(p_reason), 'original_invoice', inv.number, 'refund_destination', coalesce(p_destination, 'wallet'), 'currency', inv.currency)
      || public.uae_vat_json(inv.legal_entity_id, v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label)
  )
  returning id into v_cn_id;

  v_entries := jsonb_build_array(
    jsonb_build_object('account', refunds_account(inv.currency), 'debit', v_sub, 'credit', 0)
  );
  if v_vat > 0 then
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', public.vat_output_account(inv.currency), 'debit', v_vat, 'credit', 0)
    );
  end if;
  v_entries := v_entries || jsonb_build_array(
    jsonb_build_object('account', v_credit_acct, 'debit', 0, 'credit', p_amount_cents, 'org', case when coalesce(p_destination, 'wallet') = 'wallet' then inv.org_id::text else '' end)
  );

  v_j := post_journal('Refund · Credit note ' || v_cn_no || ' (for ' || inv.number || ') · ' || btrim(p_reason), v_entries, v_key, 'refunds', 'document', v_cn_id);
  update public.journals set division_id = inv.division_id where id = v_j;
  update public.ledger_entries set division_id = inv.division_id where journal_id = v_j;

  perform write_audit('payment.refund_credit_note_issued', 'documents', v_cn_id::text,
    jsonb_build_object('credit_note', v_cn_no, 'original_invoice', inv.number, 'subtotal_cents', v_sub, 'vat_cents', v_vat, 'amount_cents', p_amount_cents, 'destination', coalesce(p_destination, 'wallet'), 'reason', p_reason));

  return jsonb_build_object('credit_note_id', v_cn_id, 'credit_note_number', v_cn_no, 'journal_id', v_j, 'repeated', false);
end $$;

create or replace function public.create_payment_checkout(
  p_org uuid, p_service text, p_payment_option text, p_target_type text, p_target_id uuid, p_base_amount_cents bigint,
  p_currency text default 'USD', p_method_kind text default 'card', p_preferred_provider text default null,
  p_save_payment_method boolean default false, p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_key text := coalesce(nullif(btrim(coalesce(p_idempotency_key, '')), ''), 'chk:' || p_payment_option || ':' || p_target_type || ':' || p_target_id::text);
  v_existing public.payment_checkouts;
  m public.payment_option_settings;
  prov public.payment_provider_settings;
  v_ord public.orders;
  v_so public.store_orders;
  v_doc public.documents;
  v_order_id uuid := null;
  v_store_order_id uuid := null;
  v_surcharge bigint := 0;
  v_fee bigint := 0;
  v_total bigint;
  v_div uuid;
  v_entity uuid;
  v_sub bigint;
  v_vat_rate_bp int := 0;
  v_vat bigint := 0;
  v_vat_label text := null;
  v_vat_rec record;
  v_id uuid;
begin
  if p_org is null then raise exception 'NO_ORG'; end if;
  if auth.uid() is not null and not (p_org in (select my_org_ids()) or is_staff()) then
    raise exception 'FORBIDDEN';
  end if;
  if p_payment_option not in ('pay_now', 'payment_protection') then
    raise exception 'INVALID_PAYMENT_OPTION';
  end if;
  if p_base_amount_cents is null or p_base_amount_cents <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;

  select * into v_existing from public.payment_checkouts where idempotency_key = v_key;
  if v_existing.id is not null then
    return jsonb_build_object(
      'checkout_id', v_existing.id, 'order_id', v_existing.order_id, 'store_order_id', v_existing.store_order_id,
      'provider', v_existing.provider, 'base_amount_cents', v_existing.base_amount_cents,
      'subtotal_cents', v_existing.subtotal_cents, 'vat_cents', v_existing.vat_cents, 'vat_label', v_existing.vat_label,
      'surcharge_cents', v_existing.surcharge_cents, 'total_amount_cents', v_existing.total_amount_cents,
      'currency', v_existing.currency, 'status', v_existing.status, 'repeated', true
    );
  end if;

  select * into m from public.payment_option_settings where service = p_service and option = p_payment_option;
  if m.service is null or not m.enabled then
    raise exception 'OPTION_DISABLED: % is not enabled for %', p_payment_option, p_service;
  end if;
  if p_base_amount_cents < m.min_amount_cents or (m.max_amount_cents is not null and p_base_amount_cents > m.max_amount_cents) then
    raise exception 'AMOUNT_OUT_OF_RANGE';
  end if;

  v_div := payment_division_for_service(p_service);
  v_sub := p_base_amount_cents;
  if p_target_type = 'order' then
    select * into v_ord from public.orders where id = p_target_id;
    if v_ord.id is null or v_ord.org_id <> p_org then raise exception 'ORDER_NOT_FOUND'; end if;
    v_order_id := v_ord.id;
    v_div := coalesce(v_ord.division_id, v_div);
    v_entity := (select legal_entity_id from public.proforma_invoices where order_id = v_ord.id order by issued_at desc limit 1);
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(p_base_amount_cents, coalesce(v_ord.subtotal_cents, greatest(0::bigint, v_ord.total_cents - coalesce(v_ord.vat_cents, 0))), coalesce(v_ord.vat_cents, 0)) s;
    v_vat_rate_bp := coalesce(v_ord.vat_rate_bp, 0);
    v_vat_label := v_ord.vat_label;
  elsif p_target_type = 'proforma' then
    select * into v_doc from public.documents where id = p_target_id;
    if v_doc.id is not null and v_doc.org_id = p_org then
      v_order_id := v_doc.order_id;
      v_div := coalesce(v_doc.division_id, v_div);
      v_entity := v_doc.legal_entity_id;
      select s.subtotal_part, s.vat_part into v_sub, v_vat
        from public.split_vat_inclusive(p_base_amount_cents, coalesce(v_doc.subtotal_cents, greatest(0::bigint, coalesce(v_doc.amount_cents, 0) - coalesce(v_doc.vat_cents, 0))), coalesce(v_doc.vat_cents, 0)) s;
      v_vat_rate_bp := coalesce(v_doc.vat_rate_bp, 0);
      v_vat_label := v_doc.vat_label;
    end if;
  elsif p_target_type = 'dropship_order' then
    select * into v_so from public.store_orders where id = p_target_id;
    if v_so.id is null or v_so.org_id <> p_org then raise exception 'STORE_ORDER_NOT_FOUND'; end if;
    if v_so.cancelled_at is not null then raise exception 'ORDER_CANCELLED'; end if;
    if coalesce(v_so.kind, 'store') = 'sample' then raise exception 'SAMPLE_ORDER_WALLET_ONLY: Sample orders pay directly from your wallet'; end if;
    if v_so.payment_state <> 'unpaid' then raise exception 'ORDER_ALREADY_PAID: store order % is already %', v_so.order_number, v_so.payment_state; end if;
    perform public.assert_dropship_new_activity(p_org);
    if v_so.total_cents is not null and p_base_amount_cents is distinct from v_so.total_cents then
      raise exception 'AMOUNT_MISMATCH: store order expects % cents, got % cents', v_so.total_cents, p_base_amount_cents;
    end if;
    v_store_order_id := v_so.id;
    v_div := division_id_of('DS');
    v_sub := coalesce(v_so.subtotal_cents, greatest(0::bigint, coalesce(v_so.total_cents, p_base_amount_cents) - coalesce(v_so.vat_cents, 0)));
    v_vat := coalesce(v_so.vat_cents, 0);
    v_vat_rate_bp := coalesce(v_so.vat_rate_bp, 0);
    v_vat_label := v_so.vat_label;
  end if;

  if p_service = 'dropship' or p_target_type = 'dropship_order' then
    perform public.assert_org_kyc_verified(p_org, 'pay or top up for Dropshipping');
  end if;

  select * into prov
    from public.payment_provider_settings
   where enabled
     and (p_method_kind = any(methods) or 'card' = any(methods))
     and (provider <> 'mock' or exists (select 1 from public.site_settings where key = 'app_environment' and (value #>> '{}') = 'staging'))
   order by (provider = p_preferred_provider) desc, priority asc
   limit 1;

  if prov.provider is null then
    raise exception 'NO_PAYMENT_PROVIDER_ENABLED: no online payment provider is currently switched on';
  end if;
  v_entity := coalesce(v_entity, prov.legal_entity_id, current_legal_entity_id(now()));

  if p_target_type = 'saas_subscription' then
    select * into v_vat_rec from public.compute_uae_vat(v_entity, p_org, p_base_amount_cents);
    if v_vat_rec.vat_rate_bp > 0 then
      select sp.price_cents into v_sub
        from public.saas_subscriptions sub join public.saas_plans sp on sp.code = sub.plan_code
       where sub.id = p_target_id;
      if v_sub is not null and v_sub <= p_base_amount_cents then
        v_vat := p_base_amount_cents - v_sub;
      else
        select s.subtotal_part, s.vat_part into v_sub, v_vat from public.split_vat_inclusive(p_base_amount_cents, round(p_base_amount_cents::numeric / 1.05)::bigint, p_base_amount_cents - round(p_base_amount_cents::numeric / 1.05)::bigint) s;
      end if;
      v_vat_rate_bp := v_vat_rec.vat_rate_bp;
      v_vat_label := v_vat_rec.vat_label;
    else
      v_vat_label := v_vat_rec.vat_label;
    end if;
  end if;

  v_fee := round((p_base_amount_cents * prov.fee_bp) / 10000.0)::bigint + prov.fee_fixed_cents;
  if prov.fee_mode = 'surcharge' then v_surcharge := v_fee; else v_surcharge := 0; end if;
  v_total := p_base_amount_cents + v_surcharge;

  insert into public.payment_checkouts (
    org_id, division_id, legal_entity_id, service, payment_option, target_type, target_id,
    order_id, store_order_id,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label,
    base_amount_cents, surcharge_cents, provider_fee_cents, total_amount_cents, currency,
    provider, method_kind, save_payment_method, status, idempotency_key, created_by
  )
  values (
    p_org, v_div, v_entity, p_service, p_payment_option, p_target_type, p_target_id,
    v_order_id, v_store_order_id,
    v_sub, v_vat_rate_bp, v_vat, v_vat_label,
    p_base_amount_cents, v_surcharge, v_fee, v_total, upper(coalesce(p_currency, 'USD'))::char(3),
    prov.provider, coalesce(p_method_kind, 'card'), coalesce(p_save_payment_method, false), 'pending', v_key, auth.uid()
  )
  returning id into v_id;

  update public.payment_checkouts set provider_session_id = prov.provider || '_sess_' || replace(v_id::text, '-', '') where id = v_id;

  return jsonb_build_object(
    'checkout_id', v_id, 'order_id', v_order_id, 'store_order_id', v_store_order_id,
    'provider', prov.provider, 'provider_session_id', prov.provider || '_sess_' || replace(v_id::text, '-', ''),
    'subtotal_cents', v_sub, 'vat_cents', v_vat, 'vat_label', v_vat_label,
    'base_amount_cents', p_base_amount_cents, 'surcharge_cents', v_surcharge, 'total_amount_cents', v_total,
    'currency', upper(coalesce(p_currency, 'USD')), 'status', 'pending', 'repeated', false
  );
end $$;

create or replace function public.confirm_aggregator_webhook(
  p_provider text, p_event_id text, p_event_type text, p_checkout_id uuid, p_amount_cents bigint, p_currency text,
  p_provider_payment_id text default null, p_provider_customer_id text default null,
  p_provider_payment_method_id text default null, p_payload jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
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

        v_has_pi := exists (select 1 from public.journals where idempotency_key = 'pi:' || v_ord.id::text);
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
end $$;

create or replace function public.decide_finance_approval(p_id uuid, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  a record;
  v_inv record;
  v_limit bigint := coalesce((setting('finance_approval_limit_cents'))::text::bigint, 100000);
  v_j uuid;
  v_div uuid;
  v_amt_usd bigint;
  v_sub bigint;
  v_vat bigint := 0;
  v_entries jsonb;
begin
  perform require_step_up();
  if not can('finance','approve') then raise exception 'FORBIDDEN'; end if;
  select * into a from public.finance_approvals where id = p_id for update;
  if a.id is null then raise exception 'NOT_FOUND'; end if;
  if a.status <> 'requested' then raise exception 'INVALID_TRANSITION'; end if;
  if a.requested_by = auth.uid() then raise exception 'MAKER_CANNOT_APPROVE'; end if;
  v_amt_usd := convert_amount(a.amount_cents, a.currency, 'USD');
  if p_approve and v_amt_usd > v_limit and not is_admin() then raise exception 'OVER_LIMIT_NEEDS_ADMIN'; end if;
  if not p_approve then
    update public.finance_approvals set status = 'rejected', approved_by = auth.uid(), decided_at = now() where id = p_id;
  else
    if a.kind = 'withdrawal' then
      perform public.assert_org_kyc_verified(a.org_id, 'approve a wallet withdrawal');
    end if;
    if a.kind in ('refund','credit_note','adjustment') and a.org_id is not null then
      v_div := coalesce(
        (select o.division_id from public.orders o where o.id = a.order_id),
        (select o2.division_id from public.orders o2 where o2.org_id = a.org_id order by o2.created_at desc limit 1),
        case
          when exists (select 1 from public.company_services cs where cs.org_id = a.org_id and cs.service = 'dropship')
            then public.division_id_of('DS')
          else public.division_id_of('SRC')
        end
      );
      v_sub := a.amount_cents;
      if a.kind = 'credit_note' then
        select id, number, division_id, legal_entity_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents
          into v_inv
          from public.documents
         where order_id = a.order_id and doc_type = 'commercial_invoice' and status <> 'void' order by created_at desc limit 1;
        if v_inv.id is null then raise exception 'CREDIT_NOTE_NEEDS_INVOICE: a credit note must reference an issued invoice of this order'; end if;
        select s.subtotal_part, s.vat_part into v_sub, v_vat
          from public.split_vat_inclusive(a.amount_cents, coalesce(v_inv.subtotal_cents, greatest(0::bigint, coalesce(v_inv.amount_cents, 0) - coalesce(v_inv.vat_cents, 0))), coalesce(v_inv.vat_cents, 0)) s;
      end if;

      v_entries := jsonb_build_array(
        jsonb_build_object('account', refunds_account(a.currency), 'debit', v_sub, 'credit', 0)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(
          jsonb_build_object('account', public.vat_output_account(a.currency), 'debit', v_vat, 'credit', 0)
        );
      end if;
      v_entries := v_entries || jsonb_build_array(
        jsonb_build_object('account', wallet_account(a.org_id, a.currency), 'debit', 0, 'credit', a.amount_cents, 'org', a.org_id)
      );

      v_j := post_journal(initcap(replace(a.kind,'_',' ')) || ' · ' || a.reason, v_entries, 'fa:' || p_id, 'refunds', 'finance_approval', p_id);
      if v_div is not null then
        update public.journals set division_id = v_div where id = v_j and division_id is null;
        update public.ledger_entries set division_id = v_div where journal_id = v_j and division_id is null;
      end if;

      if a.kind = 'credit_note' then
        insert into public.documents(
          org_id, legal_entity_id, doc_type, number, order_id,
          subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
          currency, status, data, original_document_id
        )
        values (
          a.org_id, v_inv.legal_entity_id, 'credit_note', next_document_number('credit_note', v_inv.division_id, now(), v_inv.legal_entity_id), a.order_id,
          v_sub, coalesce(v_inv.vat_rate_bp, 0), v_vat, v_inv.vat_label, a.amount_cents,
          a.currency, 'issued',
          jsonb_build_object('reason', a.reason, 'currency', a.currency, 'original_invoice', v_inv.number)
            || public.uae_vat_json(v_inv.legal_entity_id, v_sub, coalesce(v_inv.vat_rate_bp, 0), v_vat, v_inv.vat_label),
          v_inv.id
        );
      end if;
    elsif a.kind = 'payout' then
      insert into public.payouts(supplier_id, amount_cents, currency, status, approval_id) values (a.supplier_id, a.amount_cents, a.currency, 'approved', p_id);
    end if;
    update public.finance_approvals set status = (case when v_j is not null or a.kind = 'payout' then 'executed' else 'approved' end)::approval_status,
      approved_by = auth.uid(), decided_at = now(), executed_journal_id = v_j where id = p_id;
  end if;
  perform write_audit('finance.decide', 'finance_approvals', p_id::text, jsonb_build_object('approve', p_approve, 'note', p_note));
end $$;

-- ───────── 8. Dropshipping (Orders, Samples, Escrow Release, Reweigh, Plans, Statements) ─────────
create or replace function public.create_dropship_store_order(
  p_org_id uuid, p_channel text, p_external_order_id text, p_external_order_name text, p_buyer_name text, p_buyer_phone text,
  p_shipping_address jsonb, p_destination_country text, p_buyer_currency text, p_fx_rate_to_usd numeric,
  p_shipping_method text, p_incoterm text, p_lines jsonb, p_is_test boolean default false
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (v_uid is not null and is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS')));
  v_channel text := lower(btrim(coalesce(p_channel, '')));
  v_ext_id text := nullif(btrim(coalesce(p_external_order_id, '')), '');
  v_country char(2) := upper(btrim(coalesce(p_destination_country, '')))::char(2);
  v_cur char(3) := upper(btrim(coalesce(p_buyer_currency, '')))::char(3);
  v_method text := lower(btrim(coalesce(p_shipping_method, '')));
  v_incoterm text := upper(btrim(coalesce(p_incoterm, 'DDP')));
  v_fx numeric := p_fx_rate_to_usd;
  v_existing public.store_orders;
  v_quote jsonb;
  v_order_id uuid;
  v_order_no text;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_route public.dropship_routes;
  v_qty integer;
  v_unit_prod bigint;
  v_buyer_unit bigint;
  v_decl_usd bigint;
  v_fx_mult numeric;
  v_entity uuid := current_legal_entity_id(now());
  v_sub bigint;
  v_vat record;
begin
  if not v_is_staff then
    if v_uid is null or p_org_id is null or p_org_id not in (select my_org_ids()) then
      raise exception 'FORBIDDEN';
    end if;
    perform public.assert_dropship_new_activity(p_org_id);
  else
    if exists (
      select 1 from public.company_services cs
       where cs.org_id = p_org_id and cs.service = 'dropship'
         and (cs.status = 'paused' or (cs.status = 'off' and cs.started_at is not null))
    ) then
      raise exception 'DROPSHIP_PAUSED: Dropshipping is paused or closed for this company; existing paid orders continue shipping.';
    end if;
  end if;

  if not v_is_staff or not coalesce(p_is_test, false) then
    perform public.assert_org_kyc_verified(p_org_id, 'create real Dropship orders');
  end if;

  if v_cur !~ '^[A-Z]{3}$' then raise exception 'INVALID_CURRENCY: buyer_currency must be a 3-letter ISO code'; end if;
  if v_cur <> 'USD' and (v_fx is null or v_fx <= 0) then raise exception 'FX_RATE_REQUIRED: fx_rate_to_usd is required and must be > 0 when buyer_currency <> USD'; end if;
  if v_cur = 'USD' and v_fx is not null and v_fx <= 0 then raise exception 'INVALID_FX_RATE: fx_rate_to_usd must be > 0'; end if;

  if v_ext_id is not null then
    select * into v_existing from public.store_orders where org_id = p_org_id and channel = v_channel and external_order_id = v_ext_id limit 1;
    if v_existing.id is not null then
      return jsonb_build_object(
        'ok', true, 'idempotent', true, 'store_order_id', v_existing.id, 'order_number', v_existing.order_number,
        'merchant_status', v_existing.merchant_status, 'total_cents', v_existing.total_cents
      );
    end if;
  end if;

  v_quote := public.get_dropship_order_quote(p_lines, v_country, v_method, v_incoterm, v_cur, v_fx, 'order');
  if not coalesce((v_quote ->> 'ok')::boolean, false) then return v_quote; end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    if not ((v_line ? 'buyer_paid_cents' and v_line -> 'buyer_paid_cents' <> 'null'::jsonb)
            or (v_line ? 'buyer_unit_price_cents' and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb)) then
      return jsonb_build_object('ok', false, 'code', 'BUYER_PRICE_MISSING',
        'message', format('The price the buyer paid is missing for %s. The customs value must be what the buyer paid, so this order was not taken. Send it again with the buyer''s price.',
                          coalesce((select dv.model_no from public.dropship_variants dv where dv.id = (v_line ->> 'variant_id')::uuid), 'a line')));
    end if;
  end loop;

  v_sub := (v_quote ->> 'total_cents')::bigint;
  select * into v_vat from public.compute_uae_vat(v_entity, p_org_id, v_sub);

  insert into public.store_orders (
    org_id, channel, external_order_id, external_order_name, buyer_name, buyer_phone,
    shipping_address, destination_country, buyer_currency, fx_rate_to_usd, shipping_method, incoterm, billed_weight_g,
    product_cents, processing_cents, shipping_cents, duties_cents,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents,
    shipping_rate_card_id, fee_version_id, duty_rate_version_id,
    payment_state, merchant_status, staff_stage, is_test, created_by
  ) values (
    p_org_id, v_channel, v_ext_id, nullif(btrim(coalesce(p_external_order_name, '')), ''), btrim(p_buyer_name), nullif(btrim(coalesce(p_buyer_phone, '')), ''),
    p_shipping_address, v_country, v_cur, v_fx, v_method, v_incoterm, (v_quote ->> 'billed_weight_g')::int,
    (v_quote ->> 'product_cents')::bigint, (v_quote ->> 'processing_cents')::bigint, (v_quote ->> 'shipping_cents')::bigint, (v_quote ->> 'duties_cents')::bigint,
    v_sub, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label, v_vat.total_cents,
    (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid, (v_quote -> 'version_ids' ->> 'fee_version_id')::uuid, (v_quote -> 'version_ids' ->> 'duty_rate_version_id')::uuid,
    'unpaid', 'awaiting_payment', 'unpaid', coalesce(p_is_test, false), v_uid
  )
  returning id, order_number into v_order_id, v_order_no;

  if (v_quote -> 'version_ids' ->> 'shipping_rate_card_id') is not null then
    update public.shipping_rate_cards set used_count = used_count + 1 where id = (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid;
  end if;

  v_fx_mult := case when v_cur = 'USD' then coalesce(v_fx, 1.0) else v_fx end;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := (v_line ->> 'qty')::int;
    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    select * into v_prod from public.dropship_products where id = v_var.product_id;

    if v_prod.product_price_cents is not null then
      v_unit_prod := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
    else
      select * into v_route
        from public.dropship_routes r
       where r.product_id = v_prod.id and r.destination_country = v_country and r.shipping_method = v_method and r.is_active
       limit 1;
      v_unit_prod := greatest(0, (v_route.landed_price_cents - v_route.est_shipping_cents - v_route.est_duties_cents) + v_var.price_adjust_cents);
    end if;

    v_buyer_unit := (v_line ->> 'buyer_unit_price_cents')::bigint;
    if (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
      v_decl_usd := round(((v_line ->> 'buyer_paid_cents')::bigint)::numeric * v_fx_mult)::bigint;
    elsif v_buyer_unit is not null then
      v_decl_usd := round((v_buyer_unit * v_qty::bigint)::numeric * v_fx_mult)::bigint;
    else
      raise exception 'BUYER_PRICE_MISSING: no buyer price for %', v_var.model_no;
    end if;

    insert into public.store_order_items (
      store_order_id, product_id, variant_id, item_id, model_no, title_snapshot, variant_label,
      fulfilment_type, qty, unit_product_cents, line_product_cents, buyer_unit_price_cents, declared_usd_cents
    ) values (
      v_order_id, v_prod.id, v_var.id, v_var.item_id, v_var.model_no, v_prod.title,
      nullif(btrim(coalesce(v_line ->> 'variant_label', '')), ''),
      v_prod.fulfilment_type, v_qty, v_unit_prod, v_unit_prod * v_qty::bigint, v_buyer_unit, v_decl_usd
    );
  end loop;

  perform write_audit('dropship.store_order_created', 'store_orders', v_order_id::text,
    jsonb_build_object('order_number', v_order_no, 'channel', v_channel, 'subtotal_cents', v_sub, 'vat_cents', coalesce(v_vat.vat_cents, 0), 'total_cents', v_vat.total_cents));

  return jsonb_build_object(
    'ok', true, 'idempotent', false, 'store_order_id', v_order_id, 'order_number', v_order_no,
    'merchant_status', 'awaiting_payment', 'staff_stage', 'unpaid',
    'quote', v_quote || public.uae_vat_json(v_entity, v_sub, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label)
                     || jsonb_build_object('total_cents', v_vat.total_cents)
  );
end $$;

create or replace function public.create_dropship_sample_order(
  p_variant_id uuid, p_qty integer, p_destination_country text, p_shipping_method text, p_buyer_name text,
  p_buyer_phone text, p_shipping_address jsonb, p_idempotency_key text, p_incoterm text default null, p_is_test boolean default false
) returns jsonb
language plpgsql security definer set search_path = public as $$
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
  v_lines jsonb;
  v_quote jsonb;
  v_sub_cents bigint;
  v_total_cents bigint;
  v_cash_balance bigint;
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

  select * into v_var from public.dropship_variants where id = p_variant_id;
  if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Selected variant not found.'); end if;

  select * into v_prod from public.dropship_products where id = v_var.product_id;
  if v_prod.id is null or v_prod.status <> 'active'
     or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org)
     or not public.dropship_product_supplier_eligible(v_prod) then
    return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'This product is not available.');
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

  if v_incoterm = 'DDP' and (
    coalesce(v_quote ->> 'duties_status', '') = 'not_known_yet'
    or v_quote -> 'duties_cents' is null or v_quote -> 'duties_cents' = 'null'::jsonb
    or v_quote -> 'total_cents' is null or v_quote -> 'total_cents' = 'null'::jsonb
  ) then
    return jsonb_build_object('ok', false, 'code', 'DUTIES_NOT_SET', 'message', 'Duties for this country aren''t set yet, choose another country or method');
  end if;

  v_sub_cents := (v_quote ->> 'total_cents')::bigint;
  select * into v_vat from public.compute_uae_vat(v_entity, v_org, v_sub_cents);
  v_total_cents := v_vat.total_cents;
  v_cash_balance := public.wallet_balance(v_org, 'USD');
  v_spendable_cash := v_cash_balance;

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
    product_cents, processing_cents, shipping_cents, duties_cents,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, total_cents,
    shipping_rate_card_id, fee_version_id, duty_rate_version_id,
    payment_state, merchant_status, staff_stage, is_test, created_by
  ) values (
    v_org, 'sample', 'manual', v_idem, 'SAMPLE · ' || v_prod.model_no, btrim(p_buyer_name), nullif(btrim(coalesce(p_buyer_phone, '')), ''), p_shipping_address,
    v_country, 'USD', null, v_method, v_incoterm, (v_quote ->> 'billed_weight_g')::int,
    (v_quote ->> 'product_cents')::bigint, (v_quote ->> 'processing_cents')::bigint, (v_quote ->> 'shipping_cents')::bigint, (v_quote ->> 'duties_cents')::bigint,
    v_sub_cents, coalesce(v_vat.vat_rate_bp, 0), coalesce(v_vat.vat_cents, 0), v_vat.vat_label, v_total_cents,
    (v_quote -> 'version_ids' ->> 'shipping_rate_card_id')::uuid, (v_quote -> 'version_ids' ->> 'fee_version_id')::uuid, (v_quote -> 'version_ids' ->> 'duty_rate_version_id')::uuid,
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
end $$;

create or replace function public.ds_order_charge_core(p_so uuid, p_option text, p_mode text) returns jsonb
language plpgsql security definer set search_path = public as $$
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
  if x.hold_code = 'duty_unknown' or so.total_cents is null then
    raise exception 'DUTY_UNKNOWN: Duties for this country are not known yet, so the order can''t be charged. Octopus adds them soon, or choose duties paid by the buyer (DAP) in Packing and shipping for new orders.';
  end if;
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
      v_res := public.checkout_pay_later(so.org_id, 'dropship', 'dropship_order', so.id, v_amt, 'USD', 'ds-paylater:' || so.id::text);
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
        'duties_cents', so.duties_cents, 'incoterm', so.incoterm, 'destination_country', so.destination_country,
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
        (4, 'Duties and tax (DDP)', case when so.incoterm = 'DDP' then so.duties_cents end),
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
end $$;

create or replace function public.ds_escrow_release_revenue() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_delta bigint := new.released_cents - old.released_cents;
  so public.store_orders;
  v_j uuid;
  v_div uuid := division_id_of('DS');
  v_items text;
  v_units int;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  if new.store_order_id is null or v_delta <= 0 then return new; end if;
  select * into so from public.store_orders where id = new.store_order_id;
  select s.subtotal_part, s.vat_part into v_sub, v_vat
    from public.split_vat_inclusive(v_delta, coalesce(so.subtotal_cents, greatest(0::bigint, so.total_cents - coalesce(so.vat_cents, 0))), coalesce(so.vat_cents, 0)) s;

  v_entries := jsonb_build_array(
    jsonb_build_object('account', receivable_account(new.org_id, new.currency), 'debit', v_delta, 'credit', 0, 'org', new.org_id),
    jsonb_build_object('account', revenue_account('dropship', new.currency), 'debit', 0, 'credit', v_sub)
  );
  if v_vat > 0 then
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', public.vat_output_account(new.currency), 'debit', 0, 'credit', v_vat)
    );
  end if;

  v_j := post_journal('Dropship order ' || coalesce(so.order_number, new.store_order_id::text) || ' · revenue on payment protection release',
    v_entries, 'ds-prot-rev:' || new.id::text || ':' || new.released_cents::text, 'dropship', 'wallet_hold', new.id);
  update public.journals set division_id = v_div where id = v_j;
  update public.ledger_entries set division_id = v_div where journal_id = v_j;

  if new.invoice_id is not null and so.id is not null and not exists (select 1 from public.invoice_lines il where il.document_id = new.invoice_id) then
    select string_agg(i.qty || ' × ' || i.model_no || ' ' || i.title_snapshot || coalesce(' (' || nullif(btrim(i.variant_label), '') || ')', ''), '; ' order by i.created_at, i.id),
           coalesce(sum(i.qty), 0)::int into v_items, v_units
      from public.store_order_items i where i.store_order_id = so.id;
    insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
    select new.invoice_id, 'dropship', l.d, 1, l.c, l.c, 'store_order', so.id::text
      from (values
        (1, left('Products: ' || coalesce(v_items, ''), 500), so.product_cents),
        (2, 'Processing (pick, pack and packaging) · ' || v_units || ' item' || case when v_units = 1 then '' else 's' end, so.processing_cents),
        (3, 'Shipping · ' || so.shipping_method || coalesce(' · ' || so.billed_weight_g || ' g billed', '') || ' · ' || so.destination_country, so.shipping_cents),
        (4, 'Duties and tax (DDP)', case when so.incoterm = 'DDP' then so.duties_cents end),
        (5, coalesce(so.vat_label, 'UAE VAT (5%)'), case when coalesce(so.vat_cents, 0) > 0 then so.vat_cents end)
      ) as l(n, d, c)
     where l.c is not null
     order by l.n;
    update public.dropship_order_intake set invoice_id = coalesce(invoice_id, new.invoice_id), updated_at = now() where store_order_id = so.id;
  end if;
  return new;
end $$;

create or replace function public.ds10_credit_note(p_so uuid, p_invoice uuid, p_amount bigint, p_reason text, p_destination text, p_ref text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  inv public.documents;
  so public.store_orders;
  v_id uuid;
  v_no text;
  v_sub bigint;
  v_vat bigint;
begin
  select * into inv from public.documents where id = p_invoice;
  if inv.id is null then raise exception 'NO_INVOICE: This order has no invoice to credit yet.'; end if;
  select * into so from public.store_orders where id = p_so;
  select s.subtotal_part, s.vat_part into v_sub, v_vat
    from public.split_vat_inclusive(p_amount, coalesce(inv.subtotal_cents, greatest(0::bigint, coalesce(inv.amount_cents, 0) - coalesce(inv.vat_cents, 0))), coalesce(inv.vat_cents, 0)) s;
  v_no := next_document_number('credit_note', division_id_of('DS'), now(), inv.legal_entity_id);
  insert into public.documents (
    org_id, division_id, legal_entity_id, doc_type, number,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
    currency, status, original_document_id, data
  )
  values (
    so.org_id, division_id_of('DS'), inv.legal_entity_id, 'credit_note', v_no,
    v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label, p_amount,
    'USD', 'issued', inv.id,
    jsonb_build_object('service', 'dropship', 'store_order_id', so.id, 'order_number', so.order_number, 'reason', left(p_reason, 300),
                       'refund_destination', p_destination, 'ref', p_ref)
      || public.uae_vat_json(inv.legal_entity_id, v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label)
  )
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.ds_order_cancel_core(p_so uuid, p_reason text, p_source text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  so public.store_orders;
  x public.dropship_order_intake;
  w public.wh_orders;
  l public.wh_order_lines;
  h public.escrow_holds;
  inv public.documents;
  v_reason text := left(coalesce(nullif(btrim(coalesce(p_reason, '')), ''), case when p_source = 'store' then 'Cancelled in the store' else 'Cancelled by the merchant' end), 300);
  v_refund bigint := 0;
  v_cn_id uuid;
  v_cn_no text;
  v_j uuid;
  v_claims text;
  v_msg text;
  v_div uuid := division_id_of('DS');
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND: This order was not found.'; end if;
  if so.cancelled_at is not null then
    return jsonb_build_object('ok', true, 'accepted', true, 'already', true, 'store_order_id', so.id, 'order_number', so.order_number);
  end if;
  select * into x from public.dropship_order_intake where store_order_id = so.id for update;
  if x.store_order_id is null then
    insert into public.dropship_order_intake (store_order_id, org_id, channel) values (so.id, so.org_id, so.channel) returning * into x;
  end if;

  if public.ds_order_packing_started(so.id) then
    v_msg := 'Packing has started, so this order can''t be cancelled. After delivery you can ask for a return from Support.';
    update public.dropship_order_intake set cancel_state = 'rejected', cancel_message = v_msg, updated_at = now() where store_order_id = so.id;
    perform public.ds_order_event(so.id, so.org_id, 'cancel_rejected', 'Cancellation refused', v_msg);
    if p_source = 'store' then perform public.ds_order_channel_task(so.id, so.org_id, so.channel, 'reject_cancellation', jsonb_build_object('reason', v_msg)); end if;
    perform write_audit('ds_order.cancel_rejected', 'store_orders', so.id::text, jsonb_build_object('org_id', so.org_id, 'source', p_source, 'reason', v_reason));
    return jsonb_build_object('ok', true, 'accepted', false, 'store_order_id', so.id, 'order_number', so.order_number, 'message', v_msg);
  end if;

  select * into w from public.wh_orders where store_order_id = so.id and status <> 'cancelled' for update;
  if w.id is not null then
    v_claims := coalesce(current_setting('request.jwt.claims', true), '');
    perform set_config('request.jwt.claims', '', true);
    begin
      if w.allocated_at is not null then
        for l in select * from public.wh_order_lines where order_id = w.id order by item_id loop
          perform public.wh_post_order_movement(w.id, l.item_id, 'release', l.qty, format('Order %s cancelled: %s', w.code, v_reason), w.warehouse_code);
        end loop;
      end if;
      update public.wh_orders set status = 'cancelled', cancel_reason = left(v_reason, 500), cancelled_at = now(), updated_at = now() where id = w.id;
    exception when others then
      perform set_config('request.jwt.claims', v_claims, true);
      raise;
    end;
    perform set_config('request.jwt.claims', v_claims, true);
    perform write_audit('wh_order.cancelled', 'wh_orders', w.id::text, jsonb_build_object('code', w.code, 'from', w.status, 'reason', v_reason, 'by', 'dropship_cancel'));
  end if;

  if so.payment_state = 'held' or (x.payment_option = 'protection' and so.escrow_hold_id is not null) then
    select * into h from public.escrow_holds where id = so.escrow_hold_id;
    if h.id is not null and h.amount_cents - h.released_cents - h.refunded_cents > 0 then
      v_refund := h.amount_cents - h.released_cents - h.refunded_cents;
      perform public.execute_escrow_action_internal(h.id, 'refund', v_refund, 'Cancelled before packing: ' || v_reason, auth.uid(), 'wallet');
    end if;
  elsif so.payment_state = 'paid' and x.charged_cents is not null and x.payment_option in ('wallet', 'pay_later') then
    v_refund := x.charged_cents;
    select * into inv from public.documents where id = x.invoice_id;
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(
        v_refund,
        coalesce(inv.subtotal_cents, so.subtotal_cents, greatest(0::bigint, v_refund - coalesce(inv.vat_cents, so.vat_cents, 0))),
        coalesce(inv.vat_cents, so.vat_cents, 0)
      ) s;
    v_entries := jsonb_build_array(
      jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', v_sub, 'credit', 0)
    );
    if v_vat > 0 then
      v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', v_vat, 'credit', 0));
    end if;
    v_entries := v_entries || jsonb_build_array(
      case when x.payment_option = 'wallet'
        then jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_refund, 'org', so.org_id)
        else jsonb_build_object('account', receivable_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_refund, 'org', so.org_id) end
    );
    v_j := post_journal('Dropship order ' || so.order_number || ' cancelled before packing · ' || case when x.payment_option = 'wallet' then 'refund to wallet' else 'invoice credited' end,
      v_entries, 'ds-refund:' || so.id::text, case when x.payment_option = 'wallet' then 'refunds' else 'dropship' end, 'store_order', so.id);
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    if inv.id is not null then
      v_cn_no := next_document_number('credit_note', v_div, now(), inv.legal_entity_id);
      insert into public.documents (
        org_id, division_id, legal_entity_id, doc_type, number,
        subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
        currency, status, original_document_id, data
      )
      values (
        so.org_id, v_div, inv.legal_entity_id, 'credit_note', v_cn_no,
        v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label, v_refund,
        'USD', 'issued', inv.id,
        jsonb_build_object('service', 'dropship', 'store_order_id', so.id, 'order_number', so.order_number, 'reason', v_reason,
                           'refund_destination', case when x.payment_option = 'wallet' then 'wallet' else 'invoice' end)
          || public.uae_vat_json(inv.legal_entity_id, v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label)
      )
      returning id into v_cn_id;
      if x.payment_option = 'pay_later' then
        update public.documents set paid_cents = amount_cents, status = 'paid',
               data = coalesce(data, '{}'::jsonb) || jsonb_build_object('credited_by', v_cn_no, 'settled_by', 'credit_note') where id = inv.id;
      end if;
    end if;
    update public.store_orders set payment_state = 'refunded', updated_at = now() where id = so.id;
  end if;

  perform public.cancel_store_order(so.id, v_reason);
  v_msg := case when v_refund > 0 and x.payment_option = 'pay_later' then format('Order %s cancelled. Invoice credited with %s.', coalesce(so.external_order_name, so.order_number), public.ds_order_usd(v_refund))
                when v_refund > 0 then format('Order %s cancelled. %s returned to your wallet.', coalesce(so.external_order_name, so.order_number), public.ds_order_usd(v_refund))
                else format('Order %s cancelled. Nothing was charged.', coalesce(so.external_order_name, so.order_number)) end;
  update public.dropship_order_intake
     set cancel_state = 'accepted', cancel_message = v_msg, refunded_cents = refunded_cents + v_refund, credit_document_id = coalesce(v_cn_id, credit_document_id), updated_at = now()
   where store_order_id = so.id;
  perform public.ds_order_event(so.id, so.org_id, 'cancel_accepted', 'Cancelled', v_msg, nullif(v_refund, 0));
  if v_refund > 0 then perform public.ds_order_event(so.id, so.org_id, 'refunded', case when x.payment_option = 'pay_later' then 'Invoice credited' else 'Refunded to your wallet' end, v_msg, v_refund); end if;
  perform public.ds_order_channel_task(so.id, so.org_id, so.channel, case when p_source = 'store' then 'accept_cancellation' else 'release_fulfillment' end, jsonb_build_object('reason', v_reason));
  perform write_audit('ds_order.cancelled', 'store_orders', so.id::text,
    jsonb_build_object('org_id', so.org_id, 'source', p_source, 'reason', v_reason, 'refund_cents', v_refund, 'credit_note', v_cn_no, 'journal_id', v_j));
  return jsonb_build_object('ok', true, 'accepted', true, 'store_order_id', so.id, 'order_number', so.order_number, 'refund_cents', v_refund, 'credit_note', v_cn_no, 'message', v_msg);
end $$;

create or replace function public.ds10_refund_execute(p_case uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c public.dropship_cases;
  so public.store_orders;
  x public.dropship_order_intake;
  h public.escrow_holds;
  inv public.documents;
  v_amt bigint;
  v_rem bigint;
  v_dest text;
  v_j uuid;
  v_cn uuid;
  v_div uuid := division_id_of('DS');
  v_label text;
  v_msg text;
  v_res jsonb;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  select * into c from public.dropship_cases where id = p_case for update;
  if c.id is null then raise exception 'NOT_FOUND: This case was not found.'; end if;
  if c.status in ('refunded', 'reshipped', 'rejected', 'closed') then raise exception 'CASE_CLOSED: This case is already decided.'; end if;
  v_amt := c.refund_cents;
  if v_amt is null or v_amt <= 0 then raise exception 'INVALID_AMOUNT: Enter the refund amount.'; end if;
  select * into so from public.store_orders where id = c.store_order_id for update;
  select * into x from public.dropship_order_intake where store_order_id = so.id for update;
  if v_amt > public.ds10_refund_cap(so.id) then
    raise exception 'REFUND_TOO_HIGH: The refund can be at most %, what was paid for this order and not refunded yet.', ds_order_usd(public.ds10_refund_cap(so.id));
  end if;
  v_label := case c.kind when 'lost' then 'lost parcel claim' when 'damaged' then 'damaged parcel claim' else 'return' end;

  h := public.ds10_open_hold(so.id);
  if h.id is not null then
    v_rem := h.amount_cents - h.released_cents - h.refunded_cents;
    if v_amt >= v_rem then
      v_amt := v_rem;
      v_res := public.execute_escrow_action_internal(h.id, 'refund', v_amt, 'Dropship ' || v_label || ' ' || c.code, auth.uid(), 'wallet');
      select id into v_j from public.journals where idempotency_key = 'escrow-ref:' || h.id::text || ':' || (v_res ->> 'refunded_cents');
      v_dest := 'protection';
      v_cn := nullif(v_res ->> 'credit_note_id', '')::uuid;
    else
      perform public.execute_escrow_action_internal(h.id, 'release', v_rem, 'Released to settle ' || v_label || ' ' || c.code || ' (part refund follows)', auth.uid(), 'wallet');
      select * into x from public.dropship_order_intake where store_order_id = so.id;
    end if;
  end if;

  if v_dest is null then
    select * into inv from public.documents
     where id = coalesce(x.invoice_id, (select e.invoice_id from public.escrow_holds e where e.id = so.escrow_hold_id));
    if inv.id is null then raise exception 'NO_INVOICE: This order has no invoice to credit yet.'; end if;
    v_dest := case when x.payment_option = 'pay_later' and coalesce(inv.paid_cents, 0) < inv.amount_cents then 'invoice' else 'wallet' end;
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(v_amt, coalesce(inv.subtotal_cents, greatest(0::bigint, coalesce(inv.amount_cents, 0) - coalesce(inv.vat_cents, 0))), coalesce(inv.vat_cents, 0)) s;
    v_entries := jsonb_build_array(
      jsonb_build_object('account', refunds_account('USD'), 'debit', v_sub, 'credit', 0)
    );
    if v_vat > 0 then
      v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', v_vat, 'credit', 0));
    end if;
    v_entries := v_entries || jsonb_build_array(
      case when v_dest = 'wallet'
        then jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_amt, 'org', so.org_id)
        else jsonb_build_object('account', receivable_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_amt, 'org', so.org_id) end
    );
    v_j := post_journal('Dropship ' || v_label || ' ' || c.code || ' · order ' || so.order_number || ' · ' || case when v_dest = 'wallet' then 'refund to wallet' else 'invoice credited' end,
      v_entries, 'ds10-refund:' || c.id::text, 'refunds', 'store_order', so.id);
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    v_cn := public.ds10_credit_note(so.id, inv.id, v_amt, initcap(v_label) || ' ' || c.code, v_dest, c.code);
    if v_dest = 'invoice' then
      update public.documents set paid_cents = least(amount_cents, coalesce(paid_cents, 0) + v_amt),
             status = case when coalesce(paid_cents, 0) + v_amt >= amount_cents then 'paid' else status end,
             data = coalesce(data, '{}'::jsonb) || jsonb_build_object('credited_by', (select number from public.documents where id = v_cn))
       where id = inv.id;
    end if;
  end if;

  update public.dropship_order_intake set refunded_cents = refunded_cents + v_amt, updated_at = now() where store_order_id = so.id;
  update public.dropship_cases
     set status = 'refunded', outcome = 'refund', refund_cents = v_amt, refund_destination = v_dest, refund_journal_id = v_j,
         credit_document_id = coalesce(v_cn, credit_document_id), decided_at = coalesce(decided_at, now()), updated_at = now()
   where id = c.id;
  v_msg := format('%s refunded %s for order %s (%s %s).', ds_order_usd(v_amt),
                  case v_dest when 'invoice' then 'against your invoice' else 'to your wallet' end,
                  coalesce(so.external_order_name, so.order_number), v_label, c.code);
  perform public.ds10_case_step(c.id, 'refunded', v_msg);
  perform public.ds_order_event(so.id, so.org_id, 'refunded', case when v_dest = 'invoice' then 'Invoice credited' else 'Refunded to your wallet' end, v_msg, v_amt);
  perform public.ds10_ticket_reply(c.ticket_id, v_msg || coalesce(' ' || c.outcome_message, ''), true);
  perform public.ds10_notify(so.org_id, 'Refund for order ' || coalesce(so.external_order_name, so.order_number), v_msg, '/account/dropship/orders/' || so.id::text);
  perform write_audit('ds_case.refunded', 'dropship_cases', c.id::text,
    jsonb_build_object('org_id', so.org_id, 'code', c.code, 'amount_cents', v_amt, 'destination', v_dest, 'journal_id', v_j,
                       'credit_note_id', v_cn, 'finance_approval_id', c.finance_approval_id));
  return jsonb_build_object('ok', true, 'code', c.code, 'status', 'refunded', 'refund_cents', v_amt, 'destination', v_dest,
    'credit_note', (select number from public.documents where id = v_cn), 'message', v_msg);
end $$;

create or replace function public.ds10_reweigh_decide(p_so uuid, p_decision text) returns jsonb
language plpgsql security definer set search_path = public as $$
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
    select * into v_vat from public.compute_uae_vat(v_entity, so.org_id, v_sub);
    v_amt := v_vat.total_cents;
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || so.org_id, 'USD')));
    if wallet_balance(so.org_id, 'USD') < v_amt then
      raise exception 'WALLET_INSUFFICIENT: The merchant''s wallet has % and the re-weigh charge is %. Try again after a top-up.', ds_order_usd(wallet_balance(so.org_id, 'USD')), ds_order_usd(v_amt);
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
end $$;

create or replace function public.ds10_reweigh_dispute_decide(p_reweigh uuid, p_refund boolean, p_answer text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.dropship_reweighs;
  so public.store_orders;
  inv public.documents;
  v_ans text := btrim(coalesce(p_answer, ''));
  v_j uuid;
  v_cn uuid;
  v_div uuid := division_id_of('DS');
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  if not public.ds10_staff_edit() then raise exception 'FORBIDDEN: Support or Dropship editors decide re-weigh disputes.'; end if;
  if length(v_ans) < 5 or length(v_ans) > 600 then raise exception 'INVALID_INPUT: Write the answer for the merchant (5 to 600 characters).'; end if;
  select * into r from public.dropship_reweighs where id = p_reweigh for update;
  if r.id is null or r.dispute_state is distinct from 'open' then raise exception 'NOT_OPEN: This dispute is not open.'; end if;
  select * into so from public.store_orders where id = r.store_order_id;
  if p_refund then
    if r.amount_cents > public.ds10_approval_limit_cents() then raise exception 'NEEDS_FINANCE: Refunds above US$1,000 go through Finance.'; end if;
    select * into inv from public.documents where id = r.invoice_id;
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(r.amount_cents, coalesce(inv.subtotal_cents, greatest(0::bigint, coalesce(inv.amount_cents, 0) - coalesce(inv.vat_cents, 0))), coalesce(inv.vat_cents, 0)) s;
    v_entries := jsonb_build_array(
      jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', v_sub, 'credit', 0)
    );
    if v_vat > 0 then
      v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', v_vat, 'credit', 0));
    end if;
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', wallet_account(r.org_id, 'USD'), 'debit', 0, 'credit', r.amount_cents, 'org', r.org_id)
    );
    v_j := post_journal('Dropship re-weigh refund · order ' || so.order_number,
      v_entries, 'ds10-reweigh-refund:' || r.id::text, 'refunds', 'store_order', so.id);
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    v_cn := public.ds10_credit_note(so.id, r.invoice_id, r.amount_cents, 'Re-weigh dispute accepted', 'wallet', 'reweigh');
    update public.dropship_reweighs set dispute_state = 'refunded', refund_cents = amount_cents, credit_document_id = v_cn, refund_journal_id = v_j,
           dispute_answer = v_ans, dispute_decided_at = now(), updated_at = now() where id = r.id;
    perform public.ds_order_event(so.id, so.org_id, 'refunded', 'Re-weigh refunded to your wallet', v_ans, r.amount_cents);
  else
    update public.dropship_reweighs set dispute_state = 'rejected', dispute_answer = v_ans, dispute_decided_at = now(), updated_at = now() where id = r.id;
  end if;
  perform public.ds10_notify(r.org_id, 'Re-weigh dispute on order ' || coalesce(so.external_order_name, so.order_number) || ': ' || case when p_refund then 'refunded' else 'not accepted' end,
    v_ans, '/account/dropship/orders/' || so.id::text);
  perform write_audit('ds_reweigh.dispute_' || case when p_refund then 'refunded' else 'rejected' end, 'dropship_reweighs', r.id::text,
    jsonb_build_object('org_id', r.org_id, 'store_order_id', so.id, 'journal_id', v_j, 'credit_note_id', v_cn));
  return jsonb_build_object('ok', true, 'state', case when p_refund then 'refunded' else 'rejected' end,
    'credit_note', (select number from public.documents where id = v_cn));
end $$;

create or replace function public.ds_billing_charge(p_org uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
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

  select * into v_vat from public.compute_uae_vat(v_entity, p_org, p.price_cents);
  v_total := v_vat.total_cents;

  perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || p_org, 'USD')));
  v_avail := wallet_balance(p_org, 'USD');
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
end $$;

create or replace function public.generate_dropship_weekly_statement(
  p_org uuid, p_from timestamp with time zone default (now() - '7 days'::interval), p_to timestamp with time zone default now()
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_div uuid := division_id_of('DS');
  v_entity uuid := current_legal_entity_id(coalesce(p_to, now()));
  v_items jsonb := '[]'::jsonb;
  v_samples jsonb := '[]'::jsonb;
  v_total bigint := 0;
  v_unpaid bigint := 0;
  v_credits jsonb := '[]'::jsonb;
  v_credit_total bigint := 0;
  cn record;
  v_stmt_id uuid;
  v_stmt_no text;
  v_prev_amount bigint;
  v_prev_data jsonb;
  d record;
  s record;
begin
  if auth.uid() is not null and not (p_org in (select my_org_ids()) or (is_staff() and can('finance', 'view'))) then
    raise exception 'FORBIDDEN';
  end if;

  for d in
    select id, number, order_id, subtotal_cents, vat_cents, vat_label, amount_cents, paid_cents, currency, status, due_at, created_at
      from public.documents
     where org_id = p_org and division_id = v_div and doc_type = 'commercial_invoice'
       and coalesce(status, '') not in ('void', 'cancelled') and created_at >= p_from and created_at <= p_to
     order by created_at asc, id asc
  loop
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'invoice_id', d.id, 'number', d.number, 'order_id', d.order_id,
      'subtotal_cents', d.subtotal_cents, 'vat_cents', coalesce(d.vat_cents, 0), 'vat_label', d.vat_label,
      'amount_cents', d.amount_cents, 'paid_cents', d.paid_cents, 'balance_cents', greatest(0, d.amount_cents - d.paid_cents),
      'currency', d.currency, 'status', d.status, 'due_at', d.due_at, 'issued_at', d.created_at
    ));
    v_total := v_total + coalesce(d.amount_cents, 0);
    v_unpaid := v_unpaid + greatest(0, coalesce(d.amount_cents, 0) - coalesce(d.paid_cents, 0));
  end loop;

  for s in
    select so.id, so.order_number, so.destination_country::text as destination_country, so.shipping_method, so.incoterm,
           so.product_cents, so.processing_cents, so.shipping_cents, so.duties_cents,
           so.subtotal_cents, so.vat_cents, so.vat_label, so.total_cents, so.created_at,
           soi.model_no, soi.title_snapshot, soi.variant_label, coalesce(soi.qty, 1) as qty
      from public.store_orders so
      left join lateral (
        select i.model_no, i.title_snapshot, i.variant_label, i.qty
          from public.store_order_items i where i.store_order_id = so.id order by i.created_at asc limit 1
      ) soi on true
     where so.org_id = p_org and so.kind = 'sample' and so.payment_state = 'paid' and so.cancelled_at is null
       and so.created_at >= p_from and so.created_at <= p_to
     order by so.created_at asc, so.id asc
  loop
    v_samples := v_samples || jsonb_build_array(jsonb_build_object(
      'store_order_id', s.id, 'order_number', s.order_number, 'model_no', s.model_no, 'title', s.title_snapshot,
      'variant_label', s.variant_label, 'qty', s.qty, 'destination_country', s.destination_country,
      'shipping_method', s.shipping_method, 'incoterm', s.incoterm, 'product_cents', s.product_cents,
      'processing_cents', s.processing_cents, 'shipping_cents', s.shipping_cents, 'duties_cents', s.duties_cents,
      'subtotal_cents', s.subtotal_cents, 'vat_cents', coalesce(s.vat_cents, 0), 'vat_label', s.vat_label,
      'total_cents', s.total_cents, 'paid_cents', s.total_cents, 'paid_via', 'wallet', 'created_at', s.created_at
    ));
    v_total := v_total + coalesce(s.total_cents, 0);
  end loop;

  for cn in
    select c.id, c.number, c.subtotal_cents, c.vat_cents, c.amount_cents, c.currency, c.created_at, c.original_document_id, o.number as invoice_number
      from public.documents c left join public.documents o on o.id = c.original_document_id
     where c.org_id = p_org and c.division_id = v_div and c.doc_type = 'credit_note'
       and coalesce(c.status, '') not in ('void', 'cancelled') and c.created_at >= p_from and c.created_at <= p_to
     order by c.created_at asc, c.id asc
  loop
    v_credits := v_credits || jsonb_build_array(jsonb_build_object(
      'credit_note_id', cn.id, 'number', cn.number, 'invoice_number', cn.invoice_number,
      'original_document_id', cn.original_document_id,
      'subtotal_cents', cn.subtotal_cents, 'vat_cents', coalesce(cn.vat_cents, 0),
      'amount_cents', cn.amount_cents, 'currency', cn.currency, 'issued_at', cn.created_at
    ));
    v_credit_total := v_credit_total + coalesce(cn.amount_cents, 0);
  end loop;
  v_total := v_total - v_credit_total;

  v_stmt_no := 'STMT-DS-' || to_char(p_to at time zone 'UTC', 'YYYYMMDD') || '-' || substr(replace(p_org::text, '-', ''), 1, 6);

  select id, amount_cents, data into v_stmt_id, v_prev_amount, v_prev_data
    from public.documents where org_id = p_org and doc_type = 'statement' and number = v_stmt_no limit 1;

  if v_stmt_id is not null then
    if coalesce(v_prev_amount, -1) = v_total
       and coalesce((v_prev_data ->> 'invoice_count')::int, -1) = jsonb_array_length(v_items)
       and coalesce((v_prev_data ->> 'sample_count')::int, -1) = jsonb_array_length(v_samples)
       and coalesce((v_prev_data ->> 'credit_note_count')::int, 0) = jsonb_array_length(v_credits) then
      return jsonb_build_object(
        'statement_id', v_stmt_id, 'number', v_stmt_no, 'legal_entity_id', v_entity,
        'invoice_count', jsonb_array_length(v_items), 'sample_count', jsonb_array_length(v_samples),
        'total_cents', v_total, 'unpaid_cents', v_unpaid, 'repeated', true
      );
    end if;

    update public.documents
       set legal_entity_id = coalesce(legal_entity_id, v_entity),
           amount_cents = v_total,
           paid_cents = greatest(0, v_total - v_unpaid),
           status = case when v_unpaid = 0 then 'paid' else 'awaiting_payment' end,
           data = coalesce(v_prev_data, '{}'::jsonb) || jsonb_build_object(
             'service', 'dropship', 'period_from', p_from, 'period_to', p_to,
             'invoice_count', jsonb_array_length(v_items), 'sample_count', jsonb_array_length(v_samples),
             'total_cents', v_total, 'paid_cents', greatest(0, v_total - v_unpaid), 'unpaid_cents', v_unpaid,
             'invoices', v_items, 'sample_orders', v_samples,
             'credit_note_count', jsonb_array_length(v_credits), 'credit_notes_cents', v_credit_total, 'credit_notes', v_credits
           )
     where id = v_stmt_id;
    delete from public.invoice_lines where document_id = v_stmt_id;
  else
    insert into public.documents (org_id, division_id, legal_entity_id, doc_type, number, amount_cents, paid_cents, currency, status, data)
    values (
      p_org, v_div, v_entity, 'statement', v_stmt_no, v_total, greatest(0, v_total - v_unpaid), 'USD',
      case when v_unpaid = 0 then 'paid' else 'awaiting_payment' end,
      jsonb_build_object(
        'service', 'dropship', 'period_from', p_from, 'period_to', p_to,
        'invoice_count', jsonb_array_length(v_items), 'sample_count', jsonb_array_length(v_samples),
        'total_cents', v_total, 'paid_cents', greatest(0, v_total - v_unpaid), 'unpaid_cents', v_unpaid,
        'invoices', v_items, 'sample_orders', v_samples,
        'credit_note_count', jsonb_array_length(v_credits), 'credit_notes_cents', v_credit_total, 'credit_notes', v_credits
      )
    )
    returning id into v_stmt_id;
  end if;

  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  select v_stmt_id, 'dropship',
         'Dropship shipment invoice ' || (inv ->> 'number') || ' (' || coalesce(inv ->> 'status', 'issued') || ')',
         1, coalesce((inv ->> 'amount_cents')::bigint, 0), coalesce((inv ->> 'amount_cents')::bigint, 0), 'document', inv ->> 'invoice_id'
    from jsonb_array_elements(v_items) inv;

  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  select v_stmt_id, 'dropship',
         btrim(
           'Sample order ' || (smp ->> 'order_number')
           || case when coalesce(smp ->> 'model_no', '') <> '' then ' · ' || (smp ->> 'model_no') else '' end
           || case when coalesce(smp ->> 'title', '') <> '' then ' ' || (smp ->> 'title') else '' end
           || case when coalesce(smp ->> 'variant_label', '') <> '' then ' (' || (smp ->> 'variant_label') || ')' else '' end
           || ' · ' || coalesce(smp ->> 'destination_country', '') || ' ' || coalesce(smp ->> 'incoterm', 'DDP')
           || case when coalesce((smp ->> 'vat_cents')::bigint, 0) > 0 then ' · incl. UAE VAT' else '' end
           || ' (Paid via Wallet)'
         ),
         greatest(1, coalesce((smp ->> 'qty')::numeric, 1)),
         case when greatest(1, coalesce((smp ->> 'qty')::int, 1)) > 0
           then round(coalesce((smp ->> 'total_cents')::numeric, 0) / greatest(1, coalesce((smp ->> 'qty')::numeric, 1)))::bigint
           else coalesce((smp ->> 'total_cents')::bigint, 0) end,
         coalesce((smp ->> 'total_cents')::bigint, 0), 'store_order', smp ->> 'store_order_id'
    from jsonb_array_elements(v_samples) smp;

  insert into public.invoice_lines (document_id, service, description, qty, unit_cents, amount_cents, ref_type, ref_id)
  select v_stmt_id, 'dropship',
         'Credit note ' || (c ->> 'number') || coalesce(' (for invoice ' || (c ->> 'invoice_number') || ')', ''),
         1, - coalesce((c ->> 'amount_cents')::bigint, 0), - coalesce((c ->> 'amount_cents')::bigint, 0), 'document', c ->> 'credit_note_id'
    from jsonb_array_elements(v_credits) c;

  return jsonb_build_object(
    'statement_id', v_stmt_id, 'number', v_stmt_no, 'legal_entity_id', v_entity,
    'invoice_count', jsonb_array_length(v_items), 'sample_count', jsonb_array_length(v_samples),
    'credit_note_count', jsonb_array_length(v_credits), 'credit_notes_cents', v_credit_total,
    'total_cents', v_total, 'unpaid_cents', v_unpaid
  );
end $$;

-- ───────── 9. Division Report (ex-VAT revenue so UAE Output VAT is never counted as revenue) ─────────
create or replace function public.division_report(
  p_from timestamp with time zone default null, p_to timestamp with time zone default null, p_include_test boolean default false
) returns table(
  line text, division_code text, division_name text, sort_order integer,
  revenue_by_currency jsonb, revenue_converted_minor bigint,
  orders_count integer, orders_by_currency jsonb, orders_converted_minor bigint,
  open_work integer, open_detail jsonb,
  pipeline_count integer, pipeline_by_currency jsonb, pipeline_converted_minor bigint,
  deposits_by_currency jsonb, deposits_converted_minor bigint
)
language plpgsql stable security definer set search_path = public as $$
declare v_cur text := current_platform_currency();
begin
  if not (can('finance', 'view') or can('dashboard', 'view')) then raise exception 'FORBIDDEN'; end if;
  return query
  with rev_raw as (
    select case when j.division_id is not null then 'division' when j.report_line = 'advertising' then 'advertising' else 'company' end as ln,
           j.division_id as div, la.currency::text as cur, (le.credit_cents - le.debit_cents)::bigint as amt
      from ledger_entries le join ledger_accounts la on la.id = le.account_id and la.kind = 'revenue' join journals j on j.id = le.journal_id
     where (p_include_test or not j.is_seed) and (p_from is null or j.created_at >= p_from) and (p_to is null or j.created_at < p_to)
       and coalesce(j.idempotency_key, '') !~ '^(pi|poolpi|doc-ar):'
       and not (j.ref_type = 'document' and exists (select 1 from documents x where x.id = j.ref_id and x.doc_type = 'proforma_invoice'))
    union all
    select case when d.division_id is not null then 'division' else 'company' end, d.division_id, coalesce(d.currency, 'USD')::text,
           (case d.doc_type when 'credit_note' then -1 else 1 end * coalesce(d.subtotal_cents, greatest(0::bigint, coalesce(d.amount_cents, 0) - coalesce(d.vat_cents, 0)), 0))::bigint
      from documents d
     where d.doc_type in ('commercial_invoice', 'credit_note') and coalesce(d.status, '') not in ('void', 'cancelled')
       and (p_include_test or not d.is_seed) and (p_from is null or d.created_at >= p_from) and (p_to is null or d.created_at < p_to)),
  rev as (select r.ln, r.div, r.cur, sum(r.amt)::bigint as net from rev_raw r group by 1, 2, 3),
  pipe as (
    select d.division_id as div, coalesce(d.currency, 'USD')::text as cur, count(*)::int as n, sum(coalesce(d.amount_cents, 0) - coalesce(d.paid_cents, 0))::bigint as v
      from documents d
     where d.doc_type = 'proforma_invoice' and coalesce(d.status, '') not in ('void', 'cancelled', 'invoiced')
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
end $$;
