-- Reject incomplete or lossy cost bands before calculating or saving a Shopify price.
CREATE OR REPLACE FUNCTION public.ds_bands_problem(p_bands jsonb)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
declare
  v_n integer;
  v_prev_to bigint := 0;
  b jsonb;
  i integer := 0;
  v_from bigint; v_to bigint; v_mult integer; v_fixed bigint;
begin
  if p_bands is null or jsonb_typeof(p_bands) <> 'array' then return 'Add at least one cost band.'; end if;
  v_n := jsonb_array_length(p_bands);
  if v_n = 0 then return 'Add at least one cost band.'; end if;
  if v_n > 10 then return 'Use 10 cost bands or fewer.'; end if;
  for b in select value from jsonb_array_elements(p_bands) loop
    i := i + 1;
    if jsonb_typeof(b -> 'from_cents') is distinct from 'number' or jsonb_typeof(b -> 'multiplier_milli') is distinct from 'number'
       or jsonb_typeof(coalesce(b -> 'fixed_cents', '0'::jsonb)) is distinct from 'number'
       or (b ? 'to_cents' and jsonb_typeof(b -> 'to_cents') not in ('number', 'null')) then
      return format('Band %s: enter amounts as numbers.', i);
    end if;
    if exists (
      select 1 from jsonb_each(b) as field(k, val)
      where k in ('from_cents','to_cents','multiplier_milli','fixed_cents')
        and case when jsonb_typeof(val) = 'number' then
          (val::numeric <> trunc(val::numeric) or val::numeric < 0 or val::numeric >
            case when k = 'multiplier_milli' then 2147483647 else 9223372036854775807 end)
          else false end
    ) then
      return format('Band %s: use non-negative whole cents and whole multiplier units within range.', i);
    end if;
    v_from := (b ->> 'from_cents')::numeric::bigint;
    v_to := case when jsonb_typeof(b -> 'to_cents') = 'number' then (b ->> 'to_cents')::numeric::bigint end;
    v_mult := (b ->> 'multiplier_milli')::numeric::integer;
    v_fixed := coalesce((b ->> 'fixed_cents')::numeric::bigint, 0);
    if v_from <> v_prev_to then
      return case when i = 1 then 'Band 1 must start at $0.00.' else format('Band %s must start where band %s ends.', i, i - 1) end;
    end if;
    if i < v_n and (v_to is null or v_to <= v_from) then return format('Band %s: "To" must be more than "From".', i); end if;
    if i = v_n and v_to is not null then return format('Band %s (the last band) must go "and up".', i); end if;
    if v_mult < 1000 or v_mult > 20000 then return format('Band %s: the multiplier must be between 1.0 and 20.0.', i); end if;
    if v_fixed < 0 or v_fixed > 100000 then return format('Band %s: the fixed amount must be between $0.00 and $1,000.00.', i); end if;
    v_prev_to := v_to;
  end loop;
  return null;
end $function$
;
