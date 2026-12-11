import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({ rpc }) }));
const { POST: fulfil } = await import('@/app/api/internal/dropship/shopify/fulfillment-request/route');
const { POST: cancel } = await import('@/app/api/internal/dropship/shopify/cancellation-request/route');

const SECRET = 'x'.repeat(40);
const PII = { first: 'Fatima', last: 'Al-Zahra', street: '12 Marina Walk', phone: '+971501234567', email: 'fatima@example.com' };
const FO = 'gid://shopify/FulfillmentOrder/1001';
const SO = '3f0c6a7e-1d2b-4c5d-8e9f-0a1b2c3d4e5f';

const body = (over: Record<string, unknown> = {}, reqOver: Record<string, unknown> = {}) => ({
  contract_version: 1,
  shop_domain: 'octopus-b2b.myshopify.com',
  webhook_id: 'wh-123',
  request: {
    fulfillment_order_id: FO,
    status: 'OPEN', request_status: 'SUBMITTED',
    external_order_id: 'gid://shopify/Order/77', external_order_name: '#1001',
    buyer_currency: 'AED', note: 'leave at the door',
    buyer_name: `${PII.first} ${PII.last}`, buyer_phone: PII.phone, destination_country: 'AE',
    shipping_address: {
      first_name: PII.first, last_name: PII.last, company: null, address1: PII.street, address2: null,
      city: 'Dubai', province: null, zip: null, country_code: 'AE', phone: PII.phone, email: PII.email,
    },
    lines: [{
      fulfillment_order_line_item_id: 'gid://shopify/FulfillmentOrderLineItem/1', variant_gid: 'gid://shopify/ProductVariant/9',
      sku: 'DS-000014-01', title: 'Desk fan', quantity: 1, buyer_unit_price_minor: 3399, buyer_price_currency: 'AED',
    }],
    truncated: false,
    ...reqOver,
  },
  ...over,
});

const post = (handler: (r: Request) => Promise<Response>, path: string, b: unknown, auth: string | null = `Bearer ${SECRET}`) =>
  handler(new Request(`http://x/api/internal/dropship/shopify/${path}`, {
    method: 'POST',
    body: typeof b === 'string' ? b : JSON.stringify(b),
    headers: auth ? { authorization: auth, 'content-type': 'application/json' } : { 'content-type': 'application/json' },
  }));
const postF = (b: unknown, auth?: string | null) => post(fulfil, 'fulfillment-request', b, auth);
const postC = (b: unknown, auth?: string | null) => post(cancel, 'cancellation-request', b, auth);
const cancelBody = (over: Record<string, unknown> = {}) => ({
  contract_version: 1, shop_domain: 'octopus-b2b.myshopify.com', webhook_id: 'wh-9', fulfillment_order_id: FO, message: `Buyer ${PII.first} changed her mind`, ...over,
});

const logs: string[] = [];
const decided = (over: Record<string, unknown>) => ({ data: { ok: true, already: false, store_order_id: null, decision: 'reject', code: null, message: null, hold_reason: null, ...over }, error: null });

