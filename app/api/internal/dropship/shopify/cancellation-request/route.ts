import { checkInternalApp } from '@/lib/api/internal';
import { json, problem } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';
import { CancellationRequestBody, issuePaths, isInvalidInput, readJsonBody } from '@/lib/dropship-shopify-orders';
import { traceLog } from '@/lib/trace';

/**
 * POST /api/internal/dropship/shopify/cancellation-request — Shopify order intake contract v1.
 *
 * The app forwards a cancellation request for a fulfilment order assigned to us. ds_shopify_cancellation_request (358)
 * finds the order by (store connection, fulfilment order) and decides with the existing cancel rules
 * (ds_order_channel_cancel → ds_order_cancel_core: refused once packing started, otherwise cancelled with wallet refund +
 * stock release). Unknown order → accepted (nothing to cancel on our side). Idempotent.
 * The merchant's message is size-checked but not stored or logged (it can name the buyer).
 *
 *   200 { ok, already, accepted, reason, store_order_id }
 *   400 INVALID_INPUT · 401 · 409 STORE_NOT_CONNECTED · 503 TRY_LATER
 */
export const maxDuration = 30;

export async function POST(req: Request) {
  const denied = checkInternalApp(req);
  if (denied) return denied;

  const read = await readJsonBody(req);
  if (!read.ok) return problem(400, 'INVALID_INPUT', read.detail);
  const parsed = CancellationRequestBody.safeParse(read.body);
  if (!parsed.success) return problem(400, 'INVALID_INPUT', `Invalid fields: ${issuePaths(parsed.error)}.`);
  const { shop_domain: shop, webhook_id, fulfillment_order_id: fo } = parsed.data;

  const sb = createAdminClient();
  const res = await sb.rpc('ds_shopify_cancellation_request', {
    p_shop_domain: shop,
    p_fulfillment_order_id: fo,
    p_webhook_id: webhook_id ?? null,
  });
  if (res.error) {
    if (isInvalidInput(res.error)) {
      traceLog('warn', 'shopify_cancellation_request_invalid', { shop, fo });
      return problem(400, 'INVALID_INPUT', String(res.error.message).slice(0, 200));
    }
    traceLog('error', 'shopify_cancellation_request_failed', { shop, fo, code: res.error.code ?? null });
    return problem(503, 'TRY_LATER', 'The cancellation could not be processed right now. Try again.');
  }

  const out = (res.data ?? null) as {
    ok?: boolean; code?: string | null; already?: boolean; accepted?: boolean; reason?: string | null; store_order_id?: string | null;
  } | null;
  if (!out || typeof out !== 'object' || (out.ok !== false && typeof out.accepted !== 'boolean')) {
    traceLog('error', 'shopify_cancellation_request_empty', { shop, fo });
    return problem(503, 'TRY_LATER', 'The cancellation could not be processed right now. Try again.');
  }
  if (out.ok === false) {
    if (out.code === 'STORE_NOT_CONNECTED') {
      traceLog('warn', 'shopify_cancellation_request_store_not_connected', { shop, fo });
      return problem(409, 'STORE_NOT_CONNECTED', 'This shop is not connected to Octopus.');
    }
    traceLog('error', 'shopify_cancellation_request_refused', { shop, fo, code: out.code ?? null });
    return problem(503, 'TRY_LATER', 'The cancellation could not be processed right now. Try again.');
  }
  traceLog('info', 'shopify_cancellation_request', {
    shop, fo, accepted: out.accepted, already: out.already === true, store_order_id: out.store_order_id ?? null,
  });
  return json({
    ok: true,
    already: out.already === true,
    accepted: out.accepted === true,
    reason: out.accepted ? null : (out.reason ?? null),
    store_order_id: out.store_order_id ?? null,
  });
}
