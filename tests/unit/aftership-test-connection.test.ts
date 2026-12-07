import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AfterShipAdapter } from '@/lib/integrations/aftership';

// /admin/integrations "Test connection" for AfterShip (5 Dec 2026). validateCredentials() is GET /trackings?limit=1 — a
// list read (AfterShip 2026-07 "Get trackings": limit 1–200, default 100). It must never create (and so never bill) a tracking.

describe('AfterShipAdapter.validateCredentials (fake fetch, no network)', () => {
  const run = async (impl: typeof fetch) => {
    const calls: { url: string; method: string }[] = [];
    const f = (async (u: string | URL, init?: RequestInit) => { calls.push({ url: String(u), method: init?.method ?? 'GET' }); return impl(u, init); }) as typeof fetch;
    const r = await new AfterShipAdapter({ apiKey: 'as-secret-key', mode: 'live', fetchImpl: f }).validateCredentials();
    return { r, calls };
  };

  it('key accepted (200) → ok, one GET list read, never a POST', async () => {
    const { r, calls } = await run((async () => new Response(JSON.stringify({ meta: { code: 200 }, data: { trackings: [] } }), { status: 200 })) as unknown as typeof fetch);
    expect(r).toEqual({ ok: true, message: 'AfterShip accepted the API key.' });
    expect(calls).toEqual([{ url: 'https://api.aftership.com/tracking/2026-07/trackings?limit=1', method: 'GET' }]);
  });
  it('key refused (401) → not ok, the key never appears in the message', async () => {
    const { r } = await run((async () => new Response(JSON.stringify({ meta: { code: 401, message: 'Invalid API key' } }), { status: 401 })) as unknown as typeof fetch);
    expect(r).toEqual({ ok: false, message: 'AfterShip refused the API key.' });
    expect(r.message).not.toContain('as-secret-key');
  });
  it('AfterShip unreachable → not ok with the reason, never throws', async () => {
    const { r } = await run((async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch);
    expect(r).toEqual({ ok: false, message: 'AfterShip did not answer.' });
  });
});

// ── action level: app/admin/integrations/actions.ts testConnection('aftership')
const rpc = vi.fn(async (fn: string, args: unknown) => ({ error: null, fn, args }));
let row: { mode: string; config: unknown } | null = { mode: 'live', config: {} };
const logs: Record<string, unknown>[] = [];
const fetchSpy = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/adapters/ai', () => ({ getAiAdapter: vi.fn() }));
vi.mock('@/lib/adapters', () => ({ getCarrier: vi.fn() }));
vi.mock('@/lib/adapters/traced', () => ({ logIntegration: vi.fn(async (l: Record<string, unknown>) => { logs.push(l); }) }));
vi.mock('@/components/admin/server', () => ({
  ok: (message: string) => ({ ok: true, message }),
  fail: (e: unknown) => ({ ok: false, error: String(e) }),
  guard: vi.fn(async () => ({
    s: {},
    sb: {
      rpc,
      from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error: null }) }; return q; },
    },
  })),
}));

const { testConnection } = await import('@/app/admin/integrations/actions');

describe("testConnection('aftership')", () => {
  beforeEach(() => {
    rpc.mockClear(); logs.length = 0; fetchSpy.mockReset();
    vi.stubGlobal('fetch', fetchSpy);
    process.env.AFTERSHIP_API_KEY = 'as-secret-key';
    row = { mode: 'live', config: {} };
  });

  it('sandbox mode → no call at all, recorded as not ok with the reason', async () => {
    row = { mode: 'sandbox', config: {} };
    const r = await testConnection('aftership');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/sandbox mode.*no sandbox host/) });
    expect(rpc).toHaveBeenCalledWith('record_integration_test', expect.objectContaining({ p_code: 'aftership', p_ok: false }));
  });
  it('no key on the server → no call, recorded as not ok', async () => {
    delete process.env.AFTERSHIP_API_KEY;
    const r = await testConnection('aftership');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, error: 'The AfterShip API key is not set on the server.' });
  });
  it('live + key accepted → one GET read, logged without the key, and record_integration_test writes ok', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ meta: { code: 200 }, data: { trackings: [] } }), { status: 200 }));
    const r = await testConnection('aftership');
    expect(r).toEqual({ ok: true, message: 'AfterShip accepted the API key.' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][1]).toMatchObject({ method: 'GET' });
    expect(logs).toEqual([expect.objectContaining({ code: 'aftership', direction: 'out', endpoint: 'GET /trackings?limit=1', status: 200 })]);
    expect(JSON.stringify(logs)).not.toContain('as-secret-key');
    expect(rpc).toHaveBeenCalledWith('record_integration_test', { p_code: 'aftership', p_ok: true, p_summary: 'AfterShip accepted the API key.' });
  });
  it('live + key refused → recorded as not ok', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ meta: { code: 401 } }), { status: 401 }));
    const r = await testConnection('aftership');
    expect(r).toMatchObject({ ok: false, error: 'AfterShip refused the API key.' });
    expect(rpc).toHaveBeenCalledWith('record_integration_test', expect.objectContaining({ p_ok: false }));
  });
});
