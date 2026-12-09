-- Restores the anonymous grant removed by 20261101000343. Only for a rollback; the grant is the exposure.
grant execute on function public.compute_uae_vat(uuid, uuid, bigint) to anon;
grant execute on function public.uae_vat_json(uuid, bigint, integer, bigint, text) to anon;
