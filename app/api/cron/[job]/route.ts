import { getCarrier } from '@/lib/adapters';
import { checkCron } from '@/lib/api/cron';
import { json, problem } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';
import { runHsClassification } from '@/lib/hs/server';
import { pollCarrierTracking } from '@/lib/carriers/poll';
import { syncAfterShip } from '@/lib/integrations/aftership/sync';
import { connectorSyncNow } from '@/lib/connectors/runtime-server';
import { runTrackingWake, wakeShopifyPush } from '@/lib/dropship-push-wake';
import { ECB_SOURCE, fetchEcbDay, ratesPerUsd } from '@/lib/fx/ecb';
import { RUN_BUDGET_MS, syncRateCards, type SyncAccount, type SyncRun } from '@/lib/logistics/rate-card-sync';

/**
 * GET /api/cron/{job} — scheduled jobs (SPEC §10.3), protected by CRON_SECRET.
 * The SQL jobs are ALSO scheduled in pg_cron (migration 20261101000051) at their real cadence; this route is the
 * Vercel Cron fallback / manual trigger.
 */
type Sb = ReturnType<typeof createAdminClient>;

const SQL_JOBS: Record<string, string> = {
  'expire-quotes': 'job_expire_quotes',
  'ads-reset': 'job_reset_ad_budgets',
  'claim-windows': 'job_close_claim_windows',
  'order-inspection-windows': 'job_order_inspection_windows',
  'terms-publish': 'job_publish_scheduled_terms',
  certificates: 'job_certificate_expiry',
  cleanup: 'job_cleanup',
  'payment-reconciliation': 'run_payment_reconciliation',
  'credit-overdue': 'run_credit_and_saas_overdue_check',
  'dropship-weekly-statements': 'run_weekly_dropship_statements',
};

