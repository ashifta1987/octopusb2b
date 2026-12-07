import { test, expect } from '@playwright/test';
import { adminClient, createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { assertStagingOrThrow, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

/**
 * Self ship, merchant side (migrations 296 + 304, STAGING ONLY). A temp merchant with auto-pay off gets three unpaid orders
 * through the intake: one with an own-warehouse product, one mixed with a supplier-catalogue product, and one to a country with
 * no rate card (Octopus shipping can't be priced). Nothing is paid, so no stock moves and the test organisation is purged.
 *  - Orders list: "Self ship" → product + processing only, shipping US$0.00 as the courier's own collection; back to Octopus shipping.
 *  - The mixed order names the item that keeps it with Octopus (by product) and offers no Self ship.
 *  - No rate card: the order arrives as Self ship, held for confirmation; Octopus shipping is shown as not available, with why.
 *  - Order detail: shipping US$0.00 · your courier's own collection, the Octopus warehouse as the only collection point, courier
 *    details can be given before payment, no tracking link.
 */
test.describe.configure({ mode: 'serial' });
const ALL_ON = Object.fromEntries(['dashboard', 'find', 'product_detail', 'landed_cost', 'requests', 'wallet', 'settings', 'support', 'stores', 'import_list',
  'pushed', 'pricing', 'packing', 'orders', 'reports', 'billing', 'samples'].map((k) => [k, true]));
let m: TempCustomer | null = null;
let own: { id: string; product_id: string; title: string; flag: boolean } | null = null;
let ext: { id: string; title: string } | null = null;
let orderOwn: { id: string; order_number: string } | null = null;
let orderMix: { id: string; order_number: string } | null = null;
let orderNoRate: { id: string; order_number: string } | null = null;
const NO_RATE_COUNTRY = 'FR';
let originalFeatures: { value: unknown }[] = [];
let originalFlag: { value: unknown }[] = [];
const stamp = Date.now().toString(36);

async function sql<T = Record<string, unknown>>(q: string, p: unknown[] = []): Promise<T[]> {
  const db = pgClient();
  await db.connect();
  try { await assertStagingDatabase(db); return (await db.query(q, p)).rows as T[]; } finally { await db.end(); }
}
async function intake(orgId: string, extId: string, lines: unknown[], country = 'AE') {
  const order = { external_order_id: extId, external_order_name: `#${extId.slice(-4)}`, buyer_name: 'Huda Ahmed',
    address: { name: 'Huda Ahmed', line1: '12 Marina Walk', city: country === 'AE' ? 'Dubai' : 'Paris', country }, risk: 'low', lines };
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
  for (const c of ['AE', 'US', NO_RATE_COUNTRY]) await sql(`insert into dropship_markets(org_id, country) values ($1, $2) on conflict do nothing`, [m.orgId, c]);
  await sql(`insert into dropship_order_settings(org_id, payment_mode, auto_pay) values ($1, 'wallet', false) on conflict (org_id) do update set auto_pay = false`, [m.orgId]);
  const q = (t: string) => `select v.id, p.id product_id, p.title, p.self_collect_enabled flag from dropship_variants v join dropship_products p on p.id = v.product_id
     where p.status = 'active' and p.fulfilment_type = '${t}' and p.visible_to_org_id is null
       and (get_dropship_order_quote(jsonb_build_array(jsonb_build_object('variant_id', v.id, 'qty', 1)), 'AE', 'standard', 'DDP', 'USD', null, 'order') ->> 'total_cents') is not null
     order by v.model_no limit 1`;
  own = (await sql<{ id: string; product_id: string; title: string; flag: boolean }>(q('fast_ship')))[0] ?? null;
  ext = (await sql<{ id: string; title: string }>(q('extended_catalog')))[0] ?? null;
  if (!own || !ext) throw new Error('needs an own-warehouse and a supplier-catalogue product with an AE quote on staging');
  const [{ n }] = await sql<{ n: number }>(`select count(*)::int n from shipping_rate_cards where active and country = $1`, [NO_RATE_COUNTRY]);
  if (n > 0) throw new Error(`${NO_RATE_COUNTRY} must have no active rate card on staging for this test`);
  const a = await intake(m.orgId, `SC-${stamp}-2001`, [{ variant_id: own.id, qty: 1, buyer_unit_price_cents: 3999 }]);
  const b = await intake(m.orgId, `SC-${stamp}-2002`, [{ variant_id: own.id, qty: 1, buyer_unit_price_cents: 3999 }, { variant_id: ext.id, qty: 1, buyer_unit_price_cents: 2999 }]);
  if (a.payment_state !== 'unpaid' || b.payment_state !== 'unpaid') throw new Error(`orders should wait unpaid: ${JSON.stringify([a, b]).slice(0, 300)}`);
  orderOwn = { id: String(a.store_order_id), order_number: String(a.order_number) };
  orderMix = { id: String(b.store_order_id), order_number: String(b.order_number) };
  const c = await intake(m.orgId, `SC-${stamp}-2003`, [{ variant_id: own.id, qty: 1, buyer_unit_price_cents: 3999 }], NO_RATE_COUNTRY);
  if (c.payment_state !== 'unpaid' || c.hold_code !== 'delivery_choice') throw new Error(`no-rate order should arrive held as Self ship: ${JSON.stringify(c).slice(0, 300)}`);
  orderNoRate = { id: String(c.store_order_id), order_number: String(c.order_number) };
});

test.afterAll(async () => {
  test.setTimeout(240_000);
  const sb = adminClient();
  if (originalFeatures.length) await sb.from('site_settings').upsert({ key: 'dropship_features', value: originalFeatures[0].value, is_public: true });
  if (originalFlag.length) await sb.from('site_settings').upsert({ key: 'dropship_v2_ui', value: originalFlag[0].value });
  else await sb.from('site_settings').delete().eq('key', 'dropship_v2_ui');
  if (m) {
    await sql(`delete from ds_collections where org_id = $1`, [m.orgId]);
    await purgeTestOrgs([m.orgId], [m.id]);
  }
});

test('Orders list: Self ship = product + processing only; mixed order names the item; back to Octopus shipping', async ({ page }) => {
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
  await expect(main.getByTestId('orders-notice')).toContainText('liability passes to your courier at hand-over', { ignoreCase: true });
  await expect(main.getByTestId(`delivery-note-${orderOwn!.order_number}`)).toContainText('Shipping US$0.00 — your courier’s own collection');
  await expect(main.getByTestId(`delivery-note-${orderOwn!.order_number}`)).toBeVisible();
  const [after] = await sql<{ incoterm: string; shipping_cents: string | null; subtotal_cents: string; vat_cents: string; total_cents: string }>(
    `select incoterm, shipping_cents, subtotal_cents, vat_cents, total_cents from store_orders where id = $1`, [orderOwn!.id]);
  expect(after).toMatchObject({ incoterm: 'FCA', shipping_cents: null }); // store_orders.duties_cents dropped (migration 308)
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

test('No rate card: arrives as Self ship, held to confirm; Octopus shipping shown as not available', async ({ page }) => {
  await customerLogin(page, m!, '/account/dropship/orders');
  await page.goto('/account/dropship/orders');
  const main = page.locator('main:visible');
  const no = orderNoRate!.order_number;
  await expect(main.getByTestId(`status-${no}`)).toHaveText('Confirm self ship');
  await expect(main.getByTestId(`delivery-${no}`)).toHaveValue('buyer_collects');
  await expect(main.getByTestId(`delivery-${no}`).locator('option[value="octopus_ships"]')).toHaveAttribute('disabled', '');
  await expect(main.getByTestId(`delivery-octopus-off-${no}`)).toContainText('Octopus shipping isn’t available: Octopus has no shipping rate for this destination yet (our rate card is missing, not the carrier’s)');
  await main.getByTestId(`delivery-confirm-${no}`).click();
  await expect(main.getByTestId('orders-notice')).toContainText('Self ship');
  await expect(main.getByTestId(`status-${no}`)).toHaveText('To pay');
  const [x] = await sql<{ hold_code: string | null }>(`select hold_code from dropship_order_intake where store_order_id = $1`, [orderNoRate!.id]);
  expect(x.hold_code).toBeNull();
});

test('Order detail of a Self ship order: shipping US$0.00 own collection, Octopus warehouse only, courier details early, no tracking', async ({ page }) => {
  await customerLogin(page, m!, `/account/dropship/orders/${orderOwn!.id}`);
  await page.goto(`/account/dropship/orders/${orderOwn!.id}`);
  const main = page.locator('main:visible');
  await expect(main.getByTestId('cost-shipping-fca')).toContainText('US$0.00 · your courier’s own collection (FCA Octopus warehouse)');
  await expect(main.getByTestId('cost-shipping-fca')).not.toContainText(/free/i);
  const card = main.getByTestId('detail-collection');
  await expect(card.getByTestId('collection-status')).toHaveText('Being prepared');
  await expect(card.getByTestId('collection-book')).toBeVisible();
  await expect(card.getByTestId('collection-book-save')).toHaveText('Save courier details');
  await expect(card.getByTestId('collection-point')).toContainText('Octopus warehouse');
  await expect(card).toContainText('Liability passes to your carrier at hand-over');
  await expect(main.getByRole('link', { name: 'Tracking page' })).toHaveCount(0);
  await expect(main.getByTestId('req-claim')).toBeDisabled();
  const html = await card.innerHTML();
  expect(html).not.toMatch(/supplier|factory/i);
});
