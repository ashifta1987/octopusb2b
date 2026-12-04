import { test, expect } from '@playwright/test';
import sharp from 'sharp';
import { adminClient, pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

/**
 * Sourcing → Dropship images, on demand (STAGING ONLY). On a linked product that already has a primary image:
 *  - "Add images from Sourcing" appends the Sourcing photo(s); the existing primary stays first;
 *  - the copied file lives in dropship-media under a random UUID name (no Sourcing path) and carries no EXIF;
 *  - publishing is blocked ("Auto-copied image not yet reviewed…") until a person ticks the brand review;
 *  - a second run adds nothing and says "already present".
 * The product's images and copy rows are restored afterwards.
 */
test.describe.configure({ mode: 'serial' });
let staff: TempStaff | null = null;
let productId = '';
let originalImages: string[] = [];
const PRIMARY = 'https://ydbxqrizjxpduqbgnwxg.supabase.co/storage/v1/object/public/dropship-media/e2e-existing-primary.jpg';

test.beforeAll(async () => {
  await assertStagingOrThrow();
  staff = await createTempStaff('admin');
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    // a linked staging product whose Sourcing item has a photo
    const r = await db.query(`select dp.id, dp.images from dropship_products dp
        join dropship_variants v on v.product_id = dp.id and v.supplier_product_id is not null
        join supplier_products sp on sp.id = v.supplier_product_id join products p on p.id = sp.product_id
       where p.image_url like '%/product-media/%' and dp.status = 'draft'
       order by dp.model_no limit 1`);
    productId = r.rows[0].id;
    originalImages = r.rows[0].images ?? [];
    await db.query(`delete from dropship_image_copies where product_id = $1`, [productId]);
    await db.query(`update dropship_products set images = array[$2] where id = $1`, [productId, PRIMARY]);
  } finally {
    await db.end();
  }
});

test.afterAll(async () => {
  const db = pgClient();
  await db.connect();
  try {
    await db.query(`delete from dropship_image_copies where product_id = $1`, [productId]);
    await db.query(`update dropship_products set images = $2 where id = $1`, [productId, originalImages]);
  } finally {
    await db.end();
  }
  await deleteTempStaff(staff);
});

test('Add images from Sourcing appends, needs a brand review, and is idempotent', async ({ page }) => {
  await staffLogin(page, staff!, `/office/dropship/${productId}`);
  await page.goto(`/office/dropship/${productId}`);
  const section = page.getByTestId('images-section');
  await expect(section.getByTestId('uploaded-image-item')).toHaveCount(1);

  await section.getByTestId('add-images-from-sourcing').click();
  await expect(section.getByTestId('sourcing-images-msg')).toContainText(/Added \d+ image/, { timeout: 60_000 });
  await expect(section.getByTestId('brand-review').first()).toBeVisible();
  await expect(page.getByTestId('publish-checklist-card').first()).toContainText('not yet reviewed for supplier branding');

  const sb = adminClient();
  const { data: prod } = await sb.from('dropship_products').select('images').eq('id', productId).single();
  expect(prod!.images[0]).toBe(PRIMARY);                 // existing primary unchanged, copies appended
  expect(prod!.images.length).toBeGreaterThan(1);
  const copied = prod!.images.slice(1);
  for (const u of copied) {
    expect(u).toMatch(/\/dropship-media\/[0-9a-f-]{36}\.(jpg|png|webp)$/);
    expect(u).not.toContain('product-media');
    const bytes = Buffer.from(await (await fetch(u)).arrayBuffer());
    const meta = await sharp(bytes).metadata();
    expect(meta.exif, 'copied file carries no EXIF').toBeUndefined();
  }
  const { data: copies } = await sb.from('dropship_image_copies').select('entry_point, copied_by, needs_brand_review, source_bucket, source_path, content_hash').eq('product_id', productId);
  expect(copies!.length).toBe(copied.length);
  expect(copies!.every((c) => c.entry_point === 'on_demand' && c.copied_by === staff!.id && c.needs_brand_review && c.source_bucket === 'product-media' && /^[0-9a-f]{64}$/.test(c.content_hash))).toBe(true);

  // second run: nothing new
  await section.getByTestId('add-images-from-sourcing').click();
  await expect(section.getByTestId('sourcing-images-msg')).toContainText('already present', { timeout: 60_000 });
  await expect(section.getByTestId('uploaded-image-item')).toHaveCount(prod!.images.length);

  // the person's tick clears the brand-review blocker
  const ticks = section.getByTestId('brand-review-tick');
  const n = await ticks.count();
  for (let i = 0; i < n; i++) {
    await section.getByTestId('brand-review-tick').first().click();
    await expect(section.getByTestId('brand-review-tick')).toHaveCount(n - i - 1);
  }
  await expect(section.getByTestId('brand-review')).toHaveCount(0);
  await expect(page.getByTestId('publish-checklist-card').first()).not.toContainText('not yet reviewed for supplier branding');
  const { data: after } = await sb.from('dropship_image_copies').select('needs_brand_review, review_cleared_by').eq('product_id', productId);
  expect(after!.every((c) => !c.needs_brand_review && c.review_cleared_by === staff!.id)).toBe(true);
});
