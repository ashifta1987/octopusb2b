import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FORBIDDEN_KEY_RE,
  ForbiddenKeyError,
  PUSH_PAYLOAD_VERSION,
  assertNoForbiddenKeys,
  pickJobResult,
  toAdapterClaimResponse,
} from '@/lib/dropship-push-contract';

/**
 * Shopify push contract (migration 342). The Shopify app holds the same version in app/lib/push/contract.ts and pins it in
 * its own test; changing the payload shape means bumping both and the 'payload_version' literal in ds_push_enqueue.
 */

const SECRET = 'x'.repeat(40);
const SHOP = 'octopus-b2b.myshopify.com';
const JOB = '11111111-2222-4333-8444-555555555555';
const VAR = '69c02cc0-bda8-4e08-a3fb-754f7b643d9b';

/** A claimed job row as ds_push_claim_for_shop returns it — with every internal / cost key a careless copy would leak. */
function leakyRow() {
  return {
    id: JOB,
    kind: 'push',
    status: 'running',
    attempts: 1,
    max_attempts: 8,
    org_id: 'org-1',
    product_id: 'prod-1',
    listing_id: 'list-1',
    batch_id: 'batch-1',
    store_connection_id: 'conn-1',
    source_type: '1688',
    source_ref: 'https://detail.1688.com/offer/1.html',
    supplier_name: 'Factory Ltd',
    cost_cents: 1234,
    landed_usd_cents: 2000,
    profit_bp: 3500,
    pricing: { landed_cost: 20, profit: 7, rule_band: 'A', fx: 3.6725 },
    payload: {
      payload_version: 1,
      listing_ref: 'DS-000003',
      product_gid: null,
      title: 'Desk fan',
      description_html: '<p>Fan</p>',
      vendor: 'Octopus',
      product_type: 'Fans',
      tags: ['fan'],
      collection: null,
      handle: null,
      seo: { title: null, description: null, supplier: 'x' },
      status: 'DRAFT',
      images: ['https://cdn.example/a.jpg'],
      currency: 'AED',
      currency_exponent: 2,
      location_gid: 'gid://shopify/Location/115514540348',
      sync: { stock: true, price: true, cost_sync: true },
      source_type: '1688',
      supplier: 'Factory Ltd',
      pricing: { landed: 1 },
      org_id: 'org-1',
      variants: [
        {
          variant_id: VAR,
          model_no: 'DS-000003-01',
          sku: 'DS-000003-01',
          options: { Colour: 'White' },
          price_minor: 9900,
          compare_at_minor: null,
          stock_status: 'out',
          weight_g: 850,
          variant_gid: null,
          inventory_item_gid: null,
          cost_cents: 1234,
          landed_usd_cents: 2000,
          supplier_sku: 'F-1',
          source_ref: 'x',
          item_id: 'item-1',
          profit: 5,
        },
      ],
    },
  };
}

function keysDeep(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); keysDeep(x, out); }
  return out;
}

