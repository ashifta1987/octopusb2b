-- 318 · Phase 0A · W8 · No VAT for free-zone legal entities (owner decision, 6 Dec 2026).
--
-- Owner decision (6 Dec 2026): "No VAT for freezone company."
-- Owner confirmation (6 Dec 2026 21:21): "turn off VAT in that company, it's not doing local sales."
-- The selling entity AE-SANFORD (Sanford Middle East DWC LLC, Dubai Aviation City Corporation) is a free-zone
-- company doing exports only (no local sales) and must NOT charge VAT on anything. Its TRN (tax_id) stays intact
-- for display/records.
--
-- Reversible opt-in:
--   1. Adds additive column `public.legal_entities.charges_vat boolean not null default false` (so AE-SANFORD and all
--      existing/new entities default to NOT charging VAT).
--   2. Replaces `public.is_uae_vat_entity(uuid)` from its latest staging definition (post-311) to additionally require
--      `e.charges_vat`. Every VAT computation (`compute_uae_vat`, proformas, sourcing, pools, 3PL, SaaS, dropship,
--      reweighs, billing) funnels through `is_uae_vat_entity()` -> 0 VAT, vat_rate_bp = 0, vat_label = null,
--      no `vat_trn`, no `UAE VAT (5%)` invoice line, and no `vat:output` postings when `charges_vat = false`.
--   3. To switch VAT back on later for an entity (when/if VAT registration applies), run:
--        UPDATE public.legal_entities SET charges_vat = true WHERE code = 'AE-SANFORD';
--   4. Preserves post-311 function ACLs on `public.is_uae_vat_entity(uuid)` (`service_role` only).

alter table public.legal_entities
  add column if not exists charges_vat boolean not null default false;

comment on column public.legal_entities.charges_vat is
  'Owner decision (6 Dec 2026): No VAT for freezone company ("turn off VAT in that company, it''s not doing local sales" — exports only). False by default so AE-SANFORD does not charge VAT while keeping TRN (tax_id) for display/records. Set true to enable UAE VAT for this entity.';

create or replace function public.is_uae_vat_entity(p_entity uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists (
    select 1
      from public.legal_entities e
     where e.id = p_entity
       and e.charges_vat
       and (upper(btrim(coalesce(e.registered_in, ''))) in ('AE', 'UAE', 'UNITED ARAB EMIRATES')
            or coalesce(e.registered_in, '') ~* '\mDubai\M')
       and nullif(btrim(coalesce(e.tax_id, '')), '') is not null
  );
$function$;

revoke all on function public.is_uae_vat_entity(uuid) from public, anon, authenticated;
grant execute on function public.is_uae_vat_entity(uuid) to service_role;
