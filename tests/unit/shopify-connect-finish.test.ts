import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Shopify connection flow, last step (docs/shopify-connection-flow.md): app/account/dropship/stores/finish/actions.ts.
// The merchant's signed-in session supplies the organisation; the receipt is redeemed with the Shopify app
// (POST ${SHOPIFY_APP_URL}/api/internal/install/claim); the connection is recorded by s5_connection_activate (service role).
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
const rpc = vi.fn();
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
    [401, 'UNAUTHORIZED'],
  ])('HTTP %i %s → that code is shown, nothing is activated', async (status, code) => {
    respond(status, { ok: false, code });
    expect(errorOf(await run(form()))).toBe(code);
    expect(rpc).not.toHaveBeenCalled();
    expect(logs.some((l) => l.msg === 'shopify_claim_refused' && l.fields.code === code)).toBe(true);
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

describe('finishShopifyConnect — shop mismatch and activation errors', () => {
  it('app redeems the receipt for a DIFFERENT shop than the page asked about → SHOP_MISMATCH, nothing activated', async () => {
    respond(200, claimBody({ shop_domain: 'other-store.myshopify.com' }));
    expect(errorOf(await run(form()))).toBe('SHOP_MISMATCH');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('app answer without a shop_domain → SHOP_MISMATCH', async () => {
    respond(200, claimBody({ shop_domain: undefined }));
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
