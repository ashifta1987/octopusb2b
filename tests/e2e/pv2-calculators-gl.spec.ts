import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  adminClient,
  createTempCustomer,
  customerLogin,
  pgClient,
  purgeTestOrgs,
  type TempCustomer,
} from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { waitForHydration } from './helpers/settled';
import { assertStagingDatabase, assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';
import { scanJsonForCustomerLeaks, scanRenderedHtmlForCustomerLeaks } from '../../lib/pricing/leak-scan';

/**
 * Pricing v2 · PV2-UI4b Calculators G–L E2E (STAGING ONLY).
 *
 * Covers:
 *  - Server-side permissions (anon, customer, support refused from staff/K; customer refused from J internal modes)
 *  - Gating while department launch switches are OFF ('Preview / Available at launch' + leak-scan)
 *  - Staff directory shows G–L Built; Staff G–L sandbox even while switches OFF
 *  - Unknown-cost fail-safe on K ('Unknown — cost not entered', never 0/profit) + loss-making flag + link to /admin/pricing/profitability
 *  - Invalid route rejection & INFORMATIONAL duty notice on I + self-ship FCA = Free
 *  - H prospect monthly estimate ('Estimated monthly cost') on /3pl & /3pl/apply & staff /office/warehouse/invoices
 *  - Embeds on merchant dropship landed-cost/catalogue, staff product editor, B2B shipments, shipping rates, orders, RFQs, ads, currency
 *  - Transient governed rate rows (prefix 'e2e-pv2-gl-' + stamp) cleaned via governance RPCs in afterAll (no committed commercial values)
 *  - Merchant retail profit view (G) with optional expenses & Octopus margin strictly private to staff
 *  - Consolidated quote builder (L): product/service/expense/credit lines, §8 overlaps, single division, reconciled deposits, split fulfilment, 0 calculator fee, freeze + accept
 *  - Classic AND E2E_ODS_PREVIEW=on, Desktop 1440px + Mobile 390px + axe WCAG 2.2 A/AA
 *
 * Run Classic:
 *   E2E_BASE_URL=http://localhost:3700 npx playwright test --workers=1 --reporter=line tests/e2e/pv2-calculators-gl.spec.ts
 * Run ODS:
 *   E2E_ODS_PREVIEW=on E2E_BASE_URL=http://localhost:3700 npx playwright test --workers=1 --reporter=line tests/e2e/pv2-calculators-gl.spec.ts
 */
test.describe.configure({ mode: 'serial' });

const ODS = (process.env.E2E_ODS_PREVIEW ?? '').toLowerCase() === 'on';
const shown = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true }).first();

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const e2eScope = `e2e-pv2-gl-${stamp}`;

let finA: TempStaff | null = null;
let adminU: TempStaff | null = null;
let supportU: TempStaff | null = null;
let cust: TempCustomer | null = null;
let merchant: TempCustomer | null = null;
let sampleDropshipProdId: string | null = null;
let sampleDropshipCountry = 'AE';
let sampleOrderId: string | null = null;
let sampleRfqId: string | null = null;

interface SwitchSnapshot {
  department: string;
  enabled: boolean;
  published: boolean;
}
let switchSnapshots: SwitchSnapshot[] = [];
const activatedVersions: Array<{
  table:
    | 'dropship_fee_versions'
    | 'shipping_rate_versions'
    | 'wh_service_rate_versions'
    | 'ad_placement_versions'
    | 'processor_cost_versions'
    | 'service_rate_versions';
  id: string;
  scope: string;
}> = [];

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
      [dept, targetEnabled, targetPublished, `E2E PV2-UI4b switch toggle (${stamp})`],
    );
    const reqId = propRes.rows[0].id as string;
    await setDbStaffClaims(db, adminU.id);
    await db.query(
      `select public.pricing_approve_department_switch($1, false, null, true, $2)`,
      [reqId, `E2E PV2-UI4b audited blocking override (${stamp})`],
    );
    await db.query(`select set_config('request.jwt.claims', '', true)`);
    await db.query('commit');
  } catch (e) {
    await db.query('rollback').catch(() => {});
    throw e;
  } finally {
    await db.end();
  }
}

async function createAndActivateTransientRate(
  table:
    | 'dropship_fee_versions'
    | 'shipping_rate_versions'
    | 'wh_service_rate_versions'
    | 'ad_placement_versions'
    | 'processor_cost_versions'
    | 'service_rate_versions',
  scope: string,
  payload: Record<string, unknown>,
  _unusedDisablePayload?: Record<string, unknown>,
  opts: { publish?: boolean } = {},
) {
  void _unusedDisablePayload;
  if (!finA || !adminU) throw new Error('Staff fixtures not initialized');
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    await db.query('begin');
    await setDbStaffClaims(db, finA.id);
    const draftRes = await db.query(
      `select public.pricing_create_draft($1, $2::jsonb, $3, $4, false) as id`,
      [table, JSON.stringify(payload), scope, `E2E PV2-UI4b transient rate (${stamp})`],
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
    if (opts.publish !== false && payload.rate_status !== 'INTERNAL_COST') {
      await db.query(`select public.pricing_publish_version($1, $2, true, $3)`, [
        table,
        id,
        `E2E publish (${stamp})`,
      ]);
    }
    await db.query(`select set_config('request.jwt.claims', '', true)`);
    await db.query('commit');
    activatedVersions.push({ table, id, scope });
    return id;
  } catch (e) {
    await db.query('rollback').catch(() => {});
    throw e;
  } finally {
    await db.end();
  }
}

