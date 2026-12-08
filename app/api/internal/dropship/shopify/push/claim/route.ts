import { checkInternalApp } from '@/lib/api/internal';
import { json, problem, problemFromDb } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';
import { ForbiddenKeyError, toAdapterClaimResponse } from '@/lib/dropship-push-contract';
import { dropshipSettings } from '@/lib/dropship';
import { traceLog } from '@/lib/trace';

/**
 * POST /api/internal/dropship/shopify/push/claim   { shop_domain, limit? }
 *
 * The Octopus Dropship Shopify app claims due push / unlink jobs for ONE store. Auth: Bearer OCTOPUS_INTERNAL_CONNECT_SECRET
 * (checkInternalApp, constant-time). ds_push_claim_for_shop (migration 342) only returns jobs of an active Shopify connection
 * for that exact shop domain, so the app can never lock another store's jobs.
 *
 * The answer is built by toAdapterClaimResponse from explicit field lists: job_id, kind, attempts, max_attempts and the
 * merchant-safe payload, plus stock_policy (units per stock label, owner setting dropship.stock_quantities — null parks
 * push jobs in the app rather than guessing a quantity). The job's pricing snapshot and internal ids never leave.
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
  const shop = String(body.shop_domain ?? '').trim().toLowerCase();
  if (!SHOP_RE.test(shop)) return problem(400, 'INVALID_INPUT', 'Missing or malformed shop_domain.');
  const limit = Math.max(1, Math.min(Number.isInteger(body.limit) ? Number(body.limit) : 5, 20));

  const sb = createAdminClient();
  const res = await sb.rpc('ds_push_claim_for_shop', { p_worker: 'shopify-app', p_shop_domain: shop, p_limit: limit });
  if (res.error) return problemFromDb(res.error);

  const rows = (res.data ?? []) as Record<string, unknown>[];
  let stockPolicy = null;
  if (rows.length) {
    try {
      stockPolicy = (await dropshipSettings()).stockQuantities;
    } catch {
      traceLog('warn', 'shopify_push_claim_policy_unreadable', { shop });
    }
  }

  try {
    return json(toAdapterClaimResponse(rows, stockPolicy));
  } catch (error) {
    // a forbidden key made it into a payload: deliver nothing (the claimed jobs resume after the 10-minute stale lock)
    traceLog('error', 'shopify_push_claim_forbidden_key', { shop, path: error instanceof ForbiddenKeyError ? error.path : 'unknown' });
    return problem(500, 'PAYLOAD_REJECTED', 'A job payload failed the white-label check and was not sent.');
  }
}
