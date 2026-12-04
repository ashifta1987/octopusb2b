import { test, expect } from '@playwright/test';
import { adminClient, pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Dropship ← Sourcing auto-fill (STAGING ONLY). Linking CN-GD-BWJ-F8 on a NEW dropship product fills, with no typing:
 * category Electronics (by category_id), weight 285 g, box size (retail box 6.8 × 6.3 × 17.5 cm — plan decision A),
 * origin CN, HS 8414, a scrubbed title + description and one image (flagged for review). The HS-checked tick, price and
 * status are untouched. Saving as a draft stores the same values; the draft is deleted afterwards.
 */
test.describe.configure({ mode: 'serial' });
let staff: TempStaff | null = null;
let createdId: string | null = null;

test.beforeAll(async () => {
  await assertStagingOrThrow();
  staff = await createTempStaff('admin');
});

test.afterAll(async () => {
  if (createdId) {
    const sb = adminClient();
    const db = pgClient();
    await db.connect();
    await db.query(`delete from dropship_image_copies where product_id = $1`, [createdId]);
    await db.end();
    await sb.from('dropship_routes').delete().eq('product_id', createdId);
    await sb.from('dropship_variants').delete().eq('product_id', createdId);
    await sb.from('dropship_products').delete().eq('id', createdId);
  }
  await deleteTempStaff(staff);
});

test('linking CN-GD-BWJ-F8 fills Tier 1 + Tier 2 with no typing', async ({ page }) => {
  await staffLogin(page, staff!, '/office/dropship/new');
  await page.goto('/office/dropship/new');
  const form = page.getByTestId('dropship-product-form');
  // the bug: a new product used to start as "Adhesives & sealants" and pre-linked to an arbitrary Sourcing item
  await expect(form.getByTestId('input-category')).toHaveValue('');
  await expect(form.getByTestId('input-supplier-product')).toHaveValue('');

  const select = form.getByTestId('input-supplier-product');
  const value = await select.locator('option', { hasText: 'CN-GD-BWJ-F8' }).first().getAttribute('value');
  await select.selectOption(value!);

  await expect(form.getByTestId('input-category')).toHaveText('Electronics');
  await expect(form.getByTestId('category-from-sourcing')).toContainText('From Sourcing');
  await expect(form.getByTestId('input-weight')).toHaveValue('285');
  await expect(form.getByTestId('input-weight')).toBeDisabled();
  await expect(form.getByTestId('input-box-l')).toHaveValue('6.8');
  await expect(form.getByTestId('input-box-w')).toHaveValue('6.3');
  await expect(form.getByTestId('input-box-h')).toHaveValue('17.5');
  await expect(form.getByTestId('t1-box')).toContainText('retail box');
  await expect(form.getByTestId('input-origin-country')).toHaveValue('CN');
  await expect(form.getByTestId('input-hs-code')).toHaveValue('8414');
  await expect(form.getByTestId('input-hs-verified')).not.toBeChecked();  // Tier 3: never ticked for you
  await expect(form.getByTestId('t1-carton')).toContainText('Factory MOQ');

  const title = await form.getByTestId('input-title').inputValue();
  const desc = await form.getByTestId('input-description').inputValue();
  expect(title.length).toBeGreaterThan(10);
  expect(desc.length).toBeGreaterThan(10);
  for (const bad of ['CN-GD-BWJ', 'F8制冷手持风扇', '制冷手持风扇', 'Boweijie', 'Bowejjie']) {
    expect(`${title}\n${desc}`).not.toContain(bad);
  }
  await expect(form.getByTestId('sourcing-item-link')).toHaveText('CN-GD-BWJ-F8');
  await expect(form.locator('[data-testid="images-section"] img')).toHaveCount(1, { timeout: 30_000 });

  await form.getByTestId('save-draft-btn').click();
  await expect(page).toHaveURL(/\/office\/dropship\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  createdId = page.url().split('/').pop()!;

  const sb = adminClient();
  const { data: prod } = await sb.from('dropship_products').select('category, weight_g, dimensions_cm, origin_country, title, description, images, flagged_images, status, min_order_qty, product_price_cents').eq('id', createdId).single();
  expect(prod).toMatchObject({ category: 'Electronics', weight_g: 285, origin_country: 'CN', status: 'draft', min_order_qty: 1, product_price_cents: null });
  expect(prod!.dimensions_cm).toEqual({ l: 6.8, w: 6.3, h: 17.5 });
  expect(prod!.images).toHaveLength(1);
  // the on-link copy is registered at save: entry on_link, copied by the system, waiting for a brand review
  const { data: copies } = await sb.from('dropship_image_copies').select('entry_point, copied_by, needs_brand_review, public_url').eq('product_id', createdId);
  expect(copies).toEqual([{ entry_point: 'on_link', copied_by: null, needs_brand_review: true, public_url: prod!.images[0] }]);
  expect(prod!.images[0]).not.toContain('product-media');

  // remaining blockers: nothing Sourcing already knows
  await expect(page.getByTestId('publish-checklist-card').first()).not.toContainText('or origin missing');
  await expect(page.getByTestId('publish-checklist-card').first()).toContainText('HS code not checked');
  await expect(page.getByTestId('publish-checklist-card').first()).toContainText('not yet reviewed for supplier branding');
});
