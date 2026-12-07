import { test, expect } from '@playwright/test';
import { pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Fee versions for a one-person team (STAGING ONLY). A temp owner (admin) proposes the SAME amounts as the version now active
 * (so staging prices don't move), proposes them again → refused with a link to the waiting one, then approves it with the
 * owner override and a reason → active, and the history shows "Owner override" with the reason.
 * Leaves on staging: one new active fee version with unchanged amounts (the previous one superseded) — by design of the test.
 */
let staff: TempStaff | null = null;
test.beforeAll(async () => { await assertStagingOrThrow(); staff = await createTempStaff('admin'); });
test.afterAll(async () => {
  // the temp owner's own leftover pending proposals (if a step failed) are withdrawn so the next run starts clean
  const db = pgClient(); await db.connect();
  try {
    await db.query(`select set_config('octopus.allow_fee_version_transition', 'true', false)`);
    await db.query(`update fee_versions set status = 'withdrawn', note = coalesce(note, '') || ' e2e cleanup' where status = 'pending_approval' and proposed_by = $1`, [staff?.id]);
  } finally { await db.end(); }
  await deleteTempStaff(staff);
});

test('duplicate proposal refused with a link; owner override activates and is shown as an override', async ({ page }) => {
  test.setTimeout(120_000);
  await staffLogin(page, staff!, '/office/warehouse/fees');
  await page.goto('/office/warehouse/fees');
  const form = page.getByTestId('propose-fee-form');
  await form.locator('input[name="note"]').fill('E2E owner override check (amounts unchanged)');
  await page.getByTestId('propose-fee-submit').click();
  await expect(page.getByTestId('fees-msg')).toContainText('Proposed');
  const db = pgClient(); await db.connect();
  const mine = (await db.query(`select id, version from fee_versions where proposed_by = $1 and status = 'pending_approval'`, [staff!.id])).rows[0];
  await db.end();
  expect(mine).toBeTruthy();

  await page.reload();
  await page.getByTestId('propose-fee-form').locator('input[name="note"]').fill('again');
  await page.getByTestId('propose-fee-submit').click();
  await expect(page.getByTestId('propose-duplicate')).toContainText('already waiting');
  await expect(page.getByTestId('propose-duplicate').getByRole('link')).toHaveAttribute('href', `#pending-fee-${mine.version}`);

  await expect(page.getByTestId(`approve-fee-${mine.version}`)).toBeDisabled();
  await page.getByTestId(`owner-approve-fee-${mine.version}`).click();
  await page.getByTestId('owner-override-reason').fill('E2E: only one approver on staging for this check');
  await page.getByTestId('owner-override-submit').click();
  await expect(page.getByTestId('fees-msg')).toContainText('approved as owner');
  await page.reload();
  await expect(page.getByTestId(`fee-approval-${mine.version}`)).toContainText('Owner override');
  await expect(page.getByTestId(`fee-approval-${mine.version}`)).toContainText('only one approver on staging');
});
