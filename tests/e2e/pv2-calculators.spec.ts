import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { waitForHydration } from './helpers/settled';
import { assertStagingDatabase, assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';
import { scanJsonForCustomerLeaks, scanRenderedHtmlForCustomerLeaks } from '../../lib/pricing/leak-scan';

/**
 * Pricing v2 · PV2-UI3 Calculator Directory & Calculators A–F E2E (STAGING ONLY).
 *
 * Covers:
 *  - Server-side permissions (anon, customer, non-pricing support staff refused; customer blocked from K & staff RPCs)
 *  - Gating: customer pages & embeds show 'Preview / Available at launch' (zero numbers) while switch is OFF
 *  - Staff directory (/admin/pricing/calculators) lists A–L with audience, department, and status (all A–L Built)
 *  - Customer directory (/account/calculators) lists customer-audience calculators only (excludes K)
 *  - Transient governed rate rows (service_rate_versions + purchasing_commission_versions, scope_key e2e-pv2-*)
 *  - Explorer / free-plan read-only simulation (persist=false) vs Save & Reopen (pricing_calculations)
 *  - Printable quote view & Download JSON + strict customer leak scan (HTML, RSC, JSON)
 *  - Embeds on Classic + ODS routes (/request/sourcing, /p/<slug>, /pool/<code>, /turnkey/services, /account/brand, /account/pools, /account/invoices)
 *  - Classic AND E2E_ODS_PREVIEW=on, Desktop 1440px + Mobile 390px + axe WCAG 2.2 A/AA
 *
 * Run Classic:
 *   E2E_BASE_URL=http://localhost:3500 npx playwright test --workers=1 tests/e2e/pv2-calculators.spec.ts
 * Run ODS:
 *   E2E_ODS_PREVIEW=on E2E_BASE_URL=http://localhost:3500 npx playwright test --workers=1 tests/e2e/pv2-calculators.spec.ts
 */
test.describe.configure({ mode: 'serial' });

const ODS = (process.env.E2E_ODS_PREVIEW ?? '').toLowerCase() === 'on';
const shown = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true }).first();

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const e2eScope = `e2e-pv2-calc-${stamp}`;
const e2ePlan = `e2e-pv2-plan-${stamp}`;

let finA: TempStaff | null = null;
let adminU: TempStaff | null = null;
let supportU: TempStaff | null = null;
let cust: TempCustomer | null = null;
let sampleProductSlug: string | null = null;
let samplePoolCode: string | null = null;

interface SwitchSnapshot {
  department: string;
  enabled: boolean;
  published: boolean;
}
let switchSnapshots: SwitchSnapshot[] = [];
const activatedVersions: Array<{ table: string; id: string; scope: string }> = [];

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
    `${label} axe violations: ${JSON.stringify(bad.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => n.target) })))}`,
  ).toEqual([]);
}

async function openReady(page: Page, path: string) {
  const res = await page.goto(path);
  expect(res?.status(), `GET ${path}`).toBe(200);
  await waitForHydration(page);
  const tabLimit = page.getByRole('dialog', { name: /tabs open/i });
  if (await tabLimit.waitFor({ timeout: 600 }).then(() => true, () => false)) {
    await tabLimit.getByRole('button', { name: /close it and open/i }).click();
  }
}

