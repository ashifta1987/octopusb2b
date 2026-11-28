import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { waitForHydration } from './helpers/settled';
import { odsPreview } from './helpers/ods';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';

/**
 * ODS 1.0 · T9 batch 6: Part A (Dropship staff) + Part B (Warehouse OS, incl. comfortable floor screens & HeldResults).
 * Read-only fixture tests run axe @1280 and @390, verify white-label & unknown-never-0, comfortable density, HeldResults.
 * @writes section creates a temporary staff user, opens real ODS routes and cleans up.
 */
const SHOTS = process.env.ODS_SHOTS;

async function axe(page: Page, label: string) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(250);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad, `${label} axe: ${JSON.stringify(bad.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => n.target) })))}`).toEqual([]);
}

async function open(page: Page, path: string) {
  const res = await page.goto(path);
  expect(res?.status(), path).toBe(200);
  await waitForHydration(page);
  if (path.startsWith('/dev/ui/')) {
    await expect(page.getByTestId('fixture-states'), `${path} rendered error boundary instead of fixture`).toBeVisible();
  }
}

const PART_A_FIXTURES = [
  '/dev/ui/screens/office-dropship?screen=catalog',
  '/dev/ui/screens/office-dropship?screen=catalog-review',
  '/dev/ui/screens/office-dropship?screen=catalog-review&role=support',
  '/dev/ui/screens/office-dropship?screen=merchants',
  '/dev/ui/screens/office-dropship?screen=requests',
  '/dev/ui/screens/office-dropship?screen=compliance',
  '/dev/ui/screens/office-dropship?screen=rates',
  '/dev/ui/screens/office-dropship?screen=fees',
  '/dev/ui/screens/office-dropship?screen=problems',
  '/dev/ui/screens/office-dropship?screen=approvals',
  '/dev/ui/screens/office-dropship?screen=suppliers',
  '/dev/ui/screens/office-dropship?screen=partners',
  '/dev/ui/screens/office-dropship?screen=invoicing',
  '/dev/ui/screens/office-dropship?screen=docs',
  '/dev/ui/screens/office-dropship?screen=test-order',
];

const PART_B_FIXTURES = [
  '/dev/ui/screens/office-warehouse-overview?screen=dashboard',
  '/dev/ui/screens/office-warehouse-overview?screen=orders',
  '/dev/ui/screens/office-warehouse-overview?screen=order-detail',
  '/dev/ui/screens/office-warehouse-overview?screen=evidence',
  '/dev/ui/screens/office-warehouse-overview?screen=evidence-detail',
  '/dev/ui/screens/office-warehouse-overview?screen=reports',
  '/dev/ui/screens/office-warehouse-floor?screen=pick',
  '/dev/ui/screens/office-warehouse-floor?screen=pack',
  '/dev/ui/screens/office-warehouse-floor?screen=multi-parcel',
  '/dev/ui/screens/office-warehouse-floor?screen=putaway',
  '/dev/ui/screens/office-warehouse-floor?screen=bins',
  '/dev/ui/screens/office-warehouse-floor?screen=receive',
  '/dev/ui/screens/office-warehouse-floor?screen=dock',
  '/dev/ui/screens/office-warehouse-floor?screen=counts',
  '/dev/ui/screens/office-warehouse-floor?screen=scale',
  '/dev/ui/screens/office-warehouse-ops?screen=dispatch',
  '/dev/ui/screens/office-warehouse-ops?screen=labels',
  '/dev/ui/screens/office-warehouse-ops?screen=inbound',
  '/dev/ui/screens/office-warehouse-ops?screen=materials',
  '/dev/ui/screens/office-warehouse-ops?screen=transfers',
  '/dev/ui/screens/office-warehouse-ops?screen=carriers',
  '/dev/ui/screens/office-warehouse-ops?screen=clients',
  '/dev/ui/screens/office-warehouse-ops?screen=rates',
  '/dev/ui/screens/office-warehouse-ops?screen=invoices',
  '/dev/ui/screens/office-warehouse-ops?screen=exceptions',
  '/dev/ui/screens/office-warehouse-ops?screen=returns',
  '/dev/ui/screens/office-warehouse-ops?screen=users',
  '/dev/ui/screens/office-warehouse-ops?screen=locations',
];

