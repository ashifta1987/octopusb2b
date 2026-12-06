-- T7 · Dropshipping > Import products ("Or: from a Sourcing item"):
-- Server-side search (product title + Sourcing model number + existing DS model no., with escaped ILIKE wildcards)
-- and page-based pagination with exact filtered total_count.
-- Keeps existing public.list_sourcing_candidates_for_dropship(integer) intact for existing callers.

create or replace function public.list_sourcing_candidates_for_dropship_page(
  p_q text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns table (
  supplier_product_id uuid,
  sourcing_product_id uuid,
  sourcing_item_id uuid,
  sourcing_sku text,
  sourcing_title text,
  supplier_id uuid,
  supplier_code text,
  supplier_name text,
  supplier_verified boolean,
  unit_cost_cents bigint,
  rfq_id uuid,
  rfq_code text,
  for_org_id uuid,
  for_org_name text,
  existing_dropship_product_id uuid,
  existing_dropship_model_no text,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_q text := nullif(btrim(coalesce(p_q, '')), '');
  v_like text;
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role'
     and not (is_staff() and dropship_can_see_costs(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;

  if v_q is not null then
    if length(v_q) > 200 then
      v_q := left(v_q, 200);
    end if;
    v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  return query
    select f.supplier_product_id,
           f.sourcing_product_id,
           f.sourcing_item_id,
           f.sourcing_sku,
           f.sourcing_title,
           f.supplier_id,
           f.supplier_code,
           f.supplier_name,
           f.supplier_verified,
           f.unit_cost_cents,
           f.rfq_id,
           f.rfq_code,
           f.for_org_id,
           f.for_org_name,
           f.existing_dropship_product_id,
           f.existing_dropship_model_no,
           count(*) over() as total_count
      from (
        select sp.id as supplier_product_id,
               pr.id as sourcing_product_id,
               pr.item_id as sourcing_item_id,
               coalesce(pr.sku, pr.external_id) as sourcing_sku,
               pr.title as sourcing_title,
               s.id as supplier_id,
               s.code as supplier_code,
               s.legal_name as supplier_name,
               (s.verified and s.archived_at is null) as supplier_verified,
               coalesce(
                 pc.supplier_cost_cents,
                 (
                   select ceil(min(spp.price_minor) / 100.0)::bigint
                     from public.supplier_product_prices spp
                    where spp.product_id = sp.product_id
                      and spp.supplier_id = sp.supplier_id
                      and not spp.is_superseded
                 ),
                 0
               ) as unit_cost_cents,
               rq.id as rfq_id,
               rq.code as rfq_code,
               rq.org_id as for_org_id,
               o.name as for_org_name,
               dp.id as existing_dropship_product_id,
               dp.model_no as existing_dropship_model_no,
               (rq.id is not null) as sort_has_rfq
          from public.supplier_products sp
          join public.products pr on pr.id = sp.product_id and pr.archived_at is null
          join public.suppliers s on s.id = sp.supplier_id and s.archived_at is null
          left join public.product_costs pc on pc.product_id = sp.product_id
          left join lateral (
            select r.id, r.code, r.org_id
              from public.rfqs r
             where r.product_id = pr.id
               and r.status = 'accepted'::rfq_status
             order by r.updated_at desc
             limit 1
          ) rq on true
          left join public.organizations o on o.id = rq.org_id
          left join lateral (
            select p.id, p.model_no
              from public.dropship_variants dv
              join public.dropship_products p on p.id = dv.product_id
             where dv.supplier_product_id = sp.id
             order by p.created_at asc
             limit 1
          ) dp on true
         where (
           v_like is null
           or coalesce(pr.title, '') ilike v_like escape '\'
           or coalesce(pr.sku, pr.external_id, '') ilike v_like escape '\'
           or coalesce(dp.model_no, '') ilike v_like escape '\'
         )
      ) f
     order by
       f.sort_has_rfq desc,
       f.supplier_verified desc,
       f.supplier_code nulls last,
       f.sourcing_title,
       f.supplier_product_id
     limit v_limit
    offset v_offset;
end $$;

revoke all on function public.list_sourcing_candidates_for_dropship_page(text, integer, integer) from public, anon;
grant execute on function public.list_sourcing_candidates_for_dropship_page(text, integer, integer) to authenticated, service_role;
