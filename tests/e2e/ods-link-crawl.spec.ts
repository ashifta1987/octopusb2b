import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { createTempCustomer, customerLogin, pgClient, purgeTestOrgs } from './helpers/customer';
import { waitForHydration } from './helpers/settled';
import { assertStagingOrThrow, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

/**
 * Permanent ODS 1.0 link-crawl gate (with `ods_preview=all`):
 * Crawls every distinct route shape reachable from anonymous public pages and signed-in customer portal/shop pages.
 * Asserts ZERO non-ODS pages (`data-theme="ods"` present) and ZERO 4xx/5xx responses.
 * File/CSV export route handlers are verified via HTTP `request.get` instead of navigation (avoiding Chromium download abort).
 */

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const SKIP_PATH = /^\/(api|_next|dev|auth\/callback|logout|signout|t\/|ws\/|images|fonts|favicon|robots|sitemap)/;
const DOWNLOAD_PATH = /^(\/account\/ledger\/statement$|\/account\/dropship\/(export|export\/csv|reports\/csv|integrations\/file\/export)$)/;

/** Collapse high-cardinality dynamic slugs so the crawl covers every route shape cleanly without scanning 200+ duplicate /p/* rows. */
function shapeKey(path: string, search: URLSearchParams): string {
  if (/^\/p\/[^/]+$/.test(path)) return '/p/[slug]';
  if (/^\/c\/.+$/.test(path)) return `/c/[depth:${path.split('/').length - 2}]`;
  if (/^\/pool\/[^/]+$/.test(path)) return '/pool/[code]';
  if (/^\/legal\/[^/]+$/.test(path) && path !== '/legal/group-buy') return path;
  if (/^\/pay\/mock\/[^/]+$/.test(path)) return '/pay/mock/[id]';
  if (/^\/account\/requests\/[^/]+$/.test(path)) return '/account/requests/[ref]';
  if (/^\/account\/orders\/[^/]+$/.test(path)) return '/account/orders/[id]';
  if (/^\/account\/turnkey\/TKP-[^/]+$/.test(path)) return '/account/turnkey/[code]';
  if (/^\/account\/dropship\/orders\/[^/]+$/.test(path)) return '/account/dropship/orders/[id]';
  if (/^\/account\/dropship\/import\/[^/]+$/.test(path)) return '/account/dropship/import/[id]';
  if (/^\/shop\/products\/[^/]+$/.test(path)) return '/shop/products/[slug]';
  if (/^\/shop\/pools\/[^/]+$/.test(path)) return '/shop/pools/[id]';
  if (/^\/shop\/turnkey\/[^/]+$/.test(path)) return '/shop/turnkey/[slug]';
  return path + (search.has('tab') ? `?tab=${search.get('tab')}` : '');
}

type AuditRow = { label: string; path: string; final: string; status: number; ods: boolean; from?: string; err?: string };

async function crawl(page: Page, ctx: BrowserContext, starts: string[], label: string, max = 140): Promise<AuditRow[]> {
  await ctx.addCookies([{ name: 'ods_preview', value: 'all', url: BASE, sameSite: 'Lax' }]);
  const seen = new Set<string>();
  const shapeCount = new Map<string, number>();
  const queue = [...starts];
  const from = new Map<string, string>();
  const rows: AuditRow[] = [];

  while (queue.length && seen.size < max) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);

    const parsed = new URL(path, BASE);
    const pathnameOnly = parsed.pathname;
    if (DOWNLOAD_PATH.test(pathnameOnly)) {
      const r = await page.request.get(path);
      rows.push({ label, path, final: path, status: r.status(), ods: true, from: from.get(path) });
      continue;
    }

    let status = 0;
    let err: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        // Wait for 'load' + hydration + brief networkidle settle so streamed <Suspense> redirects
        // (e.g. /request/dropship -> /account/dropship, /pools/start -> /login) finish on their own turn.
        const res = await page.goto(path, { waitUntil: 'load', timeout: 45_000 });
        status = res?.status() ?? 0;
        await waitForHydration(page, 10_000);
        await page.waitForLoadState('networkidle', { timeout: 2_000 }).catch(() => {});
        err = undefined;
        break;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (attempt === 0 && /interrupted by another navigation/i.test(msg)) {
          await page.waitForLoadState('load', { timeout: 5_000 }).catch(() => {});
          continue;
        }
        status = -1;
        err = msg.slice(0, 160);
        break;
      }
    }
    const final = new URL(page.url()).pathname + new URL(page.url()).search;
    const ods = (await page.locator('[data-theme="ods"]').count().catch(() => 0)) > 0;
    rows.push({ label, path, final, status, ods, from: from.get(path), ...(err ? { err } : {}) });

    const hrefs: string[] = await page
      .$$eval('a[href]', (as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href') || ''))
      .catch(() => []);
    for (const h of hrefs) {
      if (!h.startsWith('/') || h.startsWith('//')) continue;
      const u = new URL(h, BASE);
      const p = u.pathname;
      if (SKIP_PATH.test(p)) continue;
      if (/^\/(office|admin)/.test(p)) continue;
      const key = DOWNLOAD_PATH.test(p) ? p + u.search : p + (u.searchParams.has('tab') ? `?tab=${u.searchParams.get('tab')}` : '');
      const shape = DOWNLOAD_PATH.test(p) ? key : shapeKey(p, u.searchParams);
      const limit = shape === key ? 1 : 2;
      if (!seen.has(key) && !queue.includes(key) && (shapeCount.get(shape) ?? 0) < limit) {
        shapeCount.set(shape, (shapeCount.get(shape) ?? 0) + 1);
        queue.push(key);
        if (!from.has(key)) from.set(key, path);
      }
    }
  }
  return rows;
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(600_000);

test('anonymous public link crawl: every reachable page renders ODS with 2xx/3xx', async ({ page, context }) => {
  const rows = await crawl(
    page,
    context,
    [
      '/',
      '/login',
      '/signup',
      '/forgot',
      '/products',
      '/about',
      '/contact',
      '/suppliers',
      '/turnkey/catalogue',
      '/turnkey/services',
      '/turnkey/terms',
      '/pools/terms',
      '/request/sourcing',
      '/request/brand',
      '/request/dropship',
      '/3pl',
      '/3pl/apply',
      '/developers',
      '/wallet',
      '/assistant',
    ],
    'anon',
  );

  const badStatus = rows.filter((r) => r.status < 200 || r.status >= 400);
  const nonOds = rows.filter((r) => !r.ods);
  expect(badStatus, `Non-200/3xx pages: ${JSON.stringify(badStatus)}`).toEqual([]);
  expect(nonOds, `Pages without [data-theme="ods"]: ${JSON.stringify(nonOds)}`).toEqual([]);
});

test('signed-in customer crawl: every reachable shop/account/public page renders ODS with 2xx/3xx @writes', async ({ page, context }) => {
  await assertStagingOrThrow();
  const c = await createTempCustomer('crawl');
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    await db.query(
      `insert into company_services(org_id, service, status) values ($1, 'dropship', 'on') on conflict (org_id, service) do update set status = 'on'`,
      [c.orgId],
    );
  } finally {
    await db.end();
  }

  try {
    await customerLogin(page, c, '/account');
    const rows = await crawl(
      page,
      context,
      [
        '/shop',
        '/account',
        '/account/dropship',
        '/account/notifications',
        '/account/turnkey/new',
        '/account/developer',
        '/account/assistant',
        '/account/ledger',
        '/account/ledger/statement/print',
        '/account/pools',
        '/3pl',
        '/request/dropship',
        '/',
      ],
      'customer',
    );
    const badStatus = rows.filter((r) => r.status < 200 || r.status >= 400);
    const nonOds = rows.filter((r) => !r.ods);
    expect(badStatus, `Non-200/3xx customer pages: ${JSON.stringify(badStatus)}`).toEqual([]);
    expect(nonOds, `Customer pages without [data-theme="ods"]: ${JSON.stringify(nonOds)}`).toEqual([]);
  } finally {
    await purgeTestOrgs([c.orgId], [c.id]).catch(() => {});
  }
});
