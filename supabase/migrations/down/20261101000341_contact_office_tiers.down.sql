-- down 341 · removes the contact-page tier columns (the page falls back to showing no billing tier and plainer office cards)
alter table public.company_profile drop column if exists billing_entity_id;
alter table public.branches drop column if exists landline, drop column if exists contact_person, drop column if exists address_cn;
