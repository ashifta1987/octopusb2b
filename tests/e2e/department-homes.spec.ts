import { test, expect, type Page } from '@playwright/test';
import { adminClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Department homes (moves only) — STAGING ONLY. Every moved screen:
 *  · renders at its new path for an allowed role (admin) and is listed once, current, in its new department menu;
 *  · its old path (and a sub-path / query string) permanently redirects to the new one;
 *  · stays closed to a role its guard never let in (content_editor: no orders, no warehouse, no 3PL / DS division, no
 *    finance; Support additionally for rate cards — requireFeesRatesDutyStaff's canReadRates).
 * The old department menus no longer list the moved screens. Reads only; the one write is the dropship_v2_ui switch
 * (needed by requireFeesRatesDutyStaff, as in ea1-staff.spec.ts), restored in afterAll, plus the temp staff users.
 * Run both trees: E2E_ODS_PREVIEW=on npx playwright test tests/e2e/department-homes.spec.ts, and again without the flag.
 */
test.describe.configure({ mode: 'serial' });

type Move = { from: string; to: string; testId: string; menu: 'shipping-sidebar' | 'warehouse-sidebar'; label: string };
const MOVES: Move[] = [
  { from: '/office/dropship/rates', to: '/office/shipping/rates', testId: 'staff-rates-page', menu: 'shipping-sidebar', label: 'Shipping rates' },
  { from: '/office/warehouse/carriers', to: '/office/shipping/carriers', testId: 'wh-carriers-page', menu: 'shipping-sidebar', label: 'Carriers and rules' },
  { from: '/office/warehouse/dispatch', to: '/office/shipping/dispatch', testId: 'wh-dispatch-page', menu: 'shipping-sidebar', label: 'Dispatch and freight' },
  { from: '/office/warehouse/b2b-shipments', to: '/office/shipping/b2b-shipments', testId: 'b2b-shipments-page', menu: 'shipping-sidebar', label: 'B2B shipments' },
  { from: '/office/dropship/fees', to: '/office/warehouse/fees', testId: 'staff-fees-page', menu: 'warehouse-sidebar', label: 'Fees and plans' },
];
// Next 16 can keep the previous route's tree mounted but hidden (Activity), so look at the visible copy only
const shown = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

let admin: TempStaff | null = null;
let content: TempStaff | null = null;
let support: TempStaff | null = null;
let originalFlag: { value: unknown }[] = [];

test.beforeAll(async () => {
  await assertStagingOrThrow();
  admin = await createTempStaff('admin');
  content = await createTempStaff('content_editor');
  support = await createTempStaff('support');
  const sb = adminClient();
  const { data: flag } = await sb.from('site_settings').select('value').eq('key', 'dropship_v2_ui');
  originalFlag = (flag ?? []) as { value: unknown }[];
  await sb.from('site_settings').upsert({ key: 'dropship_v2_ui', value: true, description: 'department-homes e2e' });
});

test.afterAll(async () => {
  const sb = adminClient();
  if (originalFlag.length) await sb.from('site_settings').upsert({ key: 'dropship_v2_ui', value: originalFlag[0].value });
  else await sb.from('site_settings').delete().eq('key', 'dropship_v2_ui');
  for (const t of [admin, content, support]) await deleteTempStaff(t);
});

test('allowed: each moved screen renders at its new path, in its new department menu; old paths redirect', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await staffLogin(page, admin!, '/office/shipping/b2b-shipments');
  for (const m of MOVES) {
    await page.goto(m.to);
    await expect(page, m.to).toHaveURL(new RegExp(`${esc(m.to)}$`));
    await expect(shown(page, m.testId), m.to).toBeVisible({ timeout: 30_000 });
    const link = shown(page, m.menu).getByRole('link', { name: m.label, exact: true });
    await expect(link, `${m.to} menu`).toHaveCount(1);
    await expect(link, `${m.to} menu`).toHaveAttribute('aria-current', 'page');
    await expect(link).toHaveAttribute('href', m.to);

    // old path → new path (permanent redirect, before the proxy), and sub-paths + query strings carry over
    await page.goto(m.from);
    await expect(page, m.from).toHaveURL(new RegExp(`${esc(m.to)}$`));
    await expect(shown(page, m.testId), m.from).toBeVisible({ timeout: 30_000 });
    const bare = await page.request.get(m.from, { maxRedirects: 0 });
    expect(bare.status(), m.from).toBe(308);
    expect(bare.headers().location, `${m.from} in one hop`).toBe(m.to);
    const res = await page.request.get(`${m.from}/x?y=1`, { maxRedirects: 0 });
    expect(res.status(), `${m.from}/x`).toBe(308);
    expect(res.headers().location, `${m.from}/x`).toBe(`${m.to}/x?y=1`);
  }
  // duty module removed (migration 308): the customs page and its old Dropship address go to Shipping rates in one hop
  for (const from of ['/office/shipping/customs', '/office/dropship/compliance']) {
    const bare = await page.request.get(from, { maxRedirects: 0 });
    expect(bare.status(), from).toBe(308);
    expect(bare.headers().location, `${from} in one hop`).toBe('/office/shipping/rates');
    const sub = await page.request.get(`${from}/x?y=1`, { maxRedirects: 0 });
    expect(sub.status(), `${from}/x`).toBe(308);
    expect(sub.headers().location, `${from}/x`).toBe('/office/shipping/rates?y=1');
    await page.goto(from);
    await expect(page, from).toHaveURL(/\/office\/shipping\/rates$/);
    await expect(shown(page, 'staff-rates-page'), from).toBeVisible({ timeout: 30_000 });
  }
  // the legacy /office/shipping still lands on B2B shipments, keeping ?order=
  const legacy = await page.request.get('/office/shipping?order=abc', { maxRedirects: 0 });
  expect(legacy.status()).toBe(308);
  expect(legacy.headers().location).toBe('/office/shipping/b2b-shipments?order=abc');
});

test('menus: each moved screen is listed only under its new department', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await staffLogin(page, admin!, '/office/dropship/requests');
  await page.goto('/office/dropship/requests');
  const ds = shown(page, 'dropship-staff-sidebar');
  await expect(ds.getByRole('link', { name: 'Product requests' })).toBeVisible();
  for (const label of ['Shipping rates', 'Duty, tax and customs', 'Fees and plans', 'Carriers and rules', 'Dispatch and freight', 'B2B shipments']) {
    await expect(ds.getByRole('link', { name: label, exact: true }), `dropship menu: ${label}`).toHaveCount(0);
  }
  await page.goto('/office/warehouse');
  const wh = shown(page, 'warehouse-sidebar');
  await expect(wh.getByRole('link', { name: 'Fees and plans', exact: true })).toHaveAttribute('href', '/office/warehouse/fees');
  // the two "rates" screens are told apart: 3PL client rates stay in Warehouse
  await expect(wh.getByRole('link', { name: 'Client rates (3PL)', exact: true })).toHaveAttribute('href', '/office/warehouse/rates');
  for (const label of ['Shipping rates', 'Duty, tax and customs', 'Carriers and rules', 'Dispatch and freight', 'B2B shipments']) {
    await expect(wh.getByRole('link', { name: label, exact: true }), `warehouse menu: ${label}`).toHaveCount(0);
  }
  await page.goto('/office/shipping/dispatch');
  const sh = shown(page, 'shipping-sidebar');
  // (the classic sidebar also has its logo and footer links: compare the department items only)
  await expect(sh.getByRole('link').filter({ hasText: /^(B2B shipments|Dispatch and freight|Carriers and rules|Shipping rates|Duty, tax and customs|Fees and plans|Client rates \(3PL\))$/ })).toHaveText(['B2B shipments', 'Dispatch and freight', 'Carriers and rules', 'Shipping rates']);
  // the Duty, tax and customs item is gone from every menu (migration 308)
  await expect(page.getByRole('link', { name: 'Duty, tax and customs', exact: true })).toHaveCount(0);
});

test('denied: a role the guards never let in still cannot reach any moved screen (new or old path)', async ({ page }) => {
  test.setTimeout(180_000);
  await staffLogin(page, content!, '/admin/content');
  for (const m of MOVES) {
    for (const path of [m.to, m.from]) {
      await page.goto(path);
      await expect(page, `content_editor ${path}`).toHaveURL(/\/forbidden/);
      await expect(shown(page, m.testId)).toHaveCount(0);
    }
  }
});

test('denied: Support still has no rate cards (canReadRates), but still reads fees', async ({ page }) => {
  await staffLogin(page, support!, '/office/support');
  await page.goto('/office/shipping/rates');
  await expect(page).toHaveURL(/\/forbidden/);
  await page.goto('/office/dropship/rates');
  await expect(page).toHaveURL(/\/forbidden/);
  // the old customs address now redirects to Shipping rates, which Support can't open
  await page.goto('/office/shipping/customs');
  await expect(page).toHaveURL(/\/forbidden/);
  await page.goto('/office/warehouse/fees');
  await expect(shown(page, 'staff-fees-page')).toBeVisible({ timeout: 30_000 });
});
