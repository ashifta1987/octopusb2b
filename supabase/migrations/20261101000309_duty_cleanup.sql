-- 309 · Duty clean-up after 308.
--   · the 'duty_unknown' intake hold can no longer occur (duty is in the shipping partner's price) — removed from the CHECK
--     (0 rows hold it on staging or live)
--   · the HS suggestion tool's owner-review flag fired only for "lower confidence AND lower duty"; with no duty there is no
--     flag: the acceptance no longer computes it, and hs_suggestion_runs.owner_flag / owner_flag_reason are dropped
alter table public.dropship_order_intake drop constraint if exists dropship_order_intake_hold_code_check;
alter table public.dropship_order_intake add constraint dropship_order_intake_hold_code_check
  check (hold_code is null or hold_code in ('high_risk', 'address', 'stock_shortage', 'delivery_choice'));

CREATE OR REPLACE FUNCTION public.ds_hs_accept_suggestion(p_run uuid, p_index integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v public.hs_suggestion_runs;
  v_c jsonb;
begin
  if auth.uid() is null or not (is_staff() and not distributor_restricted() and dropship_can_edit(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;
  select * into v from public.hs_suggestion_runs where id = p_run for update;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  if p_index is null or p_index < 0 or p_index >= jsonb_array_length(v.candidates) then raise exception 'INVALID_CANDIDATE'; end if;
  v_c := v.candidates -> p_index;
  update public.hs_suggestion_runs
     set accepted_index = p_index, accepted_code = regexp_replace(v_c ->> 'code', '[^0-9]', '', 'g'),
         accepted_rank = p_index + 1, accepted_confidence = v_c ->> 'confidence',
         accepted_by = auth.uid(), accepted_at = now()
   where id = p_run;
  perform write_audit('dropship.hs_suggestion_accepted', 'hs_suggestion_runs', p_run::text,
    jsonb_build_object('product_id', v.product_id, 'code', v_c ->> 'code', 'rank', p_index + 1, 'confidence', v_c ->> 'confidence',
                       'model', v.model, 'prompt_version', v.prompt_version));
  return jsonb_build_object('ok', true, 'code', v_c ->> 'code');
end $function$;

alter table public.hs_suggestion_runs drop column if exists owner_flag;
alter table public.hs_suggestion_runs drop column if exists owner_flag_reason;
