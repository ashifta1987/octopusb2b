-- Restores the VAT test that was in force before migration 345: a legal entity registered in the UAE
-- (or Dubai) that has a tax registration number is treated as VAT-registered, which makes compute_uae_vat()
-- charge 5% to buyers in 'AE' and zero-rate everyone else.
create or replace function public.is_uae_vat_entity(p_entity uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.legal_entities e
     where e.id = p_entity
       and (upper(btrim(coalesce(e.registered_in, ''))) in ('AE', 'UAE', 'UNITED ARAB EMIRATES')
            or coalesce(e.registered_in, '') ~* '\mDubai\M')
       and nullif(btrim(coalesce(e.tax_id, '')), '') is not null
  );
$$;
