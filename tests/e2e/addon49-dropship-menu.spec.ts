import { test, expect, type Page } from '@playwright/test';
import { waitForHydration } from './helpers/settled';
import { odsPreview } from './helpers/ods';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * ADDON-49 Part 1 · the Dropshipping menu keeps its context on the two Warehouse screens it links to (Fulfilment queue,
 * Packing station → ?source=dropship). STAGING / LOCAL ONLY; needs dropship_v2_ui on (it is on staging).
 * @writes a temporary admin (2FA); read-only otherwise.
 */
test.describe.configure({ mode: 'serial' });

let admin: TempStaff | null = null;

test.beforeAll(async () => {
  await assertStagingOrThrow();
  admin = await createTempStaff('admin');
});
test.afterAll(async () => {
  if (admin) await deleteTempStaff(admin);
});

const sectionMenu = (page: Page) => page.locator('[data-office-section-nav]');
const sidebarCurrent = (page: Page) => page.getByTestId('office-sidebar').locator('[aria-current="page"]');

test('opening Packing station and Fulfilment queue from the Dropshipping menu keeps the Dropshipping menu', async ({ browser }) => {
  test.setTimeout(180_000);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  await odsPreview(ctx, 'on');
  const page = await ctx.newPage();
  await staffLogin(page, admin!, '/office/dropship');
  await page.goto('/office/dropship');
  await waitForHydration(page);

  await expect(sectionMenu(page)).toHaveAttribute('data-office-section-nav', 'dropship');
  const tabsBefore = await page.getByTestId('workspace-tab').count();

  for (const [label, url] of [['Packing station', /\/office\/warehouse\/pack\?source=dropship$/], ['Fulfilment queue', /\/office\/warehouse\/orders\?source=dropship$/]] as const) {
    await sectionMenu(page).getByRole('link', { name: label, exact: true }).click();
    await expect(page).toHaveURL(url);
    // the tab strip stays Dropshipping, the right item is current, and the sidebar agrees
    await expect(sectionMenu(page)).toHaveAttribute('data-office-section-nav', 'dropship');
    await expect(page.getByTestId('dropship-staff-sidebar')).toBeVisible();
    await expect(sectionMenu(page).getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(sidebarCurrent(page)).toHaveText(/Dropshipping/);
  }
  // open workspace tabs survive the round trip
  await sectionMenu(page).getByRole('link', { name: 'Products', exact: true }).click();
  await expect(page).toHaveURL(/\/office\/dropship$/);
  expect(await page.getByTestId('workspace-tab').count()).toBeGreaterThanOrEqual(tabsBefore);

  // the same screens without the origin read Warehouse OS, as before
  await page.goto('/office/warehouse/pack');
  await waitForHydration(page);
  await expect(sectionMenu(page)).toHaveAttribute('data-office-section-nav', 'warehouse');
  await expect(page.getByTestId('warehouse-sidebar')).toBeVisible();
  await expect(sidebarCurrent(page)).toHaveText(/Warehouse/);
  await ctx.close();
});
