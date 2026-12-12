-- Synthetic fixtures only. No store, product, FX or queue writes.
do $test$
declare
  bands jsonb := '[{"from_cents":0,"to_cents":1045,"multiplier_milli":1000},{"from_cents":1045,"to_cents":null,"multiplier_milli":2000}]';
  bad jsonb;
  r jsonb;
begin
  for bad in select value from jsonb_array_elements('[
    [],[{}],[null],[{"from_cents":0}],[{"multiplier_milli":2000}],
    [{"from_cents":0,"multiplier_milli":null}],
    [{"from_cents":0,"multiplier_milli":2000.1}],
    [{"from_cents":0,"multiplier_milli":2000,"fixed_cents":0.5}],
    [{"from_cents":0,"multiplier_milli":999999999999}],
    [{"from_cents":0,"multiplier_milli":2000,"to_cents":100},{"from_cents":101,"multiplier_milli":2000}],
    [{"from_cents":0,"multiplier_milli":2000,"to_cents":100},{"from_cents":99,"multiplier_milli":2000}]
  ]') loop
    if ds_price_compute(1045,bad,'end_99',null,1500,3.6725,'AED')->>'code' is distinct from 'INVALID_BANDS' then
      raise exception 'Accepted invalid band %',bad;
    end if;
  end loop;
  r := ds_price_compute(1045,bands,'end_99',null,1500,3.6725,'AED');
  if (r @> '{"ok":true,"price_minor":7699,"landed_minor":3838,"band":2,"below_min":false,"compare_at_minor":null}') is not true then raise exception 'AED boundary %',r; end if;
  r := ds_price_compute(1044,bands,'none',null,1500,null,'USD');
  if (r @> '{"band":1,"price_minor":1044,"profit_bp":0,"below_min":true}') is not true then raise exception 'Margin %',r; end if;
  if ds_price_compute(1045,bands,'none',null,1500,null,'AED')->>'code' is distinct from 'NEEDS_FX' then raise exception 'Missing FX'; end if;
  if ds_price_compute(null,bands,'none',null,1500,1,'USD')->>'code' is distinct from 'NO_LANDED' then raise exception 'Missing landed cost'; end if;
end $test$;
