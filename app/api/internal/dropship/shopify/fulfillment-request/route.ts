import { checkInternalApp } from '@/lib/api/internal';
import { json, problem } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';
import { FulfillmentRequestBody, issuePaths, isInvalidInput, readJsonBody, toRpcRequest } from '@/lib/dropship-shopify-orders';
import { traceLog } from '@/lib/trace';

/**
 * POST /api/internal/dropship/shopify/fulfillment-request — Shopify order intake contract v1.
 *
 * The Octopus Dropship Shopify app forwards a fulfilment request (fulfillment_orders/fulfillment_request_submitted) after
 * verifying the webhook HMAC and reading the fulfilment order. ds_shopify_fulfillment_request (migration 358) resolves the
 * org and store from shop_domain only, maps lines by this store's variant links, and records the order through the
 * existing ds_order_intake (landed cost, wallet charge, holds). Idempotent on (store connection, fulfilment order).
 *
 *   200 { ok, already, store_order_id, decision: accept|reject, code, message, hold_reason }
 *   400 INVALID_INPUT · 401 · 409 STORE_NOT_CONNECTED (permanent) · 503 TRY_LATER (transient → the app answers Shopify 503)
 *
 * Logs carry ids and codes only — never names, addresses, phones or emails.
 */
export const maxDuration = 30;

export async function POST(req: Request) {
  const denied = checkInternalApp(req);
  if (denied) return denied;

  const read = await readJsonBody(req);
  if (!read.ok) return problem(400, 'INVALID_INPUT', read.detail);
  const parsed = FulfillmentRequestBody.safeParse(read.body);
  if (!parsed.success) return problem(400, 'INVALID_INPUT', `Invalid fields: ${issuePaths(parsed.error)}.`);
  const { shop_domain: shop, webhook_id, request } = parsed.data;
  const fo = request.fulfillment_order_id;

  const sb = createAdminClient();
  const res = await sb.rpc('ds_shopify_fulfillment_request', {
    p_shop_domain: shop,
    p_request: toRpcRequest(request),
    p_webhook_id: webhook_id ?? null,
  });
  if (res.error) {
    if (isInvalidInput(res.error)) {
      traceLog('warn', 'shopify_fulfillment_request_invalid', { shop, fo });
      return problem(400, 'INVALID_INPUT', String(res.error.message).slice(0, 200));
    }
    traceLog('error', 'shopify_fulfillment_request_failed', { shop, fo, code: res.error.code ?? null });
    return problem(503, 'TRY_LATER', 'The order could not be processed right now. Try again.');
  }

  const out = (res.data ?? null) as {
    ok?: boolean; code?: string | null; already?: boolean; store_order_id?: string | null;
    decision?: string; message?: string | null; hold_reason?: string | null;
  } | null;
  if (!out || typeof out !== 'object') {
    traceLog('error', 'shopify_fulfillment_request_empty', { shop, fo });
    return problem(503, 'TRY_LATER', 'The order could not be processed right now. Try again.');
  }
  if (out.ok === false) {
    if (out.code === 'STORE_NOT_CONNECTED') {
      traceLog('warn', 'shopify_fulfillment_request_store_not_connected', { shop, fo });
      return problem(409, 'STORE_NOT_CONNECTED', 'This shop is not connected to Octopus.');
    }
    traceLog('error', 'shopify_fulfillment_request_refused', { shop, fo, code: out.code ?? null });
    return problem(503, 'TRY_LATER', 'The order could not be processed right now. Try again.');
  }
  const decision = out.decision === 'accept' ? 'accept' : 'reject';
  traceLog('info', 'shopify_fulfillment_request', {
    shop, fo, decision, code: out.code ?? null, hold_reason: out.hold_reason ?? null, already: out.already === true, store_order_id: out.store_order_id ?? null,
  });
  return json({
    ok: true,
    already: out.already === true,
    store_order_id: out.store_order_id ?? null,
    decision,
    code: out.code ?? null,
    message: out.message ?? null,
    hold_reason: out.hold_reason ?? null,
  });
}
