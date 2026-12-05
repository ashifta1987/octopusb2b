import { test, expect } from '@playwright/test';
import { pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Fulfilment options on the product editor (STAGING ONLY, nothing saved). On an own-warehouse product with routes:
 * collection on + delivery off → the route table says "Not required — buyer collects" (no "No rate set" / "Duty missing"),
 * and the checklist's route item reads the same; delivery back on → the normal route requirements return;
 * both off → the checklist says the product offers neither.
 */
let staff: TempStaff | null = null;
let product: { id: string } | null = null;
test.beforeAll(async () => {
  await assertStagingOrThrow();
  staff = await createTempStaff('admin');
  const db = pgClient(); await db.connect();
  try {
    product = (await db.query(`select p.id from dropship_products p where p.fulfilment_type = 'fast_ship' and exists (select 1 from dropship_routes r where r.product_id = p.id)
       order by p.model_no limit 1`)).rows[0] ?? null;
  } finally { await db.end(); }
});
test.afterAll(async () => { await deleteTempStaff(staff); });

test('collection only: rate and duty shown as not required; delivery on brings them back; neither is refused', async ({ page }) => {
  test.skip(!product, 'no own-warehouse product with routes on staging');
  await staffLogin(page, staff!, `/office/dropship/${product!.id}`);
  await page.goto(`/office/dropship/${product!.id}`);
  const main = page.locator('main:visible');
  const collect = main.getByTestId('input-self-collect');
  if (!(await collect.isChecked())) await collect.click();
  const delivery = main.getByTestId('input-offers-delivery');
  if (await delivery.isChecked()) await delivery.click();
  await expect(main.getByTestId('routes-collect-only')).toBeVisible();
  await expect(main.getByTestId('route-not-required').first()).toHaveText('Not required — buyer collects');
  await expect(main.getByText('No rate set')).toHaveCount(0);
  await expect(main.getByText('Duty missing')).toHaveCount(0);
  await expect(main.getByTestId('publish-checklist-card').first()).toContainText('Not required — buyer collects');

  await delivery.click();
  await expect(main.getByTestId('routes-collect-only')).toHaveCount(0);
  await expect(main.getByTestId('publish-checklist-card').first()).not.toContainText('Not required — buyer collects');

  await delivery.click();
  await collect.click();
  await expect(main.getByTestId('publish-checklist-card').first()).toContainText('offers neither delivery nor buyer collection');
});
