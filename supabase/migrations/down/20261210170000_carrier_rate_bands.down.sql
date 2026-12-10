-- Down for 20261210170000_carrier_rate_bands.sql
--
-- The forward migration only adds: one table, two indexes, one policy and one function.
-- Nothing that existed before it is altered, so undoing it is a clean drop.
--
-- Dropping the table destroys every uploaded band. Export first if any card has been
-- loaded:
--   \copy (select * from public.carrier_rate_bands) to 'carrier_rate_bands.csv' csv header

drop function if exists public.quote_carrier_bands(text, text, integer, numeric, numeric, numeric, integer);

drop policy if exists carrier_rate_bands_staff_read on public.carrier_rate_bands;

drop index if exists public.carrier_rate_bands_lookup_idx;
drop index if exists public.carrier_rate_bands_one_active_idx;

drop table if exists public.carrier_rate_bands;
