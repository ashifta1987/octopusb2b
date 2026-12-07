import { json, problem } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';
import { sha256, traceLog } from '@/lib/trace';
import { aftershipWebhookSecret } from '@/lib/integrations/aftership/credentials';
import { eventsFromTracking, verifyAfterShipSignature } from '@/lib/integrations/aftership';

/**
 * POST /api/webhooks/aftership — AfterShip tracking webhook for the dropship / B2B `shipments` table (NOT wh_shipments).
 * Replaces the staging-only Supabase edge function `aftership-webhook`, so partner HTTP lives in the app (repo, CI, review).
 *  1. verify `aftership-hmac-sha256` = base64(HMAC-SHA256(raw body, AFTERSHIP_WEBHOOK_SECRET)) before parsing anything
 *  2. parse `msg` (the tracking object) through the adapter; tags mapped with aftershipStatus() (never a raw tag)
 *  3. record each checkpoint with system_record_tracking(); NOT_FOUND = a tracking we don't know (not a failure);
 *     a false return = duplicate → idempotency_hits (scope 'aftership_webhook'), exactly like the YunExpress route
 *  4. remember AfterShip's tracking id on the shipment when it is not stored yet (the reconcile job reads by id)
 *  5. one summary integration_logs row with request/response hashes. Replays are no-ops.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  const sb = createAdminClient();
  const t0 = Date.now();
  const endpoint = 'POST /api/webhooks/aftership';
  if (!verifyAfterShipSignature(raw, req.headers.get('aftership-hmac-sha256'), aftershipWebhookSecret())) {
    traceLog('warn', 'aftership_webhook_bad_signature');
    await sb.from('integration_logs').insert({ integration_code: 'aftership', direction: 'in', status: 401, summary: 'webhook signature rejected (hmac failed)', endpoint, request_sha: sha256(raw), duration_ms: Date.now() - t0 });
    return problem(401, 'BAD_SIGNATURE', 'Invalid signature.');
  }
  let body: { event?: string; msg?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return problem(400, 'INVALID_JSON', 'Body must be JSON.');
  }

  const tracking = eventsFromTracking(body.msg);
  const result = { event: body.event ?? null, received: tracking?.events.length ?? 0, recorded: 0, duplicates: 0, unknown: [] as string[] };
  if (tracking) {
    for (const e of tracking.events) {
      const { data, error } = await sb.rpc('system_record_tracking', {
        p_tracking_no: e.trackingNo,
        p_provider_event: e.providerEventId,
        p_status: e.status,
        p_description: e.description,
        p_location: e.location,
        p_occurred_at: e.occurredAt,
      });
      if (error) {
        if (error.message.startsWith('NOT_FOUND')) {
          if (!result.unknown.includes(e.trackingNo)) result.unknown.push(e.trackingNo);
          continue;
        }
        console.error('[webhooks/aftership]', error.message);
        await sb.from('integration_logs').insert({ integration_code: 'aftership', direction: 'in', status: 500, summary: `record failed: ${error.message}`.slice(0, 500), endpoint, request_sha: sha256(raw), duration_ms: Date.now() - t0 });
        return problem(500, 'RECORD_FAILED', 'Could not record tracking event; please retry.');
      }
      if (data) result.recorded++;
      else {
        result.duplicates++;
        const { data: first } = await sb.from('tracking_events').select('id, trace_id').eq('provider_event_id', e.providerEventId).limit(1).maybeSingle();
        await sb.from('idempotency_hits').insert({ scope: 'aftership_webhook', key: e.providerEventId, original_trace_id: first?.trace_id ?? null, detail: { tracking_no: e.trackingNo, tracking_event_id: first?.id ?? null } });
      }
    }
    // keep AfterShip's id for the reconcile job (only where it is still empty; never overwrite)
    if (!result.unknown.includes(tracking.trackingNo)) {
      await sb.from('shipments').update({ aftership_tracking_id: tracking.id }).eq('tracking_no', tracking.trackingNo).is('aftership_tracking_id', null).then(
        () => undefined,
        () => undefined,
      );
    }
  }
  const out = { ok: true, ...result };
  await sb.from('integration_logs').insert({
    integration_code: 'aftership',
    direction: 'in',
    status: 200,
    summary: `tracking webhook (hmac ok): ${result.recorded} new, ${result.duplicates} duplicate, ${result.unknown.length} unknown tracking number(s)`,
    endpoint,
    request_sha: sha256(raw),
    response_sha: sha256(JSON.stringify(out)),
    duration_ms: Date.now() - t0,
  });
  return json(out);
}
