-- Undo 293: HS suggestion audit + nomenclature removed. DATA LOST: suggestion provenance (codes already saved on items stay).
drop function if exists public.ds_hs_short_codes_report();
drop function if exists public.ds_hs_accept_suggestion(uuid, integer);
drop function if exists public.ds_hs_neighbours(text, text, uuid);
drop table if exists public.hs_suggestion_runs;
drop table if exists public.hs_nomenclature;
