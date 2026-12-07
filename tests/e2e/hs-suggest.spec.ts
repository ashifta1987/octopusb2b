import { test, expect } from '@playwright/test';
import { adminClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * AI-suggested HS codes (STAGING ONLY, real model call). A new product linked to the handheld fan CN-GD-BWJ-F8 (ABS,
 * 4000mAh, 285 g, with its photo): "Suggest codes" returns candidate cards with tariff text from the HS table, reasons,
 * confidences and distinguishing questions; "Use this code" fills the HS field only and the attestation stays unticked.
 * The product is not saved; the suggestion run stays as an audit row.
 */
let staff: TempStaff | null = null;
test.beforeAll(async () => { await assertStagingOrThrow(); staff = await createTempStaff('admin'); });
test.afterAll(async () => { await deleteTempStaff(staff); });

test('Suggest codes on the handheld fan → candidates; Use this code fills hs_code, never the tick', async ({ page }) => {
  test.setTimeout(120_000);
  await staffLogin(page, staff!, '/office/dropship/new');
  await page.goto('/office/dropship/new');
  const form = page.getByTestId('dropship-product-form');
  const select = form.getByTestId('input-supplier-product');
  await select.selectOption((await select.locator('option', { hasText: 'CN-GD-BWJ-F8' }).first().getAttribute('value'))!);
  await expect(form.getByTestId('input-weight')).toHaveValue('285');
  await expect(form.getByTestId('t1-hs')).toContainText('not declarable');

  await expect(form.getByTestId('hs-suggest-results')).toHaveCount(0);   // never runs on its own
  await form.getByTestId('hs-suggest-btn').click();
  await expect(form.getByTestId('hs-suggest-results')).toBeVisible({ timeout: 90_000 });
  const cards = form.getByTestId('hs-candidate');
  const n = await cards.count();
  expect(n).toBeGreaterThanOrEqual(1);
  expect(n).toBeLessThanOrEqual(3);
  for (let i = 0; i < n; i++) {
    const c = cards.nth(i);
    await expect(c.getByTestId('hs-tariff-text')).not.toBeEmpty();
    await expect(c.getByTestId('hs-reason')).not.toBeEmpty();
    await expect(c.getByTestId('hs-confidence')).toContainText(/confidence/);
  }
  await expect(cards.first().getByTestId('hs-question')).toBeVisible();
  await expect(form.getByTestId('hs-not-a-check')).toHaveText('A suggestion is not a check. Confirm against the tariff for each destination before ticking the box below.');
  const texts = await cards.allInnerTexts();
  console.log('candidates:\n' + texts.map((t) => t.replace(/\s+/g, ' ').slice(0, 400)).join('\n'));

  await cards.first().getByTestId('hs-use-code').click();
  await expect(form.getByTestId('hs-used-msg')).toBeVisible();
  const code = await form.getByTestId('input-hs-code').inputValue();
  expect(code).toMatch(/^\d{6}$/);
  await expect(form.getByTestId('input-hs-verified')).not.toBeChecked();

  const { data: runs } = await adminClient().from('hs_suggestion_runs').select('candidates, model, model_version, prompt_version, accepted_code, accepted_by, accepted_rank')
    .eq('created_by', staff!.id).order('created_at', { ascending: false }).limit(1);
  expect(runs![0]).toMatchObject({ accepted_code: code, accepted_by: staff!.id, accepted_rank: 1 });
  expect(runs![0].model_version).toBeTruthy();
  expect(runs![0].candidates.length).toBe(n);
});
