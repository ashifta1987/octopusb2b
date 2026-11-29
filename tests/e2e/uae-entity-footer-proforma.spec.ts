import { test, expect } from '@playwright/test';

/**
 * UAE Legal Entity (Sanford Middle East DWC LLC) & VAT browser checks on staging fixtures.
 * Uses only /dev/ui/screens/... staging fixtures (requires APP_ENVIRONMENT=staging) — never writes to staging or live DB.
 */
test.describe('UAE Legal Entity & VAT staging fixtures', () => {
  test('shop footers show "© 2026 Sanford Middle East DWC LLC, trading as Octopus B2B"', async ({ page }) => {
    for (const path of ['/dev/ui/screens/shop-main', '/dev/ui/screens/shop-cart']) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(200);
      const footer = page.locator('footer');
      await expect(footer).toContainText('© 2026 Sanford Middle East DWC LLC, trading as Octopus B2B');
      await expect(footer).not.toContainText(/Shenzhen Octopus/i);
    }
  });

  test('proforma-ae renders UAE entity details, Arabic name, TRN, ADCB bank and 5% UAE VAT', async ({ page }) => {
    const res = await page.goto('/dev/ui/screens/document-preview/html?kind=proforma-ae');
    expect(res?.status()).toBe(200);

    await expect(page.locator('h1')).toContainText('Proforma Invoice');
    await expect(page.locator('h1 .num')).toHaveText('PF-2026-099101');
    await expect(page.locator('.seller b')).toHaveText('Sanford Middle East DWC LLC');
    await expect(page.getByTestId('seller-legal-ar')).toHaveText('سانفورد ميدل ايست دي دبليو سي ش.ذ.م.م');
    await expect(page.getByTestId('seller-legal-ar')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('seller-reg')).toContainText('Licence 1156, Dubai Aviation City Corporation');
    await expect(page.getByTestId('doc-trn')).toHaveText('TRN 100074493600003');
    await expect(page.locator('.seller')).toContainText('+971 52 195 2552');

    // Only ADCB bank details shown
    const payBox = page.getByTestId('doc-pay-box');
    await expect(payBox).toContainText('Abu Dhabi Commercial Bank');
    await expect(payBox).toContainText('SANFORD MIDDLE EAST DWC LLC');
    await expect(payBox).toContainText('12187623920002');
    await expect(payBox).toContainText('AE920030012187623920002');
    await expect(payBox).toContainText('ADCBAEAAXXX');
    await expect(payBox).not.toContainText(/HSBC|Shenzhen/i);

    // VAT line + totals (9,500 + 500 freight = 10,000 + 500 UAE VAT = 10,500)
    await expect(page.getByTestId('vat-item-row')).toContainText('UAE VAT (5%)');
    await expect(page.getByTestId('doc-vat-row')).toContainText('UAE VAT (5%)');
    await expect(page.getByTestId('doc-vat-row')).toContainText('US$ 500.00');
    await expect(page.getByTestId('doc-total')).toHaveText('US$ 10,500.00');
  });

  test('tax-invoice-ae renders Tax Invoice with 5% VAT and tax-invoice-export renders Zero-rated export (0%)', async ({ page }) => {
    await page.goto('/dev/ui/screens/document-preview/html?kind=tax-invoice-ae');
    await expect(page.locator('h1')).toContainText('Tax Invoice');
    await expect(page.locator('h1 .num')).toHaveText('OCT-SRC-2026-099102');
    await expect(page.getByTestId('doc-trn')).toHaveText('TRN 100074493600003');
    await expect(page.getByTestId('doc-vat-row')).toContainText('UAE VAT (5%)');
    await expect(page.getByTestId('doc-total')).toHaveText('US$ 10,500.00');

    await page.goto('/dev/ui/screens/document-preview/html?kind=tax-invoice-export');
    await expect(page.locator('h1')).toContainText('Tax Invoice');
    await expect(page.locator('h1 .num')).toHaveText('OCT-SRC-2026-099103');
    await expect(page.getByTestId('vat-item-row')).toContainText('Zero-rated export');
    await expect(page.getByTestId('doc-vat-row')).toContainText('Zero-rated export');
    await expect(page.getByTestId('doc-vat-row')).toContainText('US$ 0.00');
    await expect(page.getByTestId('doc-total')).toHaveText('US$ 10,000.00');
  });

  test('historical sz-legacy invoice preserves original Shenzhen entity untouched', async ({ page }) => {
    await page.goto('/dev/ui/screens/document-preview/html?kind=sz-legacy');
    await expect(page.locator('h1')).toContainText('Commercial invoice');
    await expect(page.locator('.seller b')).toHaveText('Shenzhen Octopus Trading Co., Ltd.');
    await expect(page.getByTestId('doc-trn')).toHaveCount(0);
    await expect(page.getByTestId('doc-vat-row')).toHaveCount(0);
    await expect(page.getByTestId('doc-total')).toHaveText('US$ 10,000.00');
  });

  test('admin payment-settings and company fixtures show AE-SANFORD with TRN and ADCB', async ({ page }) => {
    await page.goto('/dev/ui/screens/office-settings-payment?state=default');
    await expect(page.getByTestId('legal-entity-AE-SANFORD')).toContainText('Sanford Middle East DWC LLC');
    await expect(page.getByTestId('legal-entity-AE-SANFORD')).toContainText('100074493600003');
    await expect(page.getByTestId('legal-entity-SZ-OCTOPUS')).toContainText('Shenzhen Octopus Trading Co., Ltd.');

    await page.goto('/dev/ui/screens/office-company?state=default');
    await expect(page.getByTestId('company-legal')).toBeVisible();
    await expect(page.locator('#co-legal_name')).toHaveValue('Sanford Middle East DWC LLC');
    await expect(page.locator('#co-tax_id')).toHaveValue('100074493600003');
    await expect(page.getByTestId('company-banks')).toContainText('Abu Dhabi Commercial Bank');
  });
});