test.beforeAll(async ({}, testInfo) => {
  testInfo.setTimeout(180_000);
  await assertStagingOrThrow();

  const admin = adminClient();
  await admin.from('site_settings').upsert({ key: 'dropship_v2_ui', value: true }, { onConflict: 'key' });

  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    const sw = await db.query(
      `select department, enabled, published from public.pricing_department_switches order by department`,
    );
    switchSnapshots = sw.rows as SwitchSnapshot[];

    const dsProd = await db.query(
      `select dp.id, dr.destination_country
         from public.dropship_products dp
         join public.dropship_routes dr on dr.product_id = dp.id and dr.is_active = true
        where dp.status = 'active'
          and dp.visible_to_org_id is null
        limit 1`,
    );
    sampleDropshipProdId = (dsProd.rows[0]?.id as string) ?? null;
    if (dsProd.rows[0]?.destination_country) {
      sampleDropshipCountry = String(dsProd.rows[0].destination_country).trim().toUpperCase();
    }

    const ord = await db.query(`select id from public.orders order by created_at desc limit 1`);
    sampleOrderId = (ord.rows[0]?.id as string) ?? null;

    const rfq = await db.query(`select id from public.rfqs order by created_at desc limit 1`);
    sampleRfqId = (rfq.rows[0]?.id as string) ?? null;
  } finally {
    await db.end();
  }

  finA = await retry('createTempStaff(finance)', () => createTempStaff('finance'));
  adminU = await retry('createTempStaff(admin)', () => createTempStaff('admin'));
  supportU = await retry('createTempStaff(support)', () => createTempStaff('support'));
  cust = await retry('createTempCustomer(cust)', () => createTempCustomer(`glc-${stamp.slice(-5)}`));
  merchant = await retry('createTempCustomer(merch)', () => createTempCustomer(`glm-${stamp.slice(-5)}`));

  await admin.from('company_services').upsert(
    { org_id: merchant.orgId, service: 'dropship', status: 'on', started_at: new Date().toISOString() },
    { onConflict: 'org_id,service' },
  );
  await admin.from('dropship_markets').upsert(
    [
      { org_id: merchant.orgId, country: 'US' },
      { org_id: merchant.orgId, country: sampleDropshipCountry },
    ],
    { onConflict: 'org_id,country' },
  );
});

test.afterAll(async ({}, testInfo) => {
  testInfo.setTimeout(180_000);
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    if (adminU && finA) {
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
            await db.query('begin');
            await setDbStaffClaims(db, adminU.id);
            await db.query(
              `select public.pricing_rollback_department_switch($1, $2)`,
              [r.department, `E2E PV2-UI4b afterAll rollback (${stamp})`],
            );
            await db.query('commit');
          } else {
            await flipDepartmentSwitch(r.department, targetEnabled, targetPublished);
          }
        }
      }

      // 2. Unpublish and retire/end-date every transient version (no active/open-ended rows left behind)
      for (const av of activatedVersions) {
        await db.query('begin');
        await setDbStaffClaims(db, adminU.id);
        if (av.table !== 'processor_cost_versions') {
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
        await db.query(`select set_config('request.jwt.claims', '', true)`);
        await db.query('commit');
      }

      // Defensive sweep across all transient tables in this stamp scope
      const sweepTables = [
        'dropship_fee_versions',
        'shipping_rate_versions',
        'wh_service_rate_versions',
        'ad_placement_versions',
        'processor_cost_versions',
        'service_rate_versions',
      ] as const;
      await db.query('begin');
      await setDbStaffClaims(db, adminU.id);
      for (const tbl of sweepTables) {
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
  const orgIds = [cust?.orgId, merchant?.orgId].filter((x): x is string => Boolean(x));
  const userIds = [cust?.id, merchant?.id].filter((x): x is string => Boolean(x));
  if (orgIds.length || userIds.length) {
    await purgeTestOrgs(orgIds, userIds);
  }
});

