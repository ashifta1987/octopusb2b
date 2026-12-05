import { afterEach, describe, expect, it, vi } from 'vitest';
import { signPayload, TestPaymentAdapter } from '@/lib/adapters';

const rpcMock = vi.fn(async () => ({ data: true, error: null }));
const insertMock = vi.fn(async () => ({ error: null }));

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: vi.fn(() => ({
    from: (table: string) => {
      if (table === 'integration_logs' || table === 'idempotency_hits') {
        return { insert: insertMock };
      }
      if (table === 'journals' || table === 'tracking_events') {
        return {
          select: () => ({
            eq: () => ({
              limit: () => ({ maybeSingle: async () => ({ data: null }) }),
              maybeSingle: async () => ({ data: null }),
            }),
          }),
        };
      }
      if (table === 'wallet_topups') {
        const chain = {
          select: () => chain,
          order: () => chain,
          limit: () => chain,
          eq: () => chain,
          in: () => chain,
          maybeSingle: async () => ({
            data: {
              id: '00000000-0000-0000-0000-000000000777',
              amount_cents: 50000,
              status: 'pending',
            },
          }),
        };
        return chain;
      }
      throw new Error(`unexpected table ${table}`);
    },
    rpc: rpcMock,
  })),
}));

const { POST: legacyPaymentPost } = await import('@/app/api/webhooks/payment/route');
const { POST: mockPaymentPost } = await import('@/app/api/webhooks/payments/mock/route');
const { POST: yunexpressPost } = await import('@/app/api/webhooks/yunexpress/route');

describe('INT-002 & SEC-011 · Sandbox payment & YunExpress webhook containment + dedicated secret isolation', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
    rpcMock.mockClear();
    insertMock.mockClear();
  });

  it('INT-002.1: /api/webhooks/payment returns 404 in production (and whenever VERCEL_ENV=production or APP_ENVIRONMENT!=staging)', async () => {
    process.env.WEBHOOK_SIGNING_SECRET = 'shared-secret';
    process.env.PAYMENT_WEBHOOK_SECRET = 'dedicated-pay-secret';

    for (const [appEnv, vercelEnv] of [
      ['production', 'production'],
      ['production', undefined],
      ['staging', 'production'],
      ['', undefined],
    ] as const) {
      process.env.APP_ENVIRONMENT = appEnv;
      if (vercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = vercelEnv;

      const body = JSON.stringify({
        id: 'evt_prod_probe',
        type: 'topup.succeeded',
        data: { reference: '00000000-0000-0000-0000-000000000777', amount: 50000 },
      });
      const res = await legacyPaymentPost(
        new Request('http://localhost:3000/api/webhooks/payment', {
          method: 'POST',
          body,
          headers: { 'octopus-signature': signPayload(body, 'dedicated-pay-secret') },
        }),
      );
      expect(res.status).toBe(404);
      expect(rpcMock).not.toHaveBeenCalled();
    }
  });

  it('INT-002.2: /api/webhooks/payments/mock refuses VERCEL_ENV=production even if APP_ENVIRONMENT=staging', async () => {
    process.env.APP_ENVIRONMENT = 'staging';
    process.env.VERCEL_ENV = 'production';
    process.env.PAYMENT_MOCK_WEBHOOK_SECRET = 'mock_secret';
    const res = await mockPaymentPost(
      new Request('http://localhost:3000/api/webhooks/payments/mock', { method: 'POST', body: '{}' }),
    );
    expect(res.status).toBe(404);
  });

  it('INT-002.3 & SEC-011: TestPaymentAdapter.parseWebhook never accepts WEBHOOK_SIGNING_SECRET and fails closed outside staging', async () => {
    process.env.APP_ENVIRONMENT = 'staging';
    delete process.env.VERCEL_ENV;
    process.env.WEBHOOK_SIGNING_SECRET = 'shared-secret';
    delete process.env.PAYMENT_WEBHOOK_SECRET;

    const body = JSON.stringify({
      id: 'evt_shared_probe',
      type: 'topup.succeeded',
      data: { reference: '00000000-0000-0000-0000-000000000777', amount: 50000 },
    });
    const sigShared = signPayload(body, 'shared-secret');

    await expect(
      new TestPaymentAdapter().parseWebhook(body, new Headers({ 'octopus-signature': sigShared })),
    ).rejects.toThrow();

    process.env.PAYMENT_WEBHOOK_SECRET = 'dedicated-pay-secret';
    await expect(
      new TestPaymentAdapter().parseWebhook(body, new Headers({ 'octopus-signature': sigShared })),
    ).rejects.toThrow(/BAD_SIGNATURE/);

    process.env.APP_ENVIRONMENT = 'production';
    await expect(
      new TestPaymentAdapter().parseWebhook(
        body,
        new Headers({ 'octopus-signature': signPayload(body, 'dedicated-pay-secret') }),
      ),
    ).rejects.toThrow(/Not available/);
  });

  it('INT-002.4: /api/webhooks/payment on staging rejects topup.succeeded events missing amount (never skips amount check)', async () => {
    process.env.APP_ENVIRONMENT = 'staging';
    delete process.env.VERCEL_ENV;
    process.env.PAYMENT_WEBHOOK_SECRET = 'dedicated-pay-secret';

    const body = JSON.stringify({
      id: 'evt_no_amt_' + Date.now(),
      type: 'topup.succeeded',
      data: { reference: '00000000-0000-0000-0000-000000000777' },
    });
    const res = await legacyPaymentPost(
      new Request('http://localhost:3000/api/webhooks/payment', {
        method: 'POST',
        body,
        headers: { 'octopus-signature': signPayload(body, 'dedicated-pay-secret') },
      }),
    );
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.results[0].outcome).toMatch(/amount_missing|amount_mismatch/);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it('INT-002.5 & SEC-011: /api/webhooks/yunexpress refuses WEBHOOK_SIGNING_SECRET fallback (503 when YUNEXPRESS_WEBHOOK_SECRET unset, 401 when signed with shared secret)', async () => {
    process.env.APP_ENVIRONMENT = 'production';
    process.env.WEBHOOK_SIGNING_SECRET = 'shared-secret';
    delete process.env.YUNEXPRESS_WEBHOOK_SECRET;

    const body = JSON.stringify({
      events: [{ id: 'yx_1', tracking_no: 'YT1', status: 'delivered', description: 'Delivered', time: new Date().toISOString() }],
    });
    const sigShared = signPayload(body, 'shared-secret');

    const resUnset = await yunexpressPost(
      new Request('http://localhost:3000/api/webhooks/yunexpress', {
        method: 'POST',
        body,
        headers: { 'octopus-signature': sigShared },
      }),
    );
    expect([401, 503]).toContain(resUnset.status);
    expect(rpcMock).not.toHaveBeenCalled();

    process.env.YUNEXPRESS_WEBHOOK_SECRET = 'dedicated-yx-secret';
    const resWrong = await yunexpressPost(
      new Request('http://localhost:3000/api/webhooks/yunexpress', {
        method: 'POST',
        body,
        headers: { 'octopus-signature': sigShared },
      }),
    );
    expect(resWrong.status).toBe(401);
    expect(rpcMock).not.toHaveBeenCalled();
  });
});
