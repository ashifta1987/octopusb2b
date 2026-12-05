import { test, expect } from '@playwright/test';
import { pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Self-collect, staff side (migration 296) — STAGING ONLY. Read-only against existing staging data:
 *  · an own-warehouse (fast_ship) product shows the "Buyer may collect from our warehouse (FCA)" switch;
 *  · a supplier (extended_catalog) product shows nothing about it at all;
 *  · Warehouse OS → Collections opens (menu entry next to Stock disposal) with the no-label hand-over wording.
 * Nothing is saved. The only data written is the temporary staff user, deleted in afterAll.
 * Run: E2E_ODS_PREVIEW=on npx playwright test tests/e2e/self-collect-staff.spec.ts --reporter=line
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

test('product editor: the FCA switch is on own-warehouse products only; Collections screen opens', async ({ page }) => {
  test.setTimeout(150_000);
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 600)));

  await staffLogin(page, staff!, `/office/dropship/${ids!.own}`);

  // own warehouse (fast_ship): the switch and its help text
  await page.goto(`/office/dropship/${ids!.own}`);
  await expect(page.getByTestId('dropship-product-form')).toBeVisible();
  const section = page.getByTestId('self-collect-section');
  await expect(section).toBeVisible();
  await expect(section.getByTestId('input-self-collect')).toHaveAttribute('type', 'checkbox');
  await expect(section).toContainText('Buyer may collect from our warehouse (FCA)');
  await expect(section).toContainText('Merchants may choose to have their own carrier collect this product from the Octopus warehouse and pay product + processing only.');

  // supplier (extended_catalog): nothing at all — no disabled control, no explanation
  await page.goto(`/office/dropship/${ids!.supplier}`);
  await expect(page.getByTestId('dropship-product-form')).toBeVisible();
  await expect(page.getByTestId('self-collect-section')).toHaveCount(0);
  await expect(page.getByTestId('input-self-collect')).toHaveCount(0);
  await expect(page.getByText('Buyer may collect', { exact: false })).toHaveCount(0);

  // Warehouse OS → Collections
  await page.goto('/office/warehouse/collections');
  await expect(page.getByTestId('wh-collections-page')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Collections', level: 1 })).toBeVisible();
  await expect(page.getByTestId('wh-collections-waiting')).toContainText('no label is printed for collection orders. Liability passes to the carrier at hand-over.');
  await expect(page.getByTestId('wh-collections-done')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Collections', exact: true }).first()).toHaveAttribute('href', '/office/warehouse/collections');

  // Dispatch still loads with the collection check (any collection order there carries the badge and no "Make label")
  await page.goto('/office/warehouse/dispatch');
  await expect(page.getByTestId('wh-label-queue')).toBeVisible();
  for (const badge of await page.locator('[data-testid^="wh-collection-badge-"]').all()) {
    await expect(badge).toHaveText('Collection — no label');
    const code = (await badge.getAttribute('data-testid'))!.replace('wh-collection-badge-', '');
    for (const make of await page.getByTestId(`wh-dispatch-order-${code}`).locator('[data-testid^="wh-label-make-"]').all()) await expect(make).toBeDisabled();
  }
});