describe('Shopify order intake routes (contract v1)', () => {
  beforeEach(() => {
    rpc.mockReset();
    logs.length = 0;
    process.env.OCTOPUS_INTERNAL_CONNECT_SECRET = SECRET;
    for (const m of ['log', 'warn', 'error', 'info'] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); });
    }
  });
  afterEach(() => {
    // no personal data in any log line, whatever the test did
    const all = logs.join('\n');
    for (const v of Object.values(PII)) expect(all).not.toContain(v);
    expect(all).not.toContain('Marina');
    vi.restoreAllMocks();
  });

  describe('fulfillment-request', () => {
    it('401 without or with a wrong secret; never reaches the database', async () => {
      expect((await postF(body(), null)).status).toBe(401);
      expect((await postF(body(), 'Bearer nope')).status).toBe(401);
      expect(rpc).not.toHaveBeenCalled();
    });

    it('happy path: accept, forwards an explicit field list (no email, note, titles or SKUs)', async () => {
      rpc.mockResolvedValue(decided({ decision: 'accept', store_order_id: SO, message: 'Accepted as Octopus order DSO-000123.' }));
      const res = await postF(body());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, already: false, store_order_id: SO, decision: 'accept', code: null, message: 'Accepted as Octopus order DSO-000123.', hold_reason: null });
      const [fn, args] = rpc.mock.calls[0];
      expect(fn).toBe('ds_shopify_fulfillment_request');
      expect(args.p_shop_domain).toBe('octopus-b2b.myshopify.com');
      expect(args.p_webhook_id).toBe('wh-123');
      const sent = JSON.stringify(args.p_request);
      expect(sent).not.toContain(PII.email);
      expect(sent).not.toContain('leave at the door');
      expect(sent).not.toContain('Desk fan');
      expect(sent).not.toContain('DS-000014-01');
      expect(args.p_request.lines[0]).toEqual({ fulfillment_order_line_item_id: 'gid://shopify/FulfillmentOrderLineItem/1', variant_gid: 'gid://shopify/ProductVariant/9', quantity: 1, buyer_unit_price_minor: 3399, buyer_price_currency: 'AED' });
    });

    it('duplicate: already true, same order', async () => {
      rpc.mockResolvedValue(decided({ already: true, decision: 'accept', store_order_id: SO }));
      expect(await (await postF(body())).json()).toMatchObject({ already: true, decision: 'accept', store_order_id: SO });
    });

    it.each([
      ['UNMAPPED_LINE', '1 line is not linked to an Octopus product in this store.'],
      ['OUT_OF_STOCK', 'Octopus does not have enough stock for this order right now. Nothing was charged.'],
      ['INVALID_ADDRESS', 'The shipping address needs a name, street address, city and country.'],
      ['TRUNCATED', 'This fulfilment request has more lines than Octopus could read.'],
    ])('reject %s is a 200 with the code and message', async (code, message) => {
      rpc.mockResolvedValue(decided({ code, message }));
      const res = await postF(body());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, already: false, store_order_id: null, decision: 'reject', code, message, hold_reason: null });
    });

    it('insufficient balance: accepted on hold', async () => {
      rpc.mockResolvedValue(decided({ decision: 'accept', store_order_id: SO, hold_reason: 'INSUFFICIENT_BALANCE', message: 'It ships after your Octopus wallet is topped up.' }));
      expect(await (await postF(body())).json()).toMatchObject({ decision: 'accept', hold_reason: 'INSUFFICIENT_BALANCE', code: null, store_order_id: SO });
    });

    it('a variant-less line (custom item) is passed through for the RPC to reject, not a 400', async () => {
      rpc.mockResolvedValue(decided({ code: 'UNMAPPED_LINE' }));
      const b = body();
      (b.request.lines[0] as Record<string, unknown>).variant_gid = null;
      expect((await postF(b)).status).toBe(200);
      expect(rpc.mock.calls[0][1].p_request.lines[0].variant_gid).toBeNull();
    });

    it('unknown / inactive store → 409 STORE_NOT_CONNECTED', async () => {
      rpc.mockResolvedValue({ data: { ok: false, code: 'STORE_NOT_CONNECTED', message: 'x' }, error: null });
      const res = await postF(body());
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: 'STORE_NOT_CONNECTED' });
    });

    it.each([
      ['not JSON', '{nope'],
      ['contract_version 2', body({ contract_version: 2 })],
      ['bad shop', body({ shop_domain: 'evil.example.com' })],
      ['bad fulfilment order gid', body({}, { fulfillment_order_id: 'gid://shopify/Order/1' })],
      ['bad variant gid', body({}, { lines: [{ fulfillment_order_line_item_id: 'gid://shopify/FulfillmentOrderLineItem/1', variant_gid: 'gid://shopify/Product/1', quantity: 1 }] })],
      ['quantity 0', body({}, { lines: [{ fulfillment_order_line_item_id: 'gid://shopify/FulfillmentOrderLineItem/1', variant_gid: 'gid://shopify/ProductVariant/1', quantity: 0 }] })],
      ['no lines', body({}, { lines: [] })],
      ['251 lines', body({}, { lines: Array.from({ length: 251 }, (_, i) => ({ fulfillment_order_line_item_id: `gid://shopify/FulfillmentOrderLineItem/${i + 1}`, variant_gid: 'gid://shopify/ProductVariant/1', quantity: 1 })) })],
      ['lowercase currency', body({}, { buyer_currency: 'aed' })],
      ['truncated missing', body({}, { truncated: undefined })],
      ['over 64 KB', body({}, { note: 'n'.repeat(70_000) })],
    ])('400 INVALID_INPUT: %s (no database call, no values echoed)', async (_name, b) => {
      const res = await postF(b);
      expect(res.status).toBe(400);
      const j = await res.json();
      expect(j.code).toBe('INVALID_INPUT');
      expect(JSON.stringify(j)).not.toContain(PII.street);
      expect(rpc).not.toHaveBeenCalled();
    });

    it('the RPC refusing the input → 400; any other database error → 503 (transient)', async () => {
      rpc.mockResolvedValueOnce({ data: null, error: { message: 'INVALID_INPUT: line quantity', code: 'P0001' } });
      expect((await postF(body())).status).toBe(400);
      rpc.mockResolvedValueOnce({ data: null, error: { message: 'deadlock detected', code: '40P01' } });
      const res = await postF(body());
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: 'TRY_LATER' });
      rpc.mockResolvedValueOnce({ data: null, error: null });
      expect((await postF(body())).status).toBe(503);
    });
  });

  describe('cancellation-request', () => {
    it('401 without the secret', async () => {
      expect((await postC(cancelBody(), null)).status).toBe(401);
      expect(rpc).not.toHaveBeenCalled();
    });

    it('accepted (merchant message is not forwarded)', async () => {
      rpc.mockResolvedValue({ data: { ok: true, already: false, accepted: true, reason: null, store_order_id: SO }, error: null });
      const res = await postC(cancelBody());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, already: false, accepted: true, reason: null, store_order_id: SO });
      expect(rpc.mock.calls[0]).toEqual(['ds_shopify_cancellation_request', { p_shop_domain: 'octopus-b2b.myshopify.com', p_fulfillment_order_id: FO, p_webhook_id: 'wh-9' }]);
    });

    it('rejected with a merchant-safe reason', async () => {
      const reason = 'Packing has started, so this order can\'t be cancelled.';
      rpc.mockResolvedValue({ data: { ok: true, already: false, accepted: false, reason, store_order_id: SO }, error: null });
      expect(await (await postC(cancelBody())).json()).toEqual({ ok: true, already: false, accepted: false, reason, store_order_id: SO });
    });

    it('unknown order → accepted, nothing to cancel', async () => {
      rpc.mockResolvedValue({ data: { ok: true, already: false, accepted: true, reason: null, store_order_id: null }, error: null });
      expect(await (await postC(cancelBody())).json()).toEqual({ ok: true, already: false, accepted: true, reason: null, store_order_id: null });
    });

    it('repeat → already', async () => {
      rpc.mockResolvedValue({ data: { ok: true, already: true, accepted: true, reason: null, store_order_id: SO }, error: null });
      expect(await (await postC(cancelBody())).json()).toMatchObject({ already: true, accepted: true });
    });

    it('409 for an unknown store, 400 for bad input, 503 for a database error', async () => {
      rpc.mockResolvedValueOnce({ data: { ok: false, code: 'STORE_NOT_CONNECTED' }, error: null });
      expect((await postC(cancelBody())).status).toBe(409);
      expect((await postC(cancelBody({ fulfillment_order_id: '1001' }))).status).toBe(400);
      expect((await postC(cancelBody({ contract_version: 0 }))).status).toBe(400);
      rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection reset' } });
      expect((await postC(cancelBody())).status).toBe(503);
    });
  });
});
