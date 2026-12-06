import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { adminClient } from './helpers/customer';
import { expect, installHydrationWait, test } from './helpers/settled';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * T7 E2E · Dropshipping > Import products ("Or: from a Sourcing item")
 *  - Verifies page-based pagination (25 per page, Previous/Next, "Showing x–y of N", URL ?page=)
 *    across >25 candidates so items outside the first 25 are reachable and importable;
 *  - Verifies server-side search by product title and Sourcing model number (URL ?q=),
 *    escaped ILIKE wildcards (%, _, \), filtered count ("Showing x–y of N" + ODS KPI strip),
 *    and Clear back to full list;
 *  - Verifies importing a candidate from outside the first 25 creates a draft Dropship product;
 *  - Verifies auth boundary stays unchanged (Support redirected to /forbidden) and axe passes @1280 & @390.
 * Run classic: pnpm exec playwright test tests/e2e/ds-sourcing-picker.spec.ts
 * Run ODS:     E2E_ODS_PREVIEW=on pnpm exec playwright test tests/e2e/ds-sourcing-picker.spec.ts
 */

const SEED_COUNT = 30;
let dsStaff: TempStaff | null = null;
let supStaff: TempStaff | null = null;
let seededSupplierId: string | null = null;
let seededProducts: { id: string; itemId: string; skuNorm: string; externalId: string; title: string }[] = [];
let baselineCandidateCount = 0;
const createdDropshipIds: string[] = [];
const tag = `T7E2E${Date.now().toString(36).toUpperCase()}`;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await assertStagingOrThrow();
  const admin = adminClient();
  const { data: env } = await admin
    .from('site_settings')
    .select('value')
    .eq('key', 'app_environment')
    .maybeSingle();
  if (env?.value !== 'staging') throw new Error('staging only');

  const { data: baseList, error: baseErr } = await admin.rpc('list_sourcing_candidates_for_dropship_page', {
    p_q: null,
    p_limit: 1,
    p_offset: 0,
  });
  if (baseErr) throw new Error(`RPC baseline check failed: ${baseErr.message}`);
  baselineCandidateCount = Number((baseList as { total_count?: number | string }[] | null)?.[0]?.total_count ?? 0);

  dsStaff = await createTempStaff('operations');
  const { data: dsDiv } = await admin.from('divisions').select('id').eq('code', 'DS').single();
  await admin
    .from('division_members')
    .upsert({ user_id: dsStaff.id, division_id: dsDiv!.id, role: 'staff' });
  supStaff = await createTempStaff('support');

  const { data: firstCat } = await admin
    .from('categories')
    .select('id')
    .eq('active', true)
    .eq('level', 1)
    .limit(1)
    .single();

  // ZZZ- supplier code sorts after existing staging suppliers so seeded items sit strictly beyond page 1.
  const { data: sup, error: supErr } = await admin
    .from('suppliers')
    .insert({
      code: `ZZZ-${tag}`,
      legal_name: `ZZZ ${tag} Synthetic Supplier`,
      country: 'CN',
      verified: true,
    })
    .select('id')
    .single();
  if (supErr || !sup) throw new Error(`seed supplier: ${supErr?.message}`);
  seededSupplierId = String(sup.id);

  const productInserts = Array.from({ length: SEED_COUNT }, (_, idx) => {
    const n = idx + 1;
    const pad = String(n).padStart(2, '0');
    const externalId =
      n === 28
        ? `${tag}-PCT-28`
        : n === 29
          ? `${tag}-UND_29`
          : n === 30
            ? `${tag}-BSL-30`
            : `${tag}-SKU-${pad}`;
    const title =
      n === 28
        ? `${tag} 100% Linen Lamp`
        : n === 29
          ? `${tag} Eco_Friendly Vase`
          : n === 30
            ? `${tag} Path\\Check Tray`
            : `${tag} Picker Candidate ${pad}`;
    return {
      external_id: externalId,
      slug: `${tag.toLowerCase()}-${pad}`,
      title,
      description: `Synthetic sourcing candidate ${pad} for T7 picker test.`,
      supplier_id: seededSupplierId,
      category_id: firstCat!.id,
      status: 'draft',
      unit: 'pcs',
      moq: 5,
      currency: 'USD',
      min_price_cents: 600,
      is_seed: true,
    };
  });

  const { data: prodRows, error: prodErr } = await admin
    .from('products')
    .insert(productInserts)
    .select('id, item_id, external_id, sku_norm, title');
  if (prodErr || !prodRows) throw new Error(`seed products: ${prodErr?.message}`);

  seededProducts = prodRows.map((p) => ({
    id: String(p.id),
    itemId: String(p.item_id),
    externalId: String(p.external_id),
    skuNorm: String(p.sku_norm ?? p.external_id),
    title: String(p.title),
  }));

  const { error: spErr } = await admin.from('supplier_products').insert(
    seededProducts.map((p) => ({
      supplier_id: seededSupplierId,
      product_id: p.id,
      status: 'quoted',
      is_preferred: true,
    })),
  );
  if (spErr) throw new Error(`seed supplier_products: ${spErr.message}`);

  const { error: costErr } = await admin.from('product_costs').upsert(
    seededProducts.map((p) => ({
      product_id: p.id,
      supplier_cost_cents: 450,
    })),
  );
  if (costErr) throw new Error(`seed product_costs: ${costErr.message}`);
});

