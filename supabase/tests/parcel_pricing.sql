begin;
do $test$
declare
  rate uuid:=gen_random_uuid();
  free_rate uuid:=gen_random_uuid();
  request jsonb:=jsonb_build_object('country','AE','currency','USD','division_code','SRC','carrier_code',rate::text,
    'method','standard','freight_mode','parcel','actual_weight_g',501,'length_cm',10,'width_cm',10,'height_cm',10,'postcode','12345');
  result jsonb;
begin
  insert into public.shipping_rate_versions(id,scope_key,version,proposed_by,approved_by,approved_at,published_by,published_at,
    status,published,effective_from,rate_status,currency,division_code,country,method,freight_mode,carrier_code,
    amount_minor,per_step_minor,step_g,max_weight_g,volumetric_divisor)
  select id,id::text,1,gen_random_uuid(),gen_random_uuid(),now(),gen_random_uuid(),now(),'active',true,
      now()-interval '1 day','FIXED','USD','SRC','AE','standard','parcel',rate::text,base,step,100,10000,5000
    from (values(rate,100,10),(free_rate,0,0)) as x(id,base,step);
  result:=ops_workflow.quote_parcel(request,rate,true);
  if (result @> '{"ok":true,"total_minor":160,"billed_weight_g":600}'::jsonb) is not true then raise exception 'Incorrect step rounding: %',result->>'total_minor'; end if;
  result:=ops_workflow.quote_parcel(request||'{"length_cm":50}'::jsonb,rate,true);
  if (result @> '{"total_minor":200,"billed_weight_g":1000}'::jsonb) is not true then raise exception 'Volumetric error'; end if;
  result:=ops_workflow.quote_parcel(request,free_rate,true);
  if (result @> '{"ok":true,"total_minor":0}'::jsonb) is not true then raise exception 'Free rate failed'; end if;
  if ops_workflow.quote_parcel(request,gen_random_uuid(),true)->>'ok' is distinct from 'false' then raise exception 'Missing price accepted'; end if;
  if has_function_privilege('authenticated','ops_workflow.record_parcel(jsonb,uuid)','execute')
    or has_function_privilege('anon','public.ops_v1_freight(uuid,integer,text,uuid,jsonb)','execute')
    then raise exception 'Unexpected grant'; end if;
end;
$test$;
select 'PASS: step, volumetric, free, missing rate and access checks' as result;
rollback;
