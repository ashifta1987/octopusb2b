import 'server-only';
import { createAdminClient } from '@/lib/supabase/server';
import { readCredential } from '@/lib/connectors/credentials';
import { createShopifyAdminClient } from '@/lib/shopify/admin-graphql';
import { runPushJob, type ClaimedJob } from '@/lib/dropship-push-runner';
import type { StockQuantityPolicy } from '@/lib/shopify/product-set';
import { dropshipSettings } from '@/lib/dropship';
import { traceLog } from '@/lib/trace';

/**
 * Dropship Step 5 — the push executor.
 *
 * This is the piece dropship-push-runner.ts named as missing: "the executor
 * (Step 5 adds it: decrypts the store token, calls ds_push_claim as the service
 * role, then this, then ds_push_complete / ds_push_fail)".
 *
 * Everything around it already existed. The runner holds the Shopify
 * orchestration, product-set.ts builds the merchant-safe payload, and the queue
 * functions handle claiming, retry and backoff. All this adds is the part that
 * could not be written before a store could be connected: open the token, build
 * a client, and report the outcome back to the queue.
 *
 * ds_push_claim only returns jobs whose store_connection is 'active', so a
 * disconnected or reconnecting store is skipped in SQL, not here.
 *
 * One Shopify client per store, not per job: the client carries that store's
 * rate-limit bucket, so sharing it across a store's jobs is what keeps the
 * cost-based throttling honest.
 */

const WORKER = 'vercel-cron';

type ConnectionRow = {
  id: string;
  shop_domain: string;
  octopus_location_id: string | null;
};

export type PushQueueSummary = {
  claimed: number;
  completed: number;
  failed: number;
  skipped: number;
  errors: string[];
};

/** Owner-set quantity per stock label. Absent → the runner parks the job for an hour. */
async function stockPolicy(): Promise<StockQuantityPolicy | null> {
  try {
    const s = await dropshipSettings();
    return s.stockQuantities;
  } catch (error) {
    traceLog('warn', 'dropship_push_policy_unreadable', {
      error: error instanceof Error ? error.message.slice(0, 200) : 'error',
    });
    return null;
  }
}

export async function runPushQueue(limit = 10): Promise<PushQueueSummary> {
  const sb = createAdminClient();
  const summary: PushQueueSummary = { claimed: 0, completed: 0, failed: 0, skipped: 0, errors: [] };

  const claim = await sb.rpc('ds_push_claim', { p_worker: WORKER, p_limit: limit });
  if (claim.error) throw new Error(`ds_push_claim: ${claim.error.message}`);

  const rows = (claim.data ?? []) as Array<{
    id: string;
    kind: 'push' | 'unlink';
    store_connection_id: string;
    attempts: number;
    max_attempts: number;
    payload: Record<string, unknown>;
  }>;
  summary.claimed = rows.length;
  if (rows.length === 0) return summary;

  // group by store, so each store gets one client and one rate-limit bucket
  const byStore = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = byStore.get(r.store_connection_id) ?? [];
    list.push(r);
    byStore.set(r.store_connection_id, list);
  }

  const policy = await stockPolicy();

  const connections = await sb
    .from('store_connections')
    .select('id, shop_domain, octopus_location_id')
    .in('id', [...byStore.keys()]);
  if (connections.error) throw new Error(`store_connections: ${connections.error.message}`);
  const connById = new Map<string, ConnectionRow>(
    (connections.data ?? []).map((c) => [String(c.id), c as ConnectionRow]),
  );

  for (const [connectionId, jobs] of byStore) {
    const conn = connById.get(connectionId);
    if (!conn) {
      // the connection vanished between claim and now
      await failJobs(sb, jobs, 'STORE_GONE', 'That store is no longer connected.', true, summary);
      continue;
    }

    let token: string;
    try {
      const credential = await readCredential(connectionId, 'access_token');
      if (!credential?.value) {
        await failJobs(
          sb, jobs, 'STORE_ACCESS_MISSING',
          'Store access is missing. Reconnect the store, then retry.', true, summary,
        );
        continue;
      }
      token = credential.value;
    } catch {
      // could not decrypt — a key problem, not the merchant's fault, so retry.
      // The reason is deliberately not logged: it can echo the sealed value.
      traceLog('error', 'dropship_push_token_unreadable', { shop: conn.shop_domain });
      await failJobs(
        sb, jobs, 'STORE_ACCESS_UNREADABLE',
        'Could not read the store access just now. Trying again shortly.', false, summary, 900,
      );
      continue;
    }

    let client;
    try {
      client = createShopifyAdminClient({ shopDomain: conn.shop_domain, accessToken: token });
    } catch {
      // createShopifyAdminClient only throws on a bad shop domain or empty token
      await failJobs(
        sb, jobs, 'STORE_UNUSABLE',
        'That store could not be reached. Reconnect the store.', true, summary,
      );
      continue;
    }

    for (const row of jobs) {
      const job: ClaimedJob = {
        id: row.id,
        kind: row.kind,
        attempts: row.attempts,
        max_attempts: row.max_attempts,
        payload: row.payload,
      };

      let outcome;
      try {
        outcome = await runPushJob(job, {
          client,
          locationGid: conn.octopus_location_id ?? '',
          policy,
        });
      } catch (error) {
        // the runner handles its own Shopify errors, so this is a bug or an
        // unexpected shape: retry rather than burn the job
        traceLog('error', 'dropship_push_runner_threw', {
          job: row.id,
          shop: conn.shop_domain,
          error: error instanceof Error ? error.message.slice(0, 200) : 'error',
        });
        outcome = {
          ok: false as const,
          code: 'UNEXPECTED',
          message: 'Something went wrong pushing this product. Trying again shortly.',
          retryAfterS: 300,
          permanent: false,
        };
      }

      if (outcome.ok) {
        const done = await sb.rpc('ds_push_complete', { p_job_id: row.id, p_result: outcome.result });
        if (done.error) {
          // Shopify already has the product; losing the result would leave the
          // listing unlinked, so say so loudly rather than silently moving on
          traceLog('error', 'dropship_push_complete_failed', {
            job: row.id, shop: conn.shop_domain, code: done.error.code ?? null,
          });
          summary.errors.push(`${row.id}: pushed but not recorded (${done.error.message})`);
          summary.failed++;
        } else {
          summary.completed++;
        }
        continue;
      }

      const failed = await sb.rpc('ds_push_fail', {
        p_job_id: row.id,
        p_code: outcome.code,
        p_message: outcome.message,
        p_retry_after_s: outcome.retryAfterS,
        p_permanent: outcome.permanent,
      });
      if (failed.error) summary.errors.push(`${row.id}: ${failed.error.message}`);
      summary.failed++;
    }
  }

  traceLog('info', 'dropship_push_queue_run', {
    claimed: summary.claimed,
    completed: summary.completed,
    failed: summary.failed,
    skipped: summary.skipped,
  });
  return summary;
}

async function failJobs(
  sb: ReturnType<typeof createAdminClient>,
  jobs: Array<{ id: string }>,
  code: string,
  message: string,
  permanent: boolean,
  summary: PushQueueSummary,
  retryAfterS: number | null = null,
) {
  for (const j of jobs) {
    const res = await sb.rpc('ds_push_fail', {
      p_job_id: j.id,
      p_code: code,
      p_message: message,
      p_retry_after_s: retryAfterS,
      p_permanent: permanent,
    });
    if (res.error) summary.errors.push(`${j.id}: ${res.error.message}`);
    summary.failed++;
  }
}
