-- down 296 · self-collect. Refuses (by the NOT NULL / CHECK restore) if collection orders exist — convert them first.
-- The private 'wh-collection-proofs' bucket and any files in it are storage data, not schema; they stay.
drop trigger if exists trg_ds_invoice_fca_terms on public.documents;
drop trigger if exists trg_ds_cases_collection_guard on public.dropship_cases;
drop function if exists public.ds_guard_collection_claims();
drop function if exists public.ds_invoice_fca_terms();

CREATE OR REPLACE FUNCTION public.c1_wh_order_shipped()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  so public.store_orders;
begin
  if new.status = 'shipped' and old.status is distinct from 'shipped' and new.store_order_id is not null then
    select * into so from public.store_orders where id = new.store_order_id;
    -- the merchant's channel setting "send tracking to my store" (DS14; on unless switched off)
    if so.id is not null and coalesce((select s.send_tracking from public.dropship_channel_settings s where s.org_id = so.org_id and s.channel = so.channel), true) then
      perform public.ds_order_channel_task(so.id, so.org_id, so.channel, 'send_tracking', jsonb_build_object(
        'wh_order_code', new.code,
        'tracking_token', new.tracking_token,
        'tracking_numbers', coalesce((select jsonb_agg(s.code order by s.created_at)  -- 281: our reference, never the carrier's number
                                      from public.wh_shipments s where s.order_id = new.id and s.status <> 'voided'), '[]'::jsonb),
        'carrier', (select s.carrier from public.wh_shipments s where s.order_id = new.id and s.status <> 'voided' order by s.created_at limit 1),
        'shipped_at', coalesce(new.shipped_at, now())));
    end if;
  end if;
  return new;
end $function$;

drop trigger if exists trg_wh_shipments_collection_guard on public.wh_shipments;
drop trigger if exists trg_wh_freight_parcels_collection_guard on public.wh_freight_parcels;
drop function if exists public.wh_guard_collection_no_label();
drop function if exists public.wh_collections_board(text);
drop function if exists public.wh_collection_release(text, text, text, text, text, text);
drop policy if exists "wh collection proof upload" on storage.objects;
drop policy if exists "wh collection proof read" on storage.objects;
drop function if exists public.wh_collection_proof_can_upload(text);
drop function if exists public.ds_collection_book(uuid, date, text, text);
drop trigger if exists trg_ds_collection_on_wh_status on public.wh_orders;
drop function if exists public.ds_collection_on_wh_status();
drop function if exists public.ds_order_collect_options(uuid[]);
drop function if exists public.ds_order_set_fulfilment(uuid, text);
drop function if exists public.ds_collection_point(text);
drop table if exists public.ds_collections;

delete from public.dropship_order_events where kind in ('delivery_changed', 'collection_ready', 'collection_booked', 'collected');
alter table public.dropship_order_events drop constraint if exists dropship_order_events_kind_check;
alter table public.dropship_order_events add constraint dropship_order_events_kind_check check (kind in (
  'received', 'held', 'hold_cleared', 'charged', 'awaiting_funds', 'charge_failed', 'expired', 'cancel_accepted', 'cancel_rejected',
  'address_updated', 'address_problem', 'refunded', 'handed_to_warehouse', 'protection_released', 'shipped'));

drop trigger if exists trg_guard_store_order_fulfilment on public.store_orders;
drop function if exists public.ds_guard_store_order_fulfilment();
drop function if exists public.ds_order_collect_blockers(uuid);
alter table public.store_orders drop constraint if exists store_orders_fulfilment_shape;
alter table public.store_orders alter column shipping_method set not null;
alter table public.store_orders alter column shipping_cents set not null;
alter table public.store_orders drop constraint if exists store_orders_incoterm_check;
alter table public.store_orders add constraint store_orders_incoterm_check check (incoterm in ('DDP', 'DAP'));
alter table public.store_orders drop constraint if exists store_orders_fulfilment_mode_check;
alter table public.store_orders drop column if exists fulfilment_mode;

drop trigger if exists trg_guard_dropship_self_collect on public.dropship_products;
drop function if exists public.ds_guard_self_collect_flag();
alter table public.dropship_products drop column if exists self_collect_enabled;
