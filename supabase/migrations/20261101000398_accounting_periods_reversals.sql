-- 398 · Finance & Accounting Phase 1 — accounting periods, closed-period enforcement and journal reversals.
--
-- WHAT THIS DOES NOT DO, on purpose: it does not create a second ledger. Octopus already has a working double-entry
-- ledger (ledger_accounts / journals / ledger_entries / post_journal) and most of what a Phase 1 brief asks for is
-- already enforced there:
--   · balanced debits and credits per currency, in one transaction  → post_journal raises LEDGER_UNBALANCED
--   · one side per line                                             → ledger_entries_check
--   · fixed-precision money                                         → *_cents bigint
--   · duplicate automated postings                                  → journals.idempotency_key UNIQUE + early return
--   · no direct edits or deletes after posting                      → `authenticated` holds SELECT only; every write
--                                                                      goes through a SECURITY DEFINER function
-- This migration adds only the three things that genuinely did not exist: periods, period enforcement, reversals.
--
-- Additive: no existing RLS policy is altered or dropped, no table or column is removed. post_journal is replaced,
-- behind a drift guard, with the SAME body plus one period check.

-- ───────────────────────── A. accounting periods ─────────────────────────

create table if not exists public.accounting_periods (
  id uuid primary key default gen_random_uuid(),
  legal_entity_id uuid not null references public.legal_entities(id),
  label text not null,
  starts_on date not null,
  ends_on date not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  closed_at timestamptz,
  closed_by uuid,
  reopened_at timestamptz,
  reopened_by uuid,
  reopen_reason text,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  constraint accounting_periods_range_ck check (ends_on >= starts_on),
  constraint accounting_periods_entity_start_key unique (legal_entity_id, starts_on)
);

create index if not exists accounting_periods_entity_idx on public.accounting_periods (legal_entity_id, starts_on desc);

-- Two periods of one entity may not overlap, or "which period is this date in" has no answer. A trigger rather than
-- an exclusion constraint so no extension (btree_gist) is required.
create or replace function public.accounting_period_no_overlap() returns trigger
language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.legal_entity_id::text,398));
  if exists (
    select 1 from public.accounting_periods p
    where p.legal_entity_id = new.legal_entity_id
      and p.id is distinct from new.id
      and daterange(p.starts_on, p.ends_on, '[]') && daterange(new.starts_on, new.ends_on, '[]')
  ) then
    raise exception 'PERIOD_OVERLAPS: this entity already has a period covering % to %', new.starts_on, new.ends_on;
  end if;
  return new;
end $$;

drop trigger if exists trg_accounting_period_no_overlap on public.accounting_periods;
create trigger trg_accounting_period_no_overlap
  before insert or update of legal_entity_id, starts_on, ends_on on public.accounting_periods
  for each row execute function public.accounting_period_no_overlap();

alter table public.accounting_periods enable row level security;

-- New table, new policy: nothing existing is touched. Finance viewers read; every write goes through the functions
-- below, never straight to the table.
drop policy if exists ap_read on public.accounting_periods;
create policy ap_read on public.accounting_periods for select to authenticated
  using (can('finance', 'view'));

revoke all on table public.accounting_periods from public, anon;
grant select on table public.accounting_periods to authenticated;

-- ───────────────────────── B. entity and reversal columns on journals ─────────────────────────

-- The ledger carried a division but never a legal entity, so a period (which belongs to an entity) had nothing to
-- match on. Backfilled from the entity that was current when each journal was written.
alter table public.journals add column if not exists legal_entity_id uuid references public.legal_entities(id);
alter table public.journals add column if not exists reversal_of uuid references public.journals(id);

update public.journals set legal_entity_id = public.current_legal_entity_id(created_at)
  where legal_entity_id is null;

create index if not exists journals_legal_entity_idx on public.journals (legal_entity_id, created_at desc);
-- A journal may be reversed once. The partial unique index is what makes that true under concurrency.
create unique index if not exists journals_reversal_of_key on public.journals (reversal_of) where reversal_of is not null;

create or replace function public.stamp_journal_entity() returns trigger
language plpgsql as $$
begin
  if new.legal_entity_id is null then
    new.legal_entity_id := public.current_legal_entity_id(coalesce(new.created_at, now()));
  end if;
  return new;
end $$;

drop trigger if exists trg_stamp_journal_entity on public.journals;
create trigger trg_stamp_journal_entity before insert on public.journals
  for each row execute function public.stamp_journal_entity();