test.describe('ODS T9b6 Part A · Dropship fixtures: axe at 1280 and 390, no sideways scroll', () => {
  for (const path of PART_A_FIXTURES) {
    test(path.replace('/dev/ui/screens/', ''), async ({ page }) => {
      test.setTimeout(120_000);
      const name = path.replace('/dev/ui/screens/', '').replace(/[?=&]/g, '-');
      await page.setViewportSize({ width: 1280, height: 1000 });
      await open(page, path);
      await axe(page, `${path} @1280`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-1280.png`, fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(250);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${path} @390`).toBe(true);
      await axe(page, `${path} @390`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-390.png`, fullPage: true });
    });
  }
});

test.describe('ODS T9b6 Part B · Warehouse fixtures: axe at 1280 and 390, no sideways scroll', () => {
  for (const path of PART_B_FIXTURES) {
    test(path.replace('/dev/ui/screens/', ''), async ({ page }) => {
      test.setTimeout(120_000);
      const name = path.replace('/dev/ui/screens/', '').replace(/[?=&]/g, '-');
      await page.setViewportSize({ width: 1280, height: 1000 });
      await open(page, path);
      await axe(page, `${path} @1280`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-1280.png`, fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(250);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${path} @390`).toBe(true);
      await axe(page, `${path} @390`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-390.png`, fullPage: true });
    });
  }
});

test.describe('ODS T9b6 · behaviour checks (fixtures)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
  });

  test('Part A white-label strips sourcing/cost for Support & unknown stays unknown', async ({ page }) => {
    await open(page, '/dev/ui/screens/office-dropship?screen=catalog-review&role=support');
    await expect(page.getByTestId('staff-dropship-list')).toBeVisible();
    await expect(page.getByTestId('staff-review-card')).toBeVisible();
    const mainText = await page.locator('main:visible').innerText();
    expect(mainText).not.toMatch(/SUP-NB-004|Ningbo Apex|NB-TM-600B|Sourcing cost|Our cost/i);

    await open(page, '/dev/ui/screens/office-dropship?screen=compliance');
    await expect(page.getByTestId('staff-compliance-page')).toContainText('Not known yet');

    await open(page, '/dev/ui/screens/office-dropship?screen=fees');
    await expect(page.getByTestId('markup-current')).toContainText('Not set — shipping is charged at cost');
  });

  test('Part B floor comfortable controls >= 44 px and unknown rates stay Not set', async ({ page }) => {
    await open(page, '/dev/ui/screens/office-warehouse-floor?screen=pick');
    await expect(page.getByTestId('ods-comfortable-area')).toHaveAttribute('data-density', 'comfortable');
    const box = await page.getByTestId('wh-pick-submit').boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

    await open(page, '/dev/ui/screens/office-warehouse-ops?screen=rates');
    await expect(page.getByTestId('wh-rate-card')).toContainText('Not set');
  });

  test('Part B HeldResults keeps action success messages visible after row leaves the open view', async ({ page }) => {
    await open(page, '/dev/ui/screens/office-warehouse-ops?screen=exceptions');
    await expect(page.getByTestId('wh-exc-EXC-0031')).toBeVisible();
    await page.locator('[data-testid="wh-exc-EXC-0031"] textarea').fill('Found missing unit in adjacent bin');
    await page.getByTestId('wh-exc-resolve-EXC-0031').click();
    await expect(page.getByTestId('wh-exc-EXC-0031')).toHaveCount(0);
    await expect(page.getByTestId('wh-exc-results')).toContainText('EXC-0031 resolved (sample)');

    await open(page, '/dev/ui/screens/office-warehouse-ops?screen=returns');
    await expect(page.getByTestId('wh-rt-RTN-0014')).toBeVisible();
    await page.getByTestId('wh-rt-complete-RTN-0014').click();
    await expect(page.getByTestId('wh-rt-RTN-0014')).toHaveCount(0);
    await expect(page.getByTestId('wh-rt-results')).toContainText('RTN-0014: Restocked and finished');
  });
});

