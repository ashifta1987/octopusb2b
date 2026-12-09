import { test, expect } from '@playwright/test';

/**
 * Issuing-entity and "no VAT anywhere" browser checks on staging fixtures.
 *
 * Octopus charges no VAT: billing is issued by the Hong Kong entity, which has none, and
 * is_uae_vat_entity() returns false for every entity (migration 345). This spec used to assert the opposite —
 * a "Tax Invoice" title, a 5% VAT row, a zero-rated export line and a hardcoded tax registration number. It is
 * now the guard in the other direction: if VAT or a tax number ever reappears on a document, these fail.
 *
 * Uses only /dev/ui/screens/... staging fixtures (requires APP_ENVIRONMENT=staging) — never writes to staging or live DB.
 */

/** Any 15-digit UAE-style tax registration number, so the check does not itself hardcode one. */
const TAX_NUMBER = /\b1000\d{11}\b/;

test.describe('Issuing entity & no-VAT staging fixtures', () => {
  test('shop footers carry the legal copyright line and no legacy entity name', async ({ page }) => {
    for (const path of ['/dev/ui/screens/shop-main', '/dev/ui/screens/shop-cart']) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(200);
      const footer = page.locator('footer');
      await expect(footer).toContainText('© 2026 Sanford Middle East DWC LLC, trading as Octopus B2B');
      await expect(footer).not.toContainText(/Shenzhen Octopus/i);
      await expect(footer).not.toContainText(TAX_NUMBER);
      await expect(footer).not.toContainText(/\bTRN\b/);
    }
  });

  test('every document preview renders net of tax: no VAT row, no tax number, no tax title', async ({ page }) => {
    for (const kind of ['proforma-ae', 'tax-invoice-ae', 'tax-invoice-export', 'sz-legacy']) {
      const res = await page.goto(`/dev/ui/screens/document-preview/html?kind=${kind}`);
      expect(res?.status(), kind).toBe(200);

      // no tax line anywhere, in the items table or the totals block
      await expect(page.getByTestId('doc-vat-row'), kind).toHaveCount(0);
      await expect(page.getByTestId('vat-item-row'), kind).toHaveCount(0);
      await expect(page.getByTestId('doc-trn'), kind).toHaveCount(0);

      const body = page.locator('body');
      await expect(body, kind).not.toContainText(/VAT/i);
      await expect(body, kind).not.toContainText(/Zero-rated/i);
      await expect(body, kind).not.toContainText(/\bTRN\b/);
      await expect(body, kind).not.toContainText(TAX_NUMBER);

      // the title is never a tax document
      await expect(page.locator('h1'), kind).not.toContainText(/Tax Invoice|Tax Credit Note/);

      // totals are the net subtotal: every fixture is 10,000.00 with no tax component
      await expect(page.getByTestId('doc-total'), kind).toHaveText('US$ 10,000.00');
    }
  });

  test('the proforma fixture still shows the seller, Arabic name, licence and bank details', async ({ page }) => {
    await page.goto('/dev/ui/screens/document-preview/html?kind=proforma-ae');
    await expect(page.locator('h1')).toContainText('Proforma invoice');
    await expect(page.locator('h1 .num')).toHaveText('PF-2026-099101');
    await expect(page.locator('.seller b')).toHaveText('Sanford Middle East DWC LLC');
    await expect(page.getByTestId('seller-legal-ar')).toHaveText('سانفورد ميدل ايست دي دبليو سي ش.ذ.م.م');
    await expect(page.getByTestId('seller-legal-ar')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('seller-reg')).toContainText('Licence 1156, Dubai Aviation City Corporation');

    const payBox = page.getByTestId('doc-pay-box');
    await expect(payBox).toContainText('Abu Dhabi Commercial Bank');
    await expect(payBox).toContainText('SANFORD MIDDLE EAST DWC LLC');
    await expect(payBox).not.toContainText(/HSBC|Shenzhen/i);
  });

  test('the historical Shenzhen invoice is preserved untouched', async ({ page }) => {
    await page.goto('/dev/ui/screens/document-preview/html?kind=sz-legacy');
    await expect(page.locator('h1')).toContainText('Commercial invoice');
    await expect(page.locator('.seller b')).toHaveText('Shenzhen Octopus Trading Co., Ltd.');
    await expect(page.getByTestId('doc-total')).toHaveText('US$ 10,000.00');
  });

  test('the admin entity cards show no tax number', async ({ page }) => {
    await page.goto('/dev/ui/screens/office-settings-payment?state=default');
    const ae = page.getByTestId('legal-entity-AE-SANFORD');
    await expect(ae).toContainText('Sanford Middle East DWC LLC');
    await expect(ae).not.toContainText(TAX_NUMBER);
    await expect(ae).not.toContainText(/\bTRN\b/);
    await expect(page.getByTestId('legal-entity-SZ-OCTOPUS')).toContainText('Shenzhen Octopus Trading Co., Ltd.');

    await page.goto('/dev/ui/screens/office-company?state=default');
    await expect(page.getByTestId('company-legal')).toBeVisible();
    await expect(page.locator('#co-legal_name')).toHaveValue('Sanford Middle East DWC LLC');
    await expect(page.locator('#co-tax_id')).not.toHaveValue(TAX_NUMBER);
    await expect(page.getByTestId('company-banks')).toContainText('Abu Dhabi Commercial Bank');
  });
});
