-- 341 · Contact page "Our offices" in three tiers (parent company · invoicing and billing entity · regional offices).
-- Additive only, no new function (so no grants), no policy change:
--   branches.address_cn / contact_person / landline — a regional office card shows its address in Chinese (rendered
--     lang="zh-CN"), a named contact and a landline next to the mobile in `phone`. Read under the existing
--     branches_read policy (active OR is_staff()); written by Admin › Content (can('content','edit')) as today.
--   company_profile.billing_entity_id — which legal entity the contact page shows as the invoicing and billing entity.
--     Points at legal_entities, which already holds the entity's name, address and registration (read: anon +
--     authenticated, legal_entities_read). Null = the tier is not shown.
alter table public.branches
  add column if not exists address_cn text,
  add column if not exists contact_person text,
  add column if not exists landline text;

alter table public.company_profile
  add column if not exists billing_entity_id uuid references public.legal_entities(id) on delete set null;
