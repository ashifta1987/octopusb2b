import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

/**
 * Stock flow PR 2 · Receive stock (STAGING ONLY).
 *  1. Inbound → "New stock notice" → Receive stock: product search, a line with units + cartons, the expected total and
 *     the 4-step explainer; creating it opens the notice as Submitted ("coming in") with the supplier reference.
 *  2. The blind count page says counting opens after check-in, and shows no expected quantity.
 *  3. axe clean at 1280 px and 390 px. The notice writes no stock; it is deleted afterwards.
 */
test.describe.configure({ mode: 'serial' });
let admin: TempStaff | null = null;
const REF = `E2E-PO-${Date.now() % 1_000_000}`;

async function axeBoth(page: Page, label: string) {
  for (const [w, h] of [[1280, 1000], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious, `${label} @${w} axe: ${JSON.stringify(serious.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 2).map((n) => n.target) })))}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
}

test.beforeAll(async () => {
  await assertStagingOrThrow();
  admin = await createTempStaff('admin');
});

test.afterAll(async () => {
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    // a notice that was never counted has no lots and no stock movements, so it can go
    await db.query(`delete from wh_asns where supplier_ref = $1 and status in ('submitted', 'booked')`, [REF]);
  } finally {
    await db.end();
  }
  await deleteTempStaff(admin);
});

test('Receive stock: staff create a stock notice; nothing is on hand until it is counted in', async ({ page }) => {
  await staffLogin(page, admin!, '/office/warehouse/inbound');
  await page.goto('/office/warehouse/inbound');
  await page.getByTestId('wh-inbound-new').click();
  await expect(page).toHaveURL(/\/office\/warehouse\/inbound\/new$/);
  await expect(page.getByTestId('wh-new-steps')).toContainText('Counted in');
  await expect(page.getByTestId('wh-new-submit')).toBeDisabled();

  await page.getByTestId('wh-new-ref').fill(REF);
  await page.getByLabel('Add a product').fill('DS-000002');
  await page.getByTestId('wh-new-pick-DS-000002-01').click();
  const line = page.getByTestId('wh-new-line-DS-000002-01');
  await line.getByTestId('wh-new-line-qty').fill('10');
  await line.getByTestId('wh-new-line-cartons').fill('2');
  await expect(page.getByTestId('wh-new-total-units')).toHaveText('10 units');
  await expect(page.getByTestId('wh-new-total')).toContainText('not stock on hand');
  await axeBoth(page, 'receive stock');

  await page.getByTestId('wh-new-submit').click();
  await expect(page).toHaveURL(/\/office\/warehouse\/receive\/ASN-\d+$/);
  const code = page.url().split('/').pop()!;
  await expect(page.getByTestId('wh-asn-status')).toContainText('Submitted');
  await expect(page.getByTestId('wh-receive-head')).toContainText(REF);
  await expect(page.getByTestId('wh-receive-head')).toContainText('Octopus B2B stock');

  await page.goto(`/office/warehouse/inbound/${code}/count`);
  await expect(page.getByTestId('wh-blind-head')).toContainText('Not checked in yet');
  await expect(page.getByTestId('wh-blind-line-DS-000002-01')).toContainText('Not counted');
  await expect(page.getByTestId('wh-blind-count')).not.toContainText('10 units');
  await axeBoth(page, 'blind count (not checked in)');
});