-- ───────────────────────── C. period lookup and enforcement ─────────────────────────

-- 'open', 'closed', or null when no period covers that date for that entity.
create or replace function public.period_status(p_entity uuid, p_on date) returns text
language sql stable security definer set search_path = public as $$
  select p.status from public.accounting_periods p
  where p.legal_entity_id = p_entity and p_on between p.starts_on and p.ends_on
  limit 1;
$$;

/**
 * Raises when the date falls in a CLOSED period. Deliberately FAILS OPEN when no period covers the date: until
 * Finance actually defines periods, every posting path behaves exactly as it did before this migration. That is the
 * "keep the rule inactive until its setting is explicit" principle — switching it on is creating a period and
 * closing it, not deploying code.
 */
create or replace function public.assert_period_open(p_entity uuid, p_on date) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock_shared(hashtextextended(p_entity::text,398));
  if public.period_status(p_entity, p_on) = 'closed' then
    raise exception 'PERIOD_CLOSED: % is in a closed accounting period', p_on using errcode = 'P0001';
  end if;
end $$;

-- ───────────────────────── D. post_journal: the same function, plus the period check ─────────────────────────

-- Guard, in the style of 375 but without a guessed hash: the "already applied" state is detected by what the
-- function contains, not by a second md5 nobody can compute before the first run.
do $guard$
declare
  v_def text := pg_get_functiondef('public.post_journal(text,jsonb,text,text,text,uuid)'::regprocedure);
begin
  if v_def like '%assert_period_open%' then
    raise notice 'post_journal already carries the period check; the CREATE OR REPLACE below is a no-op.';
  elsif md5(v_def) is distinct from 'ae6001fda96d652a0f5a4eb97a4cd9ad' then
    raise exception 'post_journal has drifted from the body this migration extends — review it before releasing';
  end if;
end;
$guard$;

create or replace function public.post_journal(p_memo text, p_entries jsonb, p_idem text DEFAULT NULL::text, p_stream text DEFAULT NULL::text, p_ref_type text DEFAULT NULL::text, p_ref_id uuid DEFAULT NULL::uuid)
returns uuid
language plpgsql security definer set search_path = 'public' as $function$
declare v_j uuid; e jsonb; v_bad text; v_total bigint; v_entity uuid;
begin
  if p_idem is not null then
    select id into v_j from journals where idempotency_key = p_idem;
    if v_j is not null then return v_j; end if;
  end if;
  -- 398: nothing may be posted into a closed period. No period defined for the date → unchanged behaviour.
  v_entity := current_legal_entity_id(now());
  perform assert_period_open(v_entity, (now() at time zone 'UTC')::date);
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

-- ───────────────────────── E. open / close / reopen ─────────────────────────

create or replace function public.open_accounting_period(p_entity uuid, p_label text, p_starts_on date, p_ends_on date)
returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if (auth.role() = 'service_role' or can('finance', 'approve')) is not true then raise exception 'FORBIDDEN'; end if;
  if coalesce(btrim(p_label), '') = '' then raise exception 'LABEL_REQUIRED'; end if;
  if p_ends_on < p_starts_on then raise exception 'BAD_RANGE'; end if;
  insert into public.accounting_periods(legal_entity_id, label, starts_on, ends_on)
  values (p_entity, btrim(p_label), p_starts_on, p_ends_on)
  returning id into v_id;
  perform audit('finance.period_open', null, 'finance', 'accounting_period', v_id::text, null,
    jsonb_build_object('entity', p_entity, 'label', btrim(p_label), 'starts_on', p_starts_on, 'ends_on', p_ends_on));
  return v_id;
end $$;