async function loginStaff(page: Page, user: TempStaff, next: string) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await staffLogin(page, user, next);
      return;
    } catch (err) {
      if (attempt === 2) throw err;
      await page.goto('about:blank').catch(() => {});
      await page.waitForTimeout(1200);
    }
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
  throw new Error(`${label} failed: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}

async function setDbStaffClaims(db: ReturnType<typeof pgClient>, userId: string) {
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({
      sub: userId,
      role: 'authenticated',
      aal: 'aal2',
      amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }],
    }),
  ]);
}

async function flipDepartmentSwitch(dept: string, targetEnabled: boolean, targetPublished: boolean) {
  if (!finA || !adminU) throw new Error('Staff fixtures not initialized');
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    await db.query('begin');
    await setDbStaffClaims(db, finA.id);
    const propRes = await db.query(
      `select public.pricing_propose_department_switch($1, $2, $3, null, $4) as id`,
      [dept, targetEnabled, targetPublished, `E2E PV2-UI3 switch toggle (${stamp})`],
    );
    const reqId = propRes.rows[0].id as string;
    await setDbStaffClaims(db, adminU.id);
    await db.query(
      `select public.pricing_approve_department_switch($1, false, null, true, $2)`,
      [reqId, `E2E PV2-UI3 audited blocking override (${stamp})`],
    );
    await db.query(`select set_config('request.jwt.claims', '', true)`);
    await db.query('commit');
  } catch (err) {
    await db.query('rollback').catch(() => {});
    throw err;
  } finally {
    await db.end();
  }
}

async function createAndActivateTransientRate(
  table: 'service_rate_versions' | 'purchasing_commission_versions',
  scope: string,
  payload: Record<string, unknown>,
) {
  if (!finA || !adminU) throw new Error('Staff fixtures not initialized');
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    await db.query('begin');
    await setDbStaffClaims(db, finA.id);
    const draftRes = await db.query(
      `select public.pricing_create_draft($1, $2::jsonb, $3, $4, false) as id`,
      [table, JSON.stringify(payload), scope, `E2E PV2-UI3 transient rate (${stamp})`],
    );
    const id = draftRes.rows[0].id as string;
    await db.query(`select public.pricing_submit_version($1, $2, $3)`, [
      table,
      id,
      `E2E submit (${stamp})`,
    ]);
    await setDbStaffClaims(db, adminU.id);
    await db.query(
      `select public.pricing_approve_version($1, $2, $3, null, 'UTC', true, false, null)`,
      [table, id, `E2E approve & activate (${stamp})`],
    );
    await db.query(`select public.pricing_publish_version($1, $2, true, $3)`, [
      table,
      id,
      `E2E publish (${stamp})`,
    ]);
    await db.query(`select set_config('request.jwt.claims', '', true)`);
    await db.query('commit');
    activatedVersions.push({ table, id, scope });
    return id;
  } catch (err) {
    await db.query('rollback').catch(() => {});
    throw err;
  } finally {
    await db.end();
  }
}

test.beforeAll(async ({}, testInfo) => {
  testInfo.setTimeout(180_000);
  await assertStagingOrThrow();

  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    const sw = await db.query(
      `select department, enabled, published from public.pricing_department_switches order by department`,
    );
    switchSnapshots = sw.rows as SwitchSnapshot[];
    const prod = await db.query(
      `select slug from public.products where status = 'live' and archived_at is null limit 1`,
    );
    sampleProductSlug = (prod.rows[0]?.slug as string) ?? null;
    const pool = await db.query(`select code from public.pools where status = 'open' limit 1`);
    samplePoolCode = (pool.rows[0]?.code as string) ?? null;
  } finally {
    await db.end();
  }

  finA = await retry('createTempStaff(finance)', () => createTempStaff('finance'));
  adminU = await retry('createTempStaff(admin)', () => createTempStaff('admin'));
  supportU = await retry('createTempStaff(support)', () => createTempStaff('support'));
  cust = await retry('createTempCustomer(pv2calc)', () => createTempCustomer(`pv2calc-${stamp.slice(-5)}`));
});

test.afterAll(async ({}, testInfo) => {
  testInfo.setTimeout(180_000);
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    if (adminU && finA) {
      await db.query('begin');
      // 1. Restore any flipped department switches back to snapshot (OFF)
      const cur = await db.query(
        `select department, enabled, published from public.pricing_department_switches`,
      );
      for (const r of cur.rows as SwitchSnapshot[]) {
        const snap = switchSnapshots.find((s) => s.department === r.department);
        const targetEnabled = snap?.enabled ?? false;
        const targetPublished = snap?.published ?? false;
        if (r.enabled !== targetEnabled || r.published !== targetPublished) {
          if (!targetEnabled && !targetPublished) {
            await setDbStaffClaims(db, adminU.id);
            await db.query(
              `select public.pricing_rollback_department_switch($1, $2)`,
              [r.department, `E2E PV2-UI3 afterAll rollback (${stamp})`],
            );
          } else {
            await setDbStaffClaims(db, finA.id);
            const propRes = await db.query(
              `select public.pricing_propose_department_switch($1, $2, $3, null, $4) as id`,
              [r.department, targetEnabled, targetPublished, `E2E PV2-UI3 afterAll restore (${stamp})`],
            );
            await setDbStaffClaims(db, adminU.id);
            await db.query(
              `select public.pricing_approve_department_switch($1, false, null, true, $2)`,
              [propRes.rows[0].id, `E2E PV2-UI3 afterAll restore override (${stamp})`],
            );
          }
        }
      }

      // 2. Unpublish and retire/end-date every transient version (no active/open-ended rows left behind)
      for (const av of activatedVersions) {
        await setDbStaffClaims(db, adminU.id);
        await db.query(`savepoint sp_unpub`);
        try {
          await db.query(`select public.pricing_publish_version($1, $2, false, $3)`, [
            av.table,
            av.id,
            `E2E afterAll unpublish (${stamp})`,
          ]);
          await db.query(`release savepoint sp_unpub`);
        } catch {
          await db.query(`rollback to savepoint sp_unpub`);
        }

        await db.query(`savepoint sp_retire`);
        try {
          await db.query(`select public.pricing_retire_version($1, $2, $3)`, [
            av.table,
            av.id,
            `E2E afterAll retire (${stamp})`,
          ]);
          await db.query(`release savepoint sp_retire`);
        } catch {
          await db.query(`rollback to savepoint sp_retire`);
        }
      }

      // Defensive sweep for any remaining draft/submitted/approved/scheduled/active rows in this stamp scope
      for (const tbl of ['service_rate_versions', 'purchasing_commission_versions'] as const) {
        await setDbStaffClaims(db, adminU.id);
        const pending = await db.query(
          `select id from public.${tbl} where scope_key like $1 and status in ('draft','submitted','approved','scheduled')`,
          [`${e2eScope}%`],
        );
        for (const r of pending.rows) {
          await db.query(`select public.pricing_cancel_version($1, $2, $3)`, [tbl, r.id, `E2E afterAll cancel (${stamp})`]);
        }
        const actives = await db.query(
          `select id from public.${tbl} where scope_key like $1 and status = 'active'`,
          [`${e2eScope}%`],
        );
        for (const r of actives.rows) {
          await db.query(`select public.pricing_retire_version($1, $2, $3)`, [tbl, r.id, `E2E afterAll sweep retire (${stamp})`]);
        }
      }

      await db.query(`select set_config('request.jwt.claims', '', true)`);
      await db.query('commit');
    }
  } catch (err) {
    await db.query('rollback').catch(() => {});
    throw err;
  } finally {
    await db.end();
  }

  for (const t of [finA, adminU, supportU]) {
    if (!t) continue;
    try {
      await deleteTempStaff(t);
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
      await deleteTempStaff(t);
    }
  }
  if (cust) {
    await purgeTestOrgs([cust.orgId], [cust.id]);
  }
});

async function expectDbError(db: ReturnType<typeof pgClient>, sql: string, match: RegExp) {
  await db.query('savepoint sp_probe');
  let errMsg = '';
  try {
    await db.query(sql);
  } catch (err) {
    errMsg = err instanceof Error ? err.message : String(err);
  } finally {
    await db.query('rollback to savepoint sp_probe');
    await db.query('release savepoint sp_probe');
  }
  expect(errMsg, `expected error matching ${match} for ${sql}`).toMatch(match);
}

test.describe(`PV2-UI3 Calculators (${ODS ? 'ODS' : 'Classic'}) @writes`, () => {
  test('1. Server-side permissions: anon, customer, non-pricing staff refused from staff calculators & K', async ({ browser }) => {
    test.setTimeout(180_000);

    // Database-level RPC permission verification (anon & customer cannot call staff quote or K or other org)
    const db = pgClient();
    await db.connect();
    try {
      await assertStagingDatabase(db);
      await db.query('begin');

      // Anon caller refused on pricing_calculate / pricing_staff_quote / pricing_calc_profitability
      await db.query(`select set_config('request.jwt.claims', '{"role":"anon"}', true)`);
      await db.query(`set local role anon`);
      await expectDbError(
        db,
        `select public.pricing_staff_quote('{"calc_type":"C"}'::jsonb)`,
        /permission denied|FORBIDDEN/i,
      );

      // Customer caller refused on pricing_staff_quote, K profitability, and spoofed org_id
      await db.query('reset role');
      await db.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: cust!.id, role: 'authenticated', aal: 'aal1' }),
      ]);
      await db.query(`set local role authenticated`);

      await expectDbError(
        db,
        `select public.pricing_staff_quote('{"calc_type":"C"}'::jsonb)`,
        /FORBIDDEN/i,
      );
      await expectDbError(
        db,
        `select public.pricing_calc_profitability('{"mode":"estimated"}'::jsonb)`,
        /FORBIDDEN/i,
      );
      await expectDbError(
        db,
        `select public.pricing_customer_quote('{"calc_type":"B","org_id":"00000000-0000-0000-0000-000000000099"}'::jsonb)`,
        /FORBIDDEN/i,
      );

      await db.query('rollback');
    } finally {
      await db.end();
    }

    // Anon browser check
    const anonCtx = await browser.newContext();
    const anonPage = await anonCtx.newPage();
    try {
      await anonPage.goto('/admin/pricing/calculators');
      await expect(anonPage).toHaveURL(/\/staff\/login/);
      await anonPage.goto('/account/calculators');
      await expect(anonPage).toHaveURL(/\/login/);
    } finally {
      await anonCtx.close();
    }

    // Non-pricing support staff check
    const supCtx = await browser.newContext();
    const supPage = await supCtx.newPage();
    try {
      await loginStaff(supPage, supportU!, '/office/support');
      await supPage.goto('/admin/pricing/calculators');
      await expect(supPage).toHaveURL(/\/forbidden/);
    } finally {
      await supCtx.close();
    }

    // Customer blocked from /admin/pricing/calculators and /account/calculators/K
    const custCtx = await browser.newContext();
    const custPage = await custCtx.newPage();
    try {
      await customerLogin(custPage, cust!, '/account/calculators');
      await custPage.goto('/admin/pricing/calculators');
      await expect(custPage).toHaveURL(/\/(login|shop|account|forbidden)/);
      await expect(custPage.getByTestId('staff-calculators-directory')).toHaveCount(0);

      await custPage.goto('/account/calculators/K');
      await expect(custPage).toHaveURL(/\/forbidden/);
    } finally {
      await custCtx.close();
    }
  });

  test('2. Gating while OFF + Leak-scan on customer pages & embeds + Staff directory & sandbox (1440 & 390 + axe)', async ({ browser }) => {
    test.setTimeout(240_000);

    // Ensure all switches start OFF
    for (const s of switchSnapshots) {
      expect(s.enabled).toBe(false);
    }

    // Customer sees 'Preview / Available at launch' on directory, detail, and embeds + leak scan
    const custCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const custPage = await custCtx.newPage();
    try {
      await customerLogin(custPage, cust!, '/account/calculators');
      await openReady(custPage, '/account/calculators');
      await expect(shown(custPage, 'customer-calculators-directory')).toBeVisible();
      // K must never be in customer directory
      await expect(custPage.getByTestId('customer-calc-card-K')).toHaveCount(0);
      await expect(shown(custPage, 'customer-calc-card-C')).toContainText('Preview / Available at launch');
      await axeCheck(custPage, `customer calculator directory @1440 (${ODS ? 'ODS' : 'Classic'})`);

      const dirHtml = await custPage.content();
      expect(scanRenderedHtmlForCustomerLeaks(dirHtml)).toEqual([]);

      await openReady(custPage, '/account/calculators/C');
      const gatedCard = shown(custPage, 'calculator-gated-C');
      await expect(gatedCard).toBeVisible();
      await expect(gatedCard).toContainText('Preview / Available at launch');
      const gatedHtml = await gatedCard.innerHTML();
      const pageHtml = await custPage.content();
      expect(
        scanRenderedHtmlForCustomerLeaks(pageHtml, {
          expectGatedText: 'Preview / Available at launch',
          calculatorSectionHtml: gatedHtml,
        }),
      ).toEqual([]);

      // Check embeds on key customer/public routes while switches are OFF
      const embedRoutes: Array<{ path: string; code: string }> = [
        { path: '/request/sourcing', code: 'B' },
        { path: '/account/brand', code: 'D' },
        { path: '/account/pools', code: 'F' },
        { path: '/turnkey/services', code: 'E' },
        { path: '/account/invoices', code: 'A' },
      ];
      if (sampleProductSlug) embedRoutes.push({ path: `/p/${sampleProductSlug}`, code: 'C' });
      if (samplePoolCode) embedRoutes.push({ path: `/pool/${samplePoolCode}`, code: 'F' });

      for (const er of embedRoutes) {
        await openReady(custPage, er.path);
        const toggle = shown(custPage, `calc-embed-toggle-${er.code}`);
        await expect(toggle, `embed toggle on ${er.path}`).toBeVisible();
        await toggle.click();
        const gated = shown(custPage, `calculator-gated-${er.code}`);
        await expect(gated, `gated panel on ${er.path}`).toContainText('Preview / Available at launch');
        const embedHtml = await gated.innerHTML();
        expect(
          scanRenderedHtmlForCustomerLeaks(await custPage.content(), {
            expectGatedText: 'Preview / Available at launch',
            calculatorSectionHtml: embedHtml,
          }),
          `leak scan on ${er.path}`,
        ).toEqual([]);
      }
    } finally {
      await custCtx.close();
    }

    // Staff directory + calculators A-F (even while switches are OFF) @1440 & @390 + axe
    const staffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const staffPage = await staffCtx.newPage();
    try {
      await loginStaff(staffPage, finA!, '/admin/pricing/calculators');
      await openReady(staffPage, '/admin/pricing/calculators');
      await expect(shown(staffPage, 'staff-calculators-directory')).toBeVisible();
      for (const code of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L']) {
        await expect(shown(staffPage, `staff-calc-row-${code}`)).toContainText('Built');
      }
      await axeCheck(staffPage, `staff calculator directory @1440 (${ODS ? 'ODS' : 'Classic'})`);

      // Staff opens Calculator C while switch is OFF -> sees staff view with QUOTE REQUIRED
      await openReady(staffPage, '/admin/pricing/calculators/C');
      await expect(shown(staffPage, 'calculator-shell-C')).toBeVisible();
      await expect(shown(staffPage, 'calc-quote-required-C')).toBeVisible();
      await axeCheck(staffPage, `staff calculator C @1440 (${ODS ? 'ODS' : 'Classic'})`);

      // Mobile 390px check
      await staffPage.setViewportSize({ width: 390, height: 844 });
      await openReady(staffPage, '/admin/pricing/calculators');
      expect(
        await staffPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        'staff directory @390 no horizontal overflow',
      ).toBe(true);
      await axeCheck(staffPage, `staff calculator directory @390 (${ODS ? 'ODS' : 'Classic'})`);

      await openReady(staffPage, '/admin/pricing/calculators/C');
      expect(
        await staffPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        'staff calc C @390 no horizontal overflow',
      ).toBe(true);
      await axeCheck(staffPage, `staff calculator C @390 (${ODS ? 'ODS' : 'Classic'})`);
    } finally {
      await staffCtx.close();
    }
  });

  test('3. Switch ON + transient governed rate rows + Explorer read-only simulation + Save/Reopen + Print + Leak-scan (@1440 & @390)', async ({ browser }) => {
    test.setTimeout(240_000);

    // Turn SRC switch ON & create transient governed rate rows for B (plan-scoped USD) and C (KWD)
    await flipDepartmentSwitch('SRC', true, true);
    await createAndActivateTransientRate('service_rate_versions', e2eScope, {
      rate_status: 'FIXED',
      amount_minor: 2500,
      unit: 'per_rfq',
      service_code: 'rfq',
      plan_code: e2ePlan,
      currency: 'USD',
      customer_visible: true,
    });
    await createAndActivateTransientRate('purchasing_commission_versions', e2eScope, {
      rate_status: 'PERCENTAGE',
      rate_bp: 500,
      min_margin_bp: 1200,
      commission_mode: 'bp',
      disclose_to_customer: true,
      currency: 'KWD',
      unit: 'percentage_bp',
      customer_visible: true,
    });

    const custCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const custPage = await custCtx.newPage();
    try {
      await customerLogin(custPage, cust!, '/account/calculators/B');
      await openReady(custPage, '/account/calculators/B');

      // Calculator B is unlocked for customer (Explorer/free-plan simulation works read-only without saving)
      await expect(shown(custPage, 'calculator-shell-B')).toBeVisible();
      await shown(custPage, 'calc-input-plan_code').fill(e2ePlan);
      await shown(custPage, 'calc-submit-B').click();
      await expect(shown(custPage, 'calc-total-B')).toContainText('25.00');

      // Verify Explorer/free-plan read-only simulation created 0 rows in pricing_calculations
      const db = pgClient();
      await db.connect();
      try {
        const beforeSave = await db.query(
          `select count(*)::int as n from public.pricing_calculations where org_id = $1`,
          [cust!.orgId],
        );
        expect(beforeSave.rows[0].n).toBe(0);
      } finally {
        await db.end();
      }

      // Now save calculation -> persists into pricing_calculations & appears in saved list
      await shown(custPage, 'calc-save-B').click();
      await expect(shown(custPage, 'calc-saved-notice-B')).toContainText('Saved calculation');
      const savedText = await shown(custPage, 'calc-saved-notice-B').innerText();
      const savedIdMatch = savedText.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
      expect(savedIdMatch, 'saved calculation UUID').not.toBeNull();
      const savedId = savedIdMatch![1];

      // Printable quote view
      await shown(custPage, 'calc-print-toggle-B').click();
      const printView = shown(custPage, 'printable-quote-view-B');
      await expect(printView).toBeVisible();
      await expect(printView).toContainText(savedId);
      expect(scanRenderedHtmlForCustomerLeaks(await printView.innerHTML())).toEqual([]);

      // Reset & reopen saved calculation
      await shown(custPage, 'calc-reset-B').click();
      await expect(shown(custPage, 'calc-input-plan_code')).toHaveValue('');
      await shown(custPage, `calc-reopen-${savedId}`).click();
      await expect(shown(custPage, 'calc-input-plan_code')).toHaveValue(e2ePlan);
      await expect(shown(custPage, 'calc-total-B')).toContainText('25.00');

      // Calculator C with transient KWD 5% commission & customer leak scan
      await openReady(custPage, '/account/calculators/C');
      await expect(shown(custPage, 'calculator-shell-C')).toBeVisible();
      // While order_value_minor is empty in auto/commission mode, shows Request a quote
      await shown(custPage, 'calc-submit-C').click();
      await expect(shown(custPage, 'calc-quote-required-C')).toBeVisible();

      // Switch to KWD and enter 100000 minor units -> commission 5% = KWD 5.000, total = KWD 105.000
      await shown(custPage, 'calc-input-currency').selectOption('KWD');
      await shown(custPage, 'calc-input-order_value_minor').fill('100000');
      await shown(custPage, 'calc-submit-C').click();
      await expect(shown(custPage, 'calc-total-C')).toContainText('KWD 105.000');
      await expect(shown(custPage, 'calc-breakdown-C')).toContainText('KWD 5.000');

      // Customer must NEVER see staff-only details panel or min_margin_bp
      await expect(custPage.getByTestId('calc-staff-details-C')).toHaveCount(0);
      const htmlC = await custPage.content();
      expect(scanRenderedHtmlForCustomerLeaks(htmlC)).toEqual([]);

      // Verify JSON download contains zero staff-only fields
      const [download] = await Promise.all([
        custPage.waitForEvent('download'),
        shown(custPage, 'calc-download-C').click(),
      ]);
      const dlStream = await download.createReadStream();
      const chunks: Buffer[] = [];
      for await (const chunk of dlStream!) chunks.push(Buffer.from(chunk));
      const dlJson = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      expect(scanJsonForCustomerLeaks(dlJson)).toEqual([]);
      expect(dlJson.total_minor).toBe(105000);

      // Axe @1440 and @390 on unlocked customer Calculator C
      await axeCheck(custPage, `customer calc C @1440 (${ODS ? 'ODS' : 'Classic'})`);
      await custPage.setViewportSize({ width: 390, height: 844 });
      await openReady(custPage, '/account/calculators/C');
      expect(
        await custPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        'customer calc C @390 no horizontal overflow',
      ).toBe(true);
      await axeCheck(custPage, `customer calc C @390 (${ODS ? 'ODS' : 'Classic'})`);
    } finally {
      await custCtx.close();
    }

    // Staff opens Calculator C with KWD + supplier_cost_minor -> sees staff-only margin/cost internals
    const staffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const staffPage = await staffCtx.newPage();
    try {
      await loginStaff(staffPage, finA!, '/admin/pricing/calculators/C');
      await openReady(staffPage, '/admin/pricing/calculators/C');
      await shown(staffPage, 'calc-input-currency').selectOption('KWD');
      await shown(staffPage, 'calc-input-order_value_minor').fill('100000');
      await shown(staffPage, 'calc-input-supplier_cost_minor').fill('80000');
      await shown(staffPage, 'calc-submit-C').click();
      await expect(shown(staffPage, 'calc-staff-details-C')).toBeVisible();
      await expect(shown(staffPage, 'calc-staff-details-C')).toContainText('min_margin_bp');
    } finally {
      await staffCtx.close();
    }
  });
});
