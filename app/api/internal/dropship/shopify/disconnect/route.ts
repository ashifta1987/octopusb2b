import { checkInternalApp } from '@/lib/api/internal';
import { json, problem, problemFromDb } from '@/lib/api/problem';
import { createAdminClient } from '@/lib/supabase/server';
import { deleteCredentials } from '@/lib/connectors/credentials';
import { traceLog } from '@/lib/trace';

/**
 * POST /api/internal/dropship/shopify/disconnect — Dropship Step 5.
 *
 * Called by the Shopify app's app/uninstalled webhook. Shopify has already revoked the token
 * and deleted the fulfilment service and its location by this point, so the stored Shopify ids
 * are stale. (Octopus B2B has not received or stored a Shopify token since 8 Dec 2026 — the app
 * keeps it. Any store_credentials row for a Shopify connection is a leftover from before then.)
 *
 * Idempotent on purpose: Shopify retries webhooks, and c1_connection_disconnect answers
 * `already: true` for a connection that is already disconnected. A shop we have never seen is
 * also a success — there is nothing to disconnect, and answering 404 would make Shopify retry
 * for two days over nothing.
 *
 * The connection ROW is kept (status disconnected). Reinstalling finds it and reactivates it,
 * with fresh Shopify ids; see s5_connection_activate.
 */
export const maxDuration = 30;

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const MAX_BYTES = 4_096;

export async function POST(req: Request) {
  const denied = checkInternalApp(req);
  if (denied) return denied;

  if (Number(req.headers.get('content-length') ?? '0') > MAX_BYTES) {
    return problem(413, 'TOO_LARGE', 'Body too large.');
  }

  let shopDomain: string | null = null;
  let reason: string | null = null;
  try {
    const raw = await req.text();
    if (raw.length > MAX_BYTES) return problem(413, 'TOO_LARGE', 'Body too large.');
    const body = JSON.parse(raw) as { shop_domain?: unknown; reason?: unknown };
    if (typeof body.shop_domain === 'string') shopDomain = body.shop_domain.trim().toLowerCase();
    if (typeof body.reason === 'string') reason = body.reason.trim().slice(0, 300) || null;
  } catch {
    return problem(400, 'INVALID_INPUT', 'Body must be JSON.');
  }
  if (!shopDomain || !SHOP_RE.test(shopDomain)) {
    return problem(400, 'INVALID_INPUT', 'Missing or malformed shop_domain.');
  }

  const sb = createAdminClient();

  // every live row for this shop: normally one, but a shop that moved between orgs could
  // in principle have more, and leaving one active would keep pushing to a store that
  // uninstalled us
  const found = await sb
    .from('store_connections')
    .select('id')
    .eq('platform', 'shopify')
    .eq('shop_domain', shopDomain)
    .neq('status', 'disconnected');
  if (found.error) {
    traceLog('error', 'shopify_disconnect_lookup_failed', { shop: shopDomain });
    return problemFromDb(found.error);
  }

  const ids = (found.data ?? []).map((r) => String(r.id));
  if (ids.length === 0) {
    traceLog('info', 'shopify_disconnect_nothing_to_do', { shop: shopDomain });
    return json({ ok: true, disconnected: 0, already: true });
  }

  const failed: string[] = [];
  for (const id of ids) {
    const res = await sb.rpc('c1_connection_disconnect', {
      p_id: id,
      p_reason: reason ?? 'The app was uninstalled in Shopify.',
    });
    if (res.error) {
      failed.push(id);
      traceLog('error', 'shopify_disconnect_failed', { shop: shopDomain, code: res.error.code ?? null });
      continue;
    }
    // cleanup only: connections made before 8 Dec 2026 may still have a sealed (now void) token
    // in store_credentials; newer connections have none, and deleting nothing is fine
    try {
      await deleteCredentials(id);
    } catch (e) {
      // the connection is disconnected either way, so this is not worth failing the webhook:
      // a stale sealed token on a disconnected connection is unusable
      traceLog('warn', 'shopify_credential_delete_failed', { shop: shopDomain, error: e instanceof Error ? e.message.slice(0, 200) : 'error' });
    }
  }

  if (failed.length > 0) {
    // 503 → Shopify retries; the ones that succeeded are already idempotent
    return problem(503, 'TRY_LATER', 'Some connections could not be disconnected. Try again.');
  }

  traceLog('info', 'shopify_disconnected', { shop: shopDomain, count: ids.length });
  return json({ ok: true, disconnected: ids.length });
}
