import { test, expect } from '@playwright/test';
import { odsPreview } from './helpers/ods';

// Public site v2 · Help: client-side search over the answers, live count, empty state, Open all / Close all.
test.describe('site v2 · help search', () => {
  test.beforeEach(async ({ context }) => odsPreview(context, 'on'));
  test('search filters answers, counts them live, shows an empty state, and opens all', async ({ page }) => {
    await page.goto('/help');
    const search = page.getByTestId('help-search');
    await expect(search).toBeVisible();
    const all = await page.locator('#faq details').count();
    expect(all).toBeGreaterThan(10);

    await search.fill('deposit');
    await expect(page.getByTestId('help-count')).toContainText(/answers? match “deposit”/);
    const filtered = await page.locator('#faq details').count();
    expect(filtered).toBeGreaterThan(0);
    expect(filtered).toBeLessThan(all);

    // plural forms: "duty" finds the answers about duties
    await search.fill('duty');
    expect(await page.locator('#faq details').count()).toBeGreaterThan(0);

    await search.fill('zzqx-nothing-matches');
    await expect(page.getByTestId('help-empty')).toBeVisible();
    await expect(page.locator('#faq details')).toHaveCount(0);

    await search.fill('');
    await expect(page.locator('#faq details')).toHaveCount(all);
    await page.getByTestId('help-expand').click();
    await expect(page.locator('#faq details[open]')).toHaveCount(all);
    await expect(page.getByTestId('help-expand')).toHaveText('Close all');
  });
});