create or replace function public.close_accounting_period(p_period uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p public.accounting_periods;
begin
  if (auth.role() = 'service_role' or can('finance', 'approve')) is not true then raise exception 'FORBIDDEN'; end if;
  select * into p from public.accounting_periods where id = p_period for update;
  if p.id is null then raise exception 'PERIOD_NOT_FOUND'; end if;
  if p.status = 'closed' then raise exception 'PERIOD_ALREADY_CLOSED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p.legal_entity_id::text,398));
  update public.accounting_periods
     set status = 'closed', closed_at = now(), closed_by = auth.uid()
   where id = p_period;
  perform audit('finance.period_close', null, 'finance', 'accounting_period', p_period::text, null,
    jsonb_build_object('label', p.label, 'starts_on', p.starts_on, 'ends_on', p.ends_on));
end $$;

-- Reopening a closed period is the step an auditor asks about, so it needs a reason and is always audited.
create or replace function public.reopen_accounting_period(p_period uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare p public.accounting_periods;
begin
  if (auth.role() = 'service_role' or can('finance', 'approve')) is not true then raise exception 'FORBIDDEN'; end if;
  if length(coalesce(btrim(p_reason), '')) < 5 then raise exception 'REASON_REQUIRED'; end if;
  select * into p from public.accounting_periods where id = p_period for update;
  if p.id is null then raise exception 'PERIOD_NOT_FOUND'; end if;
  if p.status <> 'closed' then raise exception 'PERIOD_NOT_CLOSED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p.legal_entity_id::text,398));
  update public.accounting_periods
     set status = 'open', reopened_at = now(), reopened_by = auth.uid(), reopen_reason = btrim(p_reason)
   where id = p_period;
  perform audit('finance.period_reopen', null, 'finance', 'accounting_period', p_period::text,
    jsonb_build_object('status', 'closed'),
    jsonb_build_object('status', 'open', 'reason', btrim(p_reason), 'label', p.label));
end $$;

-- ───────────────────────── F. reversals ─────────────────────────

/**
 * Corrects a posted journal the only way a ledger allows: by posting its mirror and linking the two. The original
 * is never edited or deleted — it cannot be, since nothing but a definer function may write to these tables.
 * One reversal per journal (journals_reversal_of_key), and the reversal itself obeys closed periods.
 */
create or replace function public.reverse_journal(p_journal uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  j public.journals;
  v_entries jsonb;
  v_new uuid;
begin
  if (auth.role() = 'service_role' or can('finance', 'approve')) is not true then raise exception 'FORBIDDEN'; end if;
  if length(coalesce(btrim(p_reason), '')) < 5 then raise exception 'REASON_REQUIRED'; end if;

  select * into j from public.journals where id = p_journal for update;
  if j.id is null then raise exception 'JOURNAL_NOT_FOUND'; end if;
  if j.reversal_of is not null then raise exception 'ALREADY_A_REVERSAL: reverse the original instead'; end if;
  if exists (select 1 from public.journals r where r.reversal_of = p_journal) then raise exception 'ALREADY_REVERSED'; end if;

  -- the original's period must be open too: reversing inside a closed month would move a closed balance
  perform assert_period_open(coalesce(j.legal_entity_id, current_legal_entity_id(j.created_at)), (j.created_at at time zone 'UTC')::date);

  select jsonb_agg(jsonb_build_object('account', e.account_id, 'org', e.org_id,
                                      'debit', e.credit_cents, 'credit', e.debit_cents,
                                      'memo', 'Reversal · ' || coalesce(e.memo, j.memo)))
    into v_entries
    from public.ledger_entries e where e.journal_id = p_journal;
  if v_entries is null then raise exception 'JOURNAL_HAS_NO_ENTRIES'; end if;

  v_new := post_journal('Reversal of ' || coalesce(j.number, p_journal::text) || ' · ' || btrim(p_reason),
                        v_entries, 'reversal:' || p_journal::text, coalesce(j.stream, 'manual'), 'journal_reversal', p_journal);
  update public.journals set reversal_of = p_journal where id = v_new;

  perform audit('finance.journal_reverse', null, 'finance', 'journal', v_new::text, null,
    jsonb_build_object('reversal_of', p_journal, 'original_number', j.number, 'reason', btrim(p_reason)));
  return v_new;
end $$;

-- ───────────────────────── G. grants (migration 278 rule: private unless granted) ─────────────────────────

revoke all on function public.period_status(uuid, date) from public, anon;
revoke all on function public.assert_period_open(uuid, date) from public, anon;
revoke all on function public.open_accounting_period(uuid, text, date, date) from public, anon;
revoke all on function public.close_accounting_period(uuid) from public, anon;
revoke all on function public.reopen_accounting_period(uuid, text) from public, anon;
revoke all on function public.reverse_journal(uuid, text) from public, anon;

grant execute on function public.period_status(uuid, date) to authenticated, service_role;
grant execute on function public.open_accounting_period(uuid, text, date, date) to authenticated, service_role;
grant execute on function public.close_accounting_period(uuid) to authenticated, service_role;
grant execute on function public.reopen_accounting_period(uuid, text) to authenticated, service_role;
grant execute on function public.reverse_journal(uuid, text) to authenticated, service_role;
-- assert_period_open stays internal: it is called by definer functions, never by a session.
grant execute on function public.assert_period_open(uuid, date) to service_role;
