import { checkInternalApp } from '@/lib/api/internal';
import { json, problem, problemFromDb } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';
import { logIntegration } from '@/lib/adapters/traced';
import { traceLog } from '@/lib/trace';

/**
 * POST /api/internal/dropship/shopify/tasks/result
 *   { shop_domain, task_id, lease_id, ok: true,  fulfillment_id: "gid://shopify/Fulfillment/123" }
 *   { shop_domain, task_id, lease_id, ok: false, code?, message? }
 *
 * The Octopus Dropship Shopify app reports what happened to a tracking task it claimed. Auth: Bearer
 * OCTOPUS_INTERNAL_CONNECT_SECRET. c1_shopify_task_result (migration 357) only accepts a task of a Shopify connection for that
 * exact shop (one 404 for "no such task" and "not this shop's"). Idempotent: success stores the fulfilment GID once and a
 * repeat is a no-op ({ duplicate: true }); a failure counts only from the current lease (409 LEASE_EXPIRED otherwise) and
 * then backs off like every store task. Store tokens never pass through here.
 */
export const maxDuration = 30;

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GID_RE = /^gid:\/\/shopify\/Fulfillment\/\d+$/;

export async function POST(req: Request) {
  const denied = checkInternalApp(req);
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return problem(400, 'INVALID_INPUT', 'Body must be JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return problem(400, 'INVALID_INPUT', 'Body must be an object.');
  const shop = String(body.shop_domain ?? '').trim().toLowerCase();
  const taskId = String(body.task_id ?? '').trim();
  const leaseId = String(body.lease_id ?? '').trim();
  if (!SHOP_RE.test(shop)) return problem(400, 'INVALID_INPUT', 'Missing or malformed shop_domain.');
  if (!UUID_RE.test(taskId)) return problem(400, 'INVALID_INPUT', 'Missing or malformed task_id.');
  if (!UUID_RE.test(leaseId)) return problem(400, 'INVALID_INPUT', 'Missing or malformed lease_id.');
  if (typeof body.ok !== 'boolean') return problem(400, 'INVALID_INPUT', 'ok must be true or false.');
  const fulfillmentId = body.ok ? String(body.fulfillment_id ?? '').trim() : null;
  if (body.ok && !GID_RE.test(fulfillmentId ?? '')) return problem(400, 'INVALID_INPUT', 'fulfillment_id must be a Shopify Fulfillment GID.');
  const code = body.ok ? null : String(body.code ?? 'UNEXPECTED').toUpperCase().replace(/[^A-Z_]/g, '_').slice(0, 60) || 'UNEXPECTED';
  const message = body.ok ? null : `${code}: ${String(body.message ?? 'Shopify did not accept the fulfilment.').replace(/\s+/g, ' ').slice(0, 220)}`;

  const sb = createAdminClient();
  const started = Date.now();
  const res = await sb.rpc('c1_shopify_task_result', {
    p_task: taskId, p_shop_domain: shop, p_lease: leaseId, p_ok: body.ok, p_external_ref: fulfillmentId, p_error: message,
  });
  if (res.error) {
    const msg = res.error.message ?? '';
    if (msg.startsWith('LEASE_EXPIRED')) return problem(409, 'LEASE_EXPIRED', 'This task was claimed again; the newer attempt decides.');
    if (msg.startsWith('INVALID_INPUT')) return problem(400, 'INVALID_INPUT', msg.replace(/^INVALID_INPUT:\s*/, ''));
    if (msg.startsWith('NOT_FOUND')) traceLog('warn', 'shopify_task_result_not_found', { shop, task: taskId });
    return problemFromDb(res.error);
  }
  const out = res.data as { status: string; duplicate?: boolean };
  if (!out.duplicate) {
    await logIntegration({
      code: 'shopify', direction: 'in', endpoint: 'tasks.result', status: body.ok ? 200 : 502, durationMs: Date.now() - started,
      request: { shop, task: taskId, ok: body.ok },
      summary: body.ok ? `Shopify fulfilment ${fulfillmentId} created for task ${taskId} (${shop})` : `Shopify fulfilment failed for task ${taskId} (${shop}): ${message}`,
    }).catch(() => undefined);
  }
  return json({ ok: true, status: out.status, duplicate: !!out.duplicate });
}
