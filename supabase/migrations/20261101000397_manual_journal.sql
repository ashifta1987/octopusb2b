-- Back Office › Accounts › Ledger — "New journal entry" (manual journal), 12 Dec 2026.
--
-- Why a wrapper and not a grant on post_journal: post_journal is the posting engine every money path calls, and it
-- carries no permission check of its own — it is private (postgres / service_role) on purpose. Granting it to
-- `authenticated` would let any signed-in staff account post anything to any account. This function is the one
-- narrow door for a hand-written journal: Finance approvers only, both sides of every line checked, and an audit
-- row naming who posted it.
--
-- Balance itself is NOT re-checked here: post_journal already raises LEDGER_UNBALANCED unless debits equal credits
-- within each currency, and rejects an empty journal. Leaving that where it is keeps one rule in one place.
--
-- Additive: no existing function, table or RLS policy is changed.

create or replace function public.office_post_manual_journal(p_memo text, p_entries jsonb, p_ref text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_journal uuid;
  v_lines int;
  v_total bigint;
begin
  -- Manual journals sit above the ordinary create permission: they bypass every posting path that normally carries
  -- its own maker-checker, so they need an approver.
  if not (auth.role() = 'service_role' or can('finance', 'approve')) then raise exception 'FORBIDDEN'; end if;
  if coalesce(btrim(p_memo), '') = '' then raise exception 'MEMO_REQUIRED'; end if;
  if jsonb_typeof(p_entries) is distinct from 'array' then raise exception 'BAD_ENTRIES'; end if;

  select count(*) into v_lines from jsonb_array_elements(p_entries);
  if v_lines < 2 then raise exception 'NEEDS_TWO_LINES'; end if;
  if v_lines > 40 then raise exception 'TOO_MANY_LINES'; end if;

  -- Every account must exist. post_journal would silently skip an unknown id when balancing (its join drops the
  -- row) and then insert a ledger_entries row that no report can classify, so it is checked here instead.
  if exists (
    select 1 from jsonb_array_elements(p_entries) x
    where nullif(x ->> 'account', '') is null
       or not exists (select 1 from public.ledger_accounts la where la.id = (x ->> 'account')::uuid)
  ) then raise exception 'UNKNOWN_ACCOUNT'; end if;

  -- One side per line, never negative: a negative debit would balance against a negative credit and pass.
  if exists (
    select 1 from jsonb_array_elements(p_entries) x
    where coalesce((x ->> 'debit')::bigint, 0) < 0
       or coalesce((x ->> 'credit')::bigint, 0) < 0
       or (coalesce((x ->> 'debit')::bigint, 0) > 0 and coalesce((x ->> 'credit')::bigint, 0) > 0)
       or (coalesce((x ->> 'debit')::bigint, 0) = 0 and coalesce((x ->> 'credit')::bigint, 0) = 0)
  ) then raise exception 'BAD_LINE'; end if;

  select coalesce(sum((x ->> 'debit')::bigint), 0) into v_total from jsonb_array_elements(p_entries) x;

  v_journal := public.post_journal(
    btrim(p_memo) || coalesce(' · ' || nullif(btrim(p_ref), ''), ''),
    p_entries,
    null,
    'manual',
    'manual_journal',
    null
  );

  perform public.audit('ledger.manual_journal', null, 'finance', 'journal', v_journal::text, null,
    jsonb_build_object('memo', btrim(p_memo), 'reference', nullif(btrim(p_ref), ''), 'lines', v_lines, 'total_cents', v_total));

  return v_journal;
end $$;

-- Migration 278 rule: a new function is private unless its own migration grants it.
revoke all on function public.office_post_manual_journal(text, jsonb, text) from public, anon;
grant execute on function public.office_post_manual_journal(text, jsonb, text) to authenticated, service_role;
