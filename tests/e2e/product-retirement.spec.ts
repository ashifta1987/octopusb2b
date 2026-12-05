import { test, expect } from '@playwright/test';
import { pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Product retirement (STAGING ONLY). Uses ONE reusable fixture product ("E2E retirement fixture") with 3 units on hand
 * in FS-01 — it can never be hard-deleted once it has stock history, so it is reused across runs instead of piling up.
 * Pause is one click; the archive dialog with stock on hand shows the stock warning, makes "Pause instead" the primary
 * action and refuses to archive without a typed reason; archiving with a reason leaves the stock exactly as it was.
 */
const TITLE = 'E2E retirement fixture';
let staff: TempStaff | null = null;
let product: { id: string; item: string } | null = null;

async function db<T>(f: (c: ReturnType<typeof pgClient>) => Promise<T>): Promise<T> {
  const c = pgClient();
  await c.connect();
  try { return await f(c); } finally { await c.end(); }
}
const onHand = () => db(async (c) => Number((await c.query(`select coalesce(sum(on_hand_qty), 0) n from warehouse_stock where item_id = $1`, [product!.item])).rows[0].n));

test.beforeAll(async () => {
  await assertStagingOrThrow();
  staff = await createTempStaff('admin');
  product = await db(async (c) => {
    let p = (await c.query(`select dp.id, dv.item_id item from dropship_products dp join dropship_variants dv on dv.product_id = dp.id where dp.title = $1 limit 1`, [TITLE])).rows[0];
    if (!p) {
      const id = (await c.query(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status) values ($1, 'Test fixture for the retirement e2e — never published.', 'Electronics', 'own_warehouse', 'fast_ship', 'draft') returning id`, [TITLE])).rows[0].id;
      const item = (await c.query(`insert into dropship_variants (product_id, options) values ($1, '{}'::jsonb) returning item_id`, [id])).rows[0].item_id;
      p = { id, item };
    }
    // service-role session: the publish gate does not run, so the fixture can be set active directly
    await c.query(`update dropship_products set status = 'draft' where id = $1 and status = 'archived'`, [p.id]);   // archived → draft only
    await c.query(`update dropship_products set status = 'active' where id = $1`, [p.id]);
    const have = Number((await c.query(`select coalesce(sum(on_hand_qty), 0) n from warehouse_stock where item_id = $1 and warehouse_id = 'FS-01'`, [p.item])).rows[0].n);
    if (have < 3) {
      await c.query('begin');
      await c.query(`select set_config('octopus.wh_internal', 'true', true)`);
      await c.query(`select record_warehouse_stock_movement($1, 'inbound', $2, 'e2e retirement fixture', 'FS-01', null)`, [p.item, 3 - have]);
      await c.query('commit');
    }
    return p;
  });
});
test.afterAll(async () => { await deleteTempStaff(staff); });

test('Pause is one click; archive with stock needs a reason, offers Pause instead first, and never touches stock', async ({ page }) => {
  test.setTimeout(120_000);
  page.on('console', (m) => { if (m.type() === 'error') console.log('[browser error]', m.text().slice(0, 600)); });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 600)));
  const before = await onHand();
  expect(before).toBeGreaterThanOrEqual(3);
  await staffLogin(page, staff!, `/office/dropship/${product!.id}`);
  await page.goto(`/office/dropship/${product!.id}`);
  const controls = page.getByTestId('retirement-controls');

  await controls.getByTestId('pause-btn').click();
  await expect(controls.getByTestId('retirement-msg')).toContainText('Paused');
  await expect(controls.getByTestId('resume-btn')).toBeVisible();
  await expect(controls.getByTestId('retirement-runbook')).toContainText(`On hand ${before}`);
  await expect(controls.getByTestId('delete-btn')).toBeDisabled();
  await expect(controls.getByTestId('delete-why')).toContainText("Can't delete");
  expect(await onHand()).toBe(before);

  await controls.getByTestId('archive-btn').click();
  const dialog = page.getByTestId('archive-dialog');
  await expect(dialog.getByTestId('archive-stock-warning')).toBeVisible();
  await expect(dialog.getByTestId('archive-pause-instead')).toHaveClass(/ds-btn-primary/);
  await expect(dialog.getByTestId('archive-confirm')).toBeDisabled();       // no reason typed yet
  await dialog.getByTestId('archive-reason').fill('E2E: end of line, selling the rest through the 3PL');
  await expect(dialog.getByTestId('archive-confirm')).toBeEnabled();
  await dialog.getByTestId('archive-confirm').click();
  await expect(dialog.getByTestId('archive-results')).toContainText('archived (any stock stays in Warehouse OS)');

  const row = await db(async (c) => (await c.query(`select status::text, archive_reason, archived_by from dropship_products where id = $1`, [product!.id])).rows[0]);
  expect(row).toMatchObject({ status: 'archived', archive_reason: 'E2E: end of line, selling the rest through the 3PL', archived_by: staff!.id });
  expect(await onHand()).toBe(before);                                      // catalogue change wrote no stock

  // the archived product's units are still there to dispose of in Warehouse OS
  await page.goto('/office/warehouse/disposals');
  const form = page.getByTestId('wh-disposal-form');
  await expect(form).toBeVisible();
  await form.getByTestId('dsp-product').fill('E2E retirement');
  await expect(form.getByRole('list', { name: 'Products' })).toContainText(TITLE);
});
