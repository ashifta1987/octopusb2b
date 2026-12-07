import { test, expect, type Page } from '@playwright/test';
import { adminClient, createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { getShopFlag, setShopFlag, type ShopFlag } from './helpers/shop-flag';
import { assertStagingOrThrow, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

/**
 * Private stock pools, pass 2 UI (STAGING ONLY, migrations 297 + 298). Run with the ODS theme:
 *   E2E_ODS_PREVIEW=on npx playwright test tests/e2e/stock-pools.spec.ts --reporter=line
 *  - a merchant approved for dropshipping sees "Request private dropshipping" on a Shop product and sends it → PP- code;
 *  - a signed-in customer NOT approved for dropshipping does not see the option at all (absent, not disabled);
 *  - the request is in staff My work and the Private stock list; the staff quote form loads and a quote can be sent;
 *  - the merchant's Private stock page lists the request.
 * Everything created for the temp organisations (pools, stock purchases, approvals, notifications) is deleted afterwards.
 */
test.describe.configure({ mode: 'serial' });
const ALL_ON = Object.fromEntries(['dashboard', 'find', 'product_detail', 'landed_cost', 'requests', 'wallet', 'settings', 'support', 'stores', 'import_list',
  'pushed', 'pricing', 'packing', 'orders', 'reports', 'billing', 'samples'].map((k) => [k, true]));

let merchant: TempCustomer | null = null;
let outsider: TempCustomer | null = null;
let staff: TempStaff | null = null;
let product: { id: string; slug: string; title: string } | null = null;
let pool: { id: string; code: string } | null = null;
let originalFeatures: { value: unknown }[] = [];
let originalFlag: { value: unknown }[] = [];
let originalShopSnap: { value: ShopFlag } | null = null;

async function sql<T = Record<string, unknown>>(q: string, p: unknown[] = []): Promise<T[]> {
  const db = pgClient();
  await db.connect();
  try { await assertStagingDatabase(db); return (await db.query(q, p)).rows as T[]; } finally { await db.end(); }
}

async function openProduct(page: Page) {
  await page.goto(`/shop/products/${product!.slug}`);
  await expect(page.getByTestId('request-quote')).toBeVisible({ timeout: 30_000 });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await assertStagingOrThrow();
  const sb = adminClient();
  const [{ data: flag }, { data: feats }] = await Promise.all([
    sb.from('site_settings').select('value').eq('key', 'dropship_v2_ui'),
    sb.from('site_settings').select('value').eq('key', 'dropship_features'),
  ]);
  originalFlag = (flag ?? []) as { value: unknown }[];
  originalFeatures = (feats ?? []) as { value: unknown }[];
  originalShopSnap = { value: await getShopFlag() };
  await sb.from('site_settings').upsert({ key: 'dropship_v2_ui', value: true, description: 'stock pools e2e' });
  await sb.from('site_settings').upsert({ key: 'dropship_features', value: ALL_ON, is_public: true });
  await setShopFlag(true);

  merchant = await createTempCustomer('ppool');
  await sql(`update organizations set kyc_status = 'verified' where id = $1`, [merchant.orgId]);
  await sql(`insert into company_services(org_id, service, status, started_at) values ($1, 'dropship', 'on', now())
             on conflict (org_id, service) do update set status = 'on', started_at = coalesce(company_services.started_at, now())`, [merchant.orgId]);
  // not approved for dropshipping: no company_services row (and this test never opens a /account/dropship page for them,
  // which would self-activate dropshipping)
  outsider = await createTempCustomer('ppno');
  await sql(`update organizations set kyc_status = 'verified' where id = $1`, [outsider.orgId]);
  staff = await createTempStaff('admin');

  product = (await sql<{ id: string; slug: string; title: string }>(
    `select id, slug, title from products where status = 'live' and archived_at is null and image_url is not null
      order by featured desc, created_at desc limit 1`))[0] ?? null;
  if (!product) throw new Error('needs a live Sourcing product on staging');
});

test.afterAll(async () => {
  test.setTimeout(240_000);
  const sb = adminClient();
  if (originalFeatures.length) await sb.from('site_settings').upsert({ key: 'dropship_features', value: originalFeatures[0].value, is_public: true });
  if (originalFlag.length) await sb.from('site_settings').upsert({ key: 'dropship_v2_ui', value: originalFlag[0].value });
  else await sb.from('site_settings').delete().eq('key', 'dropship_v2_ui');
  if (originalShopSnap) await setShopFlag(originalShopSnap.value);
  const orgs = [merchant?.orgId, outsider?.orgId].filter(Boolean) as string[];
  if (orgs.length) {
    const ids = (await sql<{ id: string }>(`select id from private_pools where merchant_id = any($1)`, [orgs])).map((r) => r.id);
    if (ids.length) {
      await sql(`update private_pools set approval_id = null where id = any($1)`, [ids]);
      await sql(`delete from approvals where ref_type = 'private_pool' and ref_id = any($1)`, [ids]);
      await sql(`delete from notifications where link = any($1)`, [ids.map((i) => `/office/dropship/private-pools/${i}`)]).catch(() => {});
    }
    await sql(`delete from approvals where org_id = any($1)`, [orgs]);
    await sql(`delete from stock_purchases where merchant_id = any($1)`, [orgs]);
    await sql(`delete from private_pools where merchant_id = any($1)`, [orgs]);
  }
  await deleteTempStaff(staff);
  const users = [merchant?.id, outsider?.id].filter(Boolean) as string[];
  if (orgs.length) await purgeTestOrgs(orgs, users);
});

test('a signed-in customer not approved for dropshipping does not see "Request private dropshipping"', async ({ page }) => {
  test.setTimeout(120_000);
  await customerLogin(page, outsider!, `/shop/products/${product!.slug}`);
  await openProduct(page);
  await expect(page.getByTestId('request-private-dropship')).toHaveCount(0);
  await expect(page.getByText('Request private dropshipping')).toHaveCount(0);
});

test('an approved merchant requests private dropshipping and gets a PP code', async ({ page }) => {
  test.setTimeout(120_000);
  await customerLogin(page, merchant!, `/shop/products/${product!.slug}`);
  await openProduct(page);
  const card = page.getByTestId('request-private-dropship');
  await expect(card).toBeVisible();
  await card.click();
  const drawer = page.getByTestId('drawer-private');
  await expect(drawer).toBeVisible();
  // required fields are checked before sending
  await drawer.getByTestId('private-qty').fill('');
  await page.getByTestId('private-submit').click();
  await expect(drawer.getByText('Enter the quantity you want (1 or more).')).toBeVisible();
  await drawer.getByTestId('private-qty').fill('250');
  await drawer.getByTestId('private-branding-yes').check();
  await drawer.getByTestId('private-market').selectOption('AE');
  await drawer.getByTestId('private-note').fill('E2E: black colour, retail box');
  await page.getByTestId('private-submit').click();
  const code = drawer.getByTestId('private-done-code');
  await expect(code).toContainText(/PP-\d+/, { timeout: 30_000 });
  const text = (await code.textContent()) ?? '';
  const [row] = await sql<{ id: string; code: string; requested_qty: number; wants_branding: boolean; target_market: string; status: string }>(
    `select id, code, requested_qty, wants_branding, target_market, status from private_pools where merchant_id = $1 order by created_at desc limit 1`, [merchant!.orgId]);
  expect(row).toMatchObject({ requested_qty: 250, wants_branding: true, target_market: 'AE', status: 'requested' });
  expect(text).toContain(row.code);
  pool = { id: row.id, code: row.code };
  const html = await drawer.innerHTML();
  expect(html).not.toMatch(/supplier|factory/i);
});

test('staff: the request is in My work and the Private stock list; the quote form loads and sends a quote', async ({ page }) => {
  test.setTimeout(180_000);
  expect(pool).not.toBeNull();
  await staffLogin(page, staff!, '/office/my-work');
  await page.goto('/office/my-work');
  const grid = page.getByTestId('my-work-grid');
  await expect(grid).toBeVisible({ timeout: 30_000 });
  await grid.getByPlaceholder(/search in my work/i).fill(pool!.code);
  await expect(grid).toContainText(pool!.code);
  await expect(grid).toContainText('Private stock');

  await page.goto('/office/dropship/private-pools');
  const row = page.getByTestId(`staff-pool-row-${pool!.code}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText('250');
  await expect(row).toContainText('Requested');
  await row.getByRole('link', { name: pool!.code }).click();
  await expect(page).toHaveURL(new RegExp(`/office/dropship/private-pools/${pool!.id}`));

  const form = page.getByTestId('pool-quote-form');
  await expect(form).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('pool-fees')).toBeVisible();
  await expect(page.getByTestId('pool-fees')).toContainText('Storage per m³ per day');
  await expect(form.getByTestId('pool-quote-qty')).toHaveValue('250');
  await form.getByTestId('pool-quote-unit').fill('4.20');
  await expect(form.getByTestId('pool-quote-total')).toHaveText(/US\$\s?1,050\.00/);
  await form.getByTestId('pool-quote-submit').click();
  await expect(page.getByTestId('pool-quote-msg')).toContainText(/Quote (sent|saved)/, { timeout: 30_000 });
  const [after] = await sql<{ agreed_unit_cost_cents: string | null; agreed_qty: number | null; approval_id: string | null; status: string; pending_quote: { unit_cost_cents: number; qty: number } | null }>(
    `select agreed_unit_cost_cents, agreed_qty, approval_id, status, pending_quote from private_pools where id = $1`, [pool!.id]);
  // waiting for approval: the draft is held in pending_quote (unreadable by the merchant); once approved it is on the pool
  const cost = after.status === 'requested' ? after.pending_quote?.unit_cost_cents : Number(after.agreed_unit_cost_cents);
  const qty = after.status === 'requested' ? after.pending_quote?.qty : after.agreed_qty;
  expect(Number(cost)).toBe(420);
  expect(qty).toBe(250);
  if (after.status === 'requested') expect(after.agreed_unit_cost_cents).toBeNull();
  if (after.status === 'requested') {
    // above the limit (no account manager for a temp company → the owner decides): the outcome is shown with a link
    await page.reload();
    await expect(page.getByTestId('pool-approval-waiting')).toContainText('Waiting for approval by the owner/manager');
    await expect(page.getByTestId('pool-approval-waiting').getByRole('link', { name: 'Open approvals' })).toHaveAttribute('href', '/admin/approvals');
  } else {
    expect(after.status).toBe('quoted');
  }
});

test('merchant: Private stock lists the request in plain words', async ({ page }) => {
  test.setTimeout(120_000);
  expect(pool).not.toBeNull();
  await customerLogin(page, merchant!, '/account/dropship/private-stock');
  await page.goto('/account/dropship/private-stock');
  const card = page.getByTestId(`private-pool-${pool!.code}`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  const [st] = await sql<{ status: string }>(`select status from private_pools where id = $1`, [pool!.id]);
  if (st.status === 'quoted') {
    await expect(page.getByTestId(`private-pool-status-${pool!.code}`)).toContainText('Your quote is ready');
    await expect(card).toContainText(/US\$\s?4\.20/);
    await expect(card.getByTestId(`private-accept-${pool!.code}`)).toBeVisible();
  } else {
    await expect(page.getByTestId(`private-pool-status-${pool!.code}`)).toContainText('We are preparing your quote');
    await expect(card).toContainText('250');
    await expect(card.getByTestId(`private-accept-${pool!.code}`)).toHaveCount(0);
  }
  const html = await card.innerHTML();
  expect(html).not.toMatch(/supplier|factory/i);
});
