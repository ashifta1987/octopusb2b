import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/trace', () => ({ traceLog: () => undefined }));
// 364: the event wake records itself; never a real database client in a unit test
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({ rpc: async () => ({ data: null, error: null }) }) }));
const { wakeShopifyPush, wakeShopifyTracking, wakeShopifyTrackingAfterShipping } = await import('@/lib/dropship-push-wake');

const SECRET = 's'.repeat(40);

describe('Shopify app wake calls', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    process.env.SHOPIFY_APP_URL = 'https://app.example.com/';
    process.env.OCTOPUS_INTERNAL_CONNECT_SECRET = SECRET;
  });
  afterEach(() => vi.unstubAllGlobals());

  it('tracking wake posts to /api/internal/tracking/run with the Bearer secret and the shop', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    expect(await wakeShopifyTracking('a.myshopify.com')).toEqual({ woke: true, status: 200 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://app.example.com/api/internal/tracking/run');
    expect(init.headers.Authorization).toBe(`Bearer ${SECRET}`);
    expect(JSON.parse(init.body)).toEqual({ shop_domain: 'a.myshopify.com' });
  });

  it('push wake keeps its endpoint', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    await wakeShopifyPush();
    expect(fetchMock.mock.calls[0][0]).toBe('https://app.example.com/api/internal/push/run');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ shop_domain: null });
  });

  it('no app URL or a short secret → no call; refusal and network errors are reported, never thrown', async () => {
    process.env.OCTOPUS_INTERNAL_CONNECT_SECRET = 'short';
    expect(await wakeShopifyTracking()).toEqual({ woke: false });
    expect(fetchMock).not.toHaveBeenCalled();
    process.env.OCTOPUS_INTERNAL_CONNECT_SECRET = SECRET;
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    expect(await wakeShopifyTracking()).toEqual({ woke: false, status: 401 });
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    expect(await wakeShopifyTracking()).toEqual({ woke: false });
  });

  it('wake after shipping: only when orders shipped, no shop named, never throws', async () => {
    expect(await wakeShopifyTrackingAfterShipping(0)).toEqual({ woke: false });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await wakeShopifyTrackingAfterShipping(3)).toEqual({ woke: true, status: 200 });
    expect(fetchMock.mock.calls[0][0]).toBe('https://app.example.com/api/internal/tracking/run');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ shop_domain: null });
    fetchMock.mockRejectedValueOnce(new Error('ECONNRESET'));
    expect(await wakeShopifyTrackingAfterShipping(1)).toEqual({ woke: false });
  });
});
