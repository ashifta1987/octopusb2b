import 'server-only';
import { createAdminClient } from '@/lib/supabase/server';
import { logIntegration } from '@/lib/adapters/traced';
import { AfterShipAdapter, AfterShipError } from './index';
import { aftershipCredentials, aftershipPrefix } from './credentials';

/**
 * AfterShip register + reconcile (cron job 'aftership-sync'; pg_cron job_aftership_sync every 30 min) for the dropship /
 * B2B `shipments` table. Targets come from aftership_poll_targets():
 *   - no AfterShip id → createTracking(); keep the returned id (4003 "already exists" is success)
 *   - id + stale      → fetchTrackingById(); each checkpoint through system_record_tracking() (duplicates are no-ops)
 * Never calls AfterShip unless the integrations row is in LIVE mode with a key (there is no AfterShip sandbox).
 * Throttled under the 5 requests/second limit and inside a 50 s budget (the route's maxDuration is 60 s).
 * RATE_LIMITED / UNREACHABLE stop the run and are retried next time; REFUSED / NOT_FOUND are logged and skipped.
 */
const GAP_MS = 250; // 4 requests/second
const BUDGET_MS = 50_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type AfterShipSyncResult = { mode: string; targets: number; registered: number; reconciled: number; events: number; skipped: string[]; stoppedEarly: string | null };

export async function syncAfterShip(limit = 100): Promise<AfterShipSyncResult> {
  const sb = createAdminClient();
  const started = Date.now();
  const res: AfterShipSyncResult = { mode: 'off', targets: 0, registered: 0, reconciled: 0, events: 0, skipped: [], stoppedEarly: null };
  const { data: integ } = await sb.from('integrations').select('mode, config').eq('code', 'aftership').maybeSingle();
  res.mode = (integ?.mode as string | undefined) ?? 'off';
  if (res.mode !== 'live') return res; // sandbox / off: no call at all
  const creds = aftershipCredentials(aftershipPrefix(integ?.config));
  if (!creds) {
    res.stoppedEarly = 'AfterShip API key is not set on the server';
    return res;
  }
  const { data: targets, error } = await sb.rpc('aftership_poll_targets', { p_limit: limit, p_stale_hours: 6 });
  if (error) throw new Error(`aftership_poll_targets: ${error.message}`);
  const rows = (targets ?? []) as { shipment_id: string; tracking_no: string; carrier_code: string | null; aftership_tracking_id: string | null; order_ref: string | null; needs: 'register' | 'reconcile' }[];
  res.targets = rows.length;

  const adapter = new AfterShipAdapter({
    apiKey: creds.apiKey,
    mode: 'live',
    onCall: (c) => logIntegration({ code: 'aftership', direction: 'out', endpoint: c.endpoint, status: c.status, summary: `AfterShip ${c.endpoint} → ${c.status}`, request: c.request, response: c.response, durationMs: c.durationMs }),
  });

  for (const t of rows) {
    if (Date.now() - started > BUDGET_MS) {
      res.stoppedEarly = 'time budget reached; the rest run next time';
      break;
    }
    try {
      if (t.needs === 'register') {
        const r = await adapter.createTracking({ trackingNo: t.tracking_no, orderRef: t.order_ref });
        if (r.id) {
          await sb.from('shipments').update({ aftership_tracking_id: r.id }).eq('id', t.shipment_id).is('aftership_tracking_id', null);
          res.registered++;
        } else res.skipped.push(`${t.tracking_no}: registered earlier, id not recoverable — check in AfterShip`);
      } else if (t.aftership_tracking_id) {
        const tr = await adapter.fetchTrackingById(t.aftership_tracking_id);
        for (const e of tr.events) {
          const { data, error: recErr } = await sb.rpc('system_record_tracking', {
            p_tracking_no: t.tracking_no,
            p_provider_event: e.providerEventId,
            p_status: e.status,
            p_description: e.description,
            p_location: e.location,
            p_occurred_at: e.occurredAt,
          });
          if (recErr) throw new Error(`record: ${recErr.message}`);
          if (data) res.events++;
        }
        res.reconciled++;
      }
    } catch (e) {
      if (e instanceof AfterShipError && e.retryable) {
        res.stoppedEarly = `${e.code}: ${e.message}`;
        break; // leave the rest for the next run
      }
      res.skipped.push(`${t.tracking_no}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
    }
    await sleep(GAP_MS);
  }

  await sb.from('integration_logs').insert({
    integration_code: 'aftership',
    direction: 'out',
    status: res.stoppedEarly ? 207 : res.skipped.length ? 207 : 200,
    duration_ms: Date.now() - started,
    summary: `aftership-sync: ${res.targets} target(s), ${res.registered} registered, ${res.reconciled} reconciled, ${res.events} new event(s)${res.skipped.length ? `, ${res.skipped.length} skipped` : ''}${res.stoppedEarly ? ` — stopped: ${res.stoppedEarly}` : ''}`.slice(0, 500),
  });
  return res;
}