describe('push payload contract', () => {
  it('pins the payload version (bump with the app copy and ds_push_enqueue)', () => {
    expect(PUSH_PAYLOAD_VERSION).toBe(1);
    const sql = readFileSync(path.resolve(__dirname, '../../supabase/migrations/20261101000342_shopify_push_app_executor.sql'), 'utf8');
    expect(sql).toMatch(/'payload_version',\s*1\b/);
    expect(sql).toMatch(/'weight_g'/);
  });

  it('the claim response carries none of the forbidden keys, at any depth', () => {
    const out = toAdapterClaimResponse([leakyRow()], { in_stock: 25, low: 5, extended: 10 });
    const keys = keysDeep(out);
    for (const bad of ['source_type', 'source_ref', 'supplier', 'supplier_name', 'supplier_sku', 'cost_cents', 'landed_usd_cents',
      'profit', 'profit_bp', 'pricing', 'org_id', 'product_id', 'listing_id', 'batch_id', 'store_connection_id', 'item_id', 'cost_sync']) {
      expect(keys).not.toContain(bad);
    }
    expect(JSON.stringify(out)).not.toMatch(/1688|Factory Ltd|landed|profit|supplier/i);
    expect(keys.filter((k) => FORBIDDEN_KEY_RE.test(k))).toEqual([]);
  });

  it('keeps what the app needs: version, weight, stock label, location, policy', () => {
    const out = toAdapterClaimResponse([leakyRow()], { in_stock: 25, low: 5, extended: 10 });
    expect(out.payload_version).toBe(1);
    expect(out.stock_policy).toEqual({ in_stock: 25, low: 5, extended: 10 });
    const job = out.jobs[0];
    expect(job).toMatchObject({ job_id: JOB, kind: 'push', attempts: 1, max_attempts: 8 });
    if (job.kind !== 'push') throw new Error('kind');
    expect(job.payload.variants[0]).toMatchObject({ variant_id: VAR, sku: 'DS-000003-01', weight_g: 850, stock_status: 'out', price_minor: 9900 });
    expect(job.payload.location_gid).toBe('gid://shopify/Location/115514540348');
    expect(job.payload.seo).toEqual({ title: null, description: null });
    expect(job.payload.sync).toEqual({ stock: true, price: true });
  });

  it('a half-set stock policy becomes null (the app parks, never guesses)', () => {
    expect(toAdapterClaimResponse([], { in_stock: 25, low: -1, extended: 10 }).stock_policy).toBeNull();
    expect(toAdapterClaimResponse([]).stock_policy).toBeNull();
  });

  it('assertNoForbiddenKeys throws on each forbidden key', () => {
    for (const k of ['source_type', 'source_ref', 'supplier', 'supplier_name', 'cost', 'cost_cents', 'unit_cost', 'landed_usd_cents',
      'profit', 'profit_bp', 'pricing', 'org_id', 'product_id', 'store_connection_id']) {
      expect(() => assertNoForbiddenKeys({ a: [{ [k]: 1 }] })).toThrow(ForbiddenKeyError);
    }
    expect(() => assertNoForbiddenKeys({ job_id: 'x', payload: { variants: [{ variant_id: 'y', sku: 'z' }] } })).not.toThrow();
  });

  it('pickJobResult keeps only the job’s own variants and the known fields', () => {
    const r = pickJobResult('push', {
      product_gid: 'gid://shopify/Product/1', store_status: 'DRAFT', collection_matched: null, extra: 1,
      variants: [
        { variant_id: VAR, variant_gid: 'gid://shopify/ProductVariant/2', inventory_item_gid: 'gid://shopify/InventoryItem/3', sku: 'S', price_minor: 9900, compare_at_minor: null, cost: 1 },
        { variant_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', variant_gid: 'gid://shopify/ProductVariant/9' },
      ],
    }, [VAR]);
    expect(r).toEqual({
      product_gid: 'gid://shopify/Product/1', store_status: 'DRAFT', collection_matched: null,
      variants: [{ variant_id: VAR, variant_gid: 'gid://shopify/ProductVariant/2', inventory_item_gid: 'gid://shopify/InventoryItem/3', sku: 'S', price_minor: 9900, compare_at_minor: null }],
    });
    expect(pickJobResult('push', { product_gid: 'nope', variants: [] }, [VAR])).toBeNull();
    expect(pickJobResult('unlink', { zeroed: 2, left_location: 1, kept_at_zero: 1, x: 1 })).toEqual({ zeroed: 2, left_location: 1, kept_at_zero: 1 });
  });
});

// ─── routes ───
const rpc = vi.fn();
const maybeSingle = vi.fn();
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    rpc,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }),
  }),
}));
vi.mock('@/lib/dropship', () => ({ dropshipSettings: async () => ({ stockQuantities: { in_stock: 25, low: 5, extended: 10 } }) }));
vi.mock('@/lib/trace', () => ({ traceLog: () => undefined }));

