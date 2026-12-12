-- Keep pre-switch date lookups stable when the new issuer becomes the default.
CREATE OR REPLACE FUNCTION public.current_legal_entity_id(p_at timestamp with time zone DEFAULT now())
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sched jsonb;
  v_target uuid;
  v_eff timestamptz;
  v_id uuid;
begin
  select value into v_sched from site_settings where key = 'legal_entity.switch_schedule';
  if v_sched is not null and jsonb_typeof(v_sched) = 'object' then
    v_target := nullif(v_sched ->> 'entity_id', '')::uuid;
    v_eff := nullif(v_sched ->> 'effective_at', '')::timestamptz;
    if p_at < v_eff and v_sched->>'previous_entity_id' is not null then
      select id into v_id from public.legal_entities
        where id = (v_sched->>'previous_entity_id')::uuid and active_from <= p_at;
      if found then return v_id; end if;
    end if;
    if v_target is not null and v_eff is not null and p_at >= v_eff
       and exists (select 1 from legal_entities where id = v_target and status = 'active') then
      return v_target;
    end if;
  end if;
  select id into v_id
    from legal_entities
   where status = 'active' and is_default and active_from <= p_at
   order by active_from desc
   limit 1;
  return coalesce(v_id, '00000000-0000-0000-0000-000000000001'::uuid);
end $function$;
