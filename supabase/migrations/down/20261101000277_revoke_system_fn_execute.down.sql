-- Undo 277. For the two functions this restores what staging and live showed before 277: authenticated could execute
-- them (through the Supabase default grant), anon could not (an earlier migration had already removed anon), so anon
-- is deliberately not re-granted. Realistically this file should never need to run.

grant execute on function public.emit_dropship_domain_event(text, text, uuid, text, jsonb, uuid, boolean) to authenticated;
grant execute on function public.run_credit_and_saas_overdue_check() to authenticated;

-- Put back the Supabase default grant for new functions created by postgres.
alter default privileges for role postgres in schema public grant execute on functions to anon, authenticated;
