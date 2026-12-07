import { test, expect } from '@playwright/test';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Cost centres report (migration 305) — STAGING ONLY, read-only: a temporary admin opens Admin › Finance › Cost centres and
 * (ODS) Back Office › Accounts › Cost centres; each shows revenue, cost and margin for Dropshipping, Warehousing and Shipping,
 * plus the forms to record an Octopus stock purchase and a cost. Nothing is submitted.
 * Run: E2E_ODS_PREVIEW=on npx playwright test tests/e2e/cost-centres.spec.ts (and again without the flag for the classic tree)
 */
let staff: TempStaff | null = null;
test.beforeAll(async () => { await assertStagingOrThrow(); staff = await createTempStaff('admin'); });
test.afterAll(async () => { await deleteTempStaff(staff); });

test('cost centres: three centres with revenue, cost and margin; recording forms', async ({ page }) => {
  test.setTimeout(120_000);
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 600)));
  await staffLogin(page, staff!, '/admin/finance/cost-centres');
  const paths = ['/admin/finance/cost-centres', ...(process.env.E2E_ODS_PREVIEW ? ['/office/accounts/cost-centres'] : [])];
  for (const path of paths) {
    await page.goto(path);
    const root = page.getByTestId('cost-centres-page');
    await expect(root).toBeVisible();
    for (const c of ['dropshipping', 'warehousing', 'shipping']) {
      await expect(root.getByTestId(`cc-card-${c}`)).toBeVisible();
      await expect(root.getByTestId(`cc-revenue-${c}`)).toContainText('US$');
      await expect(root.getByTestId(`cc-cost-${c}`)).toContainText('US$');
      await expect(root.getByTestId(`cc-margin-${c}`)).toContainText('US$');
    }
    await expect(root.getByTestId('cc-stock-form')).toBeVisible();
    await expect(root.getByTestId('cc-cost-form')).toBeVisible();
    await expect(root).toContainText('Duty is never Octopus revenue');
  }
});
