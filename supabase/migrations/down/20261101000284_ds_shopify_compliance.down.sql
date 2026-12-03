-- Undo 284 (Dropship Step 5 — Shopify compliance webhooks).
-- The register holds Shopify privacy requests the company must answer within 30 days, so the
-- table is dropped ONLY when it is empty. With rows in it, this stops and changes nothing.
do $$
begin
  if to_regclass('public.dropship_compliance_requests') is not null
     and exists (select 1 from public.dropship_compliance_requests) then
    raise exception 'REFUSED: dropship_compliance_requests has rows (Shopify privacy requests). Export them before undoing 284.';
  end if;
end $$;
drop function if exists public.s5_store_status(text);
drop function if exists public.s5_compliance_record(text, text, text, jsonb);
drop table if exists public.dropship_compliance_requests;
