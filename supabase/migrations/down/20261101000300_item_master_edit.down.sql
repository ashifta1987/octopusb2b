-- down 300 · editable item-master shipping data. The audit trail and the new carton / product-size numbers are dropped
-- (corrected free text on products and the corrected weight / box / origin / HS on item_master stay — they are data).
drop function if exists public.im_item_for_product(uuid);
drop function if exists public.im_save_shipping(uuid, jsonb, text, boolean);
drop function if exists public.im_shipping_check(uuid, jsonb);
drop function if exists public.im_guard();
drop function if exists public.im_linked_items(uuid);
drop trigger if exists trg_item_master_changes_immutable on public.item_master_changes;
drop function if exists public.item_master_changes_immutable();
drop table if exists public.item_master_changes;
revoke execute on function public.sourcing_strict_weight_g(text) from authenticated;
revoke execute on function public.sourcing_strict_box_cm(text) from authenticated;
drop function if exists public.im_parse_country(text);
drop function if exists public.im_parse_hs(text);
drop function if exists public.im_parse_moq(text);
drop function if exists public.im_parse_qty(text);
alter table public.item_master drop column if exists carton_gross_g, drop column if exists qty_per_carton,
  drop column if exists carton_h_cm, drop column if exists carton_w_cm, drop column if exists carton_l_cm,
  drop column if exists product_h_cm, drop column if exists product_w_cm, drop column if exists product_l_cm;
