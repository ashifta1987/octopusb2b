import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { waitForHydration } from './helpers/settled';

/**
 * Playwright verification for B2B Sourcing Inspection, Conformity, DDP Pre-shipment, and FOB/CIF Order BL Gates.
 * Runs against the dev/fixture screens on the current Playwright baseURL (uses fixture stubs, zero DB writes).
 */
async function axe(page: Page, label: string) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(200);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad, `${label} axe: ${JSON.stringify(bad.map((v) => ({ id: v.id, help: v.help })))}`).toEqual([]);
}

async function open(page: Page, path: string) {
  const res = await page.goto(path);
  expect(res?.status(), path).toBe(200);
  await waitForHydration(page);
}

test.describe('Order inspection, payment & document gates (ODS fixtures)', () => {
  test('buyer: QC window open shows timeline, notice, accept-for-payment & defect modal', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await open(page, '/dev/ui/screens/account-order?state=qc-window');
    await expect(page.getByTestId('order-gates-card')).toBeVisible();
    await expect(page.getByTestId('order-gates-timeline')).toContainText(/Inspection report issued/i);
    await expect(page.getByTestId('order-gates-timeline')).toContainText(/Window ends on/i);
    await expect(page.getByTestId('payment-conformity-status')).toContainText(/Accepted for payment/i);
    await expect(page.getByTestId('payment-conformity-status')).toContainText(/Accepted as conforming/i);
    await expect(page.getByTestId('non-conformity-notice')).toContainText(
      'Paying the balance is not an acceptance that the goods conform and does not affect your claim period.',
    );
    await expect(page.getByTestId('accept-payment-btn')).toBeVisible();
    await expect(page.getByTestId('raise-defect-btn')).toBeVisible();
    await axe(page, 'buyer-qc-window@1280');

    await page.getByTestId('raise-defect-btn').click();
    await expect(page.getByTestId('defect-summary-input')).toBeVisible();
    await expect(page.getByTestId('submit-defect-btn')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await axe(page, 'buyer-qc-window@390');
  });

  test('buyer: paused defect state explains due-date freeze; delivered state keeps conformity separate from payment', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await open(page, '/dev/ui/screens/account-order?state=defect-paused');
    await expect(page.getByTestId('defect-paused-banner')).toContainText(/due date is paused/i);
    await axe(page, 'buyer-defect-paused@1280');

    await open(page, '/dev/ui/screens/account-order?state=delivered-claim');
    await expect(page.getByTestId('payment-conformity-status')).toContainText(/30 days after delivery/i);
    await expect(page.getByTestId('confirm-conformity-btn')).toBeVisible();
    await expect(page.getByTestId('buyer-bl-status')).toContainText(/To order/i);
    await axe(page, 'buyer-delivered-claim@1280');
  });

  test('staff: order defect resolution + QC upload panel + held Order BL release panel', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await open(page, '/dev/ui/screens/office-order?state=qc-defect&role=admin');
    await expect(page.getByTestId('staff-order-gates')).toBeVisible();
    await expect(page.getByTestId('staff-defect-box')).toBeVisible();
    await expect(page.getByTestId('resolve-defect-btn')).toBeVisible();
    await expect(page.getByTestId('upload-qc-panel')).toBeVisible();
    await axe(page, 'staff-qc-defect@1280');

    await open(page, '/dev/ui/screens/office-order?state=fob-bl-held&role=admin');
    await expect(page.getByTestId('staff-bl-panel')).toBeVisible();
    await expect(page.getByTestId('release-bl-btn')).toBeVisible();
    await expect(page.getByTestId('telex-release-bl-btn')).toBeVisible();
    await expect(page.getByTestId('surrender-bl-btn')).toBeVisible();
    await axe(page, 'staff-fob-bl-held@1280');
  });

  test('warehouse B2B shipments: DDP unpaid blocks create shipment; FOB requires Order BL & drawer enforces BL release gate', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await open(page, '/dev/ui/screens/office-b2b-shipments?state=create-ddp-blocked');
    await expect(page.getByTestId('ddp-shipment-blocked')).toContainText(/DDP orders require the full balance payment/i);
    await expect(page.getByTestId('b2b-create-shipment')).toBeDisabled();
    await axe(page, 'b2b-create-ddp-blocked@1280');

    await open(page, '/dev/ui/screens/office-b2b-shipments?state=create');
    await expect(page.getByTestId('fob-cif-bl-fields')).toBeVisible();
    await expect(page.getByTestId('create-bl-type')).toHaveValue('Order BL (negotiable)');
    await expect(page.getByTestId('create-bl-consignee')).toHaveValue('To order');
    await axe(page, 'b2b-create-fob-order-bl@1280');

    await open(page, '/dev/ui/screens/office-b2b-shipments?state=drawer');
    await expect(page.getByTestId('drawer-bl-panel')).toBeVisible();
    await expect(page.getByTestId('drawer-bl-panel')).toContainText(/To order/i);
    await page.getByTestId('drawer-telex-bl-btn').click();
    await expect(page.getByTestId('drawer-bl-panel')).toContainText(/blocked until the balance has cleared/i);
    await axe(page, 'b2b-drawer-bl@1280');
  });
});
