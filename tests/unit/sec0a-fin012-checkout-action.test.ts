import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpcMock = vi.fn();
const fromMock = vi.fn();
const createCheckoutMock = vi.fn();

vi.mock('@/lib/auth', () => ({
  requireCustomer: vi.fn(async () => ({
    user: { id: 'u-1' },
    org: { id: 'org-1' },
  })),
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    from: fromMock,
    rpc: rpcMock,
  })),
}));

vi.mock('@/lib/payments', () => ({
  getPaymentProviderAdapter: vi.fn(() => ({
    name: 'mock',
    createCheckout: createCheckoutMock,
  })),
}));

const { startOnlineCheckoutAction } = await import('@/app/account/payment-actions');

function mockPaymentCheckoutsQuery(existingPending: Record<string, unknown> | null, priorNonPendingCount = 0) {
  fromMock.mockImplementation((table: string) => {
    if (table !== 'payment_checkouts') throw new Error(`unexpected table ${table}`);
    const makeChain = (isCount = false) => {
      const chain: Record<string, unknown> = {
        select: (_cols: string, opts?: { count?: string; head?: boolean }) =>
          makeChain(Boolean(opts?.head)),
        eq: () => chain,
        neq: () => chain,
        gt: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({ data: existingPending, error: null }),
        then: (resolve: (v: { count: number; error: null }) => void) =>
          Promise.resolve({ count: isCount ? priorNonPendingCount : 0, error: null }).then(resolve),
      };
      return chain;
    };
    return makeChain(false);
  });
}

describe('FIN-012 · startOnlineCheckoutAction idempotency', () => {
  beforeEach(() => {
    rpcMock.mockReset();
    fromMock.mockReset();
    createCheckoutMock.mockReset();
    createCheckoutMock.mockImplementation(async (input: { checkoutId: string }) => ({
      provider: 'mock',
      providerSessionId: `mock_sess_${input.checkoutId}`,
      redirectUrl: `/pay/mock/${input.checkoutId}`,
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('produces identical deterministic p_idempotency_key across rapid double-clicks (never uses Date.now())', async () => {
    mockPaymentCheckoutsQuery(null, 0);
    rpcMock.mockResolvedValue({
      data: {
        checkout_id: 'chk-1',
        provider: 'mock',
        base_amount_cents: 55000,
        surcharge_cents: 0,
        total_amount_cents: 55000,
        currency: 'USD',
      },
      error: null,
    });

    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1733000001000).mockReturnValueOnce(1733000002999);

    const input = {
      service: 'sourcing' as const,
      paymentOption: 'pay_now' as const,
      targetType: 'order' as const,
      targetId: '00000000-0000-0000-0000-000000000111',
      amountCents: 55000,
      currency: 'USD' as const,
    };

    await startOnlineCheckoutAction(input);
    await startOnlineCheckoutAction(input);

    expect(rpcMock).toHaveBeenCalledTimes(2);
    const key1 = rpcMock.mock.calls[0]?.[1]?.p_idempotency_key as string;
    const key2 = rpcMock.mock.calls[1]?.[1]?.p_idempotency_key as string;
    expect(key1).toBe(key2);
    expect(key1).not.toContain('1733000001000');
    expect(key2).not.toContain('1733000002999');
  });

  it('reuses existing unexpired pending checkout idempotency_key when one exists', async () => {
    mockPaymentCheckoutsQuery(
      {
        id: 'chk-existing',
        idempotency_key: 'chk:pay_now:order:00000000-0000-0000-0000-000000000111:55000:a0',
      },
      1,
    );
    rpcMock.mockResolvedValue({
      data: {
        checkout_id: 'chk-existing',
        provider: 'mock',
        base_amount_cents: 55000,
        surcharge_cents: 0,
        total_amount_cents: 55000,
        currency: 'USD',
      },
      error: null,
    });

    const res = await startOnlineCheckoutAction({
      service: 'sourcing',
      paymentOption: 'pay_now',
      targetType: 'order',
      targetId: '00000000-0000-0000-0000-000000000111',
      amountCents: 55000,
      currency: 'USD',
    });

    expect(res.ok).toBe(true);
    expect(res.checkoutId).toBe('chk-existing');
    expect(rpcMock.mock.calls[0]?.[1]?.p_idempotency_key).toBe(
      'chk:pay_now:order:00000000-0000-0000-0000-000000000111:55000:a0',
    );
  });

  it('advances deterministic attempt suffix when prior checkouts were cancelled/expired', async () => {
    mockPaymentCheckoutsQuery(null, 2);
    rpcMock.mockResolvedValue({
      data: {
        checkout_id: 'chk-3',
        provider: 'mock',
        base_amount_cents: 55000,
        surcharge_cents: 0,
        total_amount_cents: 55000,
        currency: 'USD',
      },
      error: null,
    });

    await startOnlineCheckoutAction({
      service: 'sourcing',
      paymentOption: 'pay_now',
      targetType: 'order',
      targetId: '00000000-0000-0000-0000-000000000111',
      amountCents: 55000,
      currency: 'USD',
    });

    const key = rpcMock.mock.calls[0]?.[1]?.p_idempotency_key as string;
    expect(key).toBe('chk:pay_now:order:00000000-0000-0000-0000-000000000111:55000:card:a2');
  });
});
