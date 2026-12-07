import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/server';

/**
 * Tracking events for CUSTOMER surfaces (owner decision, 1 Dec 2026).
 *
 * Default: buyer-safe wording only, from tracking_events_public() (migration 279). That means our status words, no raw
 * carrier description, no location. Dropship merchants must never see the carrier; that is the premise of the product.
 *
 * DOCUMENTED EXCEPTION, keyed on order source and not on the page: a B2B freight shipment (a shipment of a B2B order,
 * `order_id` set, `store_order_id` null) may show the carrier's own scan text. That customer is party to the shipment:
 * they may be the consignee on the Order BL (`shipments.bl_consignee`) and need the carrier's words for customs,
 * insurance claims or chasing delivery. The exception must be asked for (`allowB2bCarrierDetail`), and it only applies
 * when the row explicitly says `store_order_id: null`. A row without that field gets the safe wording.
 *
 * The account assistant never uses the exception (see safeTrackingEvents): it paraphrases, so it must not even read raw
 * carrier text.
 *
 * Callers pass shipment ids they already read through RLS with the signed-in user's client. That keeps the
 * service-role read below scoped to what the customer can already see.
 */
export type CustomerTrackingEvent = { id: string; shipment_id: string; status: string; description: string | null; location: string | null; occurred_at: string };
export type ShipmentSource = { id: string; order_id?: string | null; store_order_id?: string | null };

/** True only for a B2B freight shipment whose row explicitly has no store order. Anything unclear → false (safe wording). */
export function carrierDetailAllowed(sh: ShipmentSource): boolean {
  return typeof sh.order_id === 'string' && sh.order_id !== '' && sh.store_order_id === null;
}

/** Buyer-safe events for shipments the caller already read through RLS. Newest first. Never raw carrier text. */
export async function safeTrackingEvents(shipmentIds: string[]): Promise<CustomerTrackingEvent[]> {
  const ids = [...new Set(shipmentIds)].slice(0, 200);
  if (!ids.length) return [];
  const admin = createAdminClient();
  const lists = await Promise.all(ids.map(async (id) => {
    const { data, error } = await admin.rpc('tracking_events_public', { p_shipment: id });
    if (error) return [] as CustomerTrackingEvent[];
    return ((data as { status: string; description: string | null; occurred_at: string }[] | null) ?? []).map((e, i) => ({
      id: `${id}:${i}`, shipment_id: id, status: e.status, description: e.description, location: null, occurred_at: e.occurred_at,
    }));
  }));
  return lists.flat().sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
}

/**
 * Events for customer pages: safe wording by default. With `allowB2bCarrierDetail`, B2B freight shipments (see
 * carrierDetailAllowed) are read raw through the caller's RLS client. Every other shipment still gets the safe wording.
 */
export async function customerTrackingEvents(
  sb: SupabaseClient,
  shipments: ShipmentSource[],
  opts: { allowB2bCarrierDetail?: boolean } = {},
): Promise<{ events: CustomerTrackingEvent[]; failed: boolean }> {
  const rawIds = opts.allowB2bCarrierDetail ? shipments.filter(carrierDetailAllowed).map((s) => s.id) : [];
  const safeIds = shipments.map((s) => s.id).filter((id) => !rawIds.includes(id));
  const [raw, safe] = await Promise.all([
    rawIds.length
      ? sb.from('tracking_events').select('id, shipment_id, status, description, location, occurred_at').in('shipment_id', rawIds).order('occurred_at', { ascending: false }).limit(500)
      : Promise.resolve({ data: [] as CustomerTrackingEvent[], error: null }),
    safeTrackingEvents(safeIds),
  ]);
  const events = [...((raw.data ?? []) as CustomerTrackingEvent[]), ...safe].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
  return { events, failed: Boolean(raw.error) };
}
