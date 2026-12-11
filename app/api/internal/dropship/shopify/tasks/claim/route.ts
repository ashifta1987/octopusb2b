import { checkInternalApp } from '@/lib/api/internal';
import { json, problem, problemFromDb } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';
import { shopifyNotifyEnabled, shopifyTrackingTask, type ShopifyTaskRow, type ShopifyTrackingTask } from '@/lib/connectors/shopify-tasks';
import { logIntegration } from '@/lib/adapters/traced';
import { traceLog } from '@/lib/trace';

/**
 * POST /api/internal/dropship/shopify/tasks/claim   { shop_domain, limit? }
 *
 * The Octopus Dropship Shopify app claims due "send tracking" store tasks for ONE store (Task 1, 10 Dec 2026). Auth: Bearer
 * OCTOPUS_INTERNAL_CONNECT_SECRET (checkInternalApp, constant-time). c1_shopify_task_claim (migration 357) only returns tasks
 * of an active Shopify connection for that exact shop, atomically, each with a lease_id and a 10-minute lease.
 *
 * Each task carries tracking_info built by shopifyTrackingInfo() (white-label: company 'Other', our WS- reference, our /t/
 * link). send_tracking: the app passes it to Shopify fulfillmentCreate unchanged (on order.external_order_id = the
 * FulfillmentOrder GID, with lines when given), then reports to /tasks/result. update_tracking (363, a shipped reship):
 * fulfillmentTrackingInfoUpdate on fulfillment_id. Before creating, the app must check the fulfilment order's fulfilments for
 * one already carrying this reference (a lease can run out while it works). Tasks of cancelled orders are never handed out
 * (363). A task with nothing to send yet is failed here (back-off), never sent.
 * notify_customer (364): the store's setting as returned by the claim (already off on staging / when switched off site-wide),
 * and off unless SHOPIFY_NOTIFY_CUSTOMER_ENABLED=true here.
 */
export const maxDuration = 30;

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

export async function POST(req: Request) {
  const denied = checkInternalApp(req);
  if (denied) return denied;

  let body: { shop_domain?: unknown; limit?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return problem(400, 'INVALID_INPUT', 'Body must be JSON.');
  }
  const shop = String(body?.shop_domain ?? '').trim().toLowerCase();
  if (!SHOP_RE.test(shop)) return problem(400, 'INVALID_INPUT', 'Missing or malformed shop_domain.');
  const limit = Math.max(1, Math.min(Number.isInteger(body.limit) ? Number(body.limit) : 10, 50));

  const sb = createAdminClient();
  const started = Date.now();
  const res = await sb.rpc('c1_shopify_task_claim', { p_worker: 'shopify-app', p_shop_domain: shop, p_limit: limit });
  if (res.error) return problemFromDb(res.error);
  const rows = (res.data ?? []) as ShopifyTaskRow[];

  const origin = (process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/$/, '') || null;
  const names = new Map<string, string>();
  const company = async (carrier: unknown) => {
    if (typeof carrier !== 'string' || !carrier) return 'Other';
    if (!names.has(carrier)) {
      const { data } = await sb.from('carrier_tracking_names').select('company_name').eq('carrier', carrier).eq('platform', 'shopify').maybeSingle();
      names.set(carrier, (data?.company_name as string | null) || 'Other');
    }
    return names.get(carrier)!;
  };

  const notifyAllowed = shopifyNotifyEnabled();
  const tasks: ShopifyTrackingTask[] = [];
  for (const row of rows) {
    const task = shopifyTrackingTask(row, await company(row.detail?.carrier), origin, notifyAllowed);
    if (task) {
      tasks.push(task);
      continue;
    }
    // nothing to send yet: fail with back-off under this claim's lease (same rule as the other store connectors)
    const why = row.action === 'update_tracking' && !row.fulfillment_id ? 'No Shopify fulfilment to update yet.' : 'No tracking number yet.';
    const failed = await sb.rpc('c1_shopify_task_result', { p_task: row.id, p_shop_domain: shop, p_lease: row.lease_id, p_ok: false, p_error: why });
    if (failed.error) traceLog('warn', 'shopify_task_claim_fail_untrackable', { shop, task: row.id, code: failed.error.code ?? null });
  }

  if (rows.length) {
    await logIntegration({
      code: 'shopify', direction: 'out', endpoint: 'tasks.claim', status: 200, durationMs: Date.now() - started,
      request: { shop, limit }, summary: `Shopify app claimed ${tasks.length} tracking task(s) for ${shop}${rows.length > tasks.length ? `; ${rows.length - tasks.length} had nothing to send yet` : ''}`,
    }).catch(() => undefined);
  }
  return json({ tasks });
}