test.describe('ODS T9b6 · real screens (@writes: temporary staff member)', () => {
  test.describe.configure({ mode: 'serial' });
  let s: TempStaff | null = null;

  test.afterAll(async () => {
    await deleteTempStaff(s);
  });

  test('Dropship & Warehouse OS real screens render on ODS theme and pass axe @writes', async ({ page, context }) => {
    test.setTimeout(500_000);
    s = await createTempStaff('admin');
    await staffLogin(page, s, '/office/dropship');
    await odsPreview(context, 'on');

    const dropshipPages = [
      ['/office/dropship', 'staff-dropship-list'],
      ['/office/dropship/merchants', 'staff-merchants-page'],
      ['/office/dropship/requests', 'staff-dropship-requests-page'],
      ['/office/dropship/compliance', 'staff-compliance-page'],
      ['/office/dropship/rates', 'staff-rates-page'],
      ['/office/dropship/fees', 'staff-fees-page'],
      ['/office/dropship/problems', 'problems-page'],
      ['/office/dropship/approvals', 'staff-approvals-page'],
      ['/office/dropship/suppliers', 'staff-suppliers-page'],
      ['/office/dropship/partners', 'staff-partners-page'],
      ['/office/dropship/invoicing', 'staff-invoicing-page'],
      ['/office/dropship/docs', 'staff-docs-page'],
    ] as const;

    for (const [p, id] of dropshipPages) {
      await open(page, p);
      await expect(page.getByTestId(id).first(), p).toBeVisible();
      await axe(page, p);
    }

    const warehousePages = [
      ['/office/warehouse', 'wh-dashboard'],
      ['/office/warehouse/orders', 'wh-orders-page'],
      ['/office/warehouse/pick', 'wh-pick-page'],
      ['/office/warehouse/pack', 'wh-pack-page'],
      ['/office/warehouse/putaway', 'wh-putaway-page'],
      ['/office/warehouse/counts', 'wh-counts-page'],
      ['/office/warehouse/dock', 'wh-dock-page'],
      ['/office/warehouse/scale', 'wh-scale-page'],
      ['/office/warehouse/dispatch', 'wh-dispatch-page'],
      ['/office/warehouse/labels', 'wh-labels-page'],
      ['/office/warehouse/inbound', 'wh-inbound-page'],
      ['/office/warehouse/materials', 'wh-materials-page'],
      ['/office/warehouse/transfers', 'wh-transfers-page'],
      ['/office/warehouse/carriers', 'wh-carriers-page'],
      ['/office/warehouse/clients', 'wh-clients-page'],
      ['/office/warehouse/rates', 'wh-rates-page'],
      ['/office/warehouse/invoices', 'wh-invoices-page'],
      ['/office/warehouse/exceptions', 'wh-exceptions-page'],
      ['/office/warehouse/returns', 'wh-returns-page'],
      ['/office/warehouse/reports', 'wh-reports-page'],
      ['/office/warehouse/users', 'wh-users-page'],
      ['/office/warehouse/locations', 'wh-locations-page'],
    ] as const;

    for (const [p, id] of warehousePages) {
      await open(page, p);
      await expect(page.getByTestId(id).first(), p).toBeVisible();
      await axe(page, p);
    }

    await odsPreview(context, 'off');
    await open(page, '/office/warehouse');
    await expect(page.getByTestId('wh-dashboard')).toBeVisible();
  });
});
