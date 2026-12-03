import { checkInternalApp } from '@/lib/api/internal';
import { json, problem, problemFromDb } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';
import { traceLog } from '@/lib/trace';

/**
 * POST /api/internal/dropship/shopify/compliance — Dropship Step 5.
 *
 * Shopify's three mandatory compliance webhooks arrive at the Shopify app,
 * which verifies their HMAC and forwards them here, because the data they are
 * about lives here: buyer name, phone and shipping address on store_orders.
 *
 * s5_compliance_record() does the work and is idempotent on Shopify's event id,
 * which matters because Shopify retries a webhook for up to 48 hours and an
 * erasure must not be counted twice.
 *
 * Answering non-2xx makes the Shopify app hand the delivery back so Shopify
 * retries. That is the right behaviour here: losing one of these silently means
 * losing a legal obligation.
 */
export const maxDuration = 30;

const TOPICS = ['customers/data_request', 'customers/redact', 'shop/redact'] as const;
const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const MAX_BYTES = 262_144;

export async function POST(req: Request) {
  const denied = checkInternalApp(req);
  if (denied) return denied;

  if (Number(req.headers.get('content-length') ?? '0') > MAX_BYTES) {
    return problem(413, 'TOO_LARGE', 'Body too large.');
  }

  let body: { topic?: unknown; shop_domain?: unknown; event_id?: unknown; payload?: unknown };
  try {
    const raw = await req.text();
    if (raw.length > MAX_BYTES) return problem(413, 'TOO_LARGE', 'Body too large.');
    body = JSON.parse(raw);
  } catch {
    return problem(400, 'INVALID_INPUT', 'Body must be JSON.');
  }

  const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
  const shopDomain = typeof body.shop_domain === 'string' ? body.shop_domain.trim().toLowerCase() : '';
  const eventId = typeof body.event_id === 'string' ? body.event_id.trim() : '';

  if (!(TOPICS as readonly string[]).includes(topic)) {
    return problem(400, 'INVALID_INPUT', 'Unknown compliance topic.');
  }
  if (!SHOP_RE.test(shopDomain)) {
    return problem(400, 'INVALID_INPUT', 'Missing or malformed shop_domain.');
  }
  if (!eventId || eventId.length > 200) {
    return problem(400, 'INVALID_INPUT', 'Missing event_id.');
  }

  const sb = createAdminClient();
  const res = await sb.rpc('s5_compliance_record', {
    p_topic: topic,
    p_shop_domain: shopDomain,
    p_event_id: eventId,
    p_payload: (body.payload ?? {}) as Record<string, unknown>,
  });

  if (res.error) {
    traceLog('error', 'shopify_compliance_failed', { topic, shop: shopDomain, code: res.error.code ?? null });
    return problemFromDb(res.error);
  }

  const out = res.data as {
    recorded?: boolean;
    already?: boolean;
    orders_affected?: number;
    needs_staff?: boolean;
  } | null;

  traceLog('info', 'shopify_compliance_recorded', {
    topic,
    shop: shopDomain,
    already: Boolean(out?.already),
    orders_affected: out?.orders_affected ?? 0,
    needs_staff: Boolean(out?.needs_staff),
  });

  return json({
    ok: true,
    recorded: Boolean(out?.recorded),
    already: Boolean(out?.already),
    orders_affected: out?.orders_affected ?? 0,
    needs_staff: Boolean(out?.needs_staff),
  });
}
