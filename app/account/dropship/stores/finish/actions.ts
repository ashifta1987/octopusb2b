'use server';

import { redirect } from 'next/navigation';
import { requireDropshipV2Merchant } from '@/lib/dropship';
import { createAdminClient } from '@/lib/supabase/server';
import { saveCredential } from '@/lib/connectors/credentials';
import { tokenBoxConfigured } from '@/lib/crypto/token-box';
import { traceLog } from '@/lib/trace';

/**
 * Dropship Step 5 — completes a Shopify store connection.
 *
 * This is the one place a Shopify store becomes attached to an Octopus company,
 * and it runs HERE, in the merchant's own signed-in session, on purpose.
 *
 * The organisation comes from requireDropshipV2Merchant(), never from anything
 * the Shopify app sent. An earlier design had the organisation travel inside a
 * ticket keyed on the shop domain, which a stranger could mint for a store they
 * did not own and leave waiting for the real owner to install the app — their
 * store would then have attached itself to the stranger's company. Taking the
 * organisation from the signed-in session removes that possibility entirely.
 *
 * The receipt only names a shop, and only this server can redeem it, because
 * redeeming needs OCTOPUS_INTERNAL_CONNECT_SECRET.
 */

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const BACK = '/account/dropship/stores';

function fail(code: string): never {
  redirect(`${BACK}/finish?error=${encodeURIComponent(code)}`);
}

export async function finishShopifyConnect(formData: FormData) {
  const { session } = await requireDropshipV2Merchant('/account/dropship/stores');
  const orgId = session.org?.id;
  if (!orgId) fail('NO_COMPANY');

  const receipt = String(formData.get('receipt') ?? '').trim();
  const shopDomain = String(formData.get('shop') ?? '').trim().toLowerCase();
  if (!receipt || receipt.length > 1024) fail('RECEIPT_INVALID');
  if (!SHOP_RE.test(shopDomain)) fail('SHOP_INVALID');

  if (!tokenBoxConfigured()) {
    traceLog('error', 'shopify_finish_no_token_key', { shop: shopDomain });
    fail('NOT_CONFIGURED');
  }

  const appUrl = process.env.SHOPIFY_APP_URL?.replace(/\/+$/, '');
  const secret = process.env.OCTOPUS_INTERNAL_CONNECT_SECRET;
  if (!appUrl || !secret || secret.length < 32) {
    traceLog('error', 'shopify_finish_not_configured', { hasAppUrl: Boolean(appUrl) });
    fail('NOT_CONFIGURED');
  }

  // ─── redeem the receipt with the Shopify app ───
  let claimed: {
    shop_domain?: string;
    access_token?: string;
    scopes?: string[] | null;
    shop_name?: string | null;
    currency?: string | null;
    external_store_id?: string | null;
    location_id?: string | null;
    fulfillment_service_id?: string | null;
  };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    const response = await fetch(`${appUrl}/api/internal/install/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ receipt }),
      signal: controller.signal,
      cache: 'no-store',
    }).finally(() => clearTimeout(timer));

    const text = await response.text();
    const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!response.ok) {
      const code = String(parsed.code ?? 'CLAIM_REFUSED');
      traceLog('warn', 'shopify_claim_refused', { shop: shopDomain, status: response.status, code });
      fail(code);
    }
    claimed = parsed as typeof claimed;
  } catch (error) {
    // never log the body: it carries the access token
    traceLog('error', 'shopify_claim_unreachable', { shop: shopDomain });
    if (error && typeof error === 'object' && 'digest' in error) throw error; // a redirect from fail()
    fail('APP_UNREACHABLE');
  }

  // defence in depth: the app must be talking about the store we asked about
  if ((claimed.shop_domain ?? '').toLowerCase() !== shopDomain) {
    traceLog('error', 'shopify_claim_shop_mismatch', {
      asked: shopDomain,
      got: claimed.shop_domain ?? null,
    });
    fail('SHOP_MISMATCH');
  }
  if (!claimed.access_token) fail('NO_TOKEN');

  // ─── record the connection against THIS company ───
  const sb = createAdminClient();
  const activated = await sb.rpc('s5_connection_activate', {
    p_org: orgId,
    p_shop_domain: shopDomain,
    p_shop_name: claimed.shop_name ?? null,
    p_currency: claimed.currency ?? null,
    p_external_store_id: claimed.external_store_id ?? null,
    p_scopes: claimed.scopes ?? null,
    p_location_id: claimed.location_id ?? null,
    p_fulfillment_service_id: claimed.fulfillment_service_id ?? null,
  });
  if (activated.error) {
    traceLog('error', 'shopify_activate_failed', { shop: shopDomain, code: activated.error.code ?? null });
    // ALREADY_LINKED and PLAN_LIMIT come back as readable messages
    fail(String(activated.error.message ?? 'ACTIVATE_FAILED').split(':')[0] || 'ACTIVATE_FAILED');
  }
  const connectionId = typeof activated.data === 'string' ? activated.data : null;
  if (!connectionId) fail('ACTIVATE_FAILED');

  // ─── seal the token ───
  try {
    await saveCredential(connectionId, 'access_token', claimed.access_token);
  } catch (error) {
    // a connection with no usable token would fail every push in silence
    await sb.rpc('c1_connection_set_status', {
      p_id: connectionId,
      p_status: 'needs_reconnect',
      p_reason: 'The store access could not be saved. Please connect again.',
    });
    traceLog('error', 'shopify_token_seal_failed', {
      shop: shopDomain,
      error: error instanceof Error ? error.message.slice(0, 200) : 'error',
    });
    fail('TOKEN_NOT_SAVED');
  }

  traceLog('info', 'shopify_store_connected', { shop: shopDomain, connection_id: connectionId });
  redirect(`${BACK}?connected=${encodeURIComponent(shopDomain)}`);
}
