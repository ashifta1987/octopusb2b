import 'server-only';
import { traceLog } from '@/lib/trace';
import { createAdminClient } from '@/lib/supabase/server';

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
  const r = await wakeShopifyTracking().catch(() => ({ woke: false }) as { woke: boolean; status?: number });
  // 364: a successful event wake keeps the 15-minute recovery job quiet for the next 10 minutes
  if (r.woke) await noteTrackingWake('event');
  return r;
}

export type TrackingWakeSource = 'event' | 'recovery' | 'cron';
export type TrackingWakeStatus = { claimable: number; last_wake_at: string | null; last_source: string | null; last_recovery_at: string | null };

/** Minutes after ANY recorded wake during which the daily safety net (and the recovery job, in SQL) does not wake again. */
export const TRACKING_WAKE_GAP_MIN = 10;

/**
 * Should the cron route wake the app's tracking runner? (migration 364)
 *  · nothing claimable → never (no-op);
 *  · source 'recovery' (pg_cron job_shopify_tracking_recovery): the database already applied the rate limit and recorded the
 *    wake before calling us — re-applying the gap here would only see its own record, so wake;
 *  · source 'cron' (daily Vercel safety net / manual): skip when any wake was recorded in the last TRACKING_WAKE_GAP_MIN minutes.
 */
export function decideTrackingWake(source: Exclude<TrackingWakeSource, 'event'>, st: TrackingWakeStatus, now: Date = new Date()):
  { wake: true } | { wake: false; reason: 'no_tasks' | 'recent_wake' } {
  if (!(Number(st.claimable) > 0)) return { wake: false, reason: 'no_tasks' };
  if (source === 'recovery') return { wake: true };
  const last = st.last_wake_at ? Date.parse(st.last_wake_at) : NaN;
  if (Number.isFinite(last) && now.getTime() - last < TRACKING_WAKE_GAP_MIN * 60_000) return { wake: false, reason: 'recent_wake' };
  return { wake: true };
}

/** Records a successful wake (feeds the recovery rate limit). Never throws: bookkeeping must not break a wake. */
export async function noteTrackingWake(source: TrackingWakeSource): Promise<void> {
  try {
    const { error } = await createAdminClient().rpc('c1_shopify_tracking_wake_note', { p_source: source });
    if (error) traceLog('warn', 'shopify_tracking_wake_note_failed', { source, code: error.code ?? null });
  } catch {
    traceLog('warn', 'shopify_tracking_wake_note_failed', { source });
  }
}

/**
 * GET /api/cron/dropship-tracking-wake[?source=recovery] — gated wake. Before migration 364 exists (status RPC missing) it
 * falls back to the old unconditional wake, so the code can ship before the migration.
 */
export async function runTrackingWake(source: Exclude<TrackingWakeSource, 'event'>) {
  const sb = createAdminClient();
  const st = await sb.rpc('c1_shopify_tracking_wake_status');
  if (st.error || !st.data) {
    traceLog('warn', 'shopify_tracking_wake_status_unavailable', { code: st.error?.code ?? null });
    return { ...(await wakeShopifyTracking()), gated: false, source };
  }
  const d = decideTrackingWake(source, st.data as TrackingWakeStatus);
  if (!d.wake) return { woke: false, skipped: d.reason, source };
  const r = await wakeShopifyTracking();
  if (r.woke && source !== 'recovery') await noteTrackingWake(source);
  return { ...r, gated: true, source };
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
