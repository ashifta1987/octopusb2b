-- down 309 · restores the hold value and the HS owner-review flag (columns come back empty)
alter table public.hs_suggestion_runs add column if not exists owner_flag boolean not null default false;
alter table public.hs_suggestion_runs add column if not exists owner_flag_reason text;
create index if not exists hs_suggestion_runs_flag_idx on public.hs_suggestion_runs using btree (created_at desc) where owner_flag;
alter table public.dropship_order_intake drop constraint if exists dropship_order_intake_hold_code_check;
alter table public.dropship_order_intake add constraint dropship_order_intake_hold_code_check
  check (hold_code is null or hold_code in ('high_risk', 'address', 'stock_shortage', 'duty_unknown', 'delivery_choice'));

CREATE OR REPLACE FUNCTION public.ds_hs_accept_suggestion(p_run uuid, p_index integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v public.hs_suggestion_runs;
  v_c jsonb;
  v_top jsonb;
  v_rank_conf int;
  v_top_conf int;
  v_flag boolean := false;
  v_reason text;
  v_c_duty numeric;
  v_top_duty numeric;
  v_title text;
begin
  if auth.uid() is null or not (is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;
  select * into v from public.hs_suggestion_runs where id = p_run for update;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  if p_index is null or p_index < 0 or p_index >= jsonb_array_length(v.candidates) then raise exception 'INVALID_CANDIDATE'; end if;
  v_c := v.candidates -> p_index;
  -- the highest-confidence candidate (first in list order among the best confidence)
  select c into v_top from jsonb_array_elements(v.candidates) with ordinality as t(c, i)
   order by case c ->> 'confidence' when 'high' then 3 when 'medium' then 2 else 1 end desc, i limit 1;
  v_rank_conf := case v_c ->> 'confidence' when 'high' then 3 when 'medium' then 2 else 1 end;
  v_top_conf := case v_top ->> 'confidence' when 'high' then 3 when 'medium' then 2 else 1 end;
  -- lowest duty across the product's route countries, as shown when the suggestion was made
  select min((d ->> 'duty_bp')::numeric) into v_c_duty from jsonb_array_elements(coalesce(v_c -> 'duties', '[]'::jsonb)) d where d ? 'duty_bp' and d ->> 'duty_bp' is not null;
  select min((d ->> 'duty_bp')::numeric) into v_top_duty from jsonb_array_elements(coalesce(v_top -> 'duties', '[]'::jsonb)) d where d ? 'duty_bp' and d ->> 'duty_bp' is not null;
  if v_rank_conf < v_top_conf and v_c_duty is not null and v_top_duty is not null and v_c_duty < v_top_duty then
    v_flag := true;
    v_reason := format('Accepted %s (%s confidence, duty %s%%) instead of %s (%s confidence, duty %s%%): lower confidence AND lower duty',
      v_c ->> 'code', v_c ->> 'confidence', round(v_c_duty / 100, 2), v_top ->> 'code', v_top ->> 'confidence', round(v_top_duty / 100, 2));
  end if;
  update public.hs_suggestion_runs
     set accepted_index = p_index, accepted_code = regexp_replace(v_c ->> 'code', '[^0-9]', '', 'g'),
         accepted_rank = p_index + 1, accepted_confidence = v_c ->> 'confidence',
         accepted_by = auth.uid(), accepted_at = now(), owner_flag = v_flag, owner_flag_reason = v_reason
   where id = p_run;
  perform write_audit('dropship.hs_suggestion_accepted', 'hs_suggestion_runs', p_run::text,
    jsonb_build_object('product_id', v.product_id, 'code', v_c ->> 'code', 'rank', p_index + 1, 'confidence', v_c ->> 'confidence',
                       'owner_flag', v_flag, 'model', v.model, 'prompt_version', v.prompt_version));
  if v_flag then
    select title into v_title from public.dropship_products where id = v.product_id;
    -- owner review, not a block
    perform public.staff_notify(null, 'admin', 'hs_review', 'HS code pick needs owner review',
      coalesce(v_title, 'A dropship product') || ': ' || v_reason, '/office/dropship/' || v.product_id::text, 'hs_suggestion_run', p_run::text,
      'hs_review:' || p_run::text);
  end if;
  return jsonb_build_object('ok', true, 'code', v_c ->> 'code', 'owner_flag', v_flag, 'reason', v_reason);
end $function$;
