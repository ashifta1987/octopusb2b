import { test, expect } from '@playwright/test';
import { adminClient, createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { assertStagingOrThrow, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

/**
 * Self-collect, merchant side (STAGING ONLY). A temp merchant with auto-pay off gets two unpaid orders through the intake:
 * one with an own-warehouse product that may be collected, one mixed with a supplier-catalogue product. Nothing is paid, so no
 * stock moves and the test organisation is purged afterwards. The own-warehouse product's "Buyer may collect" switch is set
 * for the test and put back.
 *  - Orders list: "Buyer collects" → the order costs product + processing only, with the liability note; back to Octopus ships.
 *  - The mixed order names the item that keeps it with Octopus (by product) and offers no collection.
 *  - Order detail of a collection order: FCA cost lines, the Octopus warehouse as the only collection point, no tracking link.
 */
test.describe.configure({ mode: 'serial' });
const ALL_ON = Object.fromEntries(['dashboard', 'find', 'product_detail', 'landed_cost', 'requests', 'wallet', 'settings', 'support', 'stores', 'import_list',
  'pushed', 'pricing', 'packing', 'orders', 'reports', 'billing', 'samples'].map((k) => [k, true]));
let m: TempCustomer | null = null;
let own: { id: string; product_id: string; title: string; flag: boolean } | null = null;
let ext: { id: string; title: string } | null = null;
let orderOwn: { id: string; order_number: string } | null = null;
let orderMix: { id: string; order_number: string } | null = null;
let originalFeatures: { value: unknown }[] = [];
let originalFlag: { value: unknown }[] = [];
const stamp = Date.now().toString(36);

async function sql<T = Record<string, unknown>>(q: string, p: unknown[] = []): Promise<T[]> {
  const db = pgClient();
  await db.connect();
  try { await assertStagingDatabase(db); return (await db.query(q, p)).rows as T[]; } finally { await db.end(); }
}
async function intake(orgId: string, extId: string, lines: unknown[]) {
  const order = { external_order_id: extId, external_order_name: `#${extId.slice(-4)}`, buyer_name: 'Huda Ahmed',
    address: { name: 'Huda Ahmed', line1: '12 Marina Walk', city: 'Dubai', country: 'AE' }, risk: 'low', lines };
  return (await sql<{ r: Record<string, unknown> }>(`select ds_order_intake($1, 'shopify', $2::jsonb) r`, [orgId, JSON.stringify(order)]))[0].r;
}

test.beforeAll(async () => {
  await assertStagingOrThrow();
  m = await createTempCustomer('selfcol');
  const sb = adminClient();
  const [{ data: flag }, { data: feats }] = await Promise.all([
    sb.from('site_settings').select('value').eq('key', 'dropship_v2_ui'),
    sb.from('site_settings').select('value').eq('key', 'dropship_features'),
  ]);
  originalFlag = (flag ?? []) as { value: unknown }[];
  originalFeatures = (feats ?? []) as { value: unknown }[];
  await sb.from('site_settings').upsert({ key: 'dropship_v2_ui', value: true, description: 'self-collect e2e' });
  await sb.from('site_settings').upsert({ key: 'dropship_features', value: ALL_ON, is_public: true });
  await sql(`update organizations set kyc_status = 'verified' where id = $1`, [m.orgId]);
  await sql(`insert into company_services(org_id, service, status, started_at) values ($1, 'dropship', 'on', now()) on conflict (org_id, service) do update set status = 'on', started_at = coalesce(company_services.started_at, now())`, [m.orgId]);
  for (const c of ['AE', 'US']) await sql(`insert into dropship_markets(org_id, country) values ($1, $2) on conflict do nothing`, [m.orgId, c]);
  await sql(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set auto_pay = false`, [m.orgId]);
  const q = (t: string) => `select v.id, p.id product_id, p.title, p.self_collect_enabled flag from dropship_variants v join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.fulfilment_type = '${t}' and p.visible_to_org_id is null
       and (get_dropship_order_quote(jsonb_build_array(jsonb_build_object('variant_id', v.id, 'qty', 1)), 'AE', 'standard', 'DDP', 'USD', null, 'order') ->> 'total_cents') is not null
     order by v.model_no limit 1`;
  own = (await sql<{ id: string; product_id: string; title: string; flag: boolean }>(q('fast_ship')))[0] ?? null;
  ext = (await sql<{ id: string; title: string }>(q('extended_catalog')))[0] ?? null;
  if (!own || !ext) throw new Error('needs an own-warehouse and a supplier-catalogue product with an AE quote on staging');
  await sql(`update dropship_products set self_collect_enabled = true where id = $1`, [own.product_id]);
  const a = await intake(m.orgId, `SC-${stamp}-2001`, [{ variant_id: own.id, qty: 1, buyer_unit_price_cents: 3999 }]);
  const b = await intake(m.orgId, `SC-${stamp}-2002`, [{ variant_id: own.id, qty: 1, buyer_unit_price_cents: 3999 }, { variant_id: ext.id, qty: 1, buyer_unit_price_cents: 2999 }]);
  if (a.payment_state !== 'unpaid' || b.payment_state !== 'unpaid') throw new Error(`orders should wait unpaid: ${JSON.stringify([a, b]).slice(0, 300)}`);
  orderOwn = { id: String(a.store_order_id), order_number: String(a.order_number) };
  orderMix = { id: String(b.store_order_id), order_number: String(b.order_number) };
});

test.afterAll(async () => {
  test.setTimeout(240_000);
  const sb = adminClient();
  if (own) await sql(`update dropship_products set self_collect_enabled = $2 where id = $1`, [own.product_id, own.flag]);
  if (originalFeatures.length) await sb.from('site_settings').upsert({ key: 'dropship_features', value: originalFeatures[0].value, is_public: true });
  if (originalFlag.length) await sb.from('site_settings').upsert({ key: 'dropship_v2_ui', value: originalFlag[0].value });
  else await sb.from('site_settings').delete().eq('key', 'dropship_v2_ui');
  if (m) {
    await sql(`delete from ds_collections where org_id = $1`, [m.orgId]);
    await purgeTestOrgs([m.orgId], [m.id]);
  }
});

test('Orders list: Buyer collects = product + processing only; mixed order names the item; back to Octopus ships', async ({ page }) => {
  test.setTimeout(120_000);
  await customerLogin(page, m!, '/account/dropship/orders');
  await page.goto('/account/dropship/orders');
  const main = page.locator('main:visible');
  const [before] = await sql<{ product_cents: string; processing_cents: string; total_cents: string }>(`select product_cents, processing_cents, total_cents from store_orders where id = $1`, [orderOwn!.id]);
  const sub = Number(before.product_cents) + Number(before.processing_cents);
  const usd = (c: number) => `US$${(c / 100).toFixed(2)}`;

  await expect(main.getByTestId(`delivery-mixed-${orderMix!.order_number}`)).toContainText(`${ext!.title} isn’t stocked in our warehouse, so this order can only be shipped by Octopus.`);
  await expect(main.getByTestId(`delivery-${orderMix!.order_number}`)).toHaveCount(0);

  await main.getByTestId(`delivery-${orderOwn!.order_number}`).selectOption('buyer_collects');
  await expect(main.getByTestId('orders-notice')).toContainText('liability passes to your carrier at hand-over', { ignoreCase: true });
  await expect(main.getByTestId(`delivery-note-${orderOwn!.order_number}`)).toBeVisible();
  const [after] = await sql<{ incoterm: string; shipping_cents: string | null; duties_cents: string | null; subtotal_cents: string; vat_cents: string; total_cents: string }>(
    `select incoterm, shipping_cents, duties_cents, subtotal_cents, vat_cents, total_cents from store_orders where id = $1`, [orderOwn!.id]);
  expect(after).toMatchObject({ incoterm: 'FCA', shipping_cents: null, duties_cents: null });
  // subtotal = product + processing exactly; VAT (UAE-registered merchant) is added on that subtotal only
  expect(Number(after.subtotal_cents)).toBe(sub);
  expect(Number(after.total_cents)).toBe(sub + Number(after.vat_cents));
  const collectTotal = Number(after.total_cents);
  await expect(main.getByTestId(`pay-${orderOwn!.order_number}`)).toHaveText(`Pay ${usd(collectTotal)}`);

  await main.getByTestId(`delivery-${orderOwn!.order_number}`).selectOption('octopus_ships');
  await expect(main.getByTestId(`pay-${orderOwn!.order_number}`)).toHaveText(`Pay ${usd(Number(before.total_cents))}`);
  await main.getByTestId(`delivery-${orderOwn!.order_number}`).selectOption('buyer_collects');
  await expect(main.getByTestId(`pay-${orderOwn!.order_number}`)).toHaveText(`Pay ${usd(collectTotal)}`);
});

test('Order detail of a collection order: FCA cost lines, Octopus warehouse only, no tracking link, no carrier claim', async ({ page }) => {
  await customerLogin(page, m!, `/account/dropship/orders/${orderOwn!.id}`);
  await page.goto(`/account/dropship/orders/${orderOwn!.id}`);
  const main = page.locator('main:visible');
  await expect(main.getByTestId('cost-shipping-fca')).toContainText('Arranged by you (FCA Octopus warehouse)');
  const card = main.getByTestId('detail-collection');
  await expect(card.getByTestId('collection-status')).toHaveText('Waiting for payment');
  await expect(card.getByTestId('collection-point')).toContainText('Octopus warehouse');
  await expect(card).toContainText('Liability passes to your carrier at hand-over');
  await expect(main.getByRole('link', { name: 'Tracking page' })).toHaveCount(0);
  await expect(main.getByTestId('req-claim')).toBeDisabled();
  const html = await card.innerHTML();
  expect(html).not.toMatch(/supplier|factory/i);
});
