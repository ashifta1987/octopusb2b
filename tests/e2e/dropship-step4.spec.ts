import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  adminClient,
  createTempCustomer,
  customerLogin,
  pgClient,
  purgeTestOrgs,
  type TempCustomer,
} from './helpers/customer';
import {
  createTempStaff,
  deleteTempStaff,
  staffLogin,
  type TempStaff,
} from './helpers/staff';
import { assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Step 4 E2E (Open Access, 29 Nov 2026) — Self-serve immediate activation without KYC or staff approval,
 * unlocked Dropship pages (catalogue, landed cost, requests, pricing, packing, integrations),
 * KYC gates on real orders/payments/samples/top-ups only, StaffMerchants history & pause/close.
 */
const SHOTS = process.env.SHOTS_DIR;

let unverifiedBuyer: TempCustomer | null = null;
let verifiedMerchant: TempCustomer | null = null;
let dsStaff: TempStaff | null = null;
let originalFlag: { value: unknown }[] | null = null;

test.describe.configure({ mode: 'serial' });

async function checkAxe(page: import('@playwright/test').Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    serious,
    `${label} axe serious/critical violations: ${JSON.stringify(
      serious.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.map((n) => n.html),
      })),
    )}`,
  ).toEqual([]);
}

test.beforeAll(async () => {
  await assertStagingOrThrow();
  unverifiedBuyer = await createTempCustomer('s4unv');
  verifiedMerchant = await createTempCustomer('s4ver');
  dsStaff = await createTempStaff('admin');

  const sb = adminClient();
  const { data: flagRows } = await sb.from('site_settings').select('value').eq('key', 'dropship_v2_ui');
  originalFlag = (flagRows ?? []) as { value: unknown }[];
  // Ensure dropship_v2_ui uses staging default (ON)
  await sb.from('site_settings').delete().eq('key', 'dropship_v2_ui');

  // Set verifiedMerchant's org to kyc_status = 'verified' (unverifiedBuyer stays 'not_started')
  await sb
    .from('organizations')
    .update({ kyc_status: 'verified' })
    .eq('id', verifiedMerchant.orgId);

  const { data: dsDiv } = await sb.from('divisions').select('id').eq('code', 'DS').single();
  if (dsDiv?.id) {
    await sb
      .from('division_members')
      .upsert({ division_id: dsDiv.id, user_id: dsStaff.id, role: 'manager' });
  }
});

test.afterAll(async () => {
  test.setTimeout(240_000);
  if (originalFlag) {
    const sb = adminClient();
    if (originalFlag.length) await sb.from('site_settings').upsert({ key: 'dropship_v2_ui', value: originalFlag[0].value });
    else await sb.from('site_settings').delete().eq('key', 'dropship_v2_ui');
  }
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingOrThrow(db);
    const orgIds = [unverifiedBuyer?.orgId, verifiedMerchant?.orgId].filter(
      Boolean,
    ) as string[];
    if (orgIds.length > 0) {
      await db.query(`delete from store_orders where org_id = any($1)`, [orgIds]);
      await db.query(`delete from dropship_access_requests where org_id = any($1)`, [orgIds]);
      await db.query(`delete from dropship_seller_profiles where org_id = any($1)`, [orgIds]);
      await db.query(`delete from dropship_markets where org_id = any($1)`, [orgIds]);
    }
  } finally {
    await db.end();
  }

  await purgeTestOrgs(
    [unverifiedBuyer?.orgId, verifiedMerchant?.orgId].filter(Boolean) as string[],
    [unverifiedBuyer?.id, verifiedMerchant?.id].filter(Boolean) as string[],
  );
  await deleteTempStaff(dsStaff);
});

