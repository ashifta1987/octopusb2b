-- Undo 277: restore EXECUTE for signed-in users (the state before 277: authenticated had it, anon did not).

grant execute on function public.emit_dropship_domain_event(text, text, uuid, text, jsonb, uuid, boolean) to authenticated;
grant execute on function public.run_credit_and_saas_overdue_check() to authenticated;
