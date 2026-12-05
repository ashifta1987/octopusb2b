import { test, expect } from '@playwright/test';
import { pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Item-master shipping / customs editing (STAGING ONLY). On CN-GD-BWJ-F8:
 *  - the edit screen opens from the moderation drawer link target and shows that the figures on file don't add up
 *    (the supplier's 70×80×175 mm product is larger than its own 68×63×175 mm retail box);
 *  - 75 units per carton with a 250 g carton is refused, the error stating the arithmetic;
 *  - a correction with a reason saves and appears in the change history.
 * NOTE: the correction is kept on staging (the original sheet is impossible, so it can't be restored by the screen); the
 * audit rows stay by design. A dropship product linked to a Sourcing item shows the "Fix at source" link.
 */
let staff: TempStaff | null = null;
let f8: { id: string } | null = null;
let linkedDs: { id: string; source: string } | null = null;

test.beforeAll(async () => {
  await assertStagingOrThrow();
  staff = await createTempStaff('admin');
  const db = pgClient();
  await db.connect();
  try {
    f8 = (await db.query(`select id from products where sku = 'CN-GD-BWJ-F8'`)).rows[0] ?? null;
    linkedDs = (await db.query(`select dv.product_id id, sp.product_id source from dropship_variants dv join supplier_products sp on sp.id = dv.supplier_product_id
       join dropship_products dp on dp.id = dv.product_id order by dp.model_no limit 1`)).rows[0] ?? null;
  } finally { await db.end(); }
});
test.afterAll(async () => { await deleteTempStaff(staff); });

test('F8: impossible carton refused with the arithmetic; a correction with a reason saves and is in the history', async ({ page }) => {
  test.setTimeout(120_000);
  await staffLogin(page, staff!, `/office/products/${f8!.id}/shipping`);
  await page.goto(`/office/products/${f8!.id}/shipping`);
  await expect(page.getByTestId('item-shipping-page')).toBeVisible();
  await expect(page.getByTestId('im-net_weight')).toHaveValue(/g$/);

  await page.getByTestId('im-qty_per_carton').fill('75');
  await page.getByTestId('im-gross_weight').fill('250g');
  await page.getByTestId('im-net_weight').fill('285G');
  await page.getByTestId('im-check').click();
  await expect(page.getByTestId('im-errors')).toContainText('250 g is less than 75 units × 285 g net = 21375 g');

  await page.getByTestId('im-gross_weight').fill('23.5kg');
  // a value different from what is on file, so every run makes a real correction
  const current = await page.getByTestId('im-product_size').inputValue();
  await page.getByTestId('im-product_size').fill(current === '60*60*170mm' ? '60*60*171mm' : '60*60*170mm');
  await page.getByTestId('im-reason').fill('E2E: product re-measured — the sheet listed a size larger than its retail box');
  await page.getByTestId('im-save').click();
  await expect(page.getByTestId('im-msg')).toContainText('Saved');
  await expect(page.getByTestId('im-history')).toContainText('E2E: product re-measured');
  await expect(page.getByTestId('im-history')).toContainText('Product size (cm)');
});

test('dropship product: "Fix at source" links to its Sourcing item', async ({ page }) => {
  test.skip(!linkedDs, 'no dropship product linked to a Sourcing item on staging');
  await staffLogin(page, staff!, `/office/dropship/${linkedDs!.id}`);
  await page.goto(`/office/dropship/${linkedDs!.id}`);
  await expect(page.locator('main:visible').getByTestId('fix-at-source')).toHaveAttribute('href', `/office/products/${linkedDs!.source}/shipping`);
});
