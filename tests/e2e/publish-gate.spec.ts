import { test, expect } from '@playwright/test';
import { pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Publish gate = product checks only (migration 307) — STAGING ONLY, read-only. The product editor's checklist shows exactly
 * the five product checks (title/description/images, branding review, supplier, weight/box/origin, HS) and nothing about
 * fees, routes, rate cards or duty — in both trees. While a fee version is active (staging), the "orders cannot be quoted"
 * notice is absent; its condition (no active fee version) is covered by supabase/tests/publish-gate.test.mjs.
 * Shipping › Shipping rates shows route coverage by destination and method.
 * Run: E2E_ODS_PREVIEW=on npx playwright test tests/e2e/publish-gate.spec.ts (and again without the flag)
 */
let staff: TempStaff | null = null;
let pid = '';
test.beforeAll(async () => {
  await assertStagingOrThrow();
  const c = pgClient(); await c.connect();
  try { pid = (await c.query(`select id from dropship_products where model_no = 'DS-000001'`)).rows[0]?.id ?? ''; } finally { await c.end(); }
  staff = await createTempStaff('admin');
});
test.afterAll(async () => { await deleteTempStaff(staff); });

test('product editor: exactly five product checks; no fee / route / duty item; route coverage under Shipping', async ({ page }) => {
  test.setTimeout(120_000);
  test.skip(!pid, 'DS-000001 not on staging');
  await staffLogin(page, staff!, `/office/dropship/${pid}`);
  await page.goto(`/office/dropship/${pid}`);
  const card = page.getByTestId('publish-checklist-card').first();
  await expect(card).toBeVisible();
  const items = card.locator('ul > li');
  const labels = (await items.allInnerTexts()).filter((t) => /Done|Missing/.test(t));
  expect(labels.length, labels.join(' | ')).toBe(5);
  expect(labels.join(' ')).not.toMatch(/fee schedule|Octopus shipping|route|rate card|duty/i);
  expect(new Set(labels).size).toBe(5);
  await expect(page.getByTestId('quote-readiness-notice')).toHaveCount(0);   // staging has an active fee version
  // migration 308: no "Duties and tax" column in the Routes table; one static note under it
  const routes = page.getByTestId('routes-section').first();
  await expect(routes.getByRole('columnheader', { name: /dut/i })).toHaveCount(0);
  await expect(routes.getByTestId('routes-duty-note')).toContainText('included in the shipping price');

  await page.goto('/office/shipping/rates');
  await expect(page.getByTestId('route-coverage')).toBeVisible();
  // migration 308: route coverage has no duty column
  await expect(page.getByTestId('route-coverage').getByRole('columnheader', { name: /dut/i })).toHaveCount(0);
});
