import 'server-only';
import { traceLog } from '@/lib/trace';

/**
 * Shopify push · wakes the Octopus Dropship Shopify app so it claims and runs queued push jobs now.
 *
 * octopusb2b no longer runs pushes itself (8 Dec 2026): the app holds the store token — offline tokens expire hourly and only
 * the app can refresh them — so the app is the only executor. This call carries no job and no token; the app answers by
 * claiming through /api/internal/dropship/shopify/push/claim. Fire-and-forget: a lost wake only delays a push until the next
 * wake (merchant action or the daily cron), it never loses one — jobs stay queued in dropship_push_jobs.
 */
export async function wakeShopifyPush(shopDomain?: string | null): Promise<{ woke: boolean; status?: number }> {
  const appUrl = process.env.SHOPIFY_APP_URL?.replace(/\/+$/, '');
  const secret = process.env.OCTOPUS_INTERNAL_CONNECT_SECRET;
  if (!appUrl || !secret || secret.length < 32) return { woke: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(`${appUrl}/api/internal/push/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ shop_domain: shopDomain ?? null }),
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) traceLog('warn', 'shopify_push_wake_refused', { status: res.status });
    return { woke: res.ok, status: res.status };
  } catch {
    traceLog('warn', 'shopify_push_wake_unreachable', {});
    return { woke: false };
  } finally {
    clearTimeout(timer);
  }
}