test('Unverified org opens Dropshipping straight away, configures non-money pages, and sees KYC gates on money/real orders (1280px & 390px axe clean)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await customerLogin(page, unverifiedBuyer!, '/account/dropship');
  await page.goto('/account/dropship');

  // Self-activated on first visit: no Activate gate, zero locked nav items, zero locked phone tabs
  await expect(page.getByTestId('dropship-activate')).toHaveCount(0);
  await expect(page.getByTestId('locked-nav-item')).toHaveCount(0);
  await expect(page.getByTestId('back-to-octopus-account')).toHaveAttribute('href', '/account');

  // Verify KYC prompt links to /account/kyc (works on both full and EA dashboard)
  const kycGate = page.locator('[data-testid="dashboard-kyc-banner"], [data-testid="ea-step-kyc"]');
  await expect(kycGate.first()).toBeVisible();
  await expect(kycGate.first().getByRole('link', { name: /Verify/i })).toHaveAttribute('href', '/account/kyc');

  await checkAxe(page, 'dropship-open-unverified-1280');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/step4-open-unverified-1280.png`, fullPage: true });

  // Phone: 0 locked phone tabs
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('locked-phone-tab')).toHaveCount(0);
  await checkAxe(page, 'dropship-open-unverified-390');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/step4-open-unverified-390.png`, fullPage: true });

  // Non-money Dropship pages open without KYC
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const [route, tid] of [
    ['/account/dropship/catalogue', 'dropship-catalogue-v2'],
    ['/account/dropship/landed-cost', 'dropship-landed-cost-page'],
    ['/account/dropship/requests', 'dropship-requests-page'],
  ] as const) {
    await page.goto(route);
    await expect(page.getByTestId(tid)).toBeVisible();
  }

  // Dropship wallet top-up is KYC-gated while general /account/wallet top-up remains unlocked
  await page.goto('/account/dropship/wallet');
  await expect(page.getByTestId('dropship-wallet-kyc-gate')).toBeVisible();
  await expect(page.getByTestId('dropship-wallet-kyc-gate').getByRole('link', { name: /KYC/i })).toHaveAttribute('href', '/account/kyc');
  await expect(page.getByTestId('transfer-submit-btn')).toBeDisabled();

  await page.goto('/account/wallet');
  await expect(page.getByTestId('dropship-wallet-kyc-gate')).toHaveCount(0);
  await expect(page.getByTestId('transfer-submit-btn')).toBeEnabled();
});

