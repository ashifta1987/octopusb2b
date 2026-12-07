-- Undo 288: removes the box-size rate-card quote. quote_carrier_rates (weight only) is untouched.
drop function if exists public.quote_carrier_rates_boxed(text, text, integer, integer, numeric, numeric, numeric);
