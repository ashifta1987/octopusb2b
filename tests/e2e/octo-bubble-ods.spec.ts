import { expect, test } from '@playwright/test';
import { createTempCustomer, customerLogin, purgeTestOrgs, type TempCustomer } from './helpers/customer';

/**
 * Octo assistant bubble on the ODS account frame (4 Dec 2026): the ODS frame — served to everyone while ods_theme_v1 is
 * "all" — had dropped the floating "Ask Octo" button. STAGING ONLY; run with E2E_ODS_PREVIEW=on so the ODS frame is used.
 */
let c: TempCustomer | null = null;
test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => { c = await createTempCustomer('octo'); });
test.afterAll(async () => { if (c) await purgeTestOrgs([c.orgId], [c.id]); });

for (const vp of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]) {
  test(`Ask Octo bubble shows on /account and opens the drawer (${vp.name})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await customerLogin(page, c!, '/account');
    await page.goto('/account');
    const bubble = page.getByRole('button', { name: 'Ask Octo' });
    await expect(bubble).toBeVisible();
    await bubble.click();
    const drawer = page.getByRole('dialog', { name: 'Octo, your account assistant' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText('Octo · AI assistant')).toBeVisible();
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/octo-${vp.name}.png` });
    await drawer.getByRole('button', { name: 'Close assistant' }).click();
    await expect(bubble).toBeVisible();
  });
}

test('the bubble is not shown on the full Octo page itself', async ({ page }) => {
  await customerLogin(page, c!, '/account/assistant');
  await page.goto('/account/assistant');
  await expect(page.getByRole('button', { name: 'Ask Octo' })).toHaveCount(0);
});