test('Verified org goes straight to Onboarding (no access request), seller profile review, KYC loss blocks orders/payments only, staff close preserves read history', async ({
  page,
  browser,
}) => {
  // 1. Verified merchant completes Onboarding (/account/dropship/onboarding at 1280px & 390px) with no staff approval step
  await page.setViewportSize({ width: 1280, height: 900 });
  await customerLogin(page, verifiedMerchant!, '/account/dropship/onboarding');
  await page.goto('/account/dropship/onboarding');

  await expect(page.getByTestId('dropship-onboarding')).toBeVisible();
  await expect(page.locator('h1')).toContainText('Set up Octopus Dropship');
  await expect(page.getByTestId('onboarding-duty-note')).toContainText('DDP');
  await expect(page.getByTestId('onboarding-duty-note')).toContainText('DAP');

  await checkAxe(page, 'onboarding-1280');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/step4-onboarding-1280.png`, fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByTestId('dropship-phone-tabs').getByRole('link', { name: 'Home' }),
  ).toHaveAttribute('aria-current', 'page');
  await checkAxe(page, 'onboarding-390');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/step4-onboarding-390.png`, fullPage: true });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByTestId('onboarding-save-markets-btn').click();

  // Step 2: Return & brand profile
  await expect(page.getByTestId('onboarding-profile-status')).toContainText(
    'Staff approval required before any shipping label is printed',
  );
  await page.getByLabel('Return street address (line 1)').fill('Warehouse 12, Al Quoz');
  await page.getByLabel('City').fill('Dubai');
  await page.getByTestId('onboarding-save-profile-btn').click();

  // Step 3: Plan & wallet ("Free while plan fees are off")
  await expect(page.getByTestId('onboarding-plan-card')).toContainText(
    'Free while plan fees are off',
  );
  await expect(page.getByTestId('onboarding-topup-link')).toHaveAttribute(
    'href',
    '/account/dropship/wallet',
  );
  await page.getByTestId('onboarding-to-step4-btn').click();

  // Step 4: Connect store placeholder
  await expect(page.getByTestId('onboarding-connect-store-placeholder')).toContainText(
    'Coming in Step 5',
  );

  // 2. Staff opens /office/dropship/merchants (1280px & 390px axe clean) & approves seller profile
  const staffCtx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const staffPage = await staffCtx.newPage();
  await staffLogin(staffPage, dsStaff!, '/office/dropship/merchants');
  await staffPage.goto('/office/dropship/merchants');

  await expect(staffPage.getByTestId('staff-merchants-page')).toBeVisible();
  await expect(staffPage.getByText(/Access requests history/)).toBeVisible();
  await expect(
    staffPage.getByTestId(`merchant-row-${verifiedMerchant!.orgId}`),
  ).toContainText('Free while plan fees are off');

  await checkAxe(staffPage, 'staff-merchants-1280');
  expect(
    await staffPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  if (SHOTS) {
    await staffPage.screenshot({ path: `${SHOTS}/step4-staff-merchants-1280.png`, fullPage: true });
  }

  await staffPage.setViewportSize({ width: 390, height: 844 });
  await checkAxe(staffPage, 'staff-merchants-390');
  expect(
    await staffPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);

  await staffPage.setViewportSize({ width: 1280, height: 1000 });
  const selectBtn = staffPage.getByTestId(`select-merchant-${verifiedMerchant!.orgId}`);
  if ((await selectBtn.innerText()).trim() !== 'Selected') {
    await selectBtn.click();
  }
  await staffPage.getByTestId('profile-review-reason').fill('Return address verified');
  await staffPage.getByTestId('approve-seller-profile-btn').click();
  await expect(staffPage.getByTestId('staff-merchants-notice')).toContainText(
    'Brand & return address approved',
  );

  // Create an in-progress paid store_order and an unpaid order for verifiedMerchant
  const db = pgClient();
  await db.connect();
  let orderNumber = '';
  let unpaidNumber = '';
  try {
    const ins = (
      await db.query(
        `insert into store_orders (
           org_id, kind, channel, external_order_id, buyer_name, shipping_address,
           destination_country, buyer_currency, shipping_method, incoterm,
           product_cents, processing_cents, shipping_cents, total_cents,
           payment_state, merchant_status, staff_stage, is_test
         ) values (
           $1, 'store', 'manual', 'S4-E2E-INPROG', 'E2E Buyer', '{"line1":"1 Marina","city":"Dubai"}'::jsonb,
           'AE', 'USD', 'standard', 'DDP', 1200, 120, 420, 1740,
           'paid', 'processing', 'packing', true
         ) returning order_number`,
        [verifiedMerchant!.orgId],
      )
    ).rows[0];
    orderNumber = ins.order_number as string;

    const unp = (
      await db.query(
        `insert into store_orders (
           org_id, kind, channel, external_order_id, buyer_name, shipping_address,
           destination_country, buyer_currency, shipping_method, incoterm,
           product_cents, processing_cents, shipping_cents, total_cents,
           payment_state, merchant_status, staff_stage, is_test
         ) values (
           $1, 'store', 'manual', 'S4-E2E-UNPAID', 'E2E Buyer 2', '{"line1":"2 Marina","city":"Dubai"}'::jsonb,
           'AE', 'USD', 'standard', 'DDP', 1200, 120, 420, 1740,
           'unpaid', 'awaiting_payment', 'unpaid', true
         ) returning order_number`,
        [verifiedMerchant!.orgId],
      )
    ).rows[0];
    unpaidNumber = unp.order_number as string;
  } finally {
    await db.end();
  }

  // 3. KYC leaves 'verified' -> Dropshipping stays OPEN (NOT paused); only paying/placing real orders & top-ups are blocked
  await adminClient()
    .from('organizations')
    .update({ kyc_status: 'more_info' })
    .eq('id', verifiedMerchant!.orgId);

  await page.goto('/account/dropship');
  await expect(page.getByTestId('dropship-paused-banner')).toHaveCount(0);

  await page.goto('/account/dropship/orders');
  await expect(page.getByTestId('orders-kyc-gate')).toBeVisible();
  await expect(page.getByTestId('orders-kyc-gate').getByRole('link', { name: /Verify/i })).toHaveAttribute('href', '/account/kyc');
  await expect(page.getByTestId(`merchant-order-row-${orderNumber}`)).toBeVisible();
  await expect(page.getByTestId(`pay-${unpaidNumber}`)).toBeDisabled();

  await page.goto('/account/dropship/settings');
  await expect(page.getByTestId('dropship-data-export-link')).toHaveAttribute(
    'href',
    '/account/dropship/export',
  );
  const kycLostExportRes = await page.request.get('/account/dropship/export');
  expect(kycLostExportRes.status()).toBe(200);
  const kycLostExportJson = await kycLostExportRes.json();
  expect(kycLostExportJson?.service?.status).toBe('on');

  // Re-verify KYC, staff closes ('off') merchant in StaffMerchants -> closed merchant STILL sees orders in progress!
  await adminClient()
    .from('organizations')
    .update({ kyc_status: 'verified' })
    .eq('id', verifiedMerchant!.orgId);
  await staffPage.reload();
  const selectBtn2 = staffPage.getByTestId(`select-merchant-${verifiedMerchant!.orgId}`);
  if ((await selectBtn2.innerText()).trim() !== 'Selected') {
    await selectBtn2.click();
  }
  await staffPage.getByTestId('merchant-status-reason').fill('Account closed per test');
  await staffPage.getByTestId('close-merchant-btn').click();
  await expect(staffPage.getByTestId('staff-merchants-notice')).toContainText('"off"');

  await page.goto('/account/dropship');
  await expect(page.getByTestId('dropship-paused-banner')).toBeVisible();

  await page.goto('/account/dropship/orders');
  await expect(page.getByTestId('orders-paused-fulfilment-note')).toBeVisible();
  await expect(page.getByTestId(`merchant-order-row-${orderNumber}`)).toBeVisible();

  await staffCtx.close();
});
