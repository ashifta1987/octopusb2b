import { checkInternalApp } from '@/lib/api/internal';
import { json, problem, problemFromDb } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';
import { pickJobResult } from '@/lib/dropship-push-contract';
import { traceLog } from '@/lib/trace';

/**
 * POST /api/internal/dropship/shopify/push/result
 *   { shop_domain, job_id, ok: true,  result }
 *   { shop_domain, job_id, ok: false, code, message, retry_after_s?, permanent? }
 *
 * The Octopus Dropship Shopify app reports the outcome of a job it claimed. Auth: Bearer OCTOPUS_INTERNAL_CONNECT_SECRET.
 * The job must belong to an active Shopify connection for that exact shop and be 'running' — the app can never complete or
 * fail another store's job. The result is rebuilt from explicit field lists (pickJobResult) before ds_push_complete sees it;
 * failure code / message are trimmed to the shape ds_push_fail stores and the merchant reads on Pushed products.
 */
export const maxDuration = 30;

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: Request) {
  const denied = checkInternalApp(req);
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return problem(400, 'INVALID_INPUT', 'Body must be JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return problem(400, 'INVALID_INPUT', 'Body must be an object.');
  const shop = String(body.shop_domain ?? '').trim().toLowerCase();
  const jobId = String(body.job_id ?? '').trim();
  if (!SHOP_RE.test(shop)) return problem(400, 'INVALID_INPUT', 'Missing or malformed shop_domain.');
  if (!UUID_RE.test(jobId)) return problem(400, 'INVALID_INPUT', 'Missing or malformed job_id.');
  if (typeof body.ok !== 'boolean') return problem(400, 'INVALID_INPUT', 'ok must be true or false.');

  const sb = createAdminClient();
  const job = await sb
    .from('dropship_push_jobs')
    .select('id, kind, status, payload, store_connections!inner(shop_domain, platform, status)')
    .eq('id', jobId)
    .maybeSingle();
  if (job.error) return problemFromDb(job.error);
  const conn = (job.data?.store_connections ?? null) as unknown as { shop_domain: string; platform: string; status: string } | null;
  // one answer for "no such job" and "not your job": the caller learns nothing about other stores
  if (!job.data || !conn || conn.platform !== 'shopify' || String(conn.shop_domain).toLowerCase() !== shop) {
    traceLog('warn', 'shopify_push_result_not_found', { shop, job: jobId });
    return problem(404, 'NOT_FOUND', 'No such job for this shop.');
  }
  if (job.data.status !== 'running') return problem(409, 'JOB_NOT_RUNNING', 'That job is not running.');

  if (body.ok) {
    const sent = ((job.data.payload as { variants?: { variant_id?: unknown }[] } | null)?.variants ?? []).map((v) => String(v.variant_id));
    const result = pickJobResult(job.data.kind === 'unlink' ? 'unlink' : 'push', body.result, sent);
    if (!result) return problem(400, 'INVALID_INPUT', 'result is missing or malformed.');
    const done = await sb.rpc('ds_push_complete', { p_job_id: jobId, p_result: result });
    if (done.error) {
      // Shopify already has the change; say so loudly — the listing would otherwise stay unlinked
      traceLog('error', 'shopify_push_complete_failed', { shop, job: jobId, code: done.error.code ?? null });
      return problemFromDb(done.error);
    }
    return json({ ok: true });
  }

  const code = String(body.code ?? 'UNEXPECTED').toUpperCase().replace(/[^A-Z_]/g, '_').slice(0, 60) || 'UNEXPECTED';
  const message = String(body.message ?? 'Something went wrong while pushing.').slice(0, 480);
  const retry = Number.isInteger(body.retry_after_s) && (body.retry_after_s as number) >= 0 ? Math.min(body.retry_after_s as number, 86_400) : null;
  const failed = await sb.rpc('ds_push_fail', {
    p_job_id: jobId,
    p_code: code,
    p_message: message,
    p_retry_after_s: retry,
    p_permanent: body.permanent === true,
  });
  if (failed.error) return problemFromDb(failed.error);
  return json({ ok: true });
}
