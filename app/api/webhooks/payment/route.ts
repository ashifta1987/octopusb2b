import { getPayment } from '@/lib/adapters';
import { isUuid } from '@/lib/api/handler';
import { json, problem } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';
import { sha256, traceLog } from '@/lib/trace';

/**
 * POST /api/webhooks/payment — legacy staging-only payment partner webhook (SPEC §7, P5).
 * Refused with 404 whenever APP_ENVIRONMENT !== 'staging' or VERCEL_ENV === 'production'.
 * Verifies the signature with dedicated PAYMENT_WEBHOOK_SECRET (never falls back to WEBHOOK_SIGNING_SECRET).
 * `topup.succeeded` → requires mandatory positive amount matching wallet_topups.amount_cents and calls confirm_topup.
 */
export async function POST(req: Request) {
  if (process.env.APP_ENVIRONMENT !== 'staging' || process.env.VERCEL_ENV === 'production') {
    return problem(404, 'NOT_FOUND', 'Not found.');
  }
  const raw = await req.text();
  const sb = createAdminClient();
  const t0 = Date.now();
  const endpoint = 'POST /api/webhooks/payment';
  let events;
  try {
    events = await getPayment().parseWebhook(raw, req.headers);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    traceLog('warn', 'payment_webhook_rejected', { reason: msg });
    if (msg === 'Not available') {
      return problem(404, 'NOT_FOUND', 'Not found.');
    }
    if (msg === 'NOT_CONFIGURED') {
      await sb.from('integration_logs').insert({ integration_code: 'payment', direction: 'in', status: 503, summary: 'webhook secret not configured (PAYMENT_WEBHOOK_SECRET missing)', endpoint, request_sha: sha256(raw), duration_ms: Date.now() - t0 });
      return problem(503, 'NOT_CONFIGURED', 'Payment webhook secret is not configured.');
    }
    await sb.from('integration_logs').insert({ integration_code: 'payment', direction: 'in', status: msg === 'BAD_SIGNATURE' ? 401 : 400, summary: `webhook rejected: ${msg} (hmac ${msg === 'BAD_SIGNATURE' ? 'failed' : 'ok'})`.slice(0, 500), endpoint, request_sha: sha256(raw), duration_ms: Date.now() - t0 });
    return msg === 'BAD_SIGNATURE' ? problem(401, 'BAD_SIGNATURE', 'Invalid or expired signature.') : problem(400, 'INVALID_PAYLOAD', 'Could not parse webhook.');
  }

  const results: { event: string; outcome: string }[] = [];
  for (const ev of events) {
    if (!ev.providerEventId) {
      results.push({ event: '(missing id)', outcome: 'ignored' });
      continue;
    }
    if (ev.kind !== 'topup.succeeded') {
      results.push({ event: ev.providerEventId, outcome: `ignored:${ev.kind}` });
      continue;
    }
    const { data: seen } = await sb.from('journals').select('id, trace_id').eq('idempotency_key', `topup-evt:${ev.providerEventId}`).maybeSingle();
    if (seen) {
      // SPEC §10.2 / §21: a replay is a no-op, recorded as an idempotency hit linked to the original trace
      await sb.from('idempotency_hits').insert({ scope: 'payment_webhook', key: ev.providerEventId, original_trace_id: seen.trace_id ?? null, detail: { outcome: 'duplicate', journal_id: seen.id } });
      results.push({ event: ev.providerEventId, outcome: 'duplicate' });
      continue;
    }
    let q = sb.from('wallet_topups').select('id, amount_cents, status').order('created_at', { ascending: false }).limit(1);
    q = ev.reference && isUuid(ev.reference) ? q.eq('id', ev.reference) : q.eq('reference', ev.reference ?? '').in('status', ['pending', 'initiated']);
    const { data: topup } = await q.maybeSingle();
    if (!topup) {
      results.push({ event: ev.providerEventId, outcome: 'unmatched' });
      continue;
    }
    if (topup.status === 'credited') {
      await sb.from('idempotency_hits').insert({ scope: 'payment_webhook', key: ev.providerEventId, detail: { outcome: 'already_credited', topup_id: topup.id } });
      results.push({ event: ev.providerEventId, outcome: 'already_credited' });
      continue;
    }
    if (typeof ev.amountCents !== 'number' || !Number.isFinite(ev.amountCents) || ev.amountCents <= 0) {
      results.push({ event: ev.providerEventId, outcome: 'amount_missing' });
      continue;
    }
    if (Number(ev.amountCents) !== Number(topup.amount_cents)) {
      results.push({ event: ev.providerEventId, outcome: 'amount_mismatch' });
      continue;
    }
    const { error } = await sb.rpc('confirm_topup', { p_topup: topup.id, p_provider_event: ev.providerEventId });
    if (error) {
      console.error('[webhooks/payment]', error.message);
      await sb.from('integration_logs').insert({ integration_code: 'payment', direction: 'in', status: 500, summary: `confirm_topup failed: ${error.message}`.slice(0, 500), endpoint, request_sha: sha256(raw), duration_ms: Date.now() - t0 });
      return problem(500, 'CONFIRM_FAILED', 'Could not confirm top-up; please retry.');
    }
    results.push({ event: ev.providerEventId, outcome: 'credited' });
  }
  const out = { ok: true, results };
  await sb.from('integration_logs').insert({
    integration_code: 'payment',
    direction: 'in',
    status: 200,
    summary: `hmac ok · ${results.map((r) => `${r.event}:${r.outcome}`).join(', ') || 'no events'}`.slice(0, 500),
    endpoint,
    request_sha: sha256(raw),
    response_sha: sha256(JSON.stringify(out)),
    duration_ms: Date.now() - t0,
  });
  return json(out);
}