/** Shipments in transit with no carrier event for 12 h → ask the carrier adapter again (sandbox: no-op). */
async function trackingPoll(sb: Sb) {
  const cutoff = new Date(Date.now() - 12 * 3600_000).toISOString();
  const { data, error } = await sb
    .from('shipments')
    .select('id, code, carrier_code, tracking_no, last_event_at')
    .in('status', ['picked_up', 'in_transit', 'out_for_delivery'])
    .not('tracking_no', 'is', null)
    .or(`last_event_at.is.null,last_event_at.lt.${cutoff}`)
    .limit(100);
  if (error) throw new Error(error.message);
  let polled = 0;
  const failed: string[] = [];
  for (const s of data ?? []) {
    try {
      const carrier = getCarrier(s.carrier_code);
      // The adapter has no pull API yet: re-subscribe so the carrier re-sends events to our webhook.
      // In sandbox mode this is a no-op; live polling lands with the YunExpress credentials (open decision #8).
      await carrier.subscribeTracking(s.tracking_no!);
      polled++;
    } catch (e) {
      failed.push(`${s.code}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  await sb.from('integration_logs').insert({
    integration_code: 'yunexpress',
    direction: 'out',
    status: failed.length ? 207 : 200,
    summary: `tracking-poll: ${polled} stale shipment(s) re-subscribed${failed.length ? `, ${failed.length} failed` : ''}`,
  });
  return { stale: data?.length ?? 0, polled, failed };
}

export const maxDuration = 60;

/** Database side of the rate card sync: which accounts and lanes to price, the USD rate, and where the run is kept. */
function rateCardSyncDeps(sb: Sb) {
  return {
    accounts: async () => {
      const { data, error } = await sb.from('wh_carrier_accounts').select('id, carrier, name, mode, credential_env').eq('active', true);
      if (error) throw new Error(error.message);
      return (data ?? []) as SyncAccount[];
    },
    // The lanes worth pricing: every country a merchant may sell to, plus any that already has a card to refresh.
    countries: async () => {
      const [markets, cards] = await Promise.all([
        sb.from('dropship_markets').select('country'),
        sb.from('shipping_rate_cards').select('country').eq('active', true),
      ]);
      if (markets.error) throw new Error(markets.error.message);
      if (cards.error) throw new Error(cards.error.message);
      return [...(markets.data ?? []), ...(cards.data ?? [])].map((r) => String((r as { country: string }).country));
    },
    // One probe per currency against the platform's own FX (migrations 347-350), so the rate on the run is the rate
    // the rest of the platform uses. A large probe keeps the division's rounding error well under a cent.
    usdCentsPerMinorUnit: async (currency: string) => {
      if (currency.toUpperCase() === 'USD') return 1;
      const probe = 100_000_000;
      const { data, error } = await sb.rpc('fx_usd_cache_value', { p_amount: probe, p_currency: currency });
      if (error || data == null || Number(data) <= 0) return null;
      return Number(data) / probe;
    },
    log: async (row: Record<string, unknown>) => {
      await sb.from('integration_logs').insert(row);
    },
    record: async (run: SyncRun) => {
      const { data, error } = await sb.rpc('record_rate_card_sync_run', { p_run: run });
      if (error) throw new Error(error.message);
      return String(data);
    },
  };
}

export async function GET(req: Request, { params }: { params: Promise<{ job: string }> }) {
  const denied = checkCron(req);
  if (denied) return denied;
  const { job } = await params;
  const sb = createAdminClient();
  const started = Date.now();
  try {
    if (job === 'tracking-poll') return json({ ok: true, job, result: await trackingPoll(sb), duration_ms: Date.now() - started });
    // C0: Warehouse OS live labels on the way → ask the carrier for new events (pg_cron job_carrier_tracking_poll calls this every 30 min)
    if (job === 'carrier-tracking-poll') return json({ ok: true, job, result: await pollCarrierTracking(), duration_ms: Date.now() - started });
    // AfterShip: register dropship/B2B shipments and reconcile stale ones (pg_cron job_aftership_sync every 30 min; no-op unless AfterShip is live)
    if (job === 'aftership-sync') return json({ ok: true, job, result: await syncAfterShip(), duration_ms: Date.now() - started });
    // HS headings for products still queued (imports over the per-run AI cap, or interrupted background runs)
    // CONN S1: connector webhooks inbox, store tasks (tracking / cancellation answers) and the hourly order catch-up (pg_cron job_connector_sync every 5 min, only when there is work)
    if (job === 'connector-sync') return json({ ok: true, job, result: await connectorSyncNow(), duration_ms: Date.now() - started });
    // CONN S6: daily ECB reference rates → dropship_fx_rates (pg_cron job_fx_ecb, weekdays 15:30 UTC)
    if (job === 'fx-ecb') {
      const day = await fetchEcbDay();
      const rates = ratesPerUsd(day);
      if (!rates) throw new Error('The ECB feed has no USD rate today.');
      const { data, error } = await sb.rpc('c6_fx_record', { p_rates: rates, p_source: ECB_SOURCE, p_date: day.date });
      if (error) throw new Error(error.message);
      return json({ ok: true, job, result: data, ecb_date: day.date, duration_ms: Date.now() - started });
    }
    // CONN S6: the auto-sync engine also runs from pg_cron directly (c6_engine_run); this is the manual trigger
    if (job === 'dropship-sync') {
      const { data, error } = await sb.rpc('c6_engine_run');
      if (error) throw new Error(error.message);
      return json({ ok: true, job, result: data, duration_ms: Date.now() - started });
    }
    // Shopify push safety net: a WAKE call, not an executor. It asks the Octopus Dropship Shopify app to claim and run any
    // queued jobs (the app holds and refreshes the store token); octopusb2b never touches Shopify itself.
    if (job === 'dropship-push-wake') return json({ ok: true, job, result: await wakeShopifyPush(), duration_ms: Date.now() - started });
    // Shopify tracking wake: the app claims due tracking tasks (357/363) for every shop it has a session for. Called every 15 min
    // by pg_cron job_shopify_tracking_recovery (?source=recovery, already rate-limited in the DB) and daily by Vercel Cron
    // (safety net). Both: no wake when nothing is claimable (364).
    if (job === 'dropship-tracking-wake') {
      const source = new URL(req.url).searchParams.get('source') === 'recovery' ? 'recovery' : 'cron';
      return json({ ok: true, job, result: await runTrackingWake(source), duration_ms: Date.now() - started });
    }
    if (job === 'hs-classify') return json({ ok: true, job, result: await runHsClassification(), duration_ms: Date.now() - started });
    // Rate card sync: ask each live carrier what it charges at a spread of weights and record the card that would fit.
    // It records only — a person proposes (save_rate_card_import) and a second person approves. See lib/logistics/rate-card-sync.ts.
    if (job === 'rate-card-sync') {
      const budget = Number(new URL(req.url).searchParams.get('budget_ms'));
      return json({
        ok: true, job,
        result: await syncRateCards({ ...rateCardSyncDeps(sb), budgetMs: Number.isFinite(budget) ? budget : RUN_BUDGET_MS }),
        duration_ms: Date.now() - started,
      });
    }
    const fn = SQL_JOBS[job];
    if (!fn) return problem(404, 'NOT_FOUND', `Unknown job "${job}". Jobs: ${[...Object.keys(SQL_JOBS), 'tracking-poll', 'carrier-tracking-poll', 'aftership-sync', 'hs-classify', 'connector-sync', 'fx-ecb', 'dropship-sync', 'dropship-push-wake', 'dropship-tracking-wake', 'rate-card-sync', 'outbox'].join(', ')}`);
    const { data, error } = await sb.rpc(fn);
    if (error) throw new Error(error.message);
    return json({ ok: true, job, result: data ?? null, duration_ms: Date.now() - started });
  } catch (e) {
    console.error(`[cron/${job}]`, e);
    return problem(500, 'JOB_FAILED', e instanceof Error ? e.message : String(e));
  }
}

export const POST = GET;
