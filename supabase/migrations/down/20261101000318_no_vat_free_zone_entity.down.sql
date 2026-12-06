-- Down 318 · Restore pre-318 `is_uae_vat_entity(uuid)` (post-311 definition & ACLs) and drop `legal_entities.charges_vat`.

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
       and (upper(btrim(coalesce(e.registered_in, ''))) in ('AE', 'UAE', 'UNITED ARAB EMIRATES')
            or coalesce(e.registered_in, '') ~* '\mDubai\M')
       and nullif(btrim(coalesce(e.tax_id, '')), '') is not null
  );
$function$;

revoke all on function public.is_uae_vat_entity(uuid) from public, anon, authenticated;
grant execute on function public.is_uae_vat_entity(uuid) to service_role;

alter table public.legal_entities
  drop column if exists charges_vat;
