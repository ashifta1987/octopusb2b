import { test, expect, type Page } from '@playwright/test';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { odsPreview } from './helpers/ods';
import { waitForHydration } from './helpers/settled';

/**
 * Product & supplier divisions + moderation tabs (29 Nov 2026).
 *  1. Read-only fixture checks (runs anywhere on staging env without DB writes): verifies all 9 moderation status tabs,
 *     supplier filter, KPI strip, Suppliers Products KPI, and Catalog "Products in the tree".
 *  2. Staging @writes checks (owner steps 1–4 after migration 268): creates a temp SRC supplier + draft product,
 *     verifies +1 across Moderation (All + Draft), Catalog tree, and Suppliers, and verifies DS filter hides all SRC rows.
 */
test.describe('Product divisions · fixtures', () => {
  test('moderation tabs, supplier filter, suppliers Products KPI and catalog tree render cleanly', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1280, height: 1000 });

    await page.goto('/dev/ui/screens/office-products');
    await waitForHydration(page);
    await expect(page.getByTestId('moderation-tabs')).toBeVisible();
    for (const [id, label] of [
      ['all', 'All'],
      ['submitted', 'Submitted'],
      ['in_review', 'In review'],
      ['hold', 'On hold'],
      ['live', 'Approved / Live'],
      ['draft', 'Draft'],
      ['rejected', 'Rejected'],
      ['paused', 'Paused'],
      ['archived', 'Archived'],
    ] as const) {
      await expect(page.getByTestId(`moderation-tab-${id}`)).toContainText(label);
    }

    // Filter by supplier in fixture mode and switch status tabs
    const supSelect = page.getByTestId('moderation-supplier-filter');
    await expect(supSelect).toBeVisible();
    await supSelect.selectOption('SUP-0142');
    await expect(page.getByTestId('moderation-tab-all')).toContainText('1');
    await expect(page.getByTestId('products-grid')).toContainText('Bamboo kitchen towels');
    await page.getByTestId('moderation-tab-live').click();
    await expect(page.getByTestId('products-grid')).toContainText('No products in this status');

    await page.goto('/dev/ui/screens/office-suppliers');
    await waitForHydration(page);
    await expect(page.getByTestId('suppliers-kpis')).toContainText('Products');

    await page.goto('/dev/ui/screens/office-catalog');
    await waitForHydration(page);
    await expect(page.getByRole('group', { name: 'Catalogue figures' })).toContainText('Products in the tree');
  });
});

