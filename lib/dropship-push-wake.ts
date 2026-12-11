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
  return wakeShopifyApp('/api/internal/push/run', 'shopify_push_wake', shopDomain);
}

/**
 * Shopify tracking · wakes the app so it claims due "send tracking" tasks (migration 357) and creates the fulfilment with
 * tracking in Shopify. Same contract as the push wake: no task, no token in the call; a lost wake only delays tracking until
 * the next wake — the tasks stay in dropship_channel_tasks under their lease rules.
 */
export async function wakeShopifyTracking(shopDomain?: string | null): Promise<{ woke: boolean; status?: number }> {
  return wakeShopifyApp('/api/internal/tracking/run', 'shopify_tracking_wake', shopDomain);
}

/**
 * Immediate wake after a warehouse step shipped orders (dispatch batch closed, freight pallet dispatched, collection handed
 * over). The shipped trigger has already queued the send_tracking tasks in the same transaction; this only tells the app to
 * claim them now instead of at the next safety-net run. No shop is named (the step can ship orders of many stores; the app
 * claims per shop it holds a session for). Never throws; nothing is woken when nothing shipped.
 */
export async function wakeShopifyTrackingAfterShipping(ordersShipped: number): Promise<{ woke: boolean; status?: number }> {
  if (!(ordersShipped > 0)) return { woke: false };
  return wakeShopifyTracking().catch(() => ({ woke: false }));
}

async function wakeShopifyApp(path: string, log: string, shopDomain?: string | null): Promise<{ woke: boolean; status?: number }> {
  const appUrl = process.env.SHOPIFY_APP_URL?.replace(/\/+$/, '');
  const secret = process.env.OCTOPUS_INTERNAL_CONNECT_SECRET;
  if (!appUrl || !secret || secret.length < 32) return { woke: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(`${appUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ shop_domain: shopDomain ?? null }),
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) traceLog('warn', `${log}_refused`, { status: res.status });
    return { woke: res.ok, status: res.status };
  } catch {
    traceLog('warn', `${log}_unreachable`, {});
    return { woke: false };
  } finally {
    clearTimeout(timer);
  }
}