test.afterAll(async () => {
  const admin = adminClient();
  if (createdDropshipIds.length > 0) {
    await admin.from('dropship_products').delete().in('id', createdDropshipIds);
  }
  if (dsStaff) {
    await admin.from('dropship_import_jobs').delete().eq('created_by', dsStaff.id);
  }
  if (seededProducts.length > 0) {
    const prodIds = seededProducts.map((p) => p.id);
    const itemIds = seededProducts.map((p) => p.itemId);
    const skuNorms = seededProducts.map((p) => p.skuNorm);
    await admin.from('product_costs').delete().in('product_id', prodIds);
    await admin.from('products').delete().in('id', prodIds);
    await admin.from('sku_reservations').delete().in('sku_norm', skuNorms);
    await admin.from('item_master').delete().in('id', itemIds);
  }
  if (seededSupplierId) {
    await admin.from('suppliers').delete().eq('id', seededSupplierId);
  }
  await deleteTempStaff(dsStaff);
  await deleteTempStaff(supStaff);
});

async function checkAxe(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    serious,
    `${label} axe violations: ${JSON.stringify(serious.map((v) => ({ id: v.id, impact: v.impact, help: v.help })))}`,
  ).toEqual([]);
}

test('pagination, server-side search (title, model no., escaped ILIKE), filtered count, and import outside page 1', async ({
  browser,
}) => {
  const expectedTotal = baselineCandidateCount + SEED_COUNT;
  const lastPage = Math.ceil(expectedTotal / 25);
  const lastFrom = (lastPage - 1) * 25 + 1;

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 } });
  const page = installHydrationWait(await ctx.newPage());
  await staffLogin(page, dsStaff!, '/office/dropship/import');
  await page.goto('/office/dropship/import');

  await expect(page.getByTestId('dropship-csv-import')).toBeVisible();
  const section = page.getByTestId('sourcing-import-section');
  await expect(section).toBeVisible();

  // Page 1 renders 25 rows while reporting full candidate count
  await expect(section.getByTestId('sourcing-candidate-row')).toHaveCount(25);
  await expect(page.getByTestId('sourcing-count-summary')).toContainText(`Showing 1–25 of ${expectedTotal}`);
  await expect(page.getByTestId('sourcing-pagination')).toContainText(`Showing 1–25 of ${expectedTotal}`);
  await expect(page.getByTestId('sourcing-page-prev')).toBeDisabled();
  await expect(page.getByTestId('sourcing-page-next')).toBeEnabled();

  if (process.env.E2E_ODS_PREVIEW === 'on') {
    const kpiGroup = page.getByRole('group', { name: 'Import workspace summary' });
    await expect(kpiGroup).toContainText(String(expectedTotal));
  }

  await checkAxe(page, 'import picker desktop @1280');

  // Seeded ZZZ items are outside the first 25
  await expect(section.getByTestId('sourcing-candidate-row').filter({ hasText: `${tag}-SKU-15` })).toHaveCount(0);

  // Navigate to Page 2 via Next -> URL updates (?page=2), rows 26–50 shown, Previous enabled
  await page.getByTestId('sourcing-page-next').click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByTestId('sourcing-count-summary')).toContainText(`Showing 26–50 of ${expectedTotal}`);
  await expect(section.getByTestId('sourcing-candidate-row')).toHaveCount(25);
  await expect(page.getByTestId('sourcing-page-prev')).toBeEnabled();

  // Navigate to last page -> reaches seeded ZZZ candidates outside page 1
  await page.goto(`/office/dropship/import?page=${lastPage}#sourcing-items-table`);
  await expect(page.getByTestId('sourcing-count-summary')).toContainText(
    `Showing ${lastFrom}–${expectedTotal} of ${expectedTotal}`,
  );
  await expect(section.getByTestId('sourcing-candidate-row').filter({ hasText: tag }).first()).toBeVisible();
  await expect(page.getByTestId('sourcing-page-next')).toBeDisabled();

  // Previous returns to previous page
  await page.getByTestId('sourcing-page-prev').click();
  await expect(page).toHaveURL(new RegExp(`page=${lastPage - 1}`));

  // Server-side search by title matching all 30 seeded items -> paginated (25 on p1, 5 on p2), count reflects filter
  await page.getByTestId('sourcing-search-input').fill(tag);
  await page.getByTestId('sourcing-search-submit').click();
  await expect(page).toHaveURL(new RegExp(`q=${tag}`));
  await expect(page.getByTestId('sourcing-count-summary')).toContainText(`Showing 1–25 of ${SEED_COUNT}`);
  await expect(section.getByTestId('sourcing-candidate-row')).toHaveCount(25);
  if (process.env.E2E_ODS_PREVIEW === 'on') {
    const kpiGroup = page.getByRole('group', { name: 'Import workspace summary' });
    await expect(kpiGroup).toContainText(String(SEED_COUNT));
  }

  await page.getByTestId('sourcing-page-next').click();
  await expect(page).toHaveURL(new RegExp(`q=${tag}.*page=2|page=2.*q=${tag}`));
  await expect(page.getByTestId('sourcing-count-summary')).toContainText(`Showing 26–${SEED_COUNT} of ${SEED_COUNT}`);
  await expect(section.getByTestId('sourcing-candidate-row')).toHaveCount(SEED_COUNT - 25);

  // Escaped ILIKE wildcards: '%' matches only the 100% title, '_' matches only the UND_29 SKU, '\' matches Path\Check
  await page.getByTestId('sourcing-search-input').fill(`${tag} 100%`);
  await page.getByTestId('sourcing-search-submit').click();
  await expect(page.getByTestId('sourcing-count-summary')).toContainText('Showing 1–1 of 1');
  await expect(section.getByTestId('sourcing-candidate-row')).toHaveCount(1);
  await expect(section.getByTestId('sourcing-candidate-row').first()).toContainText(`${tag} 100% Linen Lamp`);

  await page.getByTestId('sourcing-search-input').fill(`${tag}-UND_`);
  await page.getByTestId('sourcing-search-submit').click();
  await expect(page.getByTestId('sourcing-count-summary')).toContainText('Showing 1–1 of 1');
  await expect(section.getByTestId('sourcing-candidate-row').first()).toContainText(`${tag}-UND_29`);

  await page.getByTestId('sourcing-search-input').fill(`${tag} Path\\`);
  await page.getByTestId('sourcing-search-submit').click();
  await expect(page.getByTestId('sourcing-count-summary')).toContainText('Showing 1–1 of 1');
  await expect(section.getByTestId('sourcing-candidate-row').first()).toContainText(`${tag} Path\\Check Tray`);

  // No-match empty state
  await page.getByTestId('sourcing-search-input').fill(`${tag}-NO-SUCH-ITEM-999`);
  await page.getByTestId('sourcing-search-submit').click();
  await expect(page.getByTestId('sourcing-count-summary')).toContainText('0 matching');
  await expect(page.getByTestId('sourcing-empty-state')).toBeVisible();

  // Clear resets back to unfiltered page 1
  await page.getByTestId('sourcing-search-clear').click();
  await expect(page).not.toHaveURL(/[?&]q=/);
  await expect(page.getByTestId('sourcing-count-summary')).toContainText(`Showing 1–25 of ${expectedTotal}`);

  // Mobile layout check (390px) + axe
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAxe(page, 'import picker phone @390');
  await page.setViewportSize({ width: 1280, height: 950 });

  // Search for a candidate outside the first 25 by Sourcing model number and import it cleanly
  const targetSku = `${tag}-SKU-18`;
  await page.getByTestId('sourcing-search-input').fill(targetSku);
  await page.getByTestId('sourcing-search-submit').click();
  await expect(page.getByTestId('sourcing-count-summary')).toContainText('Showing 1–1 of 1');
  const row = section.getByTestId('sourcing-candidate-row').filter({ hasText: targetSku });
  await expect(row).toHaveCount(1);
  await row.getByTestId('create-from-sourcing-btn').click();

  await page.waitForURL(/\/office\/dropship\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const createdId = page.url().split('/').pop()!;
  createdDropshipIds.push(createdId);
  await expect(page.getByTestId('dropship-product-form')).toBeVisible();
  await expect(page.getByTestId('input-model-no')).toContainText(/DS-\d{6}/);

  await ctx.close();
});

test('auth guard unchanged: Support (!canEdit) is redirected to /forbidden even with search params', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = installHydrationWait(await ctx.newPage());
  await staffLogin(page, supStaff!, '/office/dropship');
  await page.goto('/office/dropship/import?q=test&page=2');
  await expect(page).toHaveURL(/\/forbidden/);
  await ctx.close();
});
