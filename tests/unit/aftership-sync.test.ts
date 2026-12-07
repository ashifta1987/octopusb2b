import { describe, expect, it, vi } from 'vitest';

let mode = 'sandbox';
const rpc = vi.fn();
const fetchSpy = vi.fn();
vi.mock('@/lib/adapters/traced', () => ({ logIntegration: async () => undefined }));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    rpc,
    from: () => {
      const c: Record<string, unknown> = {};
      c.select = () => c; c.eq = () => c;
      c.maybeSingle = async () => ({ data: { mode, config: {} } });
      c.insert = async () => ({ error: null });
      return c;
    },
  }),
}));
vi.stubGlobal('fetch', fetchSpy);
const { syncAfterShip } = await import('@/lib/integrations/aftership/sync');

describe('aftership-sync', () => {
  it('sandbox or off: no target lookup and no AfterShip call (there is no AfterShip sandbox)', async () => {
    for (const m of ['sandbox', 'off']) {
      mode = m;
      expect(await syncAfterShip()).toMatchObject({ mode: m, targets: 0 });
    }
    expect(rpc).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('live without a key on the server: stops before any call', async () => {
    mode = 'live';
    delete process.env.AFTERSHIP_API_KEY;
    expect((await syncAfterShip()).stoppedEarly).toMatch(/API key/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
