import { test, expect, type Page } from '@playwright/test';
import { adminClient } from './helpers/customer';
import { waitForHydration } from './helpers/settled';

/** ADDON-44-F (staging): boards 24 (public product page), 25 (3PL request) and 26 (Make My Brand request). */
let user: { id: string; email: string; password: string; org: string } | null = null;
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const admin = adminClient();
  const { data: env } = await admin.from('site_settings').select('value').eq('key', 'app_environment').maybeSingle();
  if (env?.value !== 'staging') throw new Error('staging only');
  const { data: org } = await admin.from('organizations').select('id').eq('wallet_reference', 'W-10015').single();
  const email = `e2e.brand+${Date.now()}@demo.octopusb2b.com`, password = `E2e-${Date.now()}-Mb!`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  await admin.from('profiles').upsert({ id: data.user!.id, full_name: 'E2E Brand', email });
  await admin.from('org_members').insert({ org_id: org!.id, user_id: data.user!.id, member_role: 'buyer' });
  user = { id: data.user!.id, email, password, org: org!.id };
});
test.afterAll(async () => {
  if (!user) return;
  const admin = adminClient();
  const { data: rows } = await admin.from('brand_projects').select('id, logo_paths').eq('created_by', user.id);
  const paths = (rows ?? []).flatMap((r) => r.logo_paths as string[]);
  if (paths.length) await admin.storage.from('brand-logos').remove(paths);
  await admin.from('brand_projects').delete().eq('created_by', user.id);
  await admin.from('org_members').delete().eq('user_id', user.id);
  await admin.auth.admin.deleteUser(user.id);
});
async function login(page: Page, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await waitForHydration(page);
  await page.getByLabel(/email/i).filter({ visible: true }).first().fill(user!.email);
  const nextStep = page.getByTestId('email-continue');
  if (await nextStep.isVisible().catch(() => false)) {
    await nextStep.click();
    await page.getByLabel(/^password/i).filter({ visible: true }).first().waitFor({ timeout: 10_000 });
  }
  await page.getByLabel(/^password/i).filter({ visible: true }).first().fill(user!.password);
  await page.getByRole('button', { name: /^(log|sign) in$/i }).first().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
}

test('24 · product page: verified factory panel with factory code chip, five paths, wallet prepayment structure', async ({ page }) => {
  // the v2 product page (factory panel, five paths) is the ODS page; with the theme switched off /p/[slug] is today's page
  test.skip(!process.env.E2E_ODS_PREVIEW, 'v2 product page renders only with the ODS theme on');
  const admin = adminClient();
  const { data: sups } = await admin.from('suppliers').select('id, code, legal_name').eq('verified', true).is('archived_at', null);
  const sup = (sups ?? []).find((s) => s.code);
  const { data: p } = await admin.from('products').select('slug').eq('status', 'live').eq('supplier_id', sup!.id).limit(1).single();
  await page.goto(`/p/${p!.slug}`);
  const vf = page.getByTestId('verified-factory-panel');
  await expect(vf).toBeVisible();
  await expect(vf.getByTestId('factory-code-chip')).toContainText(sup!.code);
  await expect(vf).toContainText('Quote this number · name released with your quote');
  if (sup!.legal_name && sup!.legal_name.length >= 4) {
    await expect(page.locator('main')).not.toContainText(sup!.legal_name);
  }
  const ways = page.getByTestId('product-ways');
  await expect(ways.getByTestId('request-quote')).toBeVisible();
  for (const t of ['pool', 'sample', 'brand', 'dropship']) await expect(ways.getByTestId(`path-card-${t}`)).toBeVisible();
  await expect(page.getByTestId('how-order-structured')).toContainText('prepayment');
  expect(await page.locator('main').innerText()).not.toMatch(/by card/i);
});

test('25 · 3PL request: /request/3pl opens the Warehouse OS intro; the 3PL tab points there', async ({ page }) => {
  await page.goto('/request/3pl');
  await expect(page).toHaveURL(/\/3pl$/);
  await expect(page.getByTestId('wh-intro')).toBeVisible();
  await page.goto('/request/sourcing');
  await expect(page.getByTestId('request-tab-3pl')).toHaveAttribute('href', '/3pl');
  await expect(page.getByTestId('request-tab-brand')).toContainText('Make My Brand');
  await expect(page.getByTestId('warehouse-cards')).toHaveCount(0);
});

test('26 · Make My Brand request: 3 steps, private logo upload, MB reference, project with a signed logo link', async ({ page }) => {
  await login(page, '/request/brand');
  await page.goto('/request/brand');
  const w = page.getByTestId('brand-wizard');
  await expect(w.getByTestId('brand-next')).toBeDisabled();
  await expect(w.getByTestId('next-reason')).toContainText('Choose a product');
  await w.getByTestId('brand-products').locator('label').first().click();
  await w.getByRole('button', { name: 'UAE', exact: true }).click();
  await w.getByLabel('Quantity (units)').fill('500');
  await w.getByTestId('brand-next').click();
  await w.locator('input[name="brandName"]').fill('Nova Home');
  await w.locator('input[name="artworkRoute"][value="logo_only"]').check();
  await w.locator('input[name="method"][value="laser"]').check();
  await w.locator('input[name="packaging"][value="colour_box"]').check();
  await page.locator('#mb-logo').setInputFiles({ name: 'nova-logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>') });
  await expect(w.getByText('nova-logo.svg')).toBeVisible();
  await w.getByTestId('brand-next').click();
  await w.locator('input[name="dest"][value="warehouse"]').check();
  await w.getByRole('button', { name: 'Shopify', exact: true }).click();
  await expect(w.getByTestId('brand-summary')).toContainText('Laser engraving');
  await w.getByTestId('brand-send').click();
  await expect(page.getByTestId('brand-success')).toBeVisible({ timeout: 30_000 });
  const ref = await page.getByTestId('brand-ref').innerText();
  expect(ref).toMatch(/^MB-\d{4,}$/);
  await page.getByRole('link', { name: 'Open my brand project' }).click();
  const card = page.locator(`[id="${ref}"]`);
  await expect(card).toBeVisible();
  const href = await card.getByTestId('logo-link').getAttribute('href');
  expect(href).toMatch(/\/storage\/v1\/object\/sign\/brand-logos\/.+token=/);
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
});
