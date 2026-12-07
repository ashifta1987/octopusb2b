import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { waitForHydration } from './helpers/settled';
import { assertStagingDatabase, assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Pricing v2 · PV2-UI4a E2E (STAGING ONLY):
 *  - Access control: anon, customer, non-pricing staff blocked on leakage, profitability, and rate forms
 *  - /admin/pricing/leakage: 11 clickable tiles, run scan, run history, filters, zero-row review notice, refund cap audit, no amounts
 *  - /admin/pricing/profitability: 'Unknown — cost not entered' when empty, actual vs estimated, OpEx draft->edit->submit->2-person approve->cancel
 *  - /admin/pricing/rates/[department]: 26 tables, prominent units (monthly vs daily, pallet vs carton), status chips, create empty draft, edit, tiers editor, bulk import validation report, copy, submit
 *  - Deep links ('Typed rate versions') from the 8 existing screens + Pricing hub/nav links
 *  - Both Classic and ODS (E2E_ODS_PREVIEW=on), Desktop 1440px + Mobile 390px + axe WCAG 2.2 A/AA
 */
test.describe.configure({ mode: 'serial' });

const shown = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true }).first();

async function axeCheck(page: Page, label: string) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('main, [data-ods-scroll], .overflow-y-auto')) {
      (el as HTMLElement).scrollTop = 0;
    }
  });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(250);
  const res = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    bad,
    `${label} axe violations: ${JSON.stringify(bad.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.slice(0, 2).map((n) => n.target) })))}`,
  ).toEqual([]);
}

async function loginStaff(page: Page, user: TempStaff, next: string) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    let alertTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const done = (fn: () => void) => {
          if (settled) return;
          settled = true;
          if (alertTimer) clearTimeout(alertTimer);
          fn();
        };
        staffLogin(page, user, next).then(
          () => done(resolve),
          (e) => done(() => reject(e)),
        );
        const pollAlert = async () => {
          if (settled) return;
          const alertText = await page
            .locator('[role="alert"]')
            .filter({ hasText: /wrong email|locked|try again/i })
            .first()
            .innerText()
            .catch(() => '');
          if (alertText) {
            done(() => reject(new Error(alertText)));
            return;
          }
          alertTimer = setTimeout(pollAlert, 1000);
        };
        alertTimer = setTimeout(pollAlert, 2000);
      });
      return;
    } catch (err) {
      if (attempt === 2) throw err;
      await page.goto('about:blank').catch(() => {});
      await page.waitForTimeout(1500);
    }
  }
}

async function openReady(page: Page, path: string) {
  const res = await page.goto(path);
  expect(res?.status(), `GET ${path}`).toBe(200);
  await waitForHydration(page);
  const tabLimit = page.getByRole('dialog', { name: /tabs open/i });
  if (await tabLimit.waitFor({ timeout: 800 }).then(() => true, () => false)) {
    await tabLimit.getByRole('button', { name: /close it and open/i }).click();
  }
}

