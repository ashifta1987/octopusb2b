import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Shopify connection flow, last step (docs/shopify-connection-flow.md): app/account/dropship/stores/finish/actions.ts.
// The merchant's signed-in session supplies the organisation; the receipt is redeemed with the Shopify app
// (POST ${SHOPIFY_APP_URL}/api/internal/install/claim); the connection is recorded by s5_connection_activate (service role).
// Authorisation (feature 'stores' + team role allowing 'setup') runs in the merchant's session before the app is contacted.
// No network, no database: fetch, the session helper, the admin client and next/navigation are all fakes.

class RedirectSignal extends Error {
  readonly digest: string;
  constructor(readonly url: string) {
    super('NEXT_REDIRECT');
    // same shape the real next/navigation redirect() throws; the action re-throws anything with a digest
    this.digest = `NEXT_REDIRECT;replace;${url};307;`;
  }
}

const session: { org: { id: string; name: string } | null } = { org: { id: 'org-session', name: 'Session Co' } };
const rpc = vi.fn(); // service-role client (s5_connection_activate)
const userRpc = vi.fn(); // the merchant's own session client (authorisation checks)
const access = { feature: true as unknown, org: 'org-session' as unknown, role: 'owner' as unknown, fail: '' as string };
const logs: { level: string; msg: string; fields: Record<string, unknown> }[] = [];
const fetchSpy = vi.fn();

vi.mock('next/navigation', () => ({
  redirect: (url: string) => { throw new RedirectSignal(url); },
}));
vi.mock('@/lib/dropship', () => ({
  requireDropshipV2Merchant: vi.fn(async () => ({ session })),
}));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({ rpc }),
  createClient: async () => ({
    rpc: userRpc,
    // site_settings read in the merchant's session (dropship_features)
    from: (table: string) => ({
      select: () => ({
        eq: (_col: string, key: string) => ({
          maybeSingle: async () => {
            if (access.fail === 'dropship_features') return { data: null, error: { code: '42501', message: 'permission denied' } };
            if (table !== 'site_settings' || key !== 'dropship_features') return { data: null, error: { message: `unexpected read ${table}/${key}` } };
            return { data: access.feature === undefined ? null : { value: access.feature === 'missing' ? {} : { stores: access.feature } }, error: null };
          },
        }),
      }),
    }),
  }),
}));
vi.mock('@/lib/trace', () => ({
  traceLog: (level: string, msg: string, fields: Record<string, unknown> = {}) => { logs.push({ level, msg, fields }); },
}));

const { finishShopifyConnect } = await import('@/app/account/dropship/stores/finish/actions');

const APP_URL = 'https://dropship-app.example.com';
const SECRET = 's'.repeat(40);
const SHOP = 'mystore.myshopify.com';
const CONN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const claimBody = (over: Record<string, unknown> = {}) => ({
  ok: true,
  shop_domain: SHOP,
  scopes: ['write_products', 'read_orders'],
  shop_name: 'My Store',
  currency: 'USD',
  external_store_id: 'gid://shopify/Shop/1',
  location_id: 'gid://shopify/Location/2',
  fulfillment_service_id: 'gid://shopify/FulfillmentService/3',
  ...over,
});
const respond = (status: number, body: unknown) =>
  fetchSpy.mockResolvedValueOnce(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));

const form = (fields: Record<string, string | undefined> = {}) => {
  const fd = new FormData();
  const all = { receipt: 'signed.receipt.value', shop: SHOP, ...fields };
  for (const [k, v] of Object.entries(all)) if (v !== undefined) fd.set(k, v);
  return fd;
};

/** runs the action; every outcome is a redirect, so return where it went */
async function run(fd: FormData): Promise<string> {
  try {
    await finishShopifyConnect(fd);
  } catch (e) {
    if (e instanceof RedirectSignal) return e.url;
    throw e;
  }
  throw new Error('action returned without redirecting');
}
const errorOf = (url: string) => new URL(url, 'https://x.test').searchParams.get('error');

beforeEach(() => {
  session.org = { id: 'org-session', name: 'Session Co' };
  rpc.mockReset();
  userRpc.mockReset();
  Object.assign(access, { feature: true, org: 'org-session', role: 'owner', fail: '' });
  userRpc.mockImplementation(async (fn: string) => {
    if (access.fail === fn) return { data: null, error: { code: '42501', message: 'permission denied' } };
    if (fn === 'dropship_merchant_any_org') return { data: access.org, error: null };
    if (fn === 'ds_settings_page') return { data: { my_role: access.role }, error: null };
    return { data: null, error: { message: `unexpected user rpc ${fn}` } };
  });
  fetchSpy.mockReset();
  logs.length = 0;
  vi.stubGlobal('fetch', fetchSpy);
  process.env.SHOPIFY_APP_URL = `${APP_URL}/`;
  process.env.OCTOPUS_INTERNAL_CONNECT_SECRET = SECRET;
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SHOPIFY_APP_URL;
  delete process.env.OCTOPUS_INTERNAL_CONNECT_SECRET;
});