test.describe(`PV2-UI4b Calculators G–L (${ODS ? 'ODS' : 'Classic'}) @writes`, () => {
  test('1. Server-side permissions: anon, customer, support refused from staff/K and J internals', async ({ browser }) => {
    test.setTimeout(180_000);

    // DB-level checks inside rolled-back tx (incl. customer Save + Freeze/Accept roundtrip)
    const db = pgClient();
    await db.connect();
    try {
      await assertStagingDatabase(db);
      await db.query('begin');

      await db.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: cust!.id, role: 'authenticated', aal: 'aal1' }),
      ]);
      await db.query(`set local role authenticated`);

      const expectPgRejected = async (sql: string, re: RegExp) => {
        await db.query('savepoint sp_neg');
        let errMsg = '';
        try {
          await db.query(sql);
        } catch (err) {
          errMsg = err instanceof Error ? err.message : String(err);
        }
        await db.query('rollback to savepoint sp_neg');
        expect(errMsg, `expected error matching ${re} for ${sql}`).toMatch(re);
      };

      await expectPgRejected(`select public.pricing_calc_profitability('{"mode":"estimated"}'::jsonb)`, /FORBIDDEN/i);
      await expectPgRejected(`select public.pricing_calc_ads_finance('{"mode":"partner_payout"}'::jsonb)`, /FORBIDDEN/i);
      await expectPgRejected(`select public.pricing_calc_ads_finance('{"mode":"provider_cost"}'::jsonb)`, /FORBIDDEN/i);

      // Customer consolidated quote L persist + freeze + reaccept inside rolled-back tx
      const lCalc = (
        await db.query(`select public.pricing_customer_quote($1::jsonb) as r`, [
          JSON.stringify({
            calc_type: 'L',
            org_id: cust!.orgId,
            quote_ref: `Q-TX-${stamp}`,
            currency: 'USD',
            persist: true,
            items: [
              { calc_type: 'event', service_code: 'qc', division_code: 'SRC', ref_id: 'R1', deposit_paid_minor: 500 },
              { calc_type: 'event', service_code: 'wh_count', division_code: '3PL', ref_id: 'R1' },
            ],
          }),
        ])
      ).rows[0].r;
      expect(lCalc.calculator_fee_minor).toBe(0);
      expect(lCalc.has_overlaps).toBe(true);
      expect(scanJsonForCustomerLeaks(lCalc)).toEqual([]);

      const targetId = lCalc.calculation_id as string;
      const fr = (
        await db.query(`select public.pricing_freeze_from_calculation($1, 'quote', $2) as r`, [
          targetId,
          targetId,
        ])
      ).rows[0].r;
      expect(fr.ok).toBe(true);
      const ra = (
        await db.query(`select public.pricing_reaccept_quote_freeze('quote', $1, $2) as r`, [
          targetId,
          targetId,
        ])
      ).rows[0].r;
      expect(ra.ok).toBe(true);
      expect(ra.revision_no).toBe(2);

      await db.query('rollback');
    } finally {
      await db.end();
    }

    // Anon
    const anonCtx = await browser.newContext();
    const anonPage = await anonCtx.newPage();
    try {
      for (const code of ['G', 'H', 'I', 'J', 'K', 'L']) {
        await anonPage.goto(`/admin/pricing/calculators/${code}`);
        await expect(anonPage).toHaveURL(/\/staff\/login/);
      }
      await anonPage.goto('/account/calculators/G');
      await expect(anonPage).toHaveURL(/\/login/);
    } finally {
      await anonCtx.close();
    }

    // Support staff refused from /admin/pricing/calculators and /admin/pricing/calculators/K
    const supCtx = await browser.newContext();
    const supPage = await supCtx.newPage();
    try {
      await loginStaff(supPage, supportU!, '/office/support');
      await supPage.goto('/admin/pricing/calculators/K');
      await expect(supPage).toHaveURL(/\/forbidden/);
    } finally {
      await supCtx.close();
    }

    // Customer blocked from K and staff routes
    const custCtx = await browser.newContext();
    const custPage = await custCtx.newPage();
    try {
      await customerLogin(custPage, cust!, '/account/calculators');
      await custPage.goto('/account/calculators/K');
      await expect(custPage).toHaveURL(/\/forbidden/);
      await custPage.goto('/admin/pricing/calculators/L');
      await expect(custPage).toHaveURL(/\/(login|shop|account|forbidden)/);
    } finally {
      await custCtx.close();
    }
  });

  test('2. Gating while OFF + Staff G–L directory/sandbox (Unknown cost & Route rejection & Embeds @1440 & @390 + axe)', async ({ browser }) => {
    test.setTimeout(240_000);

    for (const s of switchSnapshots) {
      expect(s.enabled).toBe(false);
    }

    // Customer & Merchant see 'Preview / Available at launch' while switches are OFF + zero leaks
    const merchCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const merchPage = await merchCtx.newPage();
    try {
      await customerLogin(merchPage, merchant!, '/account/calculators');
      await openReady(merchPage, '/account/calculators');
      await expect(merchPage.getByTestId('customer-calc-card-K')).toHaveCount(0);
      for (const code of ['G', 'H', 'I', 'J', 'L']) {
        await expect(shown(merchPage, `customer-calc-card-${code}`)).toContainText('Preview / Available at launch');
      }

      // Check G–L detail routes gated
      for (const code of ['G', 'H', 'I', 'J', 'L']) {
        await openReady(merchPage, `/account/calculators/${code}`);
        const gated = shown(merchPage, `calculator-gated-${code}`);
        await expect(gated).toContainText('Preview / Available at launch');
        expect(
          scanRenderedHtmlForCustomerLeaks(await merchPage.content(), {
            expectGatedText: 'Preview / Available at launch',
            calculatorSectionHtml: await gated.innerHTML(),
          }),
          `gated leak scan on /account/calculators/${code}`,
        ).toEqual([]);
      }

      // Check G & I embeds on /account/dropship/landed-cost and H embed on /3pl/apply
      await openReady(merchPage, '/account/dropship/landed-cost');
      await shown(merchPage, 'calc-embed-toggle-G').click();
      await expect(shown(merchPage, 'calculator-gated-G')).toContainText('Preview / Available at launch');
      await shown(merchPage, 'calc-embed-toggle-I').click();
      await expect(shown(merchPage, 'calculator-gated-I')).toContainText('Preview / Available at launch');
      expect(scanRenderedHtmlForCustomerLeaks(await merchPage.content())).toEqual([]);

      await openReady(merchPage, '/3pl/apply');
      await shown(merchPage, 'calc-embed-toggle-H').click();
      await expect(shown(merchPage, 'calculator-gated-H')).toContainText('Preview / Available at launch');
      expect(scanRenderedHtmlForCustomerLeaks(await merchPage.content())).toEqual([]);

      await openReady(merchPage, ODS ? '/services/warehouse' : '/3pl');
      await shown(merchPage, 'calc-embed-toggle-H').click();
      await expect(shown(merchPage, 'calculator-gated-H')).toContainText('Preview / Available at launch');
      expect(scanRenderedHtmlForCustomerLeaks(await merchPage.content())).toEqual([]);

      if (ODS) {
        await openReady(merchPage, '/shop/warehouse');
        await shown(merchPage, 'calc-embed-toggle-H').click();
        await expect(shown(merchPage, 'calculator-gated-H')).toContainText('Preview / Available at launch');
      }

      if (sampleDropshipProdId) {
        await openReady(merchPage, `/account/dropship/catalogue/${sampleDropshipProdId}?country=${sampleDropshipCountry}`);
        await shown(merchPage, 'calc-embed-toggle-G').click();
        await expect(shown(merchPage, 'calculator-gated-G')).toContainText('Preview / Available at launch');
      }
    } finally {
      await merchCtx.close();
    }

    // Staff directory & G–L verification while customer switches are OFF
    const staffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const staffPage = await staffCtx.newPage();
    try {
      await loginStaff(staffPage, finA!, '/admin/pricing/calculators');
      await openReady(staffPage, '/admin/pricing/calculators');
      for (const code of ['G', 'H', 'I', 'J', 'K', 'L']) {
        await expect(shown(staffPage, `staff-calc-row-${code}`)).toContainText('Built');
      }

      // H: Prospect estimated monthly cost with empty rate tables -> UNSET / QUOTE REQUIRED (never Free!)
      await openReady(staffPage, '/admin/pricing/calculators/H');
      await expect(shown(staffPage, 'calc-h-summary')).toContainText('Estimated monthly cost');
      await expect(shown(staffPage, 'calc-quote-required-H')).toBeVisible();
      await expect(shown(staffPage, 'calc-total-H')).toContainText('Request a quote');

      // I: Invalid route ZZ -> explicit rejection; duty informational; self_ship -> FCA Free
      await openReady(staffPage, '/admin/pricing/calculators/I');
      await shown(staffPage, 'calc-input-country').fill('ZZ');
      await shown(staffPage, 'calc-submit-I').click();
      await expect(shown(staffPage, 'calc-i-route-rejected')).toContainText('no active shipping route');
      await expect(shown(staffPage, 'calc-i-duty-info')).toContainText('INFORMATIONAL');
      await shown(staffPage, 'calc-input-method').selectOption('self_ship');
      await shown(staffPage, 'calc-submit-I').click();
      await expect(shown(staffPage, 'calc-total-I')).toContainText('Free');

      // K: Unknown cost => 'Unknown — cost not entered' (never 0/profit) + loss-making flag + link to /admin/pricing/profitability
      await openReady(staffPage, '/admin/pricing/calculators/K');
      await shown(staffPage, 'calc-input-goods_cost_basis').selectOption('none');
      await shown(staffPage, 'calc-input-revenue_minor').fill('10000');
      await shown(staffPage, 'calc-submit-K').click();
      await expect(shown(staffPage, 'calc-k-unknown-banner')).toContainText('Unknown — cost not entered');
      await expect(shown(staffPage, 'calc-k-gross')).toContainText('Unknown — cost not entered');

      await shown(staffPage, 'calc-input-goods_cost_basis').selectOption('supplier_cost');
      await shown(staffPage, 'calc-input-goods_cost_minor').fill('15000');
      await shown(staffPage, 'calc-submit-K').click();
      await expect(shown(staffPage, 'calc-k-loss-flag')).toContainText('LOSS-MAKING');
      await expect(shown(staffPage, 'calc-k-profitability').getByRole('link', { name: /Profitability/i })).toHaveAttribute(
        'href',
        '/admin/pricing/profitability',
      );
      await axeCheck(staffPage, `staff calculator K @1440 (${ODS ? 'ODS' : 'Classic'})`);

      // Staff embeds: warehouse invoices (H), shipping rates & B2B shipments (I), ads & currency (J), dropship editor (G, I, K), orders (K)
      await openReady(staffPage, '/office/warehouse/invoices');
      await expect(shown(staffPage, 'staff-calc-embed-toggle-H')).toBeVisible();

      await openReady(staffPage, '/office/shipping/rates');
      await expect(shown(staffPage, 'staff-calc-embed-toggle-I')).toBeVisible();

      await openReady(staffPage, '/office/shipping/b2b-shipments');
      await expect(shown(staffPage, 'staff-calc-embed-toggle-I')).toBeVisible();

      await openReady(staffPage, '/admin/ads');
      await expect(shown(staffPage, 'staff-calc-embed-toggle-J')).toBeVisible();

      await openReady(staffPage, '/admin/currency');
      await expect(shown(staffPage, 'staff-calc-embed-toggle-J')).toBeVisible();

      if (sampleDropshipProdId) {
        await openReady(staffPage, `/office/dropship/${sampleDropshipProdId}`);
        await expect(shown(staffPage, 'staff-calc-embed-toggle-G')).toBeVisible();
        await expect(shown(staffPage, 'staff-calc-embed-toggle-I')).toBeVisible();
        await expect(shown(staffPage, 'staff-calc-embed-toggle-K')).toBeVisible();
      }
      if (sampleOrderId) {
        await openReady(staffPage, `/office/orders/${sampleOrderId}`);
        await expect(shown(staffPage, 'staff-profitability-embed-wrap')).toBeVisible();
        await expect(shown(staffPage, 'staff-calc-embed-toggle-K')).toBeVisible();
      }
      if (ODS && sampleRfqId) {
        const admCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const admPage = await admCtx.newPage();
        try {
          await loginStaff(admPage, adminU!, `/office/rfqs/${sampleRfqId}`);
          await openReady(admPage, `/office/rfqs/${sampleRfqId}`);
          await expect(shown(admPage, 'staff-profitability-embed-wrap')).toBeVisible();
        } finally {
          await admCtx.close();
        }
      }

      // Mobile 390px + axe on K & I
      await staffPage.setViewportSize({ width: 390, height: 844 });
      await openReady(staffPage, '/admin/pricing/calculators/I');
      expect(
        await staffPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        'staff calc I @390 no horizontal overflow',
      ).toBe(true);
      await axeCheck(staffPage, `staff calc I @390 (${ODS ? 'ODS' : 'Classic'})`);
    } finally {
      await staffCtx.close();
    }
  });

  test('3. Switches ON + Transient governed rates + Interactive G/H/I/J/L + Merchant Profit + Freeze/Accept + Leak-scan (@1440 & @390 + axe)', async ({ browser }) => {
    test.setTimeout(240_000);

    // Activate transient non-commercial governed rates (cleaned via DISABLED supersede in afterAll)
    await createAndActivateTransientRate(
      'dropship_fee_versions',
      e2eScope,
      {
        rate_status: 'FIXED',
        amount_minor: 200,
        pick_pack_first_minor: 200,
        pick_pack_extra_minor: 60,
        standard_packaging_minor: 40,
        protective_packaging_minor: 120,
        branded_packaging_minor: 90,
        unit: 'per_order',
        storage_unit: 'per_cbm_day',
        currency: 'USD',
        customer_visible: true,
      },
      { rate_status: 'DISABLED', unit: 'per_order', storage_unit: 'per_cbm_day', currency: 'USD', customer_visible: false },
    );

    await createAndActivateTransientRate(
      'shipping_rate_versions',
      `${e2eScope}-ds`,
      {
        division_code: 'DS',
        country: 'US',
        method: 'standard',
        freight_mode: 'parcel',
        rate_status: 'USAGE',
        amount_minor: 600,
        per_step_minor: 150,
        step_g: 250,
        max_weight_g: 20000,
        volumetric_divisor: 5000,
        freight_markup_type: 'percentage',
        freight_markup_bp: 1000,
        fuel_surcharge_bp: 500,
        unit: 'per_step_g',
        rounding_code: 'ceil_step',
        currency: 'USD',
        customer_visible: true,
      },
      { rate_status: 'DISABLED', division_code: 'DS', country: 'US', method: 'standard', freight_mode: 'parcel', unit: 'per_step_g', currency: 'USD', customer_visible: false },
    );

    await createAndActivateTransientRate(
      'shipping_rate_versions',
      `${e2eScope}-ship`,
      {
        division_code: 'SHIP',
        country: 'US',
        method: 'standard',
        freight_mode: 'parcel',
        rate_status: 'USAGE',
        amount_minor: 800,
        per_step_minor: 100,
        step_g: 500,
        max_weight_g: 30000,
        volumetric_divisor: 5000,
        freight_markup_type: 'percentage',
        freight_markup_bp: 1000,
        unit: 'per_step_g',
        rounding_code: 'ceil_step',
        currency: 'USD',
        customer_visible: true,
      },
      { rate_status: 'DISABLED', division_code: 'SHIP', country: 'US', method: 'standard', freight_mode: 'parcel', unit: 'per_step_g', currency: 'USD', customer_visible: false },
    );

    await createAndActivateTransientRate(
      'wh_service_rate_versions',
      e2eScope,
      {
        rate_status: 'USAGE',
        amount_minor: 3000,
        receiving_per_carton_minor: 100,
        storage_per_pallet_month_minor: 3000,
        returns_per_item_minor: 50,
        min_monthly_minor: 2000,
        unit: 'per_pallet_month',
        storage_unit: 'per_pallet_month',
        currency: 'USD',
        customer_visible: true,
      },
      { rate_status: 'DISABLED', unit: 'per_pallet_month', storage_unit: 'per_pallet_month', currency: 'USD', customer_visible: false },
    );

    await createAndActivateTransientRate(
      'ad_placement_versions',
      e2eScope,
      {
        placement_code: 'home_banner',
        rate_status: 'USAGE',
        amount_minor: 50,
        min_cpc_minor: 10,
        max_cpc_minor: 500,
        min_daily_budget_minor: 100,
        max_daily_budget_minor: 10000,
        unit: 'per_click',
        currency: 'USD',
        customer_visible: true,
      },
      { rate_status: 'DISABLED', placement_code: 'home_banner', unit: 'per_click', currency: 'USD', customer_visible: false },
    );

    await createAndActivateTransientRate(
      'processor_cost_versions',
      e2eScope,
      {
        provider_code: 'stripe',
        rate_status: 'INTERNAL_COST',
        rate_bp: 290,
        fixed_cost_minor: 30,
        fee_direction: 'cost_internal',
        unit: 'percentage_bp',
        currency: 'USD',
        customer_visible: false,
      },
      { rate_status: 'DISABLED', provider_code: 'stripe', fee_direction: 'cost_internal', unit: 'percentage_bp', currency: 'USD', customer_visible: false },
      { publish: false },
    );

    await createAndActivateTransientRate(
      'service_rate_versions',
      `${e2eScope}-media`,
      {
        service_code: 'media',
        rate_status: 'FIXED',
        amount_minor: 1000,
        unit: 'per_package',
        currency: 'USD',
        customer_visible: true,
      },
      { rate_status: 'DISABLED', service_code: 'media', unit: 'per_package', currency: 'USD', customer_visible: false },
    );

    await createAndActivateTransientRate(
      'service_rate_versions',
      `${e2eScope}-qc`,
      {
        service_code: 'qc',
        rate_status: 'FIXED',
        amount_minor: 500,
        unit: 'per_request',
        currency: 'USD',
        customer_visible: true,
      },
      { rate_status: 'DISABLED', service_code: 'qc', unit: 'per_request', currency: 'USD', customer_visible: false },
    );

    for (const dept of ['DS', '3PL', 'SHIP', 'ADS', 'SRC']) {
      await flipDepartmentSwitch(dept, true, true);
    }

    // Merchant / Customer flows (Explorer simulation + leak-scans + downloads + axe)
    const merchCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const merchPage = await merchCtx.newPage();
    try {
      await customerLogin(merchPage, merchant!, '/account/calculators/G');

      // G: Dropship landed cost + merchant retail profit after optional expenses (Octopus margin stripped)
      await openReady(merchPage, '/account/calculators/G');
      await shown(merchPage, 'calc-input-country').fill('US');
      await shown(merchPage, 'calc-input-packaging_type').selectOption('protective');
      await shown(merchPage, 'calc-input-qty').fill('2');
      await shown(merchPage, 'calc-input-weight').fill('0.3');
      await shown(merchPage, 'calc-unit-weight').selectOption('kg');
      await shown(merchPage, 'calc-input-length').fill('40');
      await shown(merchPage, 'calc-input-width').fill('30');
      await shown(merchPage, 'calc-input-height').fill('10');
      await shown(merchPage, 'calc-input-unit_sell_minor').fill('500');
      await shown(merchPage, 'calc-input-retail_price_minor').fill('6000');
      await shown(merchPage, 'calc-input-merchant_ad_spend_minor').fill('300');
      await shown(merchPage, 'calc-input-merchant_platform_fee_minor').fill('200');
      await shown(merchPage, 'calc-input-merchant_returns_allowance_minor').fill('100');
      await shown(merchPage, 'calc-input-merchant_other_expense_minor').fill('50');
      await shown(merchPage, 'calc-submit-G').click();

      await expect(shown(merchPage, 'calc-g-merchant-profit')).toBeVisible();
      await expect(shown(merchPage, 'calc-g-net-profit')).toContainText('15.44');
      await expect(merchPage.getByTestId('calc-staff-details-G')).toHaveCount(0);
      expect(scanRenderedHtmlForCustomerLeaks(await merchPage.content())).toEqual([]);

      const [dlG] = await Promise.all([
        merchPage.waitForEvent('download'),
        shown(merchPage, 'calc-download-G').click(),
      ]);
      const streamG = await dlG.createReadStream();
      const chunksG: Buffer[] = [];
      for await (const ch of streamG!) chunksG.push(Buffer.from(ch));
      expect(scanJsonForCustomerLeaks(JSON.parse(Buffer.concat(chunksG).toString('utf8')))).toEqual([]);

      // Also check G retail mode with merchant-entered optional expenses (500 + 200 + 100 + 50 = 850 deducted from 5000 - 2000 = 3000 -> 2150)
      await shown(merchPage, 'calc-input-quote_mode').selectOption('retail');
      await shown(merchPage, 'calc-input-landed_minor').fill('2000');
      await shown(merchPage, 'calc-input-retail_price_minor').fill('5000');
      await shown(merchPage, 'calc-input-merchant_ad_spend_minor').fill('500');
      await shown(merchPage, 'calc-submit-G').click();
      await expect(shown(merchPage, 'calc-g-net-profit')).toContainText('21.50');
      expect(scanRenderedHtmlForCustomerLeaks(await merchPage.content())).toEqual([]);

      // H: Prospect 3PL monthly estimate
      await openReady(merchPage, '/account/calculators/H');
      await shown(merchPage, 'calc-input-inbound_cartons').fill('5');
      await shown(merchPage, 'calc-input-returns_count').fill('2');
      await shown(merchPage, 'calc-submit-H').click();
      await expect(shown(merchPage, 'calc-h-summary')).toContainText('Estimated monthly cost');
      expect(scanRenderedHtmlForCustomerLeaks(await merchPage.content())).toEqual([]);

      // I: Shipping weight/dim units + volumetric/divisor + informational duty + invalid route check
      await openReady(merchPage, '/account/calculators/I');
      await shown(merchPage, 'calc-input-country').fill('US');
      await shown(merchPage, 'calc-submit-I').click();
      await expect(shown(merchPage, 'calc-i-shipping-summary')).toContainText('div 5000');
      await expect(shown(merchPage, 'calc-i-duty-info')).toContainText('INFORMATIONAL');
      expect(scanRenderedHtmlForCustomerLeaks(await merchPage.content())).toEqual([]);

      await shown(merchPage, 'calc-input-country').fill('ZZ');
      await shown(merchPage, 'calc-submit-I').click();
      await expect(shown(merchPage, 'calc-i-route-rejected')).toBeVisible();

      // J: Customer sees ad budget / remaining / refundable ONLY (zero processor cost)
      await openReady(merchPage, '/account/calculators/J');
      await shown(merchPage, 'calc-input-mode').selectOption('full');
      await shown(merchPage, 'calc-input-placement_code').fill('home_banner');
      await shown(merchPage, 'calc-input-max_cpc_minor').fill('50');
      await shown(merchPage, 'calc-input-daily_budget_minor').fill('300');
      await shown(merchPage, 'calc-input-valid_clicks').fill('10');
      await shown(merchPage, 'calc-input-spent_today_minor').fill('50');
      await shown(merchPage, 'calc-input-base_minor').fill('10000');
      await shown(merchPage, 'calc-input-provider_code').selectOption('stripe');
      await shown(merchPage, 'calc-input-paid_minor').fill('5000');
      await shown(merchPage, 'calc-input-already_refunded_minor').fill('1200');
      await shown(merchPage, 'calc-submit-J').click();
      await expect(shown(merchPage, 'calc-j-remaining-budget')).toContainText('0.00');
      await expect(shown(merchPage, 'calc-j-refundable')).toContainText('38.00');
      await expect(merchPage.getByTestId('calc-staff-details-J')).toHaveCount(0);
      expect(scanRenderedHtmlForCustomerLeaks(await merchPage.content())).toEqual([]);

      // L: Customer Consolidated Quote Builder (preview, 0 calculator fee, mobile 390 + axe)
      await openReady(merchPage, '/account/calculators/L');
      await shown(merchPage, 'calc-input-quote_ref').fill(`Q-CUST-${stamp}`);
      await shown(merchPage, 'calc-submit-L').click();
      await expect(shown(merchPage, 'calc-l-summary')).toContainText('Calculator fee: Free (0)');
      expect(scanRenderedHtmlForCustomerLeaks(await merchPage.content())).toEqual([]);
      await axeCheck(merchPage, `customer calc L @1440 (${ODS ? 'ODS' : 'Classic'})`);

      await merchPage.setViewportSize({ width: 390, height: 844 });
      await openReady(merchPage, '/account/calculators/L');
      expect(
        await merchPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        'customer calc L @390 no horizontal overflow',
      ).toBe(true);
      await axeCheck(merchPage, `customer calc L @390 (${ODS ? 'ODS' : 'Classic'})`);
    } finally {
      await merchCtx.close();
    }

    // Staff verification of G & J internals + L Save, Reopen, Freeze & Accept + Print
    const staffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const staffPage = await staffCtx.newPage();
    try {
      await loginStaff(staffPage, finA!, '/admin/pricing/calculators/G');

      // Staff G sees octopus_margin_minor & carrier_cost_minor
      await openReady(staffPage, '/admin/pricing/calculators/G');
      await shown(staffPage, 'calc-input-unit_sell_minor').fill('500');
      await shown(staffPage, 'calc-input-unit_cost_minor').fill('300');
      await shown(staffPage, 'calc-submit-G').click();
      await expect(shown(staffPage, 'calc-staff-details-G')).toBeVisible();
      await expect(shown(staffPage, 'calc-staff-details-G')).toContainText('octopus_margin_minor');

      // Staff J sees provider_cost_minor
      await openReady(staffPage, '/admin/pricing/calculators/J');
      await shown(staffPage, 'calc-input-mode').selectOption('full');
      await shown(staffPage, 'calc-input-base_minor').fill('10000');
      await shown(staffPage, 'calc-input-provider_code').selectOption('stripe');
      await shown(staffPage, 'calc-submit-J').click();
      await expect(shown(staffPage, 'calc-staff-details-J')).toBeVisible();
      await expect(shown(staffPage, 'calc-staff-details-J')).toContainText('provider_cost_minor');

      // Staff L: Add product + qc + wh_count (overlap) + split fulfilment, Save -> Freeze & Accept -> Printable -> Reopen
      await openReady(staffPage, '/admin/pricing/calculators/L');
      await shown(staffPage, 'calc-input-quote_ref').fill(`Q-STAFF-${stamp}`);
      const lForm = shown(staffPage, 'calc-form-L');
      await lForm.locator('select[id$="-0-service_code"]').selectOption('qc');
      await shown(staffPage, 'calc-add-row-items').click();
      await lForm.locator('select[id$="-1-line_kind"]').selectOption('service');
      await lForm.locator('select[id$="-1-service_code"]').selectOption('wh_count');
      await lForm.locator('select[id$="-1-division_code"]').selectOption('3PL');
      await lForm.locator('select[id$="-1-fulfilment_mode"]').selectOption('self_ship');
      await lForm.locator('input[id$="-1-ref_id"]').fill('ORD-1');
      await shown(staffPage, 'calc-submit-L').click();
      await expect(shown(staffPage, 'calc-l-overlaps')).toContainText('count_or_qc:ORD-1');
      await expect(shown(staffPage, 'calc-l-split-fulfilment')).toBeVisible();
      await expect(shown(staffPage, 'calc-l-summary')).toContainText('Calculator fee: Free (0)');

      await shown(staffPage, 'calc-save-L').click();
      await expect(shown(staffPage, 'calc-saved-notice-L')).toContainText('Saved calculation');
      const savedText = await shown(staffPage, 'calc-saved-notice-L').innerText();
      const savedId = savedText.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)![1];

      // Freeze & Accept via existing freeze RPCs
      await shown(staffPage, 'calc-freeze-target-id-L').fill(savedId);
      await shown(staffPage, 'calc-freeze-btn-L').click();
      await expect(shown(staffPage, 'calc-freeze-msg-L')).toContainText('Frozen (');
      await shown(staffPage, 'calc-reaccept-btn-L').click();
      await expect(shown(staffPage, 'calc-freeze-msg-L')).toContainText('Accepted / re-accepted');

      // Printable quote view
      await shown(staffPage, 'calc-print-toggle-L').click();
      await expect(shown(staffPage, 'printable-quote-view-L')).toContainText(savedId);

      // Reset & Reopen
      await shown(staffPage, 'calc-reset-L').click();
      await shown(staffPage, `calc-reopen-${savedId}`).click();
      await expect(shown(staffPage, 'calc-input-quote_ref')).toHaveValue(`Q-STAFF-${stamp}`);
    } finally {
      await staffCtx.close();
    }
  });
});
