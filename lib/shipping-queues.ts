// Shipping › Dropshipping queues (migration 306): read model over ds_collections, wh_orders, wh_shipments, wh_dispatches.
import type { SupabaseClient } from '@supabase/supabase-js';

export type SelfShipRow = {
  store_order_id: string; order_number: string; warehouse_code: string; wh_order_code: string | null; wh_status: string | null;
  stage: 'awaiting_payment' | 'awaiting_ready' | 'ready' | 'booked' | 'collected' | 'cancelled';
  collection_date: string | null; carrier_name: string | null; carrier_ref: string | null; ready_at: string | null; booked_at: string | null;
  collected_by_name: string | null; released_at: string | null; has_proof: boolean; next_href: string;
};
export type OctopusRow = {
  store_order_id: string; order_number: string; warehouse_code: string; wh_order_code: string; wh_status: string;
  stage: 'awaiting_pick_pack' | 'packed' | 'labelled' | 'dispatched' | 'exception' | 'cancelled';
  carrier_service: string | null; tracking_no: string | null; dispatch_code: string | null; manifest_no: string | null;
  dispatched_at: string | null; packed_at: string | null; next_href: string;
};
export type DropshipQueues = { self_ship: SelfShipRow[]; octopus_shipping: OctopusRow[] };

export async function loadDropshipQueues(sb: SupabaseClient, warehouse: string | null): Promise<DropshipQueues> {
  const { data, error } = await sb.rpc('ship_dropship_queues', { p_warehouse: warehouse, p_days: 30 });
  if (error) throw new Error(`Could not load the dropshipping queues: ${error.message}`);
  const d = (data ?? {}) as Partial<DropshipQueues>;
  return { self_ship: d.self_ship ?? [], octopus_shipping: d.octopus_shipping ?? [] };
}
