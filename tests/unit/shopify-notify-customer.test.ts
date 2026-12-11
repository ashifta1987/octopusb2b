import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** 364 · notify_customer on the Shopify tracking claim: the store's setting, ANDed with the env kill switch (default off). */
const SECRET = 's'.repeat(40);
const SHOP = 'octopus-b2b.myshopify.com';
const row = (notify: boolean | null | undefined) => ({
  id: '11111111-1111-4111-8111-111111111111', action: 'send_tracking', attempts: 1, store_order_id: 'so', org_id: 'org', channel: 'shopify',
  store_connection_id: 'conn', external_order_id: 'gid://shopify/FulfillmentOrder/9', external_order_name: '#1001', order_number: 'DSO-1',
  lease_id: '22222222-2222-4222-8222-222222222222', octopus_location_id: null, fulfillment_service_id: null,
  detail: { tracking_numbers: ['WS-000123'], tracking_token: 'ab'.repeat(16) }, notify_customer: notify,
});

const rpc = vi.fn();
const maybeSingle = vi.fn(async () => ({ data: null, error: null }));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({ rpc, from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle }) }) }) }) }),
}));
vi.mock('@/lib/adapters/traced', () => ({ logIntegration: vi.fn(async () => undefined) }));
vi.mock('@/lib/trace', () => ({ traceLog: () => undefined }));
const { POST } = await import('@/app/api/internal/dropship/shopify/tasks/claim/route');
const { shopifyNotifyEnabled, shopifyTrackingTask } = await import('@/lib/connectors/shopify-tasks');

const claim = async () => {
  const res = await POST(new Request('https://x/claim', { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: JSON.stringify({ shop_domain: SHOP }) }));
  expect(res.status).toBe(200);
  return (await res.json()).tasks as { notify_customer: boolean }[];
};

describe('notify_customer override', () => {
  beforeEach(() => {
    process.env.OCTOPUS_INTERNAL_CONNECT_SECRET = SECRET;
    delete process.env.SHOPIFY_NOTIFY_CUSTOMER_ENABLED;
    rpc.mockReset();
  });
  afterEach(() => { delete process.env.SHOPIFY_NOTIFY_CUSTOMER_ENABLED; });

  it('kill switch is off unless exactly "true"', () => {
    expect(shopifyNotifyEnabled({})).toBe(false);
    for (const v of ['TRUE', '1', 'yes', 'on', ' true', 'false', '']) expect(shopifyNotifyEnabled({ SHOPIFY_NOTIFY_CUSTOMER_ENABLED: v })).toBe(false);
    expect(shopifyNotifyEnabled({ SHOPIFY_NOTIFY_CUSTOMER_ENABLED: 'true' })).toBe(true);
  });

  it('payload: only notifyAllowed AND the store setting true', () => {
    expect(shopifyTrackingTask(row(true) as never, 'Other', null)!.notify_customer).toBe(false); // default: not allowed
    expect(shopifyTrackingTask(row(true) as never, 'Other', null, true)!.notify_customer).toBe(true);
    expect(shopifyTrackingTask(row(false) as never, 'Other', null, true)!.notify_customer).toBe(false);
    expect(shopifyTrackingTask(row(null) as never, 'Other', null, true)!.notify_customer).toBe(false);
    expect(shopifyTrackingTask(row(undefined) as never, 'Other', null, true)!.notify_customer).toBe(false);
  });

  it('claim route: env unset (staging default) forces false even when the store opted in', async () => {
    rpc.mockResolvedValue({ data: [row(true)], error: null });
    expect((await claim())[0].notify_customer).toBe(false);
  });

  it('claim route: env "true" passes the store setting through (true and false)', async () => {
    process.env.SHOPIFY_NOTIFY_CUSTOMER_ENABLED = 'true';
    rpc.mockResolvedValueOnce({ data: [row(true)], error: null });
    expect((await claim())[0].notify_customer).toBe(true);
    rpc.mockResolvedValueOnce({ data: [row(false)], error: null });
    expect((await claim())[0].notify_customer).toBe(false);
  });

  it('claim route: a non-"true" env value never enables it', async () => {
    process.env.SHOPIFY_NOTIFY_CUSTOMER_ENABLED = '1';
    rpc.mockResolvedValue({ data: [row(true)], error: null });
    expect((await claim())[0].notify_customer).toBe(false);
  });
});
