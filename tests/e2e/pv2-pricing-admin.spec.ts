import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { waitForHydration } from './helpers/settled';
import { assertStagingDatabase, assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Pricing v2 · PV2-UI1 Back-Office Admin E2E (STAGING ONLY).
 * Covers:
 *  - Customer / anon / non-pricing staff access denial (redirect / 401 / 403) + zero rate values in payloads
 *  - 'Pricing & Calculators' nav entry (Classic + ODS) & hub links to readiness, launch, versions, and 6 department screens
 *  - /admin/pricing/readiness: all 14 clickable counts, dept filter, search, pagination, UNSET vs FREE vs QUOTE_REQUIRED vs DISABLED
 *  - /admin/pricing/launch: 10 departments OFF by default, wallet/billing isolation notice, 6 steps, launch checks, maker-checker propose/approve/override/rollback
 *  - /admin/pricing/versions: create draft, missing-rate warning, edit, submit, maker-checker approve+schedule(tz), copy, reject, diff, timeline, impact, CSV export sanitisation, cancel cleanup
 *  - Desktop 1440px and Mobile 390px + axe WCAG 2.2 A/AA checks
 */
test.describe.configure({ mode: 'serial' });

const shown = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true }).first();

const FORBIDDEN_RATE_KEYS = [
  'amount_minor',
  'amount_cents',
  'unit_price_cents',
  'rate_bp',
  'pick_pack_first_cents',
  'pick_pack_extra_cents',
  'base_cents',
  'from_cents',
  'fee_bp',
  'sourcing_commission_bp',
  'ds_markup_bp',
];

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

async function assertNoRateValuesInPayload(page: Page, path: string) {
  const html = await page.content();
  for (const key of FORBIDDEN_RATE_KEYS) {
    expect(html, `${path} must not contain rate key ${key}`).not.toContain(`"${key}"`);
  }
  const bodyText = await page.locator('main').first().innerText();
  expect(bodyText, `${path} must not display US$ rate values`).not.toMatch(/US\$\s*\d+/);
}

let finA: TempStaff | null = null;
let finB: TempStaff | null = null;
let adminU: TempStaff | null = null;
let supportU: TempStaff | null = null;
let cust: TempCustomer | null = null;
const e2eScope = `e2e-pv2-ui1-${Date.now()}`;

