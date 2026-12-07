import { beforeEach, describe, expect, it, vi } from 'vitest';

// /admin/integrations "Test connection" for YunExpress (7 Dec 2026): tests the ACTIVE carrier accounts on Shipping › Carriers
// (wh_carrier_accounts) through lib/carriers/yunexpress.ts — the path quotes and labels use — and never the legacy B2B
// adapter (lib/adapters getCarrier().priceTrial, which only reads our own rate cards and never contacts YunExpress).
type Account = { id: string; name: string; mode: string; credential_env: string | null; warehouse_code: string };
const rpc = vi.fn(async (fn: string, args: unknown) => ({ error: null, fn, args }));
let accounts: Account[] = [];
const queried: string[] = [];
const logs: Record<string, unknown>[] = [];
const fetchSpy = vi.fn();
const legacyGetCarrier = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/adapters/ai', () => ({ getAiAdapter: vi.fn() }));
vi.mock('@/lib/adapters', () => ({ getCarrier: legacyGetCarrier }));
vi.mock('@/lib/adapters/traced', () => ({ logIntegration: vi.fn(async (l: Record<string, unknown>) => { logs.push(l); }) }));
vi.mock('@/components/admin/server', () => ({
  ok: (message: string) => ({ ok: true, message }),
  fail: (e: unknown) => ({ ok: false, error: String(e) }),
  guard: vi.fn(async () => ({
    s: {},
    sb: {
      rpc,
      from: (t: string) => {
        queried.push(t);
        const q = { select: () => q, eq: () => q, order: async () => ({ data: accounts, error: null }) };
        return q;
      },
    },
  })),
}));

const { testConnection } = await import('@/app/admin/integrations/actions');
const { clearYunExpressTokenCache } = await import('@/lib/carriers/yunexpress');

const FS01: Account = { id: 'a1', name: 'YunExpress FS01', mode: 'live', credential_env: 'YTC_FS01', warehouse_code: 'FS-01' };

describe("testConnection('yunexpress')", () => {
  beforeEach(() => {
    rpc.mockClear(); logs.length = 0; queried.length = 0; fetchSpy.mockReset(); legacyGetCarrier.mockReset(); clearYunExpressTokenCache();
    vi.stubGlobal('fetch', fetchSpy);
    process.env.YTC_FS01_APP_ID = 'app-id-1';
    process.env.YTC_FS01_APP_SECRET = 'app-secret-0123456789';
    accounts = [FS01];
  });

  it('no active carrier account → says so, calls nothing, records nothing (not an error status)', async () => {
    accounts = [];
    const r = await testConnection('yunexpress');
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/No active YunExpress carrier account.*Shipping › Carriers/) });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(legacyGetCarrier).not.toHaveBeenCalled();
  });

  it('live account → product-list read through the Warehouse OS adapter, logged, summary says LIVE and billable; legacy adapter unused', async () => {
    fetchSpy.mockImplementation(async (u: string | URL) => {
      const url = new URL(String(u));
      if (url.pathname === '/openapi/oauth2/token') return new Response(JSON.stringify({ accessToken: 'tok-abcdef', expiresIn: 7200 }));
      return new Response(JSON.stringify({ success: true, result: [{ product_code: 'THZXR' }, { product_code: 'BKDDTK' }] }));
    });
    const r = await testConnection('yunexpress');
    expect(queried).toContain('wh_carrier_accounts');
    expect(legacyGetCarrier).not.toHaveBeenCalled();
    expect(fetchSpy.mock.calls.map((c) => new URL(String(c[0])).pathname)).toEqual(['/openapi/oauth2/token', '/v1/basic-data/products/getlist']);
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/^YunExpress FS01 \(FS-01, LIVE — billable account\): YunExpress accepted the credentials \(2 shipping products.*LIVE YunExpress system/) });
    expect(logs.map((l) => [l.code, l.endpoint, l.status])).toEqual([
      ['yunexpress', 'POST /openapi/oauth2/token', 200],
      ['yunexpress', 'GET /v1/basic-data/products/getlist', 200],
    ]);
    expect(JSON.stringify(logs) + JSON.stringify(r)).not.toMatch(/app-secret-0123456789|tok-abcdef/);
    expect(rpc).toHaveBeenCalledWith('record_integration_test', expect.objectContaining({ p_code: 'yunexpress', p_ok: true }));
  });

  it('credentials setting not on the server → no call, recorded as not ok, names the settings (never values)', async () => {
    delete process.env.YTC_FS01_APP_SECRET;
    const r = await testConnection('yunexpress');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('credentials are not set on the server (YTC_FS01_APP_ID / _APP_SECRET)') });
    expect(rpc).toHaveBeenCalledWith('record_integration_test', expect.objectContaining({ p_code: 'yunexpress', p_ok: false }));
  });

  it('YunExpress refuses → not ok with its own words, recorded as not ok', async () => {
    fetchSpy.mockImplementation(async () => new Response(JSON.stringify({ code: 'x', message: 'bad key' }), { status: 412 }));
    const r = await testConnection('yunexpress');
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/LIVE — billable account\): YunExpress refused the credentials: the AppID or API key is wrong/) });
    expect(rpc).toHaveBeenCalledWith('record_integration_test', expect.objectContaining({ p_ok: false }));
  });
});