const post = (url: string, body: unknown, auth = `Bearer ${SECRET}`) =>
  new Request(`https://x${url}`, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('internal push routes', () => {
  beforeEach(() => {
    process.env.OCTOPUS_INTERNAL_CONNECT_SECRET = SECRET;
    rpc.mockReset();
    maybeSingle.mockReset();
  });

  it('claim refuses a wrong bearer', async () => {
    const { POST } = await import('@/app/api/internal/dropship/shopify/push/claim/route');
    const res = await POST(post('/claim', { shop_domain: SHOP }, 'Bearer nope'));
    expect(res.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('claim is scoped to the shop and sends only merchant-safe data', async () => {
    rpc.mockResolvedValue({ data: [leakyRow()], error: null });
    const { POST } = await import('@/app/api/internal/dropship/shopify/push/claim/route');
    const res = await POST(post('/claim', { shop_domain: ' Octopus-B2B.myshopify.com ' }));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('ds_push_claim_for_shop', { p_worker: 'shopify-app', p_shop_domain: SHOP, p_limit: 5 });
    const text = await res.text();
    expect(text).not.toMatch(/source_type|source_ref|supplier|cost|landed|profit|pricing|org_id|product_id|store_connection_id|listing_id|batch_id|item_id/i);
    expect(JSON.parse(text).stock_policy).toEqual({ in_stock: 25, low: 5, extended: 10 });
  });

  it('claim never sends a payload that fails the white-label check', async () => {
    const row = leakyRow();
    (row.payload as Record<string, unknown>).listing_ref = undefined;
    // a forbidden key smuggled in as an options NAME survives the allowlist (options are a free map) → must be refused
    (row.payload.variants[0].options as Record<string, string>) = { cost_cents: '1' };
    rpc.mockResolvedValue({ data: [row], error: null });
    const { POST } = await import('@/app/api/internal/dropship/shopify/push/claim/route');
    const res = await POST(post('/claim', { shop_domain: SHOP }));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/cost_cents"\s*:/);
  });

  it('claim rejects a malformed shop', async () => {
    const { POST } = await import('@/app/api/internal/dropship/shopify/push/claim/route');
    expect((await POST(post('/claim', { shop_domain: 'evil.com' }))).status).toBe(400);
  });

  it('result refuses another shop’s job without saying it exists', async () => {
    maybeSingle.mockResolvedValue({ data: { id: JOB, kind: 'push', status: 'running', payload: { variants: [{ variant_id: VAR }] }, store_connections: { shop_domain: 'other.myshopify.com', platform: 'shopify', status: 'active' } }, error: null });
    const { POST } = await import('@/app/api/internal/dropship/shopify/push/result/route');
    const res = await POST(post('/result', { shop_domain: SHOP, job_id: JOB, ok: false, code: 'X', message: 'm' }));
    expect(res.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('result completes with the rebuilt result', async () => {
    maybeSingle.mockResolvedValue({ data: { id: JOB, kind: 'push', status: 'running', payload: { variants: [{ variant_id: VAR }] }, store_connections: { shop_domain: SHOP, platform: 'shopify', status: 'active' } }, error: null });
    rpc.mockResolvedValue({ data: null, error: null });
    const { POST } = await import('@/app/api/internal/dropship/shopify/push/result/route');
    const res = await POST(post('/result', { shop_domain: SHOP, job_id: JOB, ok: true, result: {
      product_gid: 'gid://shopify/Product/7', store_status: 'DRAFT', collection_matched: null,
      variants: [{ variant_id: VAR, variant_gid: 'gid://shopify/ProductVariant/8', inventory_item_gid: 'gid://shopify/InventoryItem/9', sku: 'S', price_minor: 1, compare_at_minor: null }],
    } }));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('ds_push_complete', expect.objectContaining({ p_job_id: JOB }));
  });

  it('result failure is trimmed before ds_push_fail', async () => {
    maybeSingle.mockResolvedValue({ data: { id: JOB, kind: 'push', status: 'running', payload: {}, store_connections: { shop_domain: SHOP, platform: 'shopify', status: 'active' } }, error: null });
    rpc.mockResolvedValue({ data: null, error: null });
    const { POST } = await import('@/app/api/internal/dropship/shopify/push/result/route');
    await POST(post('/result', { shop_domain: SHOP, job_id: JOB, ok: false, code: 'throttled; drop', message: 'm'.repeat(900), retry_after_s: 30, permanent: false }));
    expect(rpc).toHaveBeenCalledWith('ds_push_fail', { p_job_id: JOB, p_code: 'THROTTLED__DROP', p_message: 'm'.repeat(480), p_retry_after_s: 30, p_permanent: false });
  });

  it('result refuses a job that is not running', async () => {
    maybeSingle.mockResolvedValue({ data: { id: JOB, kind: 'push', status: 'done', payload: {}, store_connections: { shop_domain: SHOP, platform: 'shopify', status: 'active' } }, error: null });
    const { POST } = await import('@/app/api/internal/dropship/shopify/push/result/route');
    expect((await POST(post('/result', { shop_domain: SHOP, job_id: JOB, ok: false, code: 'X', message: 'm' }))).status).toBe(409);
  });
});
