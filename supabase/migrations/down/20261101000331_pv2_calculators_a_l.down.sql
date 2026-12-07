-- Down migration for 331 · Pricing v2 Calculators A–L

drop function if exists public.pricing_calc_consolidated_quote(jsonb);
drop function if exists public.pricing_calc_profitability(jsonb);
drop function if exists public.pricing_calc_ads_finance(jsonb);
drop function if exists public.pricing_calc_shipping(jsonb);
drop function if exists public.pricing_calc_warehouse(jsonb);
drop function if exists public.pricing_calc_dropship(jsonb);
drop function if exists public.pricing_calc_moq_pool(jsonb);
drop function if exists public.pricing_calc_turnkey(jsonb);
drop function if exists public.pricing_calc_branding(jsonb);
drop function if exists public.pricing_calc_sourcing(jsonb);
drop function if exists public.pricing_calc_rfq_sample(jsonb);
drop function if exists public.pricing_calc_membership(jsonb);

create or replace function public._pricing_compute_core(
  p_request jsonb,
  p_can_see_costs boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_calc_type text := lower(btrim(coalesce(nullif(p_request ->> 'calc_type', ''), nullif(p_request ->> 'calc_code', ''), nullif(p_request ->> 'calculator', ''), 'event')));
begin
  if v_calc_type in ('event', 'rate_lookup', 'charge_event') then
    return public._pricing_evaluate_charge_event(p_request, p_can_see_costs)
      || jsonb_build_object('calc_code', 'event', 'calculation_version', 1);
  end if;
  raise exception 'UNKNOWN_CALCULATOR: calculator % is not registered yet', v_calc_type;
end $$;

revoke all on function public._pricing_compute_core(jsonb, boolean) from public, anon, authenticated;
grant execute on function public._pricing_compute_core(jsonb, boolean) to service_role;

drop function if exists public._pricing_calc_l_consolidated_quote(jsonb, boolean);
drop function if exists public._pricing_calc_k_profitability(jsonb, boolean);
drop function if exists public._pricing_calc_j_ads_finance(jsonb, boolean);
drop function if exists public._pricing_calc_h_warehouse(jsonb, boolean);
drop function if exists public._pricing_calc_g_dropship(jsonb, boolean);
drop function if exists public._pricing_calc_i_shipping(jsonb, boolean);
drop function if exists public._pricing_calc_f_moq_pool(jsonb, boolean);
drop function if exists public._pricing_calc_e_turnkey(jsonb, boolean);
drop function if exists public._pricing_calc_d_branding(jsonb, boolean);
drop function if exists public._pricing_calc_c_sourcing(jsonb, boolean);
drop function if exists public._pricing_calc_b_rfq_sample(jsonb, boolean);
drop function if exists public._pricing_calc_a_membership(jsonb, boolean);
