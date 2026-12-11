import { beforeEach, describe, expect, it, vi } from 'vitest';
import { shopifyTrackingTask, type ShopifyTaskRow } from '@/lib/connectors/shopify-tasks';

/** Task 1 · the Shopify app's tracking-task routes (migration 357): service auth, shop scoping, white-label payload, idempotent result. */
const SECRET = 's'.repeat(40);
const SHOP = 'octopus-b2b.myshopify.com';
const TASK = '11111111-1111-4111-8111-111111111111';
const LEASE = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://www.hostoctopus.com';
const CARRIERS = /4px|yun\s?express|yuntrack|递四方|云途/i;

const row = (over: Partial<ShopifyTaskRow> = {}): ShopifyTaskRow => ({
  id: TASK, action: 'send_tracking', attempts: 1, store_order_id: 'so-internal', org_id: 'org-internal', channel: 'shopify',
  store_connection_id: 'conn-internal', external_order_id: 'gid://shopify/Order/9', external_order_name: '#1001', order_number: 'DSO-1',
  lease_id: LEASE, octopus_location_id: 'gid://shopify/Location/1', fulfillment_service_id: 'gid://shopify/FulfillmentService/2',
  detail: { tracking_numbers: ['WS-000123'], tracking_token: 'ab'.repeat(16), carrier: 'yunexpress', wh_order_code: 'WO-000001', shipped_at: '2026-12-10T00:00:00Z' },
  ...over,
});

describe('shopifyTrackingTask (claim payload)', () => {
  it('tracking_info comes from shopifyTrackingInfo: Other, our WS- reference, our /t/ link', () => {
    const t = shopifyTrackingTask(row(), 'Other', ORIGIN)!;
    expect(t.tracking_info).toEqual({ company: 'Other', number: 'WS-000123', numbers: ['WS-000123'], url: `${ORIGIN}/t/${'ab'.repeat(16)}`, urls: [`${ORIGIN}/t/${'ab'.repeat(16)}`] });
    expect(t.order).toEqual({ external_order_id: 'gid://shopify/Order/9', external_order_name: '#1001' });
  });
  it('sends no internal ids, no carrier and no warehouse code', () => {
    const text = JSON.stringify(shopifyTrackingTask(row(), 'Other', ORIGIN));
    expect(text).not.toMatch(CARRIERS);
    expect(text).not.toMatch(/org-internal|so-internal|conn-internal|WO-000001|DSO-1/);
  });
  it('nothing to send yet → null (the route fails the task instead)', () => {
    expect(shopifyTrackingTask(row({ detail: { tracking_numbers: [] } }), 'Other', ORIGIN)).toBeNull();
  });
});

// ─── routes ───
const rpc = vi.fn();
const maybeSingle = vi.fn(async () => ({ data: null, error: null }));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({ rpc, from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle }) }) }) }) }),
}));
vi.mock('@/lib/adapters/traced', () => ({ logIntegration: vi.fn(async () => undefined) }));
vi.mock('@/lib/trace', () => ({ traceLog: () => undefined }));

const post = (url: string, body: unknown, auth = `Bearer ${SECRET}`) =>
  new Request(`https://x${url}`, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('internal Shopify tracking-task routes', () => {
  beforeEach(() => {
    process.env.OCTOPUS_INTERNAL_CONNECT_SECRET = SECRET;
    process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
    rpc.mockReset();
  });

  it('claim and result refuse a wrong bearer before touching the database', async () => {
    const claim = (await import('@/app/api/internal/dropship/shopify/tasks/claim/route')).POST;
    const result = (await import('@/app/api/internal/dropship/shopify/tasks/result/route')).POST;
    expect((await claim(post('/claim', { shop_domain: SHOP }, 'Bearer nope'))).status).toBe(401);
    expect((await result(post('/result', { shop_domain: SHOP, task_id: TASK, lease_id: LEASE, ok: false }, 'Bearer nope'))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('claim is scoped to the shop and sends the white-label payload', async () => {
    rpc.mockResolvedValue({ data: [row()], error: null });
    const { POST } = await import('@/app/api/internal/dropship/shopify/tasks/claim/route');
    const res = await POST(post('/claim', { shop_domain: ' Octopus-B2B.myshopify.com ' }));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('c1_shopify_task_claim', { p_worker: 'shopify-app', p_shop_domain: SHOP, p_limit: 10 });
    const body = await res.json();
    expect(body.tasks).toHaveLength(1);
    expect(body.tasks[0].tracking_info.company).toBe('Other');
    expect(JSON.stringify(body)).not.toMatch(CARRIERS);
    expect((await POST(post('/claim', { shop_domain: 'evil.com' }))).status).toBe(400);
  });

  it('claim fails (under its lease) a task with nothing to send, and does not send it', async () => {
    rpc.mockResolvedValueOnce({ data: [row({ detail: {} })], error: null }).mockResolvedValueOnce({ data: { status: 'waiting_store' }, error: null });
    const { POST } = await import('@/app/api/internal/dropship/shopify/tasks/claim/route');
    const body = await (await POST(post('/claim', { shop_domain: SHOP }))).json();
    expect(body.tasks).toEqual([]);
    expect(rpc).toHaveBeenLastCalledWith('c1_shopify_task_result', { p_task: TASK, p_shop_domain: SHOP, p_lease: LEASE, p_ok: false, p_error: 'No tracking number yet.' });
  });

  it('result validates input and passes the Fulfillment GID through', async () => {
    const { POST } = await import('@/app/api/internal/dropship/shopify/tasks/result/route');
    expect((await POST(post('/result', { shop_domain: SHOP, task_id: TASK, lease_id: LEASE, ok: true, fulfillment_id: '123' }))).status).toBe(400);
    expect((await POST(post('/result', { shop_domain: SHOP, task_id: 'x', lease_id: LEASE, ok: true }))).status).toBe(400);
    rpc.mockResolvedValue({ data: { status: 'done', duplicate: false }, error: null });
    const res = await POST(post('/result', { shop_domain: SHOP, task_id: TASK, lease_id: LEASE, ok: true, fulfillment_id: 'gid://shopify/Fulfillment/77' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: 'done', duplicate: false });
    expect(rpc).toHaveBeenCalledWith('c1_shopify_task_result', { p_task: TASK, p_shop_domain: SHOP, p_lease: LEASE, p_ok: true, p_external_ref: 'gid://shopify/Fulfillment/77', p_error: null });
  });

  it('result maps a stale lease to 409 and another shop’s task to 404', async () => {
    const { POST } = await import('@/app/api/internal/dropship/shopify/tasks/result/route');
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'LEASE_EXPIRED: This task was claimed again; the newer attempt decides.' } });
    expect((await POST(post('/result', { shop_domain: SHOP, task_id: TASK, lease_id: LEASE, ok: false, code: 'throttled', message: 'later' }))).status).toBe(409);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'NOT_FOUND: No such task for this shop.' } });
    expect((await POST(post('/result', { shop_domain: 'other.myshopify.com', task_id: TASK, lease_id: LEASE, ok: false }))).status).toBe(404);
  });
});
