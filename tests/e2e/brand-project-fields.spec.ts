import { test, expect } from '@playwright/test';
import { adminClient, createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { odsPreview } from './helpers/ods';
import { waitForHydration } from './helpers/settled';
import { assertStagingDatabase, assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';
import { localTodayIso } from '../../lib/brand-projects';

/**
 * BUG-3 part c (staging): Make My Brand real fields across wizard (/request/brand), product drawer (/shop/products/[slug]),
 * and buyer brand page (/account/brand) in both classic and ODS (E2E_ODS_PREVIEW=on) themes.
 */
test.describe.configure({ mode: 'serial' });

let classicCust: TempCustomer | null = null;
let odsCust: TempCustomer | null = null;
let productSlug = '';
const createdIds: string[] = [];
const uploadedLogos: string[] = [];

const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');

function futureIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return localTodayIso(d);
}
function pastIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return localTodayIso(d);
}
function fmtExpectedDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d} ${months[m - 1]} ${y}`;
}

test.beforeAll(async () => {
  await assertStagingOrThrow();
  classicCust = await createTempCustomer('bug3c-classic');
  odsCust = await createTempCustomer('bug3c-ods');
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    const p = (
      await db.query(
        `select p.slug from products p join suppliers s on s.id = p.supplier_id
          where p.status = 'live' and p.archived_at is null and p.image_url is not null and s.verified and s.archived_at is null
          order by p.featured desc, p.created_at desc limit 1`,
      )
    ).rows[0] as { slug: string } | undefined;
    if (!p?.slug) throw new Error('no live verified product on staging');
    productSlug = p.slug;
  } finally {
    await db.end();
  }
});

test.afterAll(async () => {
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    const orgIds = [classicCust?.orgId, odsCust?.orgId].filter(Boolean) as string[];
    if (orgIds.length) {
      const rows = (await db.query(`select id, logo_paths from brand_projects where org_id = any($1::uuid[])`, [orgIds])).rows as {
        id: string;
        logo_paths: string[] | null;
      }[];
      const allLogos = [...new Set([...uploadedLogos, ...rows.flatMap((r) => r.logo_paths ?? [])])];
      if (allLogos.length) await adminClient().storage.from('brand-logos').remove(allLogos);
      await db.query(`delete from notifications where org_id = any($1::uuid[])`, [orgIds]);
      await db.query(`delete from brand_projects where org_id = any($1::uuid[])`, [orgIds]);
    }
  } finally {
    await db.end();
  }
  await purgeTestOrgs(
    [classicCust?.orgId, odsCust?.orgId].filter(Boolean) as string[],
    [classicCust?.id, odsCust?.id].filter(Boolean) as string[],
  );
});

test('classic wizard refuses missing required fields & past date, submits and shows all 5 fields on /account/brand', async ({ page, context }) => {
  await odsPreview(context, 'off');
  await customerLogin(page, classicCust!, '/request/brand');
  await page.goto('/request/brand');
  await waitForHydration(page);
  const w = page.getByTestId('brand-wizard');

  // Step 0
  await w.getByTestId('brand-products').locator('label').first().click();
  await w.getByRole('button', { name: 'UAE', exact: true }).click();
  await w.getByTestId('brand-next').click();

  // Step 1: missing brand name + artwork route blocks Next
  const today = localTodayIso();
  const yesterday = pastIso(2);
  const targetDate = futureIso(14);

  const dateInput = w.locator('#mb-needed-by');
  await expect(dateInput).toHaveAttribute('min', today);

  await w.locator('input[name="method"][value="pad"]').check();
  await w.locator('input[name="packaging"][value="colour_box"]').check();
  await page.locator('#mb-logo').setInputFiles({ name: 'classic-logo.svg', mimeType: 'image/svg+xml', buffer: SVG });
  await expect(w.getByText('classic-logo.svg')).toBeVisible();

  await expect(w.getByTestId('brand-next')).toBeDisabled();
  await expect(w.getByTestId('next-reason')).toContainText('brand name');
  await expect(w.getByTestId('next-reason')).toContainText('artwork route');

  // Brand name set, still missing artwork route -> still refused
  await w.locator('#mb-brand-name').fill('Classic Brand Studio');
  await expect(w.getByTestId('brand-next')).toBeDisabled();
  await expect(w.getByTestId('next-reason')).toContainText('artwork route');

  // Artwork route chosen, test past needed-by rejection
  await w.locator('input[name="artworkRoute"][value="send_ready"]').check();
  await dateInput.fill(yesterday);
  await expect(w.getByText('You cannot submit a request for a date in the past.', { exact: true })).toBeVisible();
  await expect(w.getByTestId('brand-next')).toBeDisabled();

  // Fix date to future, select carriers & colourway, continue
  await dateInput.fill(targetDate);
  await w.getByTestId('brand-carriers').getByRole('checkbox', { name: 'Product print' }).check();
  await w.getByTestId('brand-carriers').getByRole('checkbox', { name: 'Retail box' }).check();
  await w.locator('#mb-col').fill('Pantone 2945 C');
  await expect(w.getByTestId('brand-next')).toBeEnabled();
  await w.getByTestId('brand-next').click();

  // Step 2
  await w.locator('input[name="dest"][value="warehouse"]').check();
  await w.getByRole('button', { name: 'Shopify', exact: true }).click();
  await expect(w.getByTestId('brand-summary')).toContainText('Classic Brand Studio');
  await expect(w.getByTestId('brand-summary')).toContainText('Send print-ready artwork');
  await w.getByTestId('brand-send').click();

  await expect(page.getByTestId('brand-success')).toBeVisible({ timeout: 30_000 });
  const ref = await page.getByTestId('brand-ref').innerText();
  expect(ref).toMatch(/^MB-\d{4,}$/);

  // Open classic buyer brand page and verify all 5 fields
  await page.getByRole('link', { name: 'Open my brand project' }).click();
  const card = page.locator(`[id="${ref}"]`);
  await expect(card).toBeVisible();
  await expect(card).toContainText('Classic Brand Studio');
  await expect(card).toContainText(fmtExpectedDate(targetDate));
  await expect(card).toContainText('Send print-ready artwork');
  await expect(card).toContainText('Product print, Retail box');
  await expect(card).toContainText('Pantone 2945 C');

  const { data: bp } = await adminClient().from('brand_projects').select('id, logo_paths').eq('ref', ref).single();
  if (bp?.id) createdIds.push(bp.id as string);
  if (bp?.logo_paths) uploadedLogos.push(...(bp.logo_paths as string[]));
});

test('ODS wizard & buyer brand page: validation, submission, past needed-by rendered as-is, and product drawer real columns', async ({ page, context }) => {
  test.setTimeout(120_000);
  await odsPreview(context, 'on');
  await customerLogin(page, odsCust!, '/request/brand');
  await page.goto('/request/brand');
  await waitForHydration(page);
  const w = page.getByTestId('brand-wizard');

  // Step 0
  await w.getByTestId('brand-products').locator('label').first().click();
  await w.getByRole('button', { name: 'UAE', exact: true }).click();
  await w.getByTestId('brand-next').click();

  const today = localTodayIso();
  const yesterday = pastIso(2);
  const targetDate = futureIso(21);

  const dateInput = w.locator('#mb-needed-by');
  await expect(dateInput).toHaveAttribute('min', today);

  await w.locator('input[name="method"][value="laser"]').check();
  await w.locator('input[name="packaging"][value="gift_box"]').check();
  await page.locator('#mb-logo').setInputFiles({ name: 'ods-logo.svg', mimeType: 'image/svg+xml', buffer: SVG });
  await expect(w.getByText('ods-logo.svg')).toBeVisible();

  await expect(w.getByTestId('brand-next')).toBeDisabled();
  await w.locator('#mb-brand-name').fill('ODS Atelier');
  await expect(w.getByTestId('brand-next')).toBeDisabled();
  await w.locator('input[name="artworkRoute"][value="design_for_me"]').check();

  await dateInput.fill(yesterday);
  await expect(w.getByText('You cannot submit a request for a date in the past.', { exact: true })).toBeVisible();
  await expect(w.getByTestId('brand-next')).toBeDisabled();

  await dateInput.fill(targetDate);
  await w.getByTestId('brand-carriers').getByRole('checkbox', { name: 'Manual' }).check();
  await w.getByTestId('brand-carriers').getByRole('checkbox', { name: 'Barcode / EAN' }).check();
  await w.locator('#mb-col').fill('#1A174A Matte');
  await w.getByTestId('brand-next').click();

  await w.locator('input[name="dest"][value="bulk"]').check();
  await w.locator('#mb-country').selectOption('AE');
  await w.getByRole('button', { name: 'Not yet', exact: true }).click();
  await w.getByTestId('brand-send').click();

  await expect(page.getByTestId('brand-success')).toBeVisible({ timeout: 30_000 });
  const ref = await page.getByTestId('brand-ref').innerText();

  // ODS /account/brand
  await page.getByRole('link', { name: 'Open my brand project' }).click();
  await waitForHydration(page);
  const card = page.locator(`[id="${ref}"]`);
  await expect(card).toBeVisible();
  await expect(card).toContainText('ODS Atelier');
  await expect(card).toContainText(fmtExpectedDate(targetDate));
  await expect(card).toContainText('Design it for me');
  await expect(card).toContainText('Manual, Barcode / EAN');
  await expect(card).toContainText('#1A174A Matte');

  // Verify earlier-than-today needed_by renders as-is without auto-fixing (both ODS & classic)
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    await db.query(`update brand_projects set needed_by = '2025-05-10' where ref = $1`, [ref]);
  } finally {
    await db.end();
  }
  await page.reload();
  await expect(page.locator(`[id="${ref}"]`)).toContainText('10 May 2025');
  await odsPreview(context, 'off');
  await page.reload();
  await expect(page.locator(`[id="${ref}"]`)).toContainText('10 May 2025');

  // Product-page brand drawer sends real keys + keeps note lines + sets min = today
  await odsPreview(context, 'on');
  await page.goto(`/shop/products/${productSlug}`);
  await waitForHydration(page);
  await page.getByTestId('path-card-brand').click();
  const drawer = page.getByTestId('drawer-brand');
  await expect(drawer).toBeVisible();
  const dDate = drawer.locator('input[name="neededBy"]');
  await expect(dDate).toHaveAttribute('min', today);

  await drawer.locator('input[name="brandName"]').fill('Drawer Brand Co');
  await dDate.fill(yesterday);
  await page.getByTestId('brand-submit').click();
  await expect(drawer).toContainText('You cannot submit a request for a date in the past.');

  const dTarget = futureIso(7);
  await dDate.fill(dTarget);
  await drawer.getByRole('checkbox', { name: 'Retail box' }).check();
  await drawer.getByPlaceholder('Pantone code or finish').fill('Olive 5763 C');
  await drawer.locator('input[name="artworkRoute"]').nth(2).check();
  await page.getByTestId('brand-submit').click();
  await expect(page.getByTestId('brand-done')).toBeVisible({ timeout: 25_000 });
  const doneText = await page.getByTestId('brand-done').innerText();
  const drawerRef = doneText.match(/MB-\d{4,}/)?.[0];
  expect(drawerRef).toBeTruthy();

  const db2 = pgClient();
  await db2.connect();
  try {
    await assertStagingDatabase(db2);
    const r = (
      await db2.query(
        `select brand_name, to_char(needed_by, 'YYYY-MM-DD') needed_by, artwork_route, brand_carriers, colours, note
           from brand_projects where ref = $1`,
        [drawerRef],
      )
    ).rows[0] as { brand_name: string; needed_by: string; artwork_route: string; brand_carriers: string[]; colours: string; note: string };
    expect(r.brand_name).toBe('Drawer Brand Co');
    expect(r.needed_by).toBe(dTarget);
    expect(r.artwork_route).toBe('logo_only');
    expect(r.brand_carriers).toContain('Retail box');
    expect(r.colours).toBe('Olive 5763 C');
    expect(r.note).toContain('Brand: Drawer Brand Co');
    expect(r.note).toContain(`Needed by: ${dTarget}`);
  } finally {
    await db2.end();
  }
});
