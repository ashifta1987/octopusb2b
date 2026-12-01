import { apiRoute, isUuid } from '@/lib/api/handler';
import { json, problem } from '@/lib/api/problem';
import { serviceName } from '@/lib/service-names';
import { getCustomerCarrierLabel } from '@/lib/carrier-label.server';
import { carrierDetailAllowed } from '@/lib/tracking/customer-events';

/** GET /api/v1/shipments/{id|SHP-code|tracking_no}/tracking — shipment status and carrier events (newest first). */
export const GET = apiRoute<{ id: string }>({ scopes: ['shipments:read', 'orders:read'] }, async ({ ctx, params }) => {
  const id = params.id;
  const col = isUuid(id) ? 'id' : id.toUpperCase().startsWith('SHP-') ? 'code' : 'tracking_no';
  const { data: s } = await ctx.sb
    .from('shipments')
    .select('id, code, order_id, store_order_id, service_code, tracking_no, status, eta, parcels, weight_kg, last_event_at, created_at')
    .eq(col, id)
    .eq('org_id', ctx.orgId)
    .maybeSingle();
  if (!s) return problem(404, 'NOT_FOUND', 'Shipment not found.');
  // No confirmation oracle: a carrier number only finds a B2B freight shipment; for dropship it is "not found", exactly
  // like an unknown number, so a merchant cannot learn the carrier by guessing numbers. Use the id or SHP- code instead.
  if (col === 'tracking_no' && !carrierDetailAllowed(s)) return problem(404, 'NOT_FOUND', 'Shipment not found.');
  const [{ data: events }, { data: order }, carrier] = await Promise.all([
    // Buyer-safe events only (migration 279): our status wording, no raw carrier description or location.
    ctx.sb.rpc('tracking_events_public', { p_shipment: s.id }),
    ctx.sb.from('orders').select('code').eq('id', s.order_id).eq('org_id', ctx.orgId).maybeSingle(),
    getCustomerCarrierLabel(),
  ]);
  // Dropship shipments: our reference instead of the carrier's number (the number names the carrier); B2B freight keeps the AWB.
  const { store_order_id: _so, ...pub } = s;
  void _so;
  return json({ data: { ...pub, tracking_no: carrierDetailAllowed(s) ? s.tracking_no : s.code, service: serviceName(s.service_code), carrier, order_code: order?.code ?? null, events: (events as unknown[] | null) ?? [] } }); // white-label: only the approved public carrier label (decision 3)
});