describe('finishShopifyConnect — happy path', () => {
  it('redeems the receipt with the app, then activates against the SESSION org (never one from the app)', async () => {
    // the app answer even carries an org — it must be ignored
    respond(200, claimBody({ org_id: 'org-attacker', p_org: 'org-attacker' }));
    rpc.mockResolvedValueOnce({ data: CONN_ID, error: null });

    const url = await run(form());

    expect(url).toBe(`/account/dropship/stores?connected=${encodeURIComponent(SHOP)}`);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe(`${APP_URL}/api/internal/install/claim`); // trailing slash on SHOPIFY_APP_URL trimmed
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${SECRET}`);
    expect(JSON.parse(String(init.body))).toEqual({ receipt: 'signed.receipt.value' });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('s5_connection_activate', {
      p_org: 'org-session',
      p_shop_domain: SHOP,
      p_shop_name: 'My Store',
      p_currency: 'USD',
      p_external_store_id: 'gid://shopify/Shop/1',
      p_scopes: ['write_products', 'read_orders'],
      p_location_id: 'gid://shopify/Location/2',
      p_fulfillment_service_id: 'gid://shopify/FulfillmentService/3',
    });
    expect(logs.some((l) => l.msg === 'shopify_store_connected' && l.fields.connection_id === CONN_ID)).toBe(true);
  });

  it('normalises the shop from the form (trim + lower case) before comparing and activating', async () => {
    respond(200, claimBody());
    rpc.mockResolvedValueOnce({ data: CONN_ID, error: null });
    const url = await run(form({ shop: '  MyStore.MyShopify.com ' }));
    expect(url).toBe(`/account/dropship/stores?connected=${encodeURIComponent(SHOP)}`);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_shop_domain: SHOP });
  });

  it('idempotent reconnect: activating the same shop again succeeds with the same connection id', async () => {
    for (let i = 0; i < 2; i++) {
      respond(200, claimBody());
      rpc.mockResolvedValueOnce({ data: CONN_ID, error: null });
      expect(await run(form())).toBe(`/account/dropship/stores?connected=${encodeURIComponent(SHOP)}`);
    }
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);
    const connected = logs.filter((l) => l.msg === 'shopify_store_connected').map((l) => l.fields.connection_id);
    expect(connected).toEqual([CONN_ID, CONN_ID]);
  });

  it('a token-like field in the app answer is never forwarded to the RPC, logged, or put in the redirect', async () => {
    respond(200, claimBody({ access_token: 'shpat_LEAKED_TOKEN_123', accessToken: 'shpat_LEAKED_TOKEN_123', token: 'shpat_LEAKED_TOKEN_123' }));
    rpc.mockResolvedValueOnce({ data: CONN_ID, error: null });
    const url = await run(form());
    expect(url).not.toContain('shpat_');
    const args = rpc.mock.calls[0][1] as Record<string, unknown>;
    expect(Object.keys(args).sort()).toEqual([
      'p_currency', 'p_external_store_id', 'p_fulfillment_service_id', 'p_location_id', 'p_org', 'p_scopes', 'p_shop_domain', 'p_shop_name',
    ]);
    expect(JSON.stringify(rpc.mock.calls)).not.toContain('shpat_');
    expect(JSON.stringify(logs)).not.toContain('shpat_');
  });
});

describe('finishShopifyConnect — refused before anything is called', () => {
  it('no organisation on the session → NO_COMPANY, no app call, no RPC', async () => {
    session.org = null;
    expect(errorOf(await run(form()))).toBe('NO_COMPANY');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', undefined],
    ['blank', '   '],
    ['too long (> 1024)', 'r'.repeat(1025)],
  ])('receipt %s → RECEIPT_INVALID', async (_label, receipt) => {
    expect(errorOf(await run(form({ receipt })))).toBe('RECEIPT_INVALID');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('a receipt of exactly 1024 characters is accepted', async () => {
    respond(200, claimBody());
    rpc.mockResolvedValueOnce({ data: CONN_ID, error: null });
    expect(await run(form({ receipt: 'r'.repeat(1024) }))).toContain('connected=');
  });

  it.each(['', 'mystore.com', 'evil.myshopify.com.attacker.io', '-bad.myshopify.com'])('shop %j → SHOP_INVALID', async (shop) => {
    expect(errorOf(await run(form({ shop })))).toBe('SHOP_INVALID');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['no app URL', () => { delete process.env.SHOPIFY_APP_URL; }],
    ['no secret', () => { delete process.env.OCTOPUS_INTERNAL_CONNECT_SECRET; }],
    ['short secret', () => { process.env.OCTOPUS_INTERNAL_CONNECT_SECRET = 'short'; }],
  ])('%s → NOT_CONFIGURED', async (_label, setup) => {
    setup();
    expect(errorOf(await run(form()))).toBe('NOT_CONFIGURED');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('finishShopifyConnect — the app refuses the receipt', () => {
  it.each([
    [409, 'RECEIPT_EXPIRED'],
    [409, 'RECEIPT_INVALID'],
    [409, 'NOT_INSTALLED'],
    [409, 'NO_TOKEN'],
    [503, 'SHOP_UNREADABLE'],
  ])('HTTP %i %s → that code is shown, nothing is activated', async (status, code) => {
    respond(status, { ok: false, code });
    expect(errorOf(await run(form()))).toBe(code);
    expect(rpc).not.toHaveBeenCalled();
    expect(logs.filter((l) => l.msg.startsWith('shopify_claim_'))).toEqual([
      { level: 'warn', msg: 'shopify_claim_refused', fields: { shop: SHOP, status, code } },
    ]); // logged exactly once, never also as unreachable
  });

  it.each([
    [401, 'UNAUTHORIZED'],
    [400, 'INVALID_INPUT'],
    [409, 'SOMETHING_NEW'],
    [409, '<script>alert(1)</script>'],
  ])('HTTP %i with a code the page does not know (%s) → CLAIM_REFUSED (allowlist)', async (status, code) => {
    respond(status, { ok: false, code });
    expect(errorOf(await run(form()))).toBe('CLAIM_REFUSED');
    expect(rpc).not.toHaveBeenCalled();
    const claimLogs = logs.filter((l) => l.msg.startsWith('shopify_claim_'));
    expect(claimLogs.map((l) => l.msg)).toEqual(['shopify_claim_refused']);
    expect(claimLogs[0].fields.code).toBe('CLAIM_REFUSED');
  });

  it('refusal without a code → CLAIM_REFUSED', async () => {
    respond(500, '');
    expect(errorOf(await run(form()))).toBe('CLAIM_REFUSED');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('app unreachable (network error) → APP_UNREACHABLE', async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(errorOf(await run(form()))).toBe('APP_UNREACHABLE');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('app times out (aborted after 15 s) → APP_UNREACHABLE', async () => {
    vi.useFakeTimers();
    try {
      fetchSpy.mockImplementationOnce((_u: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }));
      const pending = run(form());
      await vi.advanceTimersByTimeAsync(15_000);
      expect(errorOf(await pending)).toBe('APP_UNREACHABLE');
    } finally {
      vi.useRealTimers();
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it('app answers 200 with a non-JSON body → APP_UNREACHABLE', async () => {
    respond(200, '<html>gateway</html>');
    expect(errorOf(await run(form()))).toBe('APP_UNREACHABLE');
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('finishShopifyConnect — authorisation in the merchant session (before the app is contacted)', () => {
  it('checks run on the user-scoped client, never on the service-role client', async () => {
    respond(200, claimBody());
    rpc.mockResolvedValueOnce({ data: CONN_ID, error: null });
    await run(form());
    expect(userRpc.mock.calls.map((c) => c[0]).sort()).toEqual(['dropship_merchant_any_org', 'ds_settings_page']);
    // dropship_feature_on is service-role only after the 311 hardening: never called from the merchant session
    expect(userRpc).not.toHaveBeenCalledWith('dropship_feature_on', expect.anything());
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(['s5_connection_activate']);
  });

  it('manager may connect (ds_role_allows manager → setup)', async () => {
    access.role = 'manager';
    respond(200, claimBody());
    rpc.mockResolvedValueOnce({ data: CONN_ID, error: null });
    expect(await run(form())).toContain('connected=');
  });

  it.each([
    ['support role', () => { access.role = 'support'; }],
    ['no team role (not a member)', () => { access.role = null; }],
    ['unknown role value', () => { access.role = 'admin'; }],
    ['role resolved for a different company than the session', () => { access.org = 'org-other'; }],
  ])('%s → ROLE_FORBIDDEN, no app call, no RPC', async (_label, setup) => {
    setup();
    expect(errorOf(await run(form()))).toBe('ROLE_FORBIDDEN');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([false, null, 'missing'])("'stores' feature off (%s) → FEATURE_OFF, no app call, no RPC", async (feature) => {
    access.feature = feature;
    expect(errorOf(await run(form()))).toBe('FEATURE_OFF');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(['dropship_features', 'dropship_merchant_any_org', 'ds_settings_page'])('%s erroring → ACCESS_CHECK_FAILED (fails closed)', async (fn) => {
    access.fail = fn;
    expect(errorOf(await run(form()))).toBe('ACCESS_CHECK_FAILED');
    expect(logs.some((l) => JSON.stringify(l).includes(fn))).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('finishShopifyConnect — app answer validation (CLAIM_INVALID)', () => {
  it.each([
    ['shop_domain missing', { shop_domain: undefined }],
    ['shop_domain not myshopify', { shop_domain: 'mystore.com' }],
    ['shop_domain upper case', { shop_domain: 'MyStore.myshopify.com' }],
    ['scopes not an array', { scopes: 'write_products' }],
    ['scope with bad characters', { scopes: ['write_products', 'read-orders'] }],
    ['scope too long', { scopes: ['a'.repeat(65)] }],
    ['too many scopes', { scopes: Array.from({ length: 51 }, () => 'read_products') }],
    ['shop_name too long', { shop_name: 'n'.repeat(256) }],
    ['shop_name not a string', { shop_name: 42 }],
    ['currency lower case', { currency: 'usd' }],
    ['currency wrong length', { currency: 'US' }],
    ['external_store_id not a Shop gid', { external_store_id: 'gid://shopify/Location/1' }],
    ['external_store_id plain number', { external_store_id: '123' }],
    ['location_id not a Location gid', { location_id: 'gid://shopify/Shop/2' }],
    ['location_id with query', { location_id: 'gid://shopify/Location/2?x=1' }],
    ['fulfillment_service_id wrong type', { fulfillment_service_id: 'gid://shopify/Location/3' }],
    ['fulfillment_service_id bad suffix', { fulfillment_service_id: 'gid://shopify/FulfillmentService/3?id=false' }],
  ])('%s → CLAIM_INVALID, no RPC', async (_label, over) => {
    respond(200, claimBody(over));
    expect(errorOf(await run(form()))).toBe('CLAIM_INVALID');
    expect(rpc).not.toHaveBeenCalled();
    expect(logs.some((l) => l.msg === 'shopify_claim_invalid')).toBe(true);
  });

  it.each(['[]', 'null', '"ok"'])('success body %s that is not an object → CLAIM_INVALID', async (body) => {
    respond(200, body);
    expect(errorOf(await run(form()))).toBe('CLAIM_INVALID');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('nulls for every optional field are accepted (the app reports null when Shopify did not say)', async () => {
    respond(200, { ok: true, shop_domain: SHOP, scopes: null, shop_name: null, currency: null, external_store_id: null, location_id: null, fulfillment_service_id: null });
    rpc.mockResolvedValueOnce({ data: CONN_ID, error: null });
    expect(await run(form())).toContain('connected=');
    expect(rpc.mock.calls[0][1]).toEqual({
      p_org: 'org-session', p_shop_domain: SHOP, p_shop_name: null, p_currency: null, p_external_store_id: null, p_scopes: null,
      p_location_id: null, p_fulfillment_service_id: null,
    });
  });

  it('fulfillment_service_id with the ?id=true suffix Shopify uses is accepted and forwarded as-is', async () => {
    respond(200, claimBody({ fulfillment_service_id: 'gid://shopify/FulfillmentService/3?id=true' }));
    rpc.mockResolvedValueOnce({ data: CONN_ID, error: null });
    expect(await run(form())).toContain('connected=');
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_fulfillment_service_id: 'gid://shopify/FulfillmentService/3?id=true' });
  });
});

describe('finishShopifyConnect — shop mismatch and activation errors', () => {
  it('app redeems the receipt for a DIFFERENT shop than the page asked about → SHOP_MISMATCH, nothing activated', async () => {
    respond(200, claimBody({ shop_domain: 'other-store.myshopify.com' }));
    expect(errorOf(await run(form()))).toBe('SHOP_MISMATCH');
    expect(rpc).not.toHaveBeenCalled();
  });


  it('store already linked to another org (s5_connection_activate ALREADY_LINKED) → ALREADY_LINKED, one RPC only', async () => {
    respond(200, claimBody());
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'ALREADY_LINKED: This store is already linked to another Octopus account.' } });
    expect(errorOf(await run(form()))).toBe('ALREADY_LINKED');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][0]).toBe('s5_connection_activate');
    expect(logs.some((l) => l.msg === 'shopify_store_connected')).toBe(false);
  });

  it('plan limit from the activation trigger → PLAN_LIMIT', async () => {
    respond(200, claimBody());
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'PLAN_LIMIT: Your plan allows 1 connected store(s).' } });
    expect(errorOf(await run(form()))).toBe('PLAN_LIMIT');
  });

  it('activation returns no id → ACTIVATE_FAILED', async () => {
    respond(200, claimBody());
    rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(errorOf(await run(form()))).toBe('ACTIVATE_FAILED');
  });
});
