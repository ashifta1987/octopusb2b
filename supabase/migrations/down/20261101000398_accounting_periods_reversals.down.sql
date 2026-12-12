-- Down for 398. Restores post_journal to its pre-398 body (the one migration 397 and everything before it ran
-- against) and removes the period / reversal machinery. Journals already written keep their legal_entity_id and
-- reversal_of values harmlessly if the columns are kept; the columns are dropped here because 398 added them.
--
-- Reversal journals themselves are NOT deleted: they are ordinary posted journals and deleting them would unbalance
-- the ledger. Only the link column goes.

drop function if exists public.reverse_journal(uuid, text);
drop function if exists public.reopen_accounting_period(uuid, text);
drop function if exists public.close_accounting_period(uuid);
drop function if exists public.open_accounting_period(uuid, text, date, date);

create or replace function public.post_journal(p_memo text, p_entries jsonb, p_idem text DEFAULT NULL::text, p_stream text DEFAULT NULL::text, p_ref_type text DEFAULT NULL::text, p_ref_id uuid DEFAULT NULL::uuid)
returns uuid
language plpgsql security definer set search_path = 'public' as $function$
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

drop function if exists public.assert_period_open(uuid, date);
drop function if exists public.period_status(uuid, date);

drop trigger if exists trg_stamp_journal_entity on public.journals;
drop function if exists public.stamp_journal_entity();
drop index if exists public.journals_reversal_of_key;
drop index if exists public.journals_legal_entity_idx;
alter table public.journals drop column if exists reversal_of;
alter table public.journals drop column if exists legal_entity_id;

drop trigger if exists trg_accounting_period_no_overlap on public.accounting_periods;
drop function if exists public.accounting_period_no_overlap();
drop table if exists public.accounting_periods;
