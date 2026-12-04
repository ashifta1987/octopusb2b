import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const inserts: { table: string; row: Record<string, unknown> }[] = [];
const updates: Record<string, unknown>[] = [];
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    rpc,
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      chain.insert = async (row: Record<string, unknown>) => { inserts.push({ table, row }); return { error: null }; };
      chain.update = (row: Record<string, unknown>) => { updates.push(row); const u = { eq: () => u, is: () => Promise.resolve({ error: null }) }; return u; };
      chain.select = () => chain; chain.eq = () => chain; chain.limit = () => chain;
      chain.maybeSingle = async () => ({ data: { id: 'te1', trace_id: 'tr1' } });
      return chain;
    },
  }),
}));
vi.mock('@/lib/trace', () => ({ sha256: (s: string) => `sha:${s.length}`, traceLog: () => undefined }));
const { POST } = await import('@/app/api/webhooks/aftership/route');

const SECRET = 'whsec_test';
const body = JSON.stringify({
  event: 'tracking_update',
  msg: {
    id: 'as_1', tracking_number: 'YT1CN', slug: 'yunexpress',
    checkpoints: [
      { checkpoint_time: '2026-12-01T10:00:00+08:00', message: 'Departed Shenzhen hub', tag: 'InTransit' },
      { checkpoint_time: '2026-12-02T10:00:00+04:00', message: 'Delivered', tag: 'Delivered' },
    ],
  },
});
const sign = (b: string, s = SECRET) => crypto.createHmac('sha256', s).update(b).digest('base64');
const post = (b: string, sig: string | null) => POST(new Request('http://x/api/webhooks/aftership', { method: 'POST', body: b, headers: sig ? { 'aftership-hmac-sha256': sig } : {} }));

describe('POST /api/webhooks/aftership', () => {
  beforeEach(() => { rpc.mockReset(); inserts.length = 0; updates.length = 0; process.env.AFTERSHIP_WEBHOOK_SECRET = SECRET; });

  it('rejects a bad or missing signature before parsing anything (401 + log row)', async () => {
    expect((await post(body, sign(body, 'wrong'))).status).toBe(401);
    expect((await post(body, null)).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
    expect(inserts.filter((i) => i.table === 'integration_logs').every((i) => i.row.status === 401 && i.row.integration_code === 'aftership')).toBe(true);
  });

  it('records each checkpoint with a mapped lowercase status, keeps the AfterShip id, logs a summary', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    const res = await post(body, sign(body));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, received: 2, recorded: 2, duplicates: 0 });
    expect(rpc.mock.calls.map((c) => c[1].p_status)).toEqual(['in_transit', 'delivered']);
    expect(rpc.mock.calls.every((c) => c[0] === 'system_record_tracking' && c[1].p_tracking_no === 'YT1CN')).toBe(true);
    expect(updates).toEqual([{ aftership_tracking_id: 'as_1' }]);
    expect(inserts.at(-1)).toMatchObject({ table: 'integration_logs', row: { integration_code: 'aftership', direction: 'in', status: 200 } });
  });

  it('a replay is a no-op: duplicates go to idempotency_hits (scope aftership_webhook)', async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await (await post(body, sign(body))).json()).toMatchObject({ recorded: 0, duplicates: 2 });
    expect(inserts.filter((i) => i.table === 'idempotency_hits').map((i) => i.row.scope)).toEqual(['aftership_webhook', 'aftership_webhook']);
  });

  it('an unknown tracking number is not a failure', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'NOT_FOUND: shipment YT1CN' } });
    const res = await post(body, sign(body));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ unknown: ['YT1CN'] });
    expect(updates).toHaveLength(0);
  });
});