async function retry<T>(label: string, fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < attempts) {
        await new Promise((r) => setTimeout(r, 1500 * i));
      }
    }
  }
  throw new Error(`${label} failed after ${attempts} attempts: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}

test.beforeAll(async ({}, testInfo) => {
  testInfo.setTimeout(120_000);
  await assertStagingOrThrow();
  finA = await retry('createTempStaff(finance A)', () => createTempStaff('finance'));
  finB = await retry('createTempStaff(finance B)', () => createTempStaff('finance'));
  adminU = await retry('createTempStaff(admin)', () => createTempStaff('admin'));
  supportU = await retry('createTempStaff(support)', () => createTempStaff('support'));
  cust = await retry('createTempCustomer(pv2ui1)', () => createTempCustomer('pv2ui1'));
});

test.afterAll(async ({}, testInfo) => {
  testInfo.setTimeout(180_000);
  // Ensure DS department switch is rolled back to OFF on staging
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    const sw = await db.query(`select enabled, published from public.pricing_department_switches where department = 'DS'`);
    if (sw.rows[0]?.enabled || sw.rows[0]?.published) {
      await db.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: adminU?.id, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] }),
      ]);
      await db.query(`select public.pricing_rollback_department_switch('DS', 'E2E afterAll safety rollback to OFF')`);
      await db.query(`select set_config('request.jwt.claims', '', true)`);
    }
    // Cancel any leftover pending draft/submitted/scheduled versions and retire any active rows created in this test scope
    const left = await db.query(
      `select id, status from public.commercial_rule_versions where scope_key like $1 and status in ('draft','submitted','approved','scheduled','active')`,
      [`${e2eScope}%`],
    );
    if (left.rows.length && adminU) {
      await db.query('begin');
      try {
        await db.query(`select set_config('request.jwt.claims', $1, true)`, [
          JSON.stringify({ sub: adminU.id, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }] }),
        ]);
        for (const r of left.rows) {
          if (r.status === 'active') {
            await db.query(`select public.pricing_retire_version('commercial_rule_versions', $1, 'E2E afterAll retire')`, [r.id]);
          } else {
            await db.query(`select public.pricing_cancel_version('commercial_rule_versions', $1, 'E2E afterAll cleanup')`, [r.id]);
          }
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

test('1. Customer-facing safety: anon, customer, and non-pricing staff cannot reach any pricing route or export', async ({ browser }) => {
  test.setTimeout(180_000);
  const routes = ['/admin/pricing', '/admin/pricing/readiness', '/admin/pricing/launch', '/admin/pricing/versions'];

  // Anon
  const anonCtx = await browser.newContext();
  const anonPage = await anonCtx.newPage();
  try {
    for (const r of routes) {
      await anonPage.goto(r);
      await expect(anonPage, `anon ${r}`).toHaveURL(/\/staff\/login/);
    }
    const expAnon = await anonPage.request.get('/admin/pricing/versions/export', { maxRedirects: 0 });
    expect([401, 307]).toContain(expAnon.status());
  } finally {
    await anonCtx.close();
  }

  // Customer
  const custCtx = await browser.newContext();
  const custPage = await custCtx.newPage();
  try {
    await customerLogin(custPage, cust!, '/account');
    for (const r of routes) {
      await custPage.goto(r);
      await expect(custPage, `customer ${r}`).toHaveURL(/\/(login|shop|account|forbidden)/);
      await expect(custPage.getByTestId('pricing-hub-page')).toHaveCount(0);
    }
    const expCust = await custPage.request.get('/admin/pricing/versions/export', { maxRedirects: 0 });
    expect([307, 401, 403]).toContain(expCust.status());
  } finally {
    await custCtx.close();
  }

  // Non-pricing staff (support)
  const supCtx = await browser.newContext();
  const supPage = await supCtx.newPage();
  try {
    await loginStaff(supPage, supportU!, '/office/support');
    await expect(supPage.getByRole('link', { name: 'Pricing & Calculators' })).toHaveCount(0);
    for (const r of routes) {
      await supPage.goto(r);
      await expect(supPage, `support ${r}`).toHaveURL(/\/forbidden/);
    }
    const expSup = await supPage.request.get('/admin/pricing/versions/export', { maxRedirects: 0 });
    expect(expSup.status()).toBe(403);
  } finally {
    await supCtx.close();
  }
});

test('2. Nav, Hub, Readiness dashboard (14 clickable counts + filters + UNSET/FREE/QUOTE_REQUIRED/DISABLED), axe @1440 & @390, zero rate leakage', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginStaff(page, finA!, '/admin/pricing');
  await openReady(page, '/admin/pricing');

  // Nav entry visible and active
  const navLink = page.getByRole('link', { name: 'Pricing & Calculators', exact: true }).filter({ visible: true }).first();
  await expect(navLink).toBeVisible();
  await expect(navLink).toHaveAttribute('href', '/admin/pricing');

  // Hub links
  await expect(shown(page, 'pricing-hub-page')).toBeVisible();
  await assertNoRateValuesInPayload(page, '/admin/pricing');
  for (const href of [
    '/admin/pricing/readiness',
    '/admin/pricing/launch',
    '/admin/pricing/versions',
    '/admin/services',
    '/office/warehouse/fees',
    '/office/warehouse/rates',
    '/office/shipping/rates',
    '/admin/settings/payment',
    '/admin/wallet',
  ]) {
    await expect(page.locator(`main a[href="${href}"]:visible`).first(), `hub link ${href}`).toBeVisible();
  }
  await axeCheck(page, 'pricing hub @1440');

  // Readiness dashboard
  await openReady(page, '/admin/pricing/readiness');
  await expect(shown(page, 'pricing-readiness-page')).toBeVisible();
  await assertNoRateValuesInPayload(page, '/admin/pricing/readiness');

  const countKeys = [
    'configured',
    'unconfigured',
    'explicitly_free',
    'quote_required',
    'disabled',
    'pending_approval',
    'active_versions',
    'missing_db_fields',
    'missing_calculators',
    'missing_billing_integrations',
    'missing_wallet_integrations',
    'hardcoded_pricing',
    'ignored_settings',
    'commercial_launch_blockers',
  ];
  for (const k of countKeys) {
    await expect(shown(page, `readiness-count-${k}`)).toBeVisible();
  }

  // Status legend explicitly distinguishes UNSET vs FREE vs QUOTE_REQUIRED vs DISABLED
  const legend = shown(page, 'readiness-status-legend');
  await expect(legend).toContainText('UNSET (NULL)');
  await expect(legend).toContainText('FREE (0)');
  await expect(legend).toContainText('QUOTE_REQUIRED');
  await expect(legend).toContainText('DISABLED');

  // Click commercial launch blockers count
  await shown(page, 'readiness-count-commercial_launch_blockers').click();
  await expect(page).toHaveURL(/filter=commercial_launch_blockers/);
  await expect(shown(page, 'readiness-list-table')).toContainText('Launch blocker');

  // Click DS UNSET cell in department matrix -> filtered to DS + unconfigured
  await shown(page, 'matrix-DS-unconfigured').click();
  await expect(page).toHaveURL(/dept=DS/);
  await expect(page).toHaveURL(/filter=unconfigured/);
  await expect(shown(page, 'readiness-list-table')).toContainText('UNSET (NULL)');

  // Filter explicitly_free -> shows FREE (0) and edit link
  await shown(page, 'readiness-count-explicitly_free').click();
  await expect(page).toHaveURL(/filter=explicitly_free/);
  await expect(shown(page, 'readiness-list-table')).toContainText('FREE (0)');

  // Reset and test search + pagination
  await page.getByRole('button', { name: 'Reset filters' }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/admin\/pricing\/readiness$/);
  await expect(shown(page, 'readiness-pagination')).toContainText('Page 1 of');
  await shown(page, 'readiness-next-page').click();
  await expect(shown(page, 'readiness-pagination')).toContainText('Page 2 of');

  await shown(page, 'readiness-search').fill('01a-rfq-fee');
  await expect(shown(page, 'readiness-row-01a-rfq-fee')).toBeVisible();
  await expect(shown(page, 'readiness-row-01a-rfq-fee').getByRole('link', { name: /Services & charges/i })).toHaveAttribute('href', '/admin/services');

  await axeCheck(page, 'readiness @1440');

  // Mobile 390px check across Hub & Readiness
  await page.setViewportSize({ width: 390, height: 844 });
  await openReady(page, '/admin/pricing');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'hub @390 no horizontal overflow').toBe(true);
  await axeCheck(page, 'pricing hub @390');

  await openReady(page, '/admin/pricing/readiness');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'readiness @390 no horizontal overflow').toBe(true);
  await axeCheck(page, 'readiness @390');
});

test('3. Launch wizard: 10 departments OFF, billing isolation notice, maker-checker + audited blocking override + rollback @1440 & @390', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginStaff(page, finA!, '/admin/pricing/launch?dept=DS');
  await openReady(page, '/admin/pricing/launch?dept=DS');

  await expect(shown(page, 'pricing-launch-page')).toBeVisible();
  await assertNoRateValuesInPayload(page, '/admin/pricing/launch');
  await expect(shown(page, 'launch-wallet-isolation-notice')).toContainText('does NOT enable wallet auto-debits');
  await expect(shown(page, 'launch-wallet-isolation-notice')).toContainText('live billing');
  await expect(shown(page, 'launch-steps-bar')).toContainText('Configure rates');
  await expect(shown(page, 'launch-steps-bar')).toContainText('Rollback readiness');
  await expect(shown(page, 'launch-enabled-summary')).toContainText('Enabled: 0 / 10');

  // Re-run checks / simulate
  await shown(page, 'launch-run-checks').click();
  await expect(shown(page, 'launch-sim-result')).toContainText('DS');
  await axeCheck(page, 'launch wizard @1440');

  // finA proposes enabling DS (leaving published=false)
  await shown(page, 'launch-propose-note').fill('E2E PV2 UI1 switch proposal');
  await shown(page, 'launch-propose-submit').click();
  await expect(shown(page, 'launch-feedback')).toContainText('Switch proposal submitted for DS');
  await expect(shown(page, 'launch-maker-checker-warn')).toBeVisible();
  await expect(shown(page, 'launch-approve-btn')).toBeDisabled();

  // finB rejects own-check / adminU approves with audited blocking override, then rolls back to OFF
  const admCtx = await browser.newContext();
  const admPage = await admCtx.newPage();
  try {
    await admPage.setViewportSize({ width: 1440, height: 900 });
    await loginStaff(admPage, adminU!, '/admin/pricing/launch?dept=DS');
    await openReady(admPage, '/admin/pricing/launch?dept=DS');
    await expect(shown(admPage, 'launch-pending-request')).toBeVisible();
    // Cannot approve while blocking checks exist without explicit override
    await expect(shown(admPage, 'launch-approve-btn')).toBeDisabled();
    await shown(admPage, 'launch-blocking-override-check').check();
    await shown(admPage, 'launch-blocking-override-reason').fill('E2E PV2 UI1 audited blocking override verification');
    await shown(admPage, 'launch-approve-btn').click();
    await expect(shown(admPage, 'launch-feedback')).toContainText('Auto-debit and live billing remain OFF');
    await expect(shown(admPage, 'launch-dept-card-DS')).toContainText('ON');
    await expect(shown(admPage, 'launch-dept-card-DS')).toContainText('Auto-debit: OFF · Live billing: OFF');

    // Immediate rollback back to OFF
    await shown(admPage, 'launch-rollback-reason').fill('E2E PV2 UI1 rollback verification back to OFF');
    await shown(admPage, 'launch-rollback-btn').click();
    await expect(shown(admPage, 'launch-feedback')).toContainText('DS rolled back to OFF');
    await expect(shown(admPage, 'launch-dept-card-DS')).toContainText('OFF');
  } finally {
    await admCtx.close();
  }

  // Mobile 390px + axe
  await page.setViewportSize({ width: 390, height: 844 });
  await openReady(page, '/admin/pricing/launch?dept=DS');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'launch @390 no horizontal overflow').toBe(true);
  await axeCheck(page, 'launch wizard @390');
});

test('4. Versions governance: draft, missing-rate warning, edit, submit, 2-person approve+schedule(tz), copy, reject, diff, timeline, impact, CSV export @1440 & @390', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginStaff(page, finA!, '/admin/pricing/versions');
  await openReady(page, '/admin/pricing/versions');
  await expect(shown(page, 'pricing-versions-page')).toBeVisible();

  // Create v1 draft with UNSET + CSV formula injection note to test sanitisation
  await shown(page, 'versions-new-draft-toggle').click();
  await shown(page, 'create-draft-table').selectOption('commercial_rule_versions');
  await shown(page, 'create-draft-scope').fill(e2eScope);
  await shown(page, 'create-draft-note').fill('=HYPERLINK("https://example.invalid")');
  await shown(page, 'create-draft-submit').click();
  await expect(shown(page, 'versions-feedback')).toContainText('Draft version created');
  await expect(shown(page, `version-row-${e2eScope}-v1`)).toBeVisible();

  // Verify missing-rate warning on UNSET draft
  await expect(shown(page, 'version-missing-rate-warning')).toBeVisible();

  // Edit v1 draft: set rate_status = FIXED and ds_markup_bp = 0 (FREE), save & submit
  await shown(page, 'edit-field-rate_status').selectOption('FIXED');
  await shown(page, 'edit-field-ds_markup_bp').fill('0');
  await shown(page, 'version-save-draft-btn').click();
  await expect(shown(page, 'versions-feedback')).toContainText('Draft version updated');
  await expect(shown(page, `version-row-${e2eScope}-v1`)).toContainText('1 FREE (0)');
  await shown(page, 'version-submit-btn').click();
  await expect(shown(page, 'versions-feedback')).toContainText('Submitted for two-person approval');
  await expect(shown(page, 'version-detail-panel')).toContainText('Submitted');

  // Proposer cannot standard-approve own submission
  await expect(shown(page, 'version-maker-checker-warn')).toBeVisible();
  await expect(shown(page, 'version-approve-btn')).toBeDisabled();

  // Different approver (finB) approves & schedules v1 in Asia/Dubai, copies to v2, rejects v2, diffs v1 vs v2, checks timeline & impact, exports CSV, and cancels v1
  const finBCtx = await browser.newContext();
  const bPage = await finBCtx.newPage();
  try {
    await bPage.setViewportSize({ width: 1440, height: 900 });
    await loginStaff(bPage, finB!, '/admin/pricing/versions');
    await openReady(bPage, '/admin/pricing/versions');

    await shown(bPage, 'versions-scope-filter').selectOption(e2eScope);
    await shown(bPage, `select-version-${e2eScope}-v1`).click();

    await shown(bPage, 'version-approve-mode').selectOption('schedule');
    await shown(bPage, 'version-approve-datetime').fill('2028-12-20T14:00');
    await shown(bPage, 'version-approve-timezone').selectOption('Asia/Dubai');
    await shown(bPage, 'version-approve-btn').click();
    await expect(shown(bPage, 'versions-feedback')).toContainText('Approved and scheduled (Asia/Dubai)');

    // Copy v1 -> v2 draft (v2 will be draft, editable; set back to UNSET, submit, reject)
    await shown(bPage, 'version-copy-btn').click();
    await expect(shown(bPage, 'versions-feedback')).toContainText('Copied into a new draft version');
    await expect(shown(bPage, `version-row-${e2eScope}-v2`)).toBeVisible();
    await shown(bPage, 'edit-field-rate_status').selectOption('UNSET');
    await shown(bPage, 'edit-field-ds_markup_bp').fill('');
    await shown(bPage, 'version-save-draft-btn').click();
    await expect(shown(bPage, 'versions-feedback')).toContainText('Draft version updated');
    await expect(shown(bPage, 'version-detail-panel')).toContainText('Missing-rate warning');
    await shown(bPage, 'version-submit-btn').click();
    await expect(shown(bPage, 'versions-feedback')).toContainText('Submitted for two-person approval');
  } finally {
    await finBCtx.close();
  }

  // Back as finA (different user from finB who proposed v2): reject v2, diff v1 vs v2, check timeline & impact, export CSV, cancel v1
  await openReady(page, '/admin/pricing/versions');
  await shown(page, 'versions-scope-filter').selectOption(e2eScope);
  await shown(page, `select-version-${e2eScope}-v2`).click();
  await shown(page, 'version-reject-reason').fill('E2E rejecting v2 after diff check');
  await shown(page, 'version-reject-btn').click();
  await expect(shown(page, 'versions-feedback')).toContainText('Version rejected');
  await expect(shown(page, 'version-detail-panel')).toContainText('Rejected');

  // Diff v1 -> v2
  await shown(page, 'version-tab-diff').click();
  await expect(shown(page, 'diff-run-btn')).toBeEnabled();
  await shown(page, 'diff-run-btn').click();
  await expect(shown(page, 'diff-results')).toContainText('ds_markup_bp');
  await expect(shown(page, 'diff-results')).toContainText('0 (FREE)');
  await expect(shown(page, 'diff-results')).toContainText('UNSET (null)');

  // Timeline
  await shown(page, 'version-tab-timeline').click();
  await expect(shown(page, 'version-timeline-panel')).toContainText(/submitted/i);
  await expect(shown(page, 'version-timeline-panel')).toContainText(/rejected/i);

  // Impact
  await shown(page, 'version-tab-impact').click();
  await expect(shown(page, 'version-impact-panel')).toContainText('frozen quotes unaffected');

  // CSV export with formula sanitisation check
  const csvRes = await page.request.get(`/admin/pricing/versions/export?table=commercial_rule_versions&scope=${encodeURIComponent(e2eScope)}`);
  expect(csvRes.status()).toBe(200);
  const csvText = await csvRes.text();
  expect(csvText).toContain('scope_key');
  expect(csvText).not.toContain('"=HYPERLINK');
  expect(csvText).toContain('HYPERLINK');

  // Cancel scheduled v1 so staging pending_approval stays 0
  await shown(page, `select-version-${e2eScope}-v1`).click();
  await shown(page, 'version-tab-overview').click();
  await shown(page, 'version-cancel-reason').fill('E2E cleanup cancelling scheduled v1');
  await shown(page, 'version-cancel-btn').click();
  await expect(shown(page, 'versions-feedback')).toContainText('Pre-active version cancelled');

  await axeCheck(page, 'versions @1440');

  // Mobile 390px + axe
  await page.setViewportSize({ width: 390, height: 844 });
  await openReady(page, '/admin/pricing/versions');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'versions @390 no horizontal overflow').toBe(true);
  await axeCheck(page, 'versions @390');
});
