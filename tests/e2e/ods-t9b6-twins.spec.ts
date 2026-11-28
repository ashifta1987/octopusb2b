import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { adminClient, createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { waitForHydration } from './helpers/settled';
import { assertStagingOrThrow, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

/**
 * ODS T9b6 twins of classic `dropship-coming-soon.spec.ts` assertions superseded under `E2E_ODS_PREVIEW=on|all`:
 *  1. Home `/` and `/services/dropship` (Part 4.1 / 4.2): ODS replaces classic `home-service-dropship` with
 *     `[data-service="dropship"]` linking to `/services/dropship` ("Start dropshipping"), while `/request/dropship`
 *     keeps the honest Coming soon launch-list page.
 *  2. My account (`/account` and `/account/dropship`) with `dropship_v2_ui` OFF (Part 6.2 / 6.6): `/account` shows
 *     `service-tile[data-service="dropship"][data-status="soon"]` ("Opening soon · Get notified" -> `/account/dropship`)
 *     instead of the classic inline-form tile `service-dropship`, and `/account/dropship` renders `dropship-coming-soon`
 *     inside the ODS Dropshipping frame.
 *
 * Runs ONLY with `E2E_ODS_PREVIEW=on|all`; classic mode stays covered by `dropship-coming-soon.spec.ts`.
 */
test.skip(!process.env.E2E_ODS_PREVIEW, 'ODS twins run only with E2E_ODS_PREVIEW=on|all');
test.describe.configure({ mode: 'serial' });

async function axe(page: Page, label: string) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(250);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad, `${label} axe: ${JSON.stringify(bad.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => n.target) })))}`).toEqual([]);
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('replaces dropship-coming-soon.spec.ts:59 — ODS home Dropshipping card links to /services/dropship and passes axe @1280 + @390', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/');
  await waitForHydration(page);
  await expect(page.getByTestId('ods-home')).toBeVisible();
  const card = page.locator('#services li[data-service="dropship"]');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Dropshipping');
  const link = card.getByRole('link', { name: /Start dropshipping/ });
  await expect(link).toHaveAttribute('href', '/services/dropship');
  await page.getByTestId('services-menu-trigger').click();
  await expect(page.getByTestId('services-menu').getByRole('link', { name: /Dropshipping/ })).toHaveAttribute('href', '/services/dropship');
  await axe(page, 'ods home @1280');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(card).toBeVisible();
  expect(await noOverflow(page), 'ods home @390 must not overflow').toBe(true);
  await axe(page, 'ods home @390');

  await page.goto('/services/dropship');
  await waitForHydration(page);
  await expect(page.getByTestId('service-page')).toHaveAttribute('data-service', 'dropship');
  await expect(page.locator('h1')).toHaveText('Dropshipping');
  await expect(page.locator('[data-cta="google"]').first()).toHaveAttribute('href', '/login?next=/shop');
  expect(await noOverflow(page), 'ods /services/dropship @390 must not overflow').toBe(true);
  await axe(page, 'ods /services/dropship @390');
});

test('replaces w7-retire.spec.ts:123 — ODS Services sidebar lists Shipping → /office/warehouse/b2b-shipments and Warehouse OS bar lists B2B shipments', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/dev/ui/screens/office-orders?state=list&role=finance');
  await waitForHydration(page);
  await expect(page.getByTestId('office-sidebar').getByRole('link', { name: 'Shipping', exact: true })).toHaveAttribute('href', '/office/warehouse/b2b-shipments');
  await expect(page.locator('a[href="/office/shipping"]')).toHaveCount(0);

  await page.goto('/dev/ui/screens/office-b2b-shipments');
  await waitForHydration(page);
  await expect(page.getByTestId('warehouse-sidebar').getByRole('link', { name: 'B2B shipments', exact: true })).toHaveAttribute('aria-current', 'page');
});

test.describe('replaces dropship-coming-soon.spec.ts:140 — My account Dropshipping tile + tab when dropship_v2_ui is OFF @writes', () => {
  let buyer: TempCustomer | null = null;
  let originalFlag: { value: unknown }[] = [];

  test.beforeAll(async () => {
    await assertStagingOrThrow();
    const { data } = await adminClient().from('site_settings').select('value').eq('key', 'dropship_v2_ui');
    originalFlag = (data ?? []) as { value: unknown }[];
    await adminClient().from('site_settings').upsert({ key: 'dropship_v2_ui', value: false, description: 'ODS T9b6 twins coming soon' });
    buyer = await createTempCustomer('t9soon');
    // Seed one open sourcing request so /account renders the six ServicesTiles (instead of the brand-new checklist).
    const db = pgClient();
    await db.connect();
    try {
      await assertStagingDatabase(db);
      await db.query(
        `insert into public.rfqs (org_id, title, quantity, unit, status, is_seed, created_by, division_id)
         values ($1, 'T9b6 Dropship coming soon seed', 100, 'pcs', 'submitted', true, $2, division_id_of('SRC'))`,
        [buyer.orgId, buyer.id],
      );
    } finally {
      await db.end();
    }
  });

  test.afterAll(async () => {
    if (originalFlag.length) await adminClient().from('site_settings').upsert({ key: 'dropship_v2_ui', value: originalFlag[0].value });
    else await adminClient().from('site_settings').delete().eq('key', 'dropship_v2_ui');
    if (buyer) await purgeTestOrgs([buyer.orgId], [buyer.id]);
  });

  test('ODS /account shows Dropshipping opening soon tile and /account/dropship renders Coming soon launch sign-up @writes', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await customerLogin(page, buyer!, '/account');
    const tile = page.locator('[data-testid="service-tile"][data-service="dropship"]');
    await expect(tile).toBeVisible();
    await expect(tile).toHaveAttribute('data-status', 'soon');
    await expect(tile).toContainText('Opening soon · Get notified');
    await expect(tile.getByRole('link')).toHaveAttribute('href', '/account/dropship');
    await axe(page, 'ods /account coming soon @1280');

    await tile.getByRole('link').click();
    await expect(page).toHaveURL(/\/account\/dropship$/);
    await waitForHydration(page);
    await expect(page.getByTestId('ods-dropship-area')).toBeVisible();
    await expect(page.getByTestId('dropship-coming-soon')).toContainText('Coming soon');
    await expect(page.getByTestId('launch-notify-dropship').getByLabel('Email address')).toHaveValue(buyer!.email);
    await expect(page.getByTestId('browse-catalogue')).toHaveCount(0);
    await axe(page, 'ods /account/dropship coming soon @1280');

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await noOverflow(page), 'ods /account/dropship @390 must not overflow').toBe(true);
    await axe(page, 'ods /account/dropship coming soon @390');

    await page.goto('/go/dropship');
    await expect(page).toHaveURL(/\/request\/dropship#notify$/);
    await expect(page.getByTestId('dropship-coming-soon')).toBeVisible();
  });
});