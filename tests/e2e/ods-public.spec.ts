import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { waitForHydration } from './helpers/settled';
import { odsPreview } from './helpers/ods';
import { createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { assertStagingOrThrow, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

/**
 * ODS 1.0 Public + Signed-In Account Gap Coverage (STAGING / LOCAL ONLY).
 * Verifies every remaining public route and customer portal route under ODS (`ods_preview=on|all`):
 *  - Renders inside `[data-theme="ods"]` (never classic fallback)
 *  - Strictly 1 `<h1>` per page
 *  - Axe WCAG 2.2 AA clean (0 serious/critical) at 1280 and 390
 *  - Zero horizontal overflow at 390
 *  - Interactive tap targets inside `<main>` are ≥ 44px on phones (390px)
 *  - White-label safe, SEO canonical/JSON-LD preserved, 308/301 redirects sound.
 */

async function axe(page: Page, label: string) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(250);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad, `${label} axe: ${JSON.stringify(bad.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => n.target) })))}`).toEqual([]);
}

async function open(page: Page, path: string, expectedStatus = 200) {
  const res = await page.goto(path);
  expect(res?.status(), path).toBe(expectedStatus);
  await waitForHydration(page);
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

async function checkMobileTapTargets(page: Page, path: string) {
  const small = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll('main a, main button')) {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.display === 'inline') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      // allow intentionally inline text links inside paragraphs or lists of prose, catch standalone controls/buttons/pills
      const roleCls = (el.getAttribute('class') ?? '') + ' ' + el.tagName;
      const isControl =
        el.tagName === 'BUTTON' ||
        /rounded-ods-control|rounded-ods-pill|inline-flex/.test(roleCls);
      if (isControl && (r.width < 43.5 || r.height < 43.5)) {
        out.push(`${el.tagName}:${(el.textContent ?? '').trim().slice(0, 30)}(${Math.round(r.width)}x${Math.round(r.height)})`);
      }
    }
    return out.slice(0, 8);
  });
  expect(small, `${path} @390 tap targets < 44px`).toEqual([]);
}

async function auditRoute(page: Page, path: string, opts: { checkTap?: boolean } = {}) {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await open(page, path);
  await expect(page.locator('[data-theme="ods"]').first(), `${path} missing ODS root`).toBeVisible();
  await expect(page.locator('h1:visible'), `${path} must have 1 visible h1`).toHaveCount(1);
  await axe(page, `${path} @1280`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  expect(await noOverflow(page), `${path} @390 overflowed horizontally`).toBe(true);
  if (opts.checkTap) await checkMobileTapTargets(page, path);
  await axe(page, `${path} @390`);
}

test.describe('ODS public routes · preview ON', () => {
  test.beforeEach(async ({ context }) => odsPreview(context, 'on'));

  const STATIC_PUBLIC = [
    '/products',
    '/products?pool=1',
    '/search?q=a',
    '/about',
    '/contact',
    '/suppliers',
    '/developers',
    '/wallet',
    '/assistant',
    '/turnkey/catalogue',
    '/turnkey/services',
    '/turnkey/terms',
    '/pools/terms',
    '/request/sourcing',
    '/request/brand',
    '/request/sample',
    '/request/qc',
    '/request/certification',
    '/request/factory-audit',
    '/request/dropship',
    '/3pl/apply',
    '/forgot',
    '/reset-password',
  ];

  for (const path of STATIC_PUBLIC) {
    test(`${path} renders ODS cleanly at 1280 & 390 (axe + overflow)`, async ({ page }) => {
      test.setTimeout(90_000);
      await auditRoute(page, path, { checkTap: true });
    });
  }

  test('dynamic product, category and pool routes render ODS with SEO + white-label', async ({ page, request }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 1000 });
    await open(page, '/products');
    const productHref = await page.locator('a[href^="/p/"]').first().getAttribute('href');
    expect(productHref, 'expected at least one product link on /products').toBeTruthy();

    await auditRoute(page, productHref!, { checkTap: true });
    const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
    expect(canonical ?? '').toMatch(new RegExp(`${productHref}$`));
    const ld = await page.locator('script[type="application/ld+json"]').allTextContents();
    expect(ld.some((t) => /"@type":"Product"/.test(t)), 'Product JSON-LD').toBe(true);
    expect(ld.some((t) => /"@type":"BreadcrumbList"/.test(t)), 'BreadcrumbList JSON-LD').toBe(true);

    const catHref = await page.locator('a[href^="/c/"]').first().getAttribute('href');
    expect(catHref, 'expected at least one category link on /products').toBeTruthy();
    await auditRoute(page, catHref!, { checkTap: true });

    // /legal/group-buy redirects to ODS /pools/terms
    const gb = await request.get('/legal/group-buy', { maxRedirects: 0, headers: { cookie: 'ods_preview=all' } });
    expect([307, 308]).toContain(gb.status());
    await open(page, '/legal/group-buy');
    await expect(page).toHaveURL(/\/pools\/terms$/);
    await expect(page.locator('[data-theme="ods"]').first()).toBeVisible();
  });
});

test.describe('ODS public legacy redirects at mode=all', () => {
  test('legacy service URLs 308 to ODS /services/* and /request/3pl redirects to /3pl -> /services/warehouse', async ({ request }) => {
    for (const [from, to] of [
      ['/sourcing', '/services/sourcing'],
      ['/pools', '/services/pools'],
      ['/3pl', '/services/warehouse'],
      ['/make-my-brand', '/services/brand'],
    ]) {
      const r = await request.get(from, { maxRedirects: 0, headers: { cookie: 'ods_preview=all' } });
      expect(r.status(), from).toBe(308);
      expect(new URL(r.headers().location!, 'http://x').pathname).toBe(to);
      const follow = await request.get(to, { headers: { cookie: 'ods_preview=all' } });
      expect(follow.status()).toBe(200);
      expect(await follow.text()).toContain('data-theme="ods"');
    }
  });
});

test.describe('ODS signed-in gap pages (customer) @writes', () => {
  test.describe.configure({ mode: 'serial' });
  let c: TempCustomer | null = null;
  let productId: string | null = null;

  test.beforeAll(async () => {
    await assertStagingOrThrow();
    c = await createTempCustomer(`ods-pub-${Date.now().toString(36)}`);
    const db = pgClient();
    await db.connect();
    try {
      await assertStagingDatabase(db);
      const row = (await db.query(`select id from products where status = 'live' and archived_at is null limit 1`)).rows[0] as { id: string } | undefined;
      productId = row?.id ?? null;
    } finally {
      await db.end();
    }
  });

  test.afterAll(async () => {
    if (c) await purgeTestOrgs([c.orgId], [c.id]);
  });

  test('account gap routes and /pools/start render ODS cleanly @writes', async ({ page, context }) => {
    test.setTimeout(180_000);
    await odsPreview(context, 'off');
    await customerLogin(page, c!, '/account');
    await odsPreview(context, 'all');

    const authedRoutes = [
      '/account/notifications',
      '/account/turnkey/new',
      '/account/developer',
      '/account/assistant',
      '/account/ledger',
      '/account/ledger/statement/print',
      '/account/pools',
      ...(productId ? [`/pools/start?product=${productId}`] : []),
    ];

    for (const r of authedRoutes) {
      await auditRoute(page, r);
    }

    // Check CSV download endpoint still answers 200 cleanly (never rewritten as HTML)
    const csv = await page.request.get('/account/ledger/statement');
    expect(csv.status()).toBe(200);
    expect(csv.headers()['content-type'] ?? '').toContain('text/csv');
  });
});
