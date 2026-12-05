import { test, expect } from '@playwright/test';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Shipping › Dropshipping queues (migration 306) — STAGING ONLY, read-only. An admin sees both queues (Self ship, Octopus
 * shipping) at /office/shipping/dropship, listed once in the Shipping menu, each row linking to a warehouse screen; a role
 * that cannot open Collections or Dispatch (content_editor) cannot open the queues either.
 * Run: E2E_ODS_PREVIEW=on npx playwright test tests/e2e/shipping-queues.spec.ts (and again without the flag)
 */
let admin: TempStaff | null = null;
let content: TempStaff | null = null;
test.beforeAll(async () => { await assertStagingOrThrow(); admin = await createTempStaff('admin'); content = await createTempStaff('content_editor'); });
test.afterAll(async () => { await deleteTempStaff(admin); await deleteTempStaff(content); });

test('admin: both queues render; every row links to a warehouse screen; listed once in the Shipping menu', async ({ page }) => {
  test.setTimeout(120_000);
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 600)));
  await staffLogin(page, admin!, '/office/shipping/dropship');
  await page.goto('/office/shipping/dropship');
  await expect(page.getByTestId('ship-dropship-page')).toBeVisible();
  await expect(page.getByTestId('ship-queue-self')).toBeVisible();
  await expect(page.getByTestId('ship-queue-octopus')).toBeVisible();
  for (const a of await page.locator('[data-testid^="ship-self-next-"], [data-testid^="ship-oct-next-"]').all()) {
    expect(await a.getAttribute('href')).toMatch(/^\/office\/(warehouse\/(collections|orders)|shipping\/dispatch)/);
  }
  await expect(page.getByTestId('shipping-sidebar').getByRole('link', { name: 'Dropshipping queues' })).toHaveCount(1);
});

test('a role that cannot open Collections or Dispatch cannot open the queues', async ({ page }) => {
  await staffLogin(page, content!, '/office/shipping/dropship');
  await page.goto('/office/shipping/dropship');
  await expect(page).toHaveURL(/\/forbidden|\/office(\?|$)/);
  await expect(page.getByTestId('ship-dropship-page')).toHaveCount(0);
});