test.describe('Product divisions & moderation tabs @writes', () => {
  test.describe.configure({ mode: 'serial' });

  let admin: TempStaff | null = null;
  let tempSupplierId: string | null = null;
  let tempProductId: string | null = null;
  let srcDivId = '';
  let catId = '';

  async function selectDivision(page: Page, code: string) {
    const sw = page.getByTestId('division-switcher').getByLabel('Division');
    await expect(sw).toBeVisible({ timeout: 20_000 });
    await sw.selectOption(code);
    if (code === 'all') {
      await expect(page.getByTestId('division-banner')).toHaveCount(0, { timeout: 20_000 });
    } else {
      await expect(page.getByTestId('division-banner')).toBeVisible({ timeout: 20_000 });
    }
    await waitForHydration(page);
  }

  async function readKpiNumber(page: Page, containerTestId: string | null, groupName: string, label: string): Promise<number> {
    const scopeLoc = containerTestId
      ? page.getByTestId(containerTestId)
      : page.getByRole('group', { name: groupName });
    await expect(scopeLoc).toBeVisible({ timeout: 20_000 });
    const text = await scopeLoc.locator('dt', { hasText: label }).first().locator('..').locator('dd').first().innerText();
    const match = text.replace(/,/g, '').match(/\d+/);
    if (!match) throw new Error(`Could not parse KPI "${label}" from "${text}"`);
    return Number(match[0]);
  }

  test.beforeAll(async () => {
    admin = await createTempStaff('admin');
    const { data: env } = await admin.admin.from('site_settings').select('value').eq('key', 'app_environment').maybeSingle();
    if (env?.value !== 'staging') throw new Error('product-divisions E2E only runs on staging');
    srcDivId = String((await admin.admin.from('divisions').select('id').eq('code', 'SRC').single()).data!.id);
    catId = String((await admin.admin.from('categories').select('id').eq('active', true).order('level', { ascending: false }).limit(1).single()).data!.id);
  });

  test.afterAll(async () => {
    if (admin && tempProductId) {
      await admin.admin.from('price_tiers').delete().eq('product_id', tempProductId);
      await admin.admin.from('products').delete().eq('id', tempProductId);
      await admin.admin.from('sku_reservations').delete().eq('product_id', tempProductId);
    }
    if (admin && tempSupplierId) {
      await admin.admin.from('supplier_switches').delete().eq('supplier_id', tempSupplierId);
      await admin.admin.from('suppliers').delete().eq('id', tempSupplierId);
    }
    await deleteTempStaff(admin);
  });

  test('SRC baseline counts reconcile, temp SRC product updates +1, and DS filter excludes all SRC data', async ({ page, context, baseURL }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await staffLogin(page, admin!, '/office/products');
    await odsPreview(context, 'on', baseURL ?? undefined);

    // Step 1: Select SRC and read baseline counts across Moderation, Catalog, Suppliers
    await page.goto('/office/products');
    await waitForHydration(page);
    await selectDivision(page, 'SRC');

    const baseAll = await readKpiNumber(page, 'moderation-kpis', 'Moderation figures', 'All products');
    const baseLive = await readKpiNumber(page, 'moderation-kpis', 'Moderation figures', 'Approved / Live');
    const baseDraft = Number((await page.getByTestId('moderation-tab-draft').innerText()).match(/\d+/)?.[0] ?? '0');

    await page.goto('/admin/catalog');
    await waitForHydration(page);
    const baseTree = await readKpiNumber(page, null, 'Catalogue figures', 'Products in the tree');

    await page.goto('/admin/suppliers');
    await waitForHydration(page);
    const baseSupProds = await readKpiNumber(page, 'suppliers-kpis', 'Supplier figures', 'Products');

    // Baseline reconciliation across the three screens
    expect(baseTree).toBe(baseAll);
    expect(baseSupProds).toBe(baseAll);

    // Step 2: Create a temporary SRC supplier + draft product (trigger assigns SRC division_id automatically)
    const tag = Date.now();
    const { data: sup, error: supErr } = await admin!.admin
      .from('suppliers')
      .insert({ legal_name: `E2E Division Factory ${tag}`, country: 'CN', verified: true })
      .select('id, code, division_id')
      .single();
    expect(supErr).toBeNull();
    expect(sup!.division_id).toBe(srcDivId);
    tempSupplierId = sup!.id as string;

    const { data: prod, error: prodErr } = await admin!.admin
      .from('products')
      .insert({
        supplier_id: tempSupplierId,
        category_id: catId,
        external_id: `E2E-DIV-${tag % 1000000}`,
        title: `E2E Division Widget ${tag}`,
        slug: `e2e-div-widget-${tag}`,
        status: 'draft',
        unit: 'pcs',
        moq: 10,
        currency: 'USD',
      })
      .select('id, division_id')
      .single();
    expect(prodErr).toBeNull();
    expect(prod!.division_id).toBe(srcDivId);
    tempProductId = prod!.id as string;

    // Verify counts went up by +1 in Moderation (All + Draft), Catalog tree, and Suppliers
    await page.goto('/office/products');
    await waitForHydration(page);
    expect(await readKpiNumber(page, 'moderation-kpis', 'Moderation figures', 'All products')).toBe(baseAll + 1);
    expect(await readKpiNumber(page, 'moderation-kpis', 'Moderation figures', 'Approved / Live')).toBe(baseLive);
    expect(Number((await page.getByTestId('moderation-tab-draft').innerText()).match(/\d+/)?.[0] ?? '-1')).toBe(baseDraft + 1);

    // Filter by Draft tab + temporary supplier in URL/query
    await page.getByTestId('moderation-tab-draft').click();
    await waitForHydration(page);
    await page.getByTestId('moderation-supplier-filter').selectOption(tempSupplierId);
    await waitForHydration(page);
    await expect(page.getByTestId('products-grid')).toContainText(`E2E Division Widget ${tag}`);

    await page.goto('/admin/catalog');
    await waitForHydration(page);
    expect(await readKpiNumber(page, null, 'Catalogue figures', 'Products in the tree')).toBe(baseTree + 1);

    await page.goto('/admin/suppliers');
    await waitForHydration(page);
    expect(await readKpiNumber(page, 'suppliers-kpis', 'Supplier figures', 'Products')).toBe(baseSupProds + 1);

    // Step 3: Switch to Dropshipping ('DS') -> none of the SRC products or suppliers appear
    await selectDivision(page, 'DS');
    await expect(page.getByTestId('suppliers-grid')).not.toContainText(`E2E Division Factory ${tag}`);
    expect(await readKpiNumber(page, 'suppliers-kpis', 'Supplier figures', 'Products')).toBe(0);

    await page.goto('/admin/catalog');
    await waitForHydration(page);
    expect(await readKpiNumber(page, null, 'Catalogue figures', 'Products in the tree')).toBe(0);

    await page.goto('/office/products');
    await waitForHydration(page);
    await expect(page.getByTestId('moderation-ds-notice')).toBeVisible();
    await expect(page.getByTestId('products-grid')).not.toContainText(`E2E Division Widget ${tag}`);
    expect(await readKpiNumber(page, 'moderation-kpis', 'Moderation figures', 'All products')).toBe(0);

    // Step 4: Return to All divisions
    await selectDivision(page, 'all');
  });
});