async function retry<T>(label: string, fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < attempts) await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
  throw new Error(`${label} failed after ${attempts} attempts: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}

let finA: TempStaff | null = null;
let finB: TempStaff | null = null;
let adminU: TempStaff | null = null;
let supportU: TempStaff | null = null;
let cust: TempCustomer | null = null;
const stamp = `${Date.now()}`;
const e2eScope = `e2e-pv2-${stamp}`;
const e2eBulkScope = `e2e-pv2-bulk-${stamp}`;

test.beforeAll(async ({}, testInfo) => {
  testInfo.setTimeout(120_000);
  await assertStagingOrThrow();
  finA = await retry('createTempStaff(finance A)', () => createTempStaff('finance'));
  finB = await retry('createTempStaff(finance B)', () => createTempStaff('finance'));
  adminU = await retry('createTempStaff(admin)', () => createTempStaff('admin'));
  supportU = await retry('createTempStaff(support)', () => createTempStaff('support'));
  cust = await retry('createTempCustomer(pv2ui4a)', () => createTempCustomer('pv2ui4a'));
});

test.afterAll(async ({}, testInfo) => {
  testInfo.setTimeout(180_000);
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    if (adminU) {
      await db.query('begin');
      try {
        await db.query(`select set_config('request.jwt.claims', $1, true)`, [
          JSON.stringify({
            sub: adminU.id,
            role: 'authenticated',
            aal: 'aal2',
            amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }],
          }),
        ]);
        for (const tbl of ['operating_expenses', 'service_rate_versions']) {
          const left = await db.query(
            `select id from public.${tbl} where scope_key like $1 and status in ('draft','submitted','approved','scheduled')`,
            [`e2e-pv2-%${stamp}%`],
          );
          for (const r of left.rows) {
            await db.query(`select public.pricing_cancel_version($1, $2, 'E2E PV2-UI4a afterAll cleanup')`, [tbl, r.id]);
          }
          const actives = await db.query(
            `select id from public.${tbl} where scope_key like $1 and status = 'active'`,
            [`e2e-pv2-%${stamp}%`],
          );
          for (const r of actives.rows) {
            await db.query(`select public.pricing_retire_version($1, $2, 'E2E PV2-UI4a afterAll retire')`, [tbl, r.id]);
          }
        }
        const batches = await db.query(
          `select b.id from public.pricing_batch_drafts b
            where b.status <> 'cancelled'
              and (
                coalesce(b.note, '') like $1
                or exists (
                  select 1 from public.service_rate_versions srv
                   where srv.id = any(b.created_version_ids)
                     and srv.scope_key like $1
                )
              )`,
          [`e2e-pv2-%${stamp}%`],
        );
        for (const b of batches.rows) {
          await db.query(`select public.pricing_cancel_batch_draft($1, 'E2E PV2-UI4a afterAll batch cleanup')`, [b.id]);
        }
        await db.query(`select set_config('request.jwt.claims', '', true)`);
        await db.query('commit');
      } catch (e) {
        await db.query('rollback').catch(() => {});
        throw e;
      }
    }
  } finally {
    await db.end();
  }

  for (const t of [finA, finB, adminU, supportU]) {
    if (!t) continue;
    try {
      await deleteTempStaff(t);
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
      await deleteTempStaff(t);
    }
  }
  if (cust) await purgeTestOrgs([cust.orgId], [cust.id]);
});

test('1. Access control: anon, customer, and non-pricing staff cannot reach leakage, profitability, or rate routes', async ({ browser }) => {
  test.setTimeout(180_000);
  const routes = [
    '/admin/pricing/leakage',
    '/admin/pricing/profitability',
    '/admin/pricing/rates',
    '/admin/pricing/rates/SRC',
    '/admin/pricing/rates/3PL',
  ];

  const anonCtx = await browser.newContext();
  const anonPage = await anonCtx.newPage();
  try {
    for (const r of routes) {
      await anonPage.goto(r);
      await expect(anonPage, `anon ${r}`).toHaveURL(/\/staff\/login/);
    }
  } finally {
    await anonCtx.close();
  }

  const custCtx = await browser.newContext();
  const custPage = await custCtx.newPage();
  try {
    await customerLogin(custPage, cust!, '/account');
    for (const r of routes) {
      await custPage.goto(r);
      await expect(custPage, `customer ${r}`).toHaveURL(/\/(login|shop|account|forbidden)/);
      await expect(custPage.getByTestId('pricing-leakage-page')).toHaveCount(0);
      await expect(custPage.getByTestId('pricing-profitability-page')).toHaveCount(0);
      await expect(custPage.getByTestId('pricing-dept-rates-page')).toHaveCount(0);
    }
  } finally {
    await custCtx.close();
  }

  const supCtx = await browser.newContext();
  const supPage = await supCtx.newPage();
  try {
    await loginStaff(supPage, supportU!, '/office/support');
    for (const r of routes) {
      await supPage.goto(r);
      await expect(supPage, `support ${r}`).toHaveURL(/\/forbidden/);
    }
  } finally {
    await supCtx.close();
  }
});

test('2. Pricing hub/nav + Revenue Leakage dashboard (tiles, scan RPC, history, filters, exclusions, zero-row notice) @1440 & @390', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginStaff(page, finA!, '/admin/pricing');
  await openReady(page, '/admin/pricing');

  // Pricing hub & subnav links
  for (const href of ['/admin/pricing/leakage', '/admin/pricing/profitability', '/admin/pricing/rates']) {
    await expect(page.locator(`main a[href="${href}"]:visible`).first(), `hub/subnav link ${href}`).toBeVisible();
  }

  // Open Leakage dashboard
  await openReady(page, '/admin/pricing/leakage');
  await expect(shown(page, 'pricing-leakage-page')).toBeVisible();
  await expect(shown(page, 'leakage-zero-review-notice')).toContainText('Existing zero rows reported as review — never auto-converted');

  // Verify zero commercial amounts displayed
  const bodyText = await page.locator('main').first().innerText();
  expect(bodyText).not.toMatch(/US\$\s*\d+/);

  // All 11 clickable tiles visible
  await expect(shown(page, 'leakage-summary-tiles').locator('button')).toHaveCount(11);
  await expect(shown(page, 'leakage-refund-cap-audit')).toContainText('refund_event');

  // Click a detector tile -> URL updates with kind filter
  await shown(page, 'leakage-tile-incorrect_free_classification').click();
  await expect(page).toHaveURL(/kind=incorrect_free_classification/);
  await shown(page, 'leakage-clear-kind').click();
  await expect(page).toHaveURL(/\/admin\/pricing\/leakage$/);

  // Run scan RPC wiring
  await shown(page, 'leakage-run-scan-btn').click();
  await expect(shown(page, 'leakage-feedback')).toContainText('Leakage scan completed');
  await expect(shown(page, 'leakage-runs-table')).toContainText('manual');

  await axeCheck(page, 'leakage @1440');

  // Mobile 390px + axe
  await page.setViewportSize({ width: 390, height: 844 });
  await openReady(page, '/admin/pricing/leakage');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'leakage @390 no overflow').toBe(true);
  await axeCheck(page, 'leakage @390');
});

test('3. Profitability dashboard (Unknown when empty, actual vs estimated, OpEx draft->edit->submit->2-person schedule->cancel) @1440 & @390', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginStaff(page, finA!, '/admin/pricing/profitability');
  await openReady(page, '/admin/pricing/profitability');

  await expect(shown(page, 'pricing-profitability-page')).toBeVisible();
  await expect(shown(page, 'profitability-unknown-notice')).toContainText('Unknown — cost not entered');
  await expect(shown(page, 'kpi-fixed-opex')).toContainText('Unknown — cost not entered');
  await expect(shown(page, 'kpi-break-even-sales')).toContainText('Unknown — cost not entered');
  await expect(shown(page, 'kpi-projected-operating-profit')).toContainText('Unknown — cost not entered');
  await expect(shown(page, 'kpi-direct-variable-costs')).toContainText('Actual:');
  await expect(shown(page, 'kpi-direct-variable-costs')).toContainText('Est:');

  // Create transient OpEx draft (amount left empty = Unknown)
  await shown(page, 'opex-new-draft-toggle').click();
  await shown(page, 'opex-create-scope').fill(e2eScope);
  await shown(page, 'opex-create-category').fill('e2e-pv2-audit-opex');
  await expect(shown(page, 'opex-create-amount')).toHaveValue('');
  await shown(page, 'opex-create-note').fill('E2E transient unknown opex');
  await shown(page, 'opex-create-submit').click();

  await expect(shown(page, 'profitability-feedback')).toContainText('Operating expense draft created');
  await expect(shown(page, `opex-row-${e2eScope}-v1`)).toContainText('Unknown — cost not entered');

  // Edit draft and submit
  await shown(page, 'opex-edit-category').fill('e2e-pv2-audit-opex-updated');
  await shown(page, 'opex-save-draft-btn').click();
  await expect(shown(page, 'profitability-feedback')).toContainText('Operating expense draft updated');

  await shown(page, 'opex-submit-btn').click();
  await expect(shown(page, 'profitability-feedback')).toContainText('Operating expense submitted for approval');
  await expect(shown(page, 'opex-maker-checker-warn')).toBeVisible();

  // finB approves & schedules in future (so it stays pre-active) and cancels cleanly
  const bCtx = await browser.newContext();
  const bPage = await bCtx.newPage();
  try {
    await bPage.setViewportSize({ width: 1440, height: 900 });
    await loginStaff(bPage, finB!, '/admin/pricing/profitability');
    await openReady(bPage, '/admin/pricing/profitability');
    await shown(bPage, `opex-select-${e2eScope}-v1`).click();
    await shown(bPage, 'opex-approve-mode').selectOption('schedule');
    await shown(bPage, 'opex-approve-datetime').fill('2028-12-20T14:00');
    await shown(bPage, 'opex-approve-btn').click();
    await expect(shown(bPage, 'profitability-feedback')).toContainText('approved and scheduled');

    await shown(bPage, 'opex-cancel-reason').fill('E2E cleanup cancelling scheduled opex');
    await shown(bPage, 'opex-cancel-btn').click();
    await expect(shown(bPage, 'profitability-feedback')).toContainText('Pre-active operating expense version cancelled');
  } finally {
    await bCtx.close();
  }

  await axeCheck(page, 'profitability @1440');

  // Mobile 390px + axe
  await page.setViewportSize({ width: 390, height: 844 });
  await openReady(page, '/admin/pricing/profitability');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'profitability @390 no overflow').toBe(true);
  await axeCheck(page, 'profitability @390');
});

test('4. Department rate forms (units, status chips, empty draft, tiers, bulk validation, copy, submit) + 8 existing screen deep links @1440 & @390', async ({ page, browser }) => {
  test.setTimeout(240_000);
  // Verify deep links from all 8 existing screens as admin (has access to Warehouse OS /office/warehouse/rates too)
  const admCtx = await browser.newContext();
  const admPage = await admCtx.newPage();
  try {
    await admPage.setViewportSize({ width: 1440, height: 900 });
    await loginStaff(admPage, adminU!, '/admin/services');
    const deepLinkChecks: Array<[string, string]> = [
      ['/admin/services', '/admin/pricing/rates/SRC'],
      ['/office/warehouse/fees', '/admin/pricing/rates/DS'],
      ['/office/warehouse/rates', '/admin/pricing/rates/3PL'],
      ['/office/shipping/rates', '/admin/pricing/rates/SHIP'],
      ['/admin/settings/payment', '/admin/pricing/rates/WALLET?table=processor_cost_versions'],
      ['/admin/wallet', '/admin/pricing/rates/WALLET'],
      ['/admin/turnkey?tab=services', '/admin/pricing/rates/TK'],
      ['/admin/ads', '/admin/pricing/rates/ADS'],
    ];
    for (const [routePath, expectedHref] of deepLinkChecks) {
      await openReady(admPage, routePath);
      const link = shown(admPage, 'typed-rate-versions-link');
      await expect(link, `${routePath} typed rate versions link`).toBeVisible();
      await expect(link).toHaveAttribute('href', expectedHref);
    }
  } finally {
    await admCtx.close();
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await loginStaff(page, finA!, '/admin/pricing/rates');

  // Check 3PL prominent unit labels (monthly pallet/CBM vs daily bin, pallet vs carton receiving)
  await openReady(page, '/admin/pricing/rates/3PL');
  await expect(shown(page, 'rates-unit-callout')).toContainText('PER CARTON vs PER PALLET');
  await expect(shown(page, 'rates-unit-callout')).toContainText('PER PALLET/CBM PER MONTH');
  await expect(shown(page, 'rates-status-chip-legend')).toContainText('FREE (0)');
  await expect(shown(page, 'rates-status-chip-legend')).toContainText('INTERNAL_COST');

  // Check DS prominent daily storage label
  await openReady(page, '/admin/pricing/rates/DS');
  await expect(shown(page, 'rates-unit-callout')).toContainText('PER CBM PER DAY');

  // Check SRC: create empty draft, edit to TIERED, set rate tiers, test bulk draft import errors + valid draft, copy, submit
  await openReady(page, '/admin/pricing/rates/SRC');
  await shown(page, 'rates-new-draft-toggle').click();
  await shown(page, 'rates-create-scope').fill(e2eScope);
  await expect(shown(page, 'rates-create-field-amount_minor')).toHaveValue('');
  await shown(page, 'rates-create-submit').click();
  await expect(shown(page, 'rates-feedback')).toContainText('Draft created in service_rate_versions');
  await expect(shown(page, `rates-row-${e2eScope}-v1`)).toBeVisible();

  // Edit v1 -> TIERED (unit: per_rfq), save
  await shown(page, 'rates-edit-field-rate_status').selectOption('TIERED');
  await shown(page, 'rates-edit-field-unit').selectOption('per_rfq');
  await shown(page, 'rates-edit-field-service_code').selectOption('rfq');
  await shown(page, 'rates-save-draft-btn').click();
  await expect(shown(page, 'rates-feedback')).toContainText('Draft saved');

  // Add 2 tiers via pricing_set_rate_tiers
  await shown(page, 'rates-tier-add-btn').click();
  await shown(page, 'tier-min-0').fill('1');
  await shown(page, 'tier-max-0').fill('10');
  await shown(page, 'tier-amount-0').fill('0');
  await shown(page, 'rates-tier-add-btn').click();
  await shown(page, 'tier-min-1').fill('11');
  await shown(page, 'tier-amount-1').fill('1');
  await shown(page, 'rates-tier-save-btn').click();
  await expect(shown(page, 'rates-feedback')).toContainText('Saved 2 tier bracket(s)');

  // Copy v1 -> v2 draft, and submit v2
  await shown(page, 'rates-copy-btn').click();
  await expect(shown(page, 'rates-feedback')).toContainText('Copied into a new draft version');
  await expect(shown(page, `rates-row-${e2eScope}-v2`)).toBeVisible();
  await shown(page, 'rates-submit-btn').click();
  await expect(shown(page, 'rates-feedback')).toContainText('Draft submitted for two-person approval');
  await expect(shown(page, 'rates-detail-governance-link')).toHaveAttribute('href', /\/admin\/pricing\/versions\?table=service_rate_versions/);

  // Bulk draft import: invalid negative row -> row-numbered report, then valid draft row
  await shown(page, 'rates-bulk-toggle').click();
  await shown(page, 'rates-bulk-input').fill(`scope_key,rate_status,currency,unit,amount_minor\n${e2eBulkScope},FIXED,USD,per_rfq,-5`);
  await shown(page, 'rates-bulk-submit').click();
  await expect(shown(page, 'rates-bulk-errors-table')).toContainText('NEGATIVE_VALUE');

  await shown(page, 'rates-bulk-input').fill(`scope_key,rate_status,currency,unit,amount_minor\n${e2eBulkScope},FIXED,USD,per_rfq,0`);
  await shown(page, 'rates-bulk-submit').click();
  await expect(shown(page, 'rates-bulk-report')).toContainText('Created 1 draft(s)');

  await axeCheck(page, 'department rates SRC @1440');

  // Mobile 390px + axe
  await page.setViewportSize({ width: 390, height: 844 });
  await openReady(page, '/admin/pricing/rates/SRC');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'rates @390 no overflow').toBe(true);
  await axeCheck(page, 'department rates SRC @390');
});
