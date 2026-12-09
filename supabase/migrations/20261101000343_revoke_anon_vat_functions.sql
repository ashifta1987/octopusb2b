-- Security: take the VAT helpers off the anonymous API surface.
--
-- compute_uae_vat() and uae_vat_json() are SECURITY DEFINER and were executable by `anon`. compute_uae_vat
-- returns the seller's tax registration number (legal_entities.tax_id) on every code path, and defaults
-- p_entity to current_legal_entity_id(now()), so an unauthenticated caller needed no arguments at all:
--
--   select trn from public.compute_uae_vat(null, null, null);
--
-- returned the live entity's 15-digit TRN. A TRN is printed on every tax invoice, so this is disclosure
-- rather than a breach, but it has no business coming from an unauthenticated endpoint. Given an
-- organization id (not enumerable — `organizations` RLS blocks anon) it also confirmed that org's country.
--
-- Nothing in the application calls either function from the client: lib/company-entity.ts is a pure
-- TypeScript mirror of the same rule, and the SQL versions are used only inside other database functions,
-- where SECURITY DEFINER means the owner's privileges apply and this grant is irrelevant. So removing
-- `anon` changes no working path.
--
-- service_price_info() is deliberately left anon-executable: the public storefront reads service fees
-- through it (components/store/data.ts) before anyone signs in.

revoke all on function public.compute_uae_vat(uuid, uuid, bigint) from anon;
revoke all on function public.uae_vat_json(uuid, bigint, integer, bigint, text) from anon;

grant execute on function public.compute_uae_vat(uuid, uuid, bigint) to authenticated, service_role;
grant execute on function public.uae_vat_json(uuid, bigint, integer, bigint, text) to authenticated, service_role;
