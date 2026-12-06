-- down 321 · closes the three helpers to authenticated again (re-opens the default-expression regression of 311).
revoke execute on function public.next_dropship_import_job_code() from authenticated;
revoke execute on function public.next_store_order_number() from authenticated;
revoke execute on function public.current_legal_entity_id(timestamp with time zone) from authenticated;
