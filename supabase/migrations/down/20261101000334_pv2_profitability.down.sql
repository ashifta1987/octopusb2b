-- Down for 20261101000334_pv2_profitability.sql

drop function if exists public.pricing_profitability_report(date, date, jsonb);
drop function if exists public.pricing_check_quote_loss_flag(text, uuid);
drop function if exists public._pricing_eval_quote_loss_flag(text, uuid);

delete from public.pricing_governed_tables where table_name = 'operating_expenses';

drop trigger if exists trg_guard_operating_expenses on public.operating_expenses;
drop table if exists public.operating_expenses;
