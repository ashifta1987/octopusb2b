import { test, expect } from '@playwright/test';
import { pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Self ship, staff side (migrations 296 + 304) — STAGING ONLY. Read-only against existing staging data:
 *  · the product editor has no per-product delivery / collection switches any more: it says how shipping is chosen per order
 *    (own-warehouse products: Self ship or Octopus shipping; supplier products: Octopus shipping only);
 *  · Octopus shipping routes never block: the checklist's shipping line is "Optional" (warning) or "Done", never "Missing";
 *  · Warehouse OS → Collections opens with the Self ship wording; the orders board and Dispatch still load.
 * Nothing is saved. The only data written is the temporary staff user, deleted in afterAll.
 * Run both trees: E2E_ODS_PREVIEW=on npx playwright test tests/e2e/self-ship-staff.spec.ts, and again without the flag.
 */
let staff: TempStaff | null = null;
let ids: { own: string; supplier: string } | null = null;

async function db<T>(f: (c: ReturnType<typeof pgClient>) => Promise<T>): Promise<T> {
  const c = pgClient();
  await c.connect();
  try { return await f(c); } finally { await c.end(); }
}

test.beforeAll(async () => {
  await assertStagingOrThrow();
  ids = await db(async (c) => {
    const rows = (await c.query(`select id, model_no, fulfilment_type from dropship_products where model_no in ('DS-000001', 'DS-000003')`)).rows as
      { id: string; model_no: string; fulfilment_type: string }[];
    const own = rows.find((r) => r.model_no === 'DS-000001');
    const supplier = rows.find((r) => r.model_no === 'DS-000003');
    if (!own || own.fulfilment_type !== 'fast_ship') throw new Error('DS-000001 must be an own-warehouse (fast_ship) product on staging');
    if (!supplier || supplier.fulfilment_type !== 'extended_catalog') throw new Error('DS-000003 must be a supplier (extended_catalog) product on staging');
    return { own: own.id, supplier: supplier.id };
  });
  staff = await createTempStaff('admin');
});
test.afterAll(async () => { await deleteTempStaff(staff); });

test('product editor: shipping is chosen per order; routes never block; Collections, orders board and Dispatch load', async ({ page }) => {
  test.setTimeout(150_000);
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 600)));

  await staffLogin(page, staff!, `/office/dropship/${ids!.own}`);

  // own warehouse (fast_ship): Self ship or Octopus shipping, chosen per order — no switches
  await page.goto(`/office/dropship/${ids!.own}`);
  await expect(page.getByTestId('dropship-product-form')).toBeVisible();
  const note = page.getByTestId('fulfilment-options');
  await expect(note).toContainText('How it ships is chosen per order.');
  await expect(note).toContainText('Self ship: the customer’s own courier collects from our warehouse');
  await expect(page.getByTestId('input-self-collect')).toHaveCount(0);
  await expect(page.getByTestId('input-offers-delivery')).toHaveCount(0);
  const card = page.getByTestId('publish-checklist-card').first();
  // 307: routes are not a product check — the checklist has exactly the five product checks
  await expect(card.locator('li', { hasText: 'Octopus shipping' })).toHaveCount(0);
  await expect(card.locator('li', { hasText: /fee schedule/i })).toHaveCount(0);

  // supplier (extended_catalog): Octopus shipping only, said plainly
  await page.goto(`/office/dropship/${ids!.supplier}`);
  await expect(page.getByTestId('dropship-product-form')).toBeVisible();
  await expect(page.getByTestId('fulfilment-options')).toContainText('can’t be self shipped');
  await expect(page.getByTestId('input-self-collect')).toHaveCount(0);

  // Warehouse OS → Collections
  await page.goto('/office/warehouse/collections');
  await expect(page.getByTestId('wh-collections-page')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Collections', level: 1 })).toBeVisible();
  await expect(page.getByTestId('wh-collections-page')).toContainText('Self ship: the customer’s own courier collects packed orders here (FCA)');
  await expect(page.getByTestId('wh-collections-waiting')).toContainText('no label is printed for collection orders. Liability passes to the carrier at hand-over.');
  await expect(page.getByTestId('wh-collections-done')).toBeVisible();

  // orders board: any Self ship order carries its line
  await page.goto('/office/warehouse/orders');
  for (const b of await page.locator('[data-testid^="wh-self-ship-"]').all()) await expect(b).toContainText('Self ship');

  // Dispatch still loads with the collection check (any collection order there carries the badge and no "Make label")
  await page.goto('/office/shipping/dispatch');
  await expect(page.getByTestId('wh-label-queue')).toBeVisible();
  for (const badge of await page.locator('[data-testid^="wh-collection-badge-"]').all()) {
    await expect(badge).toHaveText('Collection — no label');
    const code = (await badge.getAttribute('data-testid'))!.replace('wh-collection-badge-', '');
    for (const make of await page.getByTestId(`wh-dispatch-order-${code}`).locator('[data-testid^="wh-label-make-"]').all()) await expect(make).toBeDisabled();
  }
});
