import 'server-only';
import { createClient } from '@/lib/supabase/server';

/**
 * Octopus Dropship · Release 3 · Step 8 (paying for orders) — data loaders. Merchants read ONLY through the SECURITY
 * DEFINER RPCs of migration *_ds8_order_payment_intake (ds_orders_page, ds_wallet_get, ds_order_detail_events). They return
 * the merchant's own orders: Octopus lines only, cost lines (product, processing, shipping — no duty line since
 * migration 308), how each order is paid and its hold with the exact reason. Pay later appears only for credit_eligible
 * organisations (the field is null for everyone else and the UI never mentions it).
 */

export type PaymentOption = 'wallet' | 'protection' | 'pay_later';
export type HoldCode = 'high_risk' | 'address' | 'stock_shortage' | 'delivery_choice';

export type OrderRow = {
  id: string;
  order_number: string;
  external_order_name: string | null;
  channel: string;
  kind: 'store' | 'sample';
  created_at: string;
  destination_country: string;
  /** FCA = the buyer's own carrier collects from the Octopus warehouse (no shipping value on the order) */
  incoterm: 'DDP' | 'DAP' | 'FCA';
  shipping_method: string | null;
  total_cents: number | null;
  product_cents: number;
  processing_cents: number;
  shipping_cents: number | null;
  payment_state: 'unpaid' | 'held' | 'paid' | 'refunded';
  merchant_status: 'awaiting_payment' | 'on_hold' | 'processing' | 'shipped' | 'delivered' | 'cancelled' | 'refunded';
  cancelled_at: string | null;
  delivered_at: string | null;
  buyer: string | null;
  items: { title: string; variant: string | null; qty: number; model_no: string }[];
  other_items: number;
  hold_code: HoldCode | null;
  hold_message: string | null;
  address_issue: string | null;
  payment_option: PaymentOption | null;
  payment_due_at: string | null;
  expired_at: string | null;
  days_left: number | null;
  cancel_state: 'accepted' | 'rejected' | null;
  cancel_message: string | null;
  problem_code: 'address_after_packing' | null;
  refunded_cents: number;
  last_charge_error: string | null;
  charged_at: string | null;
  test_order: boolean;
  invoice_number: string | null;
  invoice_due_at: string | null;
  invoice_status: string | null;
  protection_status: 'held' | 'partially_released' | 'released' | 'refunded' | 'disputed' | null;
  protection_release_at: string | null;
  track_token: string | null;
  address: Record<string, string> | null;
};

export type OrderSettings = { payment_mode: PaymentOption; auto_pay: boolean; saved: boolean };

export type OrdersPageData = {
  dropship_status: 'on' | 'paused' | 'off';
  wallet: { available_cents: number; held_cents: number };
  settings: OrderSettings;
  /** null unless the organisation is credit_eligible (then: whether pay later can be used right now) */
  pay_later: boolean | null;
  expiry_days: number;
  store_connected: boolean;
  rows: OrderRow[];
};

export type WalletDsData = {
  orders_on: boolean;
  dropship_status: 'on' | 'paused' | 'off';
  available_cents: number;
  held_cents: number;
  held_orders: number;
  waiting_orders: number;
  waiting_cents: number;
  expiry_days: number;
  protection_days: number;
  protection_enabled: boolean;
  settings: OrderSettings;
  pay_later: boolean | null;
};

export type OrderEvent = { kind: string; title: string; body: string | null; amount_cents: number | null; at: string };

async function call<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const sb = await createClient();
  const { data, error } = await sb.rpc(fn, args ?? {});
  if (error) throw new Error(error.message);
  return data as T;
}

/** The collection point: the Octopus warehouse only (never a supplier). address_set is false until staff add the address. */
export type CollectionPoint = {
  warehouse_code: string; name: string; city: string | null; province: string | null; country: string | null;
  address: string | null; hours: string | null; phone: string | null; address_set: boolean;
};
export type CollectOptions = {
  point: CollectionPoint | null;
  orders: {
    store_order_id: string; fulfilment_mode: 'octopus_ships' | 'buyer_collects'; eligible: boolean; blockers: string[];
    /** 304: Octopus shipping is offered only when it can be priced */
    octopus?: { available: boolean; reason?: string; code?: string };
  }[];
};
export type Collection = {
  id: string; status: 'awaiting_payment' | 'ready' | 'booked' | 'collected' | 'cancelled'; warehouse_code: string;
  ready_at: string | null; collection_date: string | null; carrier_name: string | null; carrier_ref: string | null;
  booked_at: string | null; collected_by_name: string | null; released_at: string | null;
};

/** Which of these unpaid orders the buyer's carrier may collect (own-warehouse products with collection switched on). */
/**
 * Why Octopus shipping is unavailable, in words for the merchant. The quote function answers 'No rate set' (code NO_RATE_SET)
 * when OUR shipping rate cards have no card for the lane; on its own that reads like a carrier refusal, so it is said plainly
 * here. Done at display time on purpose: it works whichever version of the database function a database runs. Unknown
 * reasons are shown as they come. (The lasting fix is for the function to return only a code, in pricing-v2's source.)
 */
export function octopusUnavailableReason(o: { reason?: string; code?: string } | undefined): string | undefined {
  if (!o) return undefined;
  if (o.code === 'NO_RATE_SET' || o.reason?.trim() === 'No rate set') {
    return 'Octopus has no shipping rate for this destination yet (our rate card is missing, not the carrier\u2019s)';
  }
  return o.reason;
}

export async function getCollectOptions(ids: string[]): Promise<CollectOptions> {
  if (!ids.length) return { point: null, orders: [] };
  const r = await call<CollectOptions>('ds_order_collect_options', { p_ids: ids.slice(0, 200) });
  return { ...r, orders: (r.orders ?? []).map((o) => (o.octopus ? { ...o, octopus: { ...o.octopus, reason: octopusUnavailableReason(o.octopus) } } : o)) };
}

/** The merchant's collection for one order (RLS: own organisation; the staff-only price snapshot is not selectable). */
export async function getCollection(storeOrderId: string): Promise<{ collection: Collection | null; point: CollectionPoint | null }> {
  const sb = await createClient();
  const { data } = await sb.from('ds_collections')
    .select('id, status, warehouse_code, ready_at, collection_date, carrier_name, carrier_ref, booked_at, collected_by_name, released_at')
    .eq('store_order_id', storeOrderId).maybeSingle();
  const { data: point } = await sb.rpc('ds_collection_point', { p_warehouse: (data as Collection | null)?.warehouse_code ?? null });
  return { collection: (data as Collection | null) ?? null, point: (point as CollectionPoint | null) ?? null };
}

export const getOrdersPage = () => call<OrdersPageData>('ds_orders_page');
export const getWalletDs = () => call<WalletDsData>('ds_wallet_get');
export const getOrderEvents = (id: string) => call<OrderEvent[]>('ds_order_detail_events', { p_so: id });
