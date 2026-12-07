import { checkInternalApp } from '@/lib/api/internal';
import { json, problem, problemFromDb } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';

/**
 * GET /api/internal/dropship/shopify/status?shop=<shop>.myshopify.com
 *
 * Lets the embedded Shopify app tell the merchant whether their store is
 * already connected, instead of offering to connect one that already is.
 *
 * Says nothing about WHICH company owns the store. The app has no business
 * knowing that, and anyone who can open the embedded app can see this answer.
 */
export const maxDuration = 15;

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

export async function GET(req: Request) {
  const denied = checkInternalApp(req);
  if (denied) return denied;

  const shop = (new URL(req.url).searchParams.get('shop') ?? '').trim().toLowerCase();
  if (!SHOP_RE.test(shop)) {
    return problem(400, 'INVALID_INPUT', 'Missing or malformed shop parameter.');
  }

  const sb = createAdminClient();
  const res = await sb.rpc('s5_store_status', { p_shop_domain: shop });
  if (res.error) return problemFromDb(res.error);

  const out = res.data as { connected?: boolean; status?: string | null; shop_name?: string | null } | null;
  return json({
    connected: Boolean(out?.connected),
    status: out?.status ?? null,
    shop_name: out?.shop_name ?? null,
  });
}
