-- Down migration for 330 · Pricing v2 Core Engine

drop function if exists public.pricing_reaccept_quote_freeze(text, uuid, uuid);
drop function if exists public.pricing_freeze_from_calculation(uuid, text, uuid);
drop function if exists public.pricing_staff_quote(jsonb);
drop function if exists public.pricing_customer_quote(jsonb);
drop function if exists public.pricing_calculate(jsonb);
drop function if exists public._pricing_compute_core(jsonb, boolean);
drop function if exists public._pricing_evaluate_charge_event(jsonb, boolean);
drop function if exists public._pricing_apply_discounts(bigint, uuid, text, text, text, text, text, text, timestamptz, boolean, integer, integer, bigint, integer, text[]);
drop function if exists public._pricing_apply_bounds(bigint, text, uuid, text, text, text, text, text, text, timestamptz, boolean, bigint, bigint);
drop function if exists public._pricing_resolve_contract_rate(uuid, text, text, text, text, uuid, text, timestamptz, boolean);
drop function if exists public._pricing_is_row_effective(text, uuid, timestamptz, timestamptz, timestamptz, boolean);
drop function if exists public._pricing_scope_hash(jsonb);
drop function if exists public._pricing_json_hash(jsonb);
drop function if exists public._pricing_sanitize_customer_json(jsonb);
drop function if exists public._pricing_caller_context(uuid);

drop table if exists public.pricing_quote_acceptances;
drop view if exists public.my_pricing_calculations;
drop trigger if exists trg_guard_pricing_calculations on public.pricing_calculations;
drop function if exists public.guard_pricing_calculations();
drop table if exists public.pricing_calculations;

drop function if exists public.pricing_convert_time_rate(numeric, text, text, numeric);
drop function if exists public.pricing_box_volume_cbm(numeric, numeric, numeric, text);
drop function if exists public.pricing_convert_volume(numeric, text, text);
drop function if exists public.pricing_convert_length(numeric, text, text);
drop function if exists public.pricing_convert_weight(numeric, text, text);
