-- 325.down · Revert Pricing v2 Readiness Registry & Live Readiness RPCs.

drop function if exists public.pricing_readiness_summary();
drop function if exists public.pricing_readiness_list(text, text, integer, integer);
drop function if exists public.pricing_readiness_counts(text);
drop function if exists public._pricing_live_registry_rows(text);
drop function if exists public._pricing_eval_source_row(text, text, text, text, text, text, text);

drop table if exists public.pricing_registry_sources;
drop table if exists public.pricing_registry_gaps;
drop table if exists public.pricing_registry;
