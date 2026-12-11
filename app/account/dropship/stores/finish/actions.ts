'use server';

import { redirect } from 'next/navigation';
import { requireDropshipV2Merchant } from '@/lib/dropship';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { traceLog } from '@/lib/trace';
import { EARLY_ACCESS_DEFAULTS } from '@/lib/dropship-features-shared';
import { ClaimSchema, SHOP_RE, appErrorCode, roleAllowsSetup, type Claim } from './claim';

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
 *
 * Before the receipt is redeemed, the signed-in member must be allowed to
 * connect stores: the 'stores' feature must be on and their team role must
 * allow 'setup' (owner or manager), checked in their own session. The app's
 * answer is validated (ClaimSchema in ./claim.ts) and only its listed fields
 * reach s5_connection_activate.
 *
 * No store token crosses (8 Dec 2026). The Shopify app keeps the offline token
 * and refreshes it (offline tokens expire hourly; only the app holds the app
 * secret needed to refresh). octopusb2b records the connection only; pushes run
 * in the app, which claims jobs from /api/internal/dropship/shopify/push/claim.
 */

const BACK = '/account/dropship/stores';

function fail(code: string): never {
  redirect(`${BACK}/finish?error=${encodeURIComponent(code)}`);
}

/**
 * Setup-level authorisation, in the merchant's OWN session (user-scoped client, RLS + auth.uid()), before the app is
 * asked to redeem anything. No new mechanism: the same existing RPCs the portal already calls as the merchant.
 *  - feature: site_settings.dropship_features.stores, read in the merchant's session with the same fallback rule as
 *    dropship_feature_on() / getDropshipFeatures() (missing key → early-access default). dropship_feature_on() itself is
 *    NOT called: the security-definer hardening (311) makes it service-role only, so a merchant session cannot execute it
 *    and every finish attempt failed with ACCESS_CHECK_FAILED. The database still enforces ds_feature_guard('stores')
 *    server-side when the connection is activated.
 *  - role: ds_settings_page().my_role (ds_team_role) — as uploadLogoAction does — checked with the ds_role_allows(…, 'setup')
 *    rule. ds_assert_role itself is service-role only, so it cannot be called from a merchant session.
 *  - the role is resolved for dropship_merchant_any_org(); it must be the organisation we are about to attach the store to.
 */
async function assertMayConnectStores(orgId: string): Promise<void> {
  let featureOn: unknown;
  let dbOrg: unknown;
  let role: unknown;
  let failed: string[] = [];
  try {
    const sb = await createClient();
    const [feature, org, settings] = await Promise.all([
      sb.from('site_settings').select('value').eq('key', 'dropship_features').maybeSingle(),
      sb.rpc('dropship_merchant_any_org'),
      sb.rpc('ds_settings_page'),
    ]);
    failed = [feature.error && 'dropship_features', org.error && 'dropship_merchant_any_org', settings.error && 'ds_settings_page'].filter(
      (x): x is string => typeof x === 'string',
    );
    if (failed.length) throw new Error('rpc');
    const raw = (feature.data?.value ?? {}) as Record<string, unknown>;
    featureOn = typeof raw.stores === 'boolean' ? raw.stores : EARLY_ACCESS_DEFAULTS.stores;
    dbOrg = org.data;
    role = (settings.data as { my_role?: unknown } | null)?.my_role;
  } catch {
    // names of the failed checks only (no data), so the next failure is diagnosable from the trace
    traceLog('error', 'shopify_finish_access_check_failed', { org: orgId, failed });
    fail('ACCESS_CHECK_FAILED');
  }
  if (featureOn !== true) fail('FEATURE_OFF');
  if (dbOrg !== orgId || !roleAllowsSetup(role)) {
    traceLog('warn', 'shopify_finish_role_forbidden', { org: orgId, role: typeof role === 'string' ? role : null, same_org: dbOrg === orgId });
    fail('ROLE_FORBIDDEN');
  }
}

type ClaimOutcome =
  | { kind: 'ok'; body: unknown }
  | { kind: 'refused'; status: number; code: string }
  | { kind: 'unreachable' };

/** Redeems the receipt with the Shopify app. Never redirects itself, so a refusal is logged once, as a refusal. */
async function redeemReceipt(appUrl: string, secret: string, receipt: string): Promise<ClaimOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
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
    });
    const text = await response.text();
    if (!response.ok) {
      let code: unknown;
      try {
        code = text ? (JSON.parse(text) as { code?: unknown }).code : undefined;
      } catch {
        code = undefined;
      }
      return { kind: 'refused', status: response.status, code: appErrorCode(code) };
    }
    return { kind: 'ok', body: JSON.parse(text) as unknown };
  } catch {
    return { kind: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

export async function finishShopifyConnect(formData: FormData) {
  const { session } = await requireDropshipV2Merchant('/account/dropship/stores');
  const orgId = session.org?.id;
  if (!orgId) fail('NO_COMPANY');

  const receipt = String(formData.get('receipt') ?? '').trim();
  const shopDomain = String(formData.get('shop') ?? '').trim().toLowerCase();
  if (!receipt || receipt.length > 1024) fail('RECEIPT_INVALID');
  if (!SHOP_RE.test(shopDomain)) fail('SHOP_INVALID');

  const appUrl = process.env.SHOPIFY_APP_URL?.replace(/\/+$/, '');
  const secret = process.env.OCTOPUS_INTERNAL_CONNECT_SECRET;
  if (!appUrl || !secret || secret.length < 32) {
    traceLog('error', 'shopify_finish_not_configured', { hasAppUrl: Boolean(appUrl) });
    fail('NOT_CONFIGURED');
  }

  // ─── may this signed-in member attach a store to this company? (before the app is contacted) ───
  await assertMayConnectStores(orgId);

  // ─── redeem the receipt with the Shopify app ───
  const outcome = await redeemReceipt(appUrl, secret, receipt);
  if (outcome.kind === 'unreachable') {
    // never log the body
    traceLog('error', 'shopify_claim_unreachable', { shop: shopDomain });
    fail('APP_UNREACHABLE');
  }
  if (outcome.kind === 'refused') {
    traceLog('warn', 'shopify_claim_refused', { shop: shopDomain, status: outcome.status, code: outcome.code });
    fail(outcome.code);
  }

  // only the listed fields survive parsing; unknown fields (a token, an org) are dropped here
  const parsed = ClaimSchema.safeParse(outcome.body);
  if (!parsed.success) {
    traceLog('error', 'shopify_claim_invalid', {
      shop: shopDomain,
      fields: [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '')))].slice(0, 10),
    });
    fail('CLAIM_INVALID');
  }
  const claimed: Claim = parsed.data;

  // defence in depth: the app must be talking about the store we asked about
  if (claimed.shop_domain !== shopDomain) {
    traceLog('error', 'shopify_claim_shop_mismatch', {
      asked: shopDomain,
      got: claimed.shop_domain,
    });
    fail('SHOP_MISMATCH');
  }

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

  traceLog('info', 'shopify_store_connected', { shop: shopDomain, connection_id: connectionId });
  redirect(`${BACK}?connected=${encodeURIComponent(shopDomain)}`);
}
