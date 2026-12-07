import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HIDDEN_COLUMNS } from '@/scripts/hidden-columns.mjs';

const mocks = vi.hoisted(() => ({
  rpcCalls: [] as { fn: string; args: unknown }[],
  rpcResult: { run_id: 'run-leak-1', findings_count: 0 },
  rpcError: null as { message: string } | null,
}));

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args?: unknown) => {
      mocks.rpcCalls.push({ fn, args });
      return { data: mocks.rpcError ? null : mocks.rpcResult, error: mocks.rpcError };
    },
  }),
}));

vi.mock('@/lib/adapters', () => ({ getCarrier: vi.fn() }));
vi.mock('@/lib/hs/server', () => ({ runHsClassification: vi.fn() }));
vi.mock('@/lib/carriers/poll', () => ({ pollCarrierTracking: vi.fn() }));
vi.mock('@/lib/integrations/aftership/sync', () => ({ syncAfterShip: vi.fn() }));
vi.mock('@/lib/connectors/runtime-server', () => ({ connectorSyncNow: vi.fn() }));
vi.mock('@/lib/dropship-push-executor', () => ({ runPushQueue: vi.fn() }));
vi.mock('@/lib/fx/ecb', () => ({ ECB_SOURCE: 'ecb', fetchEcbDay: vi.fn(), ratesPerUsd: vi.fn() }));

import { GET } from '@/app/api/cron/[job]/route';

describe('PV2-Leak cron route & hidden-columns registry', () => {
  const prevSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    mocks.rpcCalls.length = 0;
    mocks.rpcError = null;
    process.env.CRON_SECRET = 'pv2-leak-cron-test-secret';
  });

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;
  });

  it('rejects unauthorized requests without calling run_revenue_leakage_scan', async () => {
    const res = await GET(new Request('https://example.test/api/cron/revenue-leakage-scan'), {
      params: Promise.resolve({ job: 'revenue-leakage-scan' }),
    });
    expect(res.status).toBe(401);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it('dispatches revenue-leakage-scan to run_revenue_leakage_scan with valid CRON_SECRET', async () => {
    const res = await GET(
      new Request('https://example.test/api/cron/revenue-leakage-scan', {
        headers: { authorization: 'Bearer pv2-leak-cron-test-secret' },
      }),
      { params: Promise.resolve({ job: 'revenue-leakage-scan' }) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; job: string; result: unknown };
    expect(body.ok).toBe(true);
    expect(body.job).toBe('revenue-leakage-scan');
    expect(body.result).toEqual(mocks.rpcResult);
    expect(mocks.rpcCalls).toEqual([{ fn: 'run_revenue_leakage_scan', args: undefined }]);
  });

  it('returns 404 for unknown cron jobs', async () => {
    const res = await GET(
      new Request('https://example.test/api/cron/not-a-job', {
        headers: { authorization: 'Bearer pv2-leak-cron-test-secret' },
      }),
      { params: Promise.resolve({ job: 'not-a-job' }) },
    );
    expect(res.status).toBe(404);
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it('keeps rfqs.billable_event_id registered in scripts/hidden-columns.mjs', () => {
    expect(HIDDEN_COLUMNS.rfqs).toContain('billable_event_id');
  });
});
