import { test, expect } from '@playwright/test';
import { pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * HS tariff check inherited from the item master (STAGING ONLY, read-only). Picks, from staging data:
 *  - a dropship product whose code is checked on its item master → the editor shows "Confirmed on the item master by …"
 *    instead of the tick box, and the checklist's HS item passes;
 *  - a dropship product whose code differs from its Sourcing item → the tick box stays, with the local-override note.
 */
let staff: TempStaff | null = null;
let attested: { id: string } | null = null;
let override: { id: string } | null = null;
test.beforeAll(async () => {
  await assertStagingOrThrow();
  staff = await createTempStaff('admin');
  const db = pgClient(); await db.connect();
  try {
    const rows = (await db.query(`select dp.id, (ds_hs_attestation(dv.id) ->> 'state') st, (ds_hs_attestation(dv.id) ->> 'local_override') lo,
              (ds_hs_attestation(dv.id) ->> 'shared_item') sh
       from dropship_products dp join dropship_variants dv on dv.product_id = dp.id order by dp.model_no`)).rows as { id: string; st: string; lo: string; sh: string }[];
    // the common case: the variant shares the Sourcing item's record (the code on screen is that record's code)
    attested = rows.find((r) => (r.st === 'confirmed' || r.st === 'inherited') && r.sh === 'true') ?? null;
    override = rows.find((r) => r.st === 'needed' && r.lo === 'true') ?? null;
  } finally { await db.end(); }
});
test.afterAll(async () => { await deleteTempStaff(staff); });

test('a code checked on the item master: no second tick, names who and when', async ({ page }) => {
  test.skip(!attested, 'no checked product on staging');
  await staffLogin(page, staff!, `/office/dropship/${attested!.id}`);
  await page.goto(`/office/dropship/${attested!.id}`);
  await expect(page.locator('main:visible').getByTestId('hs-attested')).toContainText(/Confirmed on the item master|Checked against the tariff for this product/);
  await expect(page.locator('main:visible').getByTestId('hs-attested')).toContainText(/ on \d{2} \w{3} \d{4}/);
  await expect(page.locator('main:visible').getByTestId('input-hs-verified')).toHaveCount(0);
});

test('a locally different code keeps its own tick box and says why', async ({ page }) => {
  test.skip(!override, 'no overridden product on staging');
  await staffLogin(page, staff!, `/office/dropship/${override!.id}`);
  await page.goto(`/office/dropship/${override!.id}`);
  await expect(page.locator('main:visible').getByTestId('input-hs-verified')).toBeVisible();
  await expect(page.locator('main:visible').getByTestId('hs-source-note')).toContainText('differs from its Sourcing item');
});
