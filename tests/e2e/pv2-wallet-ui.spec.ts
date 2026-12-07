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
import { odsPreview } from './helpers/ods';
import { waitForHydration } from './helpers/settled';

/**
 * Pricing v2 · PV2-UI2 Wallet UI E2E (Classic + ODS, desktop 1440 + mobile 390 + axe).
 * STAGING ONLY — uses temporary synthetic customer + two temporary staff users (maker + checker),
 * synthetic wallet top-up via post_journal, and snapshot-restores wallet_enabled / billing_controls
 * in beforeAll/afterAll. Zero commercial values, zero real money movement.
 *
 * Run classic:
 *   E2E_BASE_URL=http://localhost:3400 npx playwright test --workers=1 tests/e2e/pv2-wallet-ui.spec.ts
 * Run ODS:
 *   E2E_ODS_PREVIEW=on E2E_BASE_URL=http://localhost:3400 npx playwright test --workers=1 tests/e2e/pv2-wallet-ui.spec.ts
 */

const ODS = (process.env.E2E_ODS_PREVIEW ?? '').toLowerCase() === 'on';

async function checkAxe(page: Page, label: string) {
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

async function openAndWait(page: Page, path: string) {
  const res = await page.goto(path);
  expect(res?.status(), path).toBe(200);
  await waitForHydration(page);
}

test.describe(`PV2-UI2 Wallet UI (${ODS ? 'ODS' : 'Classic'}) @writes`, () => {
  test.describe.configure({ mode: 'serial' });

  let buyer: TempCustomer | null = null;
  let adminStaff: TempStaff | null = null;
  let financeMaker: TempStaff | null = null;

  let prevWalletEnabled: unknown = true;
  let prevBillingControls: {
    new_debits_enabled: boolean;
    emergency_stop_reason: string | null;
    paused_at: string | null;
    paused_by: string | null;
  } | null = null;

  const createdOrderIds: string[] = [];
  const createdQuoteIds: string[] = [];
  const createdRfqIds: string[] = [];
  const createdFailedChargeIds: string[] = [];
  const createdBillableEventIds: string[] = [];
  const createdReconRunIds: string[] = [];
  const createdHoldIds: string[] = [];
  const createdDupIds: string[] = [];

  test.beforeAll(async ({ browser: _browser }, testInfo) => {
    void _browser;
    testInfo.setTimeout(240_000);
    const db = pgClient();
    await db.connect();
    try {
      // Snapshot wallet_enabled and billing_controls
      const { rows: wRows } = await db.query(
        `select value from public.site_settings where key = 'wallet_enabled'`,
      );
      prevWalletEnabled = wRows[0]?.value ?? false;

      const { rows: bcRows } = await db.query(
        `select new_debits_enabled, emergency_stop_reason, paused_at, paused_by from public.billing_controls where id = 1`,
      );
      if (bcRows[0]) {
        prevBillingControls = {
          new_debits_enabled: Boolean(bcRows[0].new_debits_enabled),
          emergency_stop_reason: bcRows[0].emergency_stop_reason ?? null,
          paused_at: bcRows[0].paused_at ?? null,
          paused_by: bcRows[0].paused_by ?? null,
        };
      }

      // Ensure wallet_enabled = true and new_debits_enabled = true during setup
      await db.query(
        `insert into public.site_settings (key, value, is_public) values ('wallet_enabled', 'true'::jsonb, true)
         on conflict (key) do update set value = 'true'::jsonb`,
      );
      await db.query(
        `update public.billing_controls set new_debits_enabled = true, emergency_stop_reason = null, paused_at = null, paused_by = null where id = 1`,
      );
    } finally {
      await db.end();
    }

    const tag = `pv2ui2-${Date.now().toString(36)}`;
    buyer = await createTempCustomer(tag);
    adminStaff = await createTempStaff('admin');
    financeMaker = await createTempStaff('finance');

    const admin = adminClient();
    // Promote temp customer member_role to 'owner' so mandate & alert RPCs succeed
    await admin
      .from('org_members')
      .update({ member_role: 'owner' })
      .eq('org_id', buyer.orgId)
      .eq('user_id', buyer.id);
    await admin.from('organizations').update({ kyc_status: 'verified' }).eq('id', buyer.orgId);

    // Seed synthetic wallet top-up + hold + failed charge + duplicate + classic order for payment bug verification
    const db2 = pgClient();
    await db2.connect();
    try {
      const org = buyer.orgId;
      // 1. Synthetic top-up via post_journal (200.00 USD)
      await db2.query(
        `select public.post_journal(
           'Synthetic E2E top-up',
           jsonb_build_array(
             jsonb_build_object('account', public.cash_account('USD'), 'debit', 20000, 'credit', 0),
             jsonb_build_object('account', public.wallet_account($1::uuid, 'USD'), 'debit', 0, 'credit', 20000, 'org', $1::text)
           ),
           $2, 'topup', 'organization', $1::uuid
         )`,
        [org, `e2e-pv2ui2-topup-${org}`],
      );

      // 2. Synthetic wallet hold via reserve_wallet_hold (30.00 USD)
      const holdRes = await db2.query(
        `select public.reserve_wallet_hold($1::uuid, 3000, 'USD', 'sourcing', 'e2e_test', $2) as res`,
        [org, `hold-${tag}`],
      );
      if (holdRes.rows[0]?.res?.hold_id) createdHoldIds.push(holdRes.rows[0].res.hold_id);

      // 3. Synthetic failed charge (via wallet_charge_billable_event with amount exceeding available 170.00 -> 250.00)
      const fcKey = `e2e-fc-${tag}`;
      const fcRes = await db2.query(
        `select public.wallet_charge_billable_event($1, $2::uuid, 'USD', 'sample', 25000, 'explicit', 'service_request', null, 'Synthetic E2E failed charge') as res`,
        [fcKey, org],
      );
      if (fcRes.rows[0]?.res?.failed_charge_id) {
        createdFailedChargeIds.push(fcRes.rows[0].res.failed_charge_id);
      }
      if (fcRes.rows[0]?.res?.billable_event_id) {
        createdBillableEventIds.push(fcRes.rows[0].res.billable_event_id);
      }

      // 4. Synthetic second small failed charge (5.00 USD -> autopay without mandate so explicit Pay now succeeds!)
      const fcKey2 = `e2e-fc2-${tag}`;
      const fcRes2 = await db2.query(
        `select public.wallet_charge_billable_event($1, $2::uuid, 'USD', 'rfq', 500, 'autopay', 'rfq', null, 'Synthetic E2E autopay-required charge') as res`,
        [fcKey2, org],
      );
      if (fcRes2.rows[0]?.res?.failed_charge_id) {
        createdFailedChargeIds.push(fcRes2.rows[0].res.failed_charge_id);
      }
      if (fcRes2.rows[0]?.res?.billable_event_id) {
        createdBillableEventIds.push(fcRes2.rows[0].res.billable_event_id);
      }

      // 5. Synthetic duplicate detection row for finance duplicate queue visibility
      const dupRes = await db2.query(
        `insert into public.wallet_duplicate_detections (
           duplicate_kind, org_id, service_code, event_key, existing_event_key,
           ref_type, ref_id, currency, expected_minor, attempted_minor, detail, status
         ) values (
           'duplicate_business_event', $1::uuid, 'sample', $2, $3,
           'e2e_ref', $4, 'USD', 500, 500, 'Synthetic duplicate detection for E2E', 'open'
         ) returning id`,
        [org, `dup-new-${tag}`, `dup-old-${tag}`, tag],
      );
      if (dupRes.rows[0]?.id) createdDupIds.push(dupRes.rows[0].id);

      // 6. Synthetic sourcing RFQ + quote + order in deposit_pending (15.00 USD deposit) to test ChooseHowToPay wallet button fix
      const { rows: divRows } = await db2.query(`select id from public.divisions where code = 'SRC' limit 1`);
      const divId = divRows[0]?.id ?? null;
      const rfqRes = await db2.query(
        `insert into public.rfqs (org_id, division_id, title, quantity, unit, status, pricing_status)
         values ($1::uuid, $2::uuid, 'Synthetic E2E Wallet Order Item', 100, 'units', 'accepted', 'FREE')
         returning id`,
        [org, divId],
      );
      const rfqId = rfqRes.rows[0].id;
      createdRfqIds.push(rfqId);

      const { rows: supRows } = await db2.query(`select id from public.suppliers limit 1`);
      const supId = supRows[0]?.id;
      if (supId) {
        const qRes = await db2.query(
          `insert into public.quotes (code, rfq_id, division_id, supplier_id, unit_price_cents, quantity, incoterm, lead_time_days, shipping_cents, currency, status)
           values ($1, $2::uuid, $3::uuid, $4::uuid, 50, 100, 'FOB', 15, 0, 'USD', 'approved')
           returning id`,
          [`Q-E2E-${tag}`, rfqId, divId, supId],
        );
        const quoteId = qRes.rows[0].id;
        createdQuoteIds.push(quoteId);

        const oRes = await db2.query(
          `insert into public.orders (org_id, division_id, rfq_id, quote_id, title, quantity, unit_price_cents, shipping_cents, total_cents, deposit_pct, deposit_cents, paid_cents, currency, status, accepted_for_payment)
           values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'Synthetic E2E Wallet Order', 100, 50, 0, 5000, 30, 1500, 0, 'USD', 'deposit_pending', true)
           returning id`,
          [org, divId, rfqId, quoteId],
        );
        createdOrderIds.push(oRes.rows[0].id);
      }
    } finally {
      await db2.end();
    }
  });

  test.afterAll(async ({ browser: _browser }, testInfo) => {
    void _browser;
    testInfo.setTimeout(240_000);
    const db = pgClient();
    await db.connect();
    try {
      // Restore wallet_enabled and billing_controls snapshot first
      await db.query(
        `update public.site_settings set value = $1::jsonb where key = 'wallet_enabled'`,
        [JSON.stringify(prevWalletEnabled)],
      );
      if (prevBillingControls) {
        await db.query(
          `update public.billing_controls
              set new_debits_enabled = $1,
                  emergency_stop_reason = $2,
                  paused_at = $3,
                  paused_by = $4
            where id = 1`,
          [
            prevBillingControls.new_debits_enabled,
            prevBillingControls.emergency_stop_reason,
            prevBillingControls.paused_at,
            prevBillingControls.paused_by,
          ],
        );
      }

      if (buyer) {
        const orgs = [buyer.orgId];
        const jIds = (
          await db.query(`select distinct journal_id id from public.ledger_entries where org_id = any($1)`, [orgs])
        ).rows.map((r) => r.id as string);
        await db.query(`delete from public.wallet_duplicate_detections where org_id = any($1)`, [orgs]).catch(() => {});
        await db.query(`delete from public.failed_charges where org_id = any($1)`, [orgs]).catch(() => {});
        await db.query(`delete from public.billable_events where org_id = any($1)`, [orgs]).catch(() => {});
        await db.query(`delete from public.wallet_mandates where org_id = any($1)`, [orgs]).catch(() => {});
        await db.query(`delete from public.wallet_alert_settings where org_id = any($1)`, [orgs]).catch(() => {});
        await db.query(`delete from public.wallet_adjustments where org_id = any($1)`, [orgs]).catch(() => {});
        await db.query(`delete from public.wallet_holds where org_id = any($1)`, [orgs]).catch(() => {});
        await db.query(`delete from public.payments where org_id = any($1)`, [orgs]).catch(() => {});
        await db.query(`delete from public.documents where org_id = any($1)`, [orgs]).catch(() => {});
        if (jIds.length) {
          await db.query(`delete from public.ledger_entries where journal_id = any($1)`, [jIds]).catch(() => {});
          await db.query(`delete from public.journals where id = any($1)`, [jIds]).catch(() => {});
        }
        await db.query(`delete from public.orders where org_id = any($1)`, [orgs]).catch(() => {});
        await db.query(`delete from public.quotes where rfq_id in (select id from public.rfqs where org_id = any($1))`, [orgs]).catch(() => {});
        await db.query(`delete from public.rfqs where org_id = any($1)`, [orgs]).catch(() => {});
        await db.query(`delete from public.ledger_accounts where org_id = any($1)`, [orgs]).catch(() => {});
        await db.query(`delete from public.org_members where org_id = any($1)`, [orgs]).catch(() => {});
        const hasApprovals = Number(
          (await db.query(`select count(*)::int c from public.staff_approvals where org_id = any($1)`, [orgs])).rows[0]?.c ?? 0,
        );
        if (hasApprovals > 0) {
          // staff_approvals is append-only (trg_staff_approvals_guard forbids ON DELETE SET NULL from organizations delete)
          await db.query(`update public.organizations set archived_at = now() where id = any($1)`, [orgs]).catch(() => {});
        } else {
          await db.query(`delete from public.organizations where id = any($1)`, [orgs]).catch(() => {});
        }
      }
      if (createdReconRunIds.length) {
        await db.query(`delete from public.wallet_reconciliation_runs where id = any($1::uuid[])`, [createdReconRunIds]).catch(() => {});
      }
      if (adminStaff || financeMaker) {
        const staffIds = [adminStaff?.id, financeMaker?.id].filter(Boolean) as string[];
        await db.query(`delete from public.wallet_reconciliation_runs where triggered_by = any($1::uuid[])`, [staffIds]).catch(() => {});
      }
    } finally {
      await db.end();
    }

    const admin = adminClient();
    if (buyer) {
      await admin.auth.admin.deleteUser(buyer.id).catch(async () => {
        await admin.auth.admin.updateUserById(buyer!.id, { ban_duration: '876000h' }).catch(() => {});
      });
    }
    for (const st of [adminStaff, financeMaker]) {
      if (!st) continue;
      await st.admin.from('user_roles').delete().eq('user_id', st.id);
      const { error } = await st.admin.auth.admin.deleteUser(st.id);
      if (error) {
        await st.admin.auth.admin.updateUserById(st.id, { ban_duration: '876000h' }).catch(() => {});
      }
    }
    void purgeTestOrgs;
    void deleteTempStaff;
  });

  test('Customer wallet: balances, statement + detail + CSV, mandates, alerts, failed charge recovery, order ChooseHowToPay & wallet-disabled state @1440 & @390', async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(300_000);
    await odsPreview(context, ODS ? 'on' : 'off');
    await customerLogin(page, buyer!, '/account/wallet');

    // Desktop 1440
    await page.setViewportSize({ width: 1440, height: 900 });
    await openAndWait(page, '/account/wallet');

    // 1. Balances (available 170.00, wallet holds 30.00, protection holds 0.00, total 200.00)
    await expect(page.getByTestId('wallet-available-amount')).toContainText('170.00');
    await expect(page.getByTestId('wallet-holds-amount')).toContainText('30.00');
    await expect(page.getByTestId('escrow-holds-amount')).toContainText('0.00');
    await expect(page.getByTestId('wallet-total-amount')).toContainText('200.00');

    // 2 & 3. Statement rows + detail modal + CSV export
    await expect(page.getByTestId('transaction-row').first()).toBeVisible();
    await page.getByTestId('tx-detail-btn').first().click();
    await expect(page.getByTestId('transaction-detail-modal')).toBeVisible();
    await page.getByTestId('transaction-detail-modal').getByRole('button', { name: /done|close/i }).first().click();

    const csvHref = await page.getByTestId('statement-download').getAttribute('href');
    expect(csvHref).toContain('/account/wallet/statement');
    const cookies = await context.cookies();
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const csvRes = await request.get(csvHref!, { headers: { cookie: cookieHeader } });
    expect(csvRes.status()).toBe(200);
    const csvBody = await csvRes.text();
    expect(csvBody).toContain('Wallet Statement');
    expect(csvBody).not.toMatch(/internal_cost|margin_bp|staff_note/i);

    // 4. Auto-debit controls: off by default, disclosures, unavailable service shows Available at launch (saas), create & revoke mandate
    await expect(page.getByTestId('autopay-disclosures')).toContainText(/never debits from browsing, calculators, or quotes/i);
    await expect(page.getByTestId('autopay-disclosures')).toContainText(/renewed consent/i);
    await expect(page.getByTestId('unavailable-services-launch')).toContainText(/Available at launch/i);

    await page.getByTestId('mandate-accept-terms').check();
    await page.getByTestId('create-mandate-btn').click();
    await expect(page.getByTestId('mandates-list')).toContainText('Active');
    await expect(page.getByTestId('mandates-list')).toContainText('No limit');

    // Revoke stops autopay immediately
    await page.getByTestId('revoke-mandate-btn').first().click();
    await expect(page.getByTestId('mandates-list')).toContainText('Revoked');

    // 5. Low-balance alert threshold
    await page.locator('#al-threshold, input[placeholder="Off"], input[placeholder*="Off"]').first().fill('50.00');
    await page.getByTestId('save-alert-threshold-btn').click();
    await expect(page.getByTestId('low-balance-status-text')).toContainText('50.00');
    await page.getByTestId('clear-alert-threshold-btn').click();
    await expect(page.getByTestId('low-balance-status-text')).toContainText(/Off by default/i);

    // 6. Failed charges recovery: Pay another way + explicit Pay now on the 5.00 autopay-required charge
    await expect(page.getByTestId('failed-charges-section')).toBeVisible();
    await page.getByTestId('pay-another-way-btn').first().click();
    await expect(page.getByTestId('recovery-options-panel')).toBeVisible();
    const retryButtons = page.getByTestId('retry-failed-charge-btn');
    const enabledRetry = retryButtons.filter({ hasText: '5.00' });
    await expect(enabledRetry).toBeEnabled();
    await enabledRetry.click();
    await expect(page.getByTestId('failed-charges-section')).toContainText(/paid from wallet/i);

    // 7. Holds view (ODS uses ?view=held; classic renders inline)
    if (ODS) {
      await openAndWait(page, '/account/wallet?view=held');
    }
    await expect(page.getByTestId(ODS ? 'holds' : 'holds-section')).toContainText('30.00');

    // Axe @1440
    await openAndWait(page, '/account/wallet');
    await checkAxe(page, `customer wallet (${ODS ? 'ODS' : 'Classic'}) @1440`);

    // Mobile 390 + no horizontal scroll + axe
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    if (ODS) {
      await expect(page.getByTestId('transaction-row-mobile').first()).toBeVisible();
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'customer wallet @390 horizontal overflow').toBeLessThanOrEqual(0);
    await checkAxe(page, `customer wallet (${ODS ? 'ODS' : 'Classic'}) @390`);

    await page.setViewportSize({ width: 1440, height: 900 });

    // Classic ChooseHowToPay wallet button fix check (when classic mode)
    if (!ODS && createdOrderIds[0]) {
      await openAndWait(page, `/account/orders/${createdOrderIds[0]}`);
      await expect(page.getByTestId('pay-now-wallet-btn')).toBeEnabled();
    }

    // 7b. Wallet disabled -> friendly 'Available at launch' state while history/statement still accessible
    const db = pgClient();
    await db.connect();
    try {
      await db.query(`update public.site_settings set value = 'false'::jsonb where key = 'wallet_enabled'`);
    } finally {
      await db.end();
    }
    await openAndWait(page, '/account/wallet');
    await expect(page.getByTestId('wallet-disabled-notice')).toContainText(/Available at launch/i);
    await expect(page.getByTestId('auto-debit-launch-state')).toContainText(/Available at launch/i);
    await expect(page.getByTestId('transactions')).toBeVisible();
    await expect(page.getByTestId('transaction-row').first()).toBeVisible();

    // Restore wallet_enabled = true for staff test
    const dbRestore = pgClient();
    await dbRestore.connect();
    try {
      await dbRestore.query(`update public.site_settings set value = 'true'::jsonb where key = 'wallet_enabled'`);
    } finally {
      await dbRestore.end();
    }
  });

  test('Staff/Finance: emergency stop + red banners, failed queue + duplicates, reconciliation + detail, maker-checker adjustment @1440 & @390', async ({
    page,
    context,
  }) => {
    test.setTimeout(360_000);
    await odsPreview(context, ODS ? 'on' : 'off');

    // 1. Finance maker logs in, sees retired credit facility, requests adjustment, runs reconciliation, inspects finding
    await staffLogin(page, financeMaker!, '/admin/wallet');
    await page.setViewportSize({ width: 1440, height: 900 });
    await openAndWait(page, '/admin/wallet');

    // Retired credit facility hidden behind retired notice
    if (ODS) {
      await page.getByRole('tab', { name: 'Credit facility' }).click();
    }
    await expect(page.getByTestId('retired-credit-facility')).toContainText(/Legacy credit records/i);
    await expect(page.getByText(/Retired \(Migration 314\)/i)).toBeVisible();

    // Switch to Reconciliation (ODS tab) or scroll (Classic)
    if (ODS) {
      await page.getByRole('tab', { name: 'Reconciliation' }).click();
    }
    await page.getByTestId('run-wallet-recon-btn').click();
    await expect(page.getByTestId('wallet-reconciliation-section')).toContainText(/reconciliation completed/i);

    const detailBtn = page.getByTestId('recon-finding-detail-btn').first();
    if (await detailBtn.isVisible().catch(() => false)) {
      await detailBtn.click();
      await expect(page.getByTestId('recon-finding-modal')).toBeVisible();
      await page.getByTestId('recon-finding-modal').getByRole('button', { name: /done|close/i }).first().click();
    }

    // Failed-charge queue & duplicate detections
    if (ODS) {
      await page.getByRole('tab', { name: /Failed/i }).click();
    }
    await expect(page.getByTestId('finance-failed-charges-section')).toContainText(buyer ? '250.00' : '');
    await expect(page.getByTestId('finance-duplicates-section')).toContainText(/Synthetic duplicate/i);

    // Manual adjustment request by Finance maker + maker!=checker check
    if (ODS) {
      await page.getByRole('tab', { name: 'Adjustments' }).click();
    }
    const adjForm = page.getByTestId('request-adjustment-form');
    await adjForm.locator('select').first().selectOption(buyer!.orgId);
    await adjForm.locator('input[placeholder="0.00"]').fill('10.00');
    await adjForm.locator('input[minlength="5"]').fill('E2E synthetic adjustment credit');
    await page.getByTestId('request-adjustment-btn').click();
    await expect(page.getByTestId('wallet-adjustments-section')).toContainText(/WADJ-/);
    // Maker cannot approve own request
    await expect(page.getByTestId('wallet-adjustments-section')).toContainText(/Maker cannot approve/i);

    await checkAxe(page, `staff wallet (${ODS ? 'ODS' : 'Classic'}) @1440`);

    // 2. Admin (checker) logs in, approves adjustment (shows before/after), toggles emergency stop, verifies red banner across wallet/finance screens
    const adminCtx = await page.context().browser()!.newContext({ viewport: { width: 1440, height: 900 } });
    await odsPreview(adminCtx, ODS ? 'on' : 'off');
    const adminPage = await adminCtx.newPage();
    try {
      await staffLogin(adminPage, adminStaff!, '/admin/wallet');
      await openAndWait(adminPage, '/admin/wallet');

      if (ODS) {
        await adminPage.getByRole('tab', { name: 'Adjustments' }).click();
      }
      if (!ODS) {
        adminPage.once('dialog', (d) => d.accept());
      }
      await adminPage.getByTestId('approve-adjustment-btn').first().click();
      await expect(adminPage.getByTestId('wallet-adjustments-section')).toContainText(/executed/i);

      // Toggle Emergency Stop ON
      const stopPanel = adminPage.getByTestId('emergency-stop-panel');
      await stopPanel.locator('input').first().fill('E2E emergency stop verification');
      if (!ODS) {
        adminPage.once('dialog', (d) => d.accept());
      }
      await adminPage.getByTestId('emergency-stop-toggle-btn').click();
      if (ODS) {
        await adminPage
          .locator('[role="dialog"], [role="alertdialog"]')
          .getByRole('button', { name: /Pause new debits/i })
          .click();
      }
      await expect(adminPage.getByTestId('emergency-stop-banner')).toContainText(/New debits paused — refunds and history unaffected/i);

      // Verify red banner appears on other finance/wallet screens
      await openAndWait(adminPage, '/admin/finance');
      await expect(adminPage.getByTestId('emergency-stop-banner')).toContainText(/New debits paused — refunds and history unaffected/i);
      await openAndWait(adminPage, '/admin/finance/receivables');
      await expect(adminPage.getByTestId('emergency-stop-banner')).toContainText(/New debits paused — refunds and history unaffected/i);

      // Resume debits back ON
      await openAndWait(adminPage, '/admin/wallet');
      const stopPanelResume = adminPage.getByTestId('emergency-stop-panel');
      await stopPanelResume.locator('input').first().fill('E2E emergency stop resolved');
      if (!ODS) {
        adminPage.once('dialog', (d) => d.accept());
      }
      await adminPage.getByTestId('emergency-stop-toggle-btn').click();
      if (ODS) {
        await adminPage
          .locator('[role="dialog"], [role="alertdialog"]')
          .getByRole('button', { name: /Resume new debits/i })
          .click();
      }
      await expect(adminPage.getByTestId('emergency-stop-panel')).toContainText(/Debits active/i);

      // Mobile 390 + no horizontal scroll + axe
      await adminPage.setViewportSize({ width: 390, height: 844 });
      await adminPage.waitForTimeout(250);
      const overflow = await adminPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'staff wallet @390 horizontal overflow').toBeLessThanOrEqual(0);
      await checkAxe(adminPage, `staff wallet (${ODS ? 'ODS' : 'Classic'}) @390`);
    } finally {
      await adminCtx.close();
    }
  });
});
