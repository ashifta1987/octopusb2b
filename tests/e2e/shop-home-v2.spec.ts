import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { waitForHydration } from './helpers/settled';
import { odsPreview } from './helpers/ods';
import { createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

/**
 * Redesigned /shop home verification (docs/design/shop/SHOP-REDESIGN-PROMPT.md + owner rules).
 * Covers every Definition-of-Done check with measured values at 390x844 and 1440x900.
 * STAGING / LOCAL ONLY.
 */
const SHOTS = process.env.SHOP_HOME_SHOTS ?? process.env.ODS_SHOTS;

function relLuminance(rgb: [number, number, number]): number {
  const ch = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(rgb[0]) + 0.7152 * ch(rgb[1]) + 0.0722 * ch(rgb[2]);
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const [l1, l2] = [relLuminance(a), relLuminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

function parseRgb(str: string): [number, number, number] {
  const m = str.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
  if (!m) throw new Error(`Unexpected RGB color: ${str}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

async function axe(page: Page, label: string) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(250);
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    bad,
    `${label} axe violations: ${JSON.stringify(bad.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => n.target) })))}`,
  ).toEqual([]);
}

async function open(page: Page, path: string) {
  const res = await page.goto(path, { waitUntil: 'load' });
  expect(res?.status(), path).toBe(200);
  await waitForHydration(page);
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
}

test.describe('Shop Home v2 · Definition of Done @390 and @1440', () => {
  test.describe.configure({ mode: 'serial' });
  let customer: TempCustomer | null = null;

  test.beforeAll(async () => {
    customer = await createTempCustomer(`shop-v2-${Date.now().toString(36)}`);
  });

  test.afterAll(async () => {
    if (customer) await purgeTestOrgs([customer.orgId], [customer.id]);
  });

  test('all Definition of Done checks at 390x844 and 1440x900, category links, focus rings, and empty states', async ({ page, context }, testInfo) => {
    test.setTimeout(240_000);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const baseURL = testInfo.project.use.baseURL ?? process.env.E2E_BASE_URL ?? 'http://localhost:3000';
    await odsPreview(context, 'off', baseURL);
    await customerLogin(page, customer!, '/account');
    await odsPreview(context, 'on', baseURL);

    // ───────── 1. Check 1440x900 desktop layout, order, card spec, DoD assertions ─────────
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '/shop');

    await expect(page.getByTestId('shop-main')).toBeVisible();
    await expect(page.getByTestId('shop-context-bar')).toBeVisible();
    await expect(page.getByTestId('welcome-bar')).toHaveCount(0);
    await expect(page.getByTestId('unverified-banner')).toHaveCount(0);
    await expect(page.getByTestId('dropship-request-access')).toHaveCount(0);

    // Page section order: sourcing -> pools -> dropship -> turnkey -> brand -> 3pl
    const order = await page.getByTestId('service-section').evaluateAll((els) => els.map((e) => e.getAttribute('data-service')));
    expect(order).toEqual(['sourcing', 'pools', 'dropship', 'turnkey', 'brand', '3pl']);

    // Sourcing grid has 16 cards (4 across at 1440)
    const sourcingCards = page.locator('[aria-label="Sourcing products items"] article');
    const sourcingCount = await sourcingCards.count();
    expect(sourcingCount).toBe(16);

    const desktopCardColumns = await sourcingCards.evaluateAll((els) => {
      const tops = els.slice(0, 4).map((e) => Math.round(e.getBoundingClientRect().top));
      return new Set(tops).size;
    });
    expect(desktopCardColumns).toBe(1); // first 4 cards share row 1

    // Brand and Warehouse are service banners (0 product cards inside, 4 plain capability items)
    for (const bannerSvc of ['brand', '3pl']) {
      const banner = page.locator(`[data-testid="service-section"][data-service="${bannerSvc}"]`);
      await expect(banner.locator('article')).toHaveCount(0);
      await expect(banner.locator('ul li')).toHaveCount(4);
    }

    // Check product card spec on Sourcing cards
    const firstCard = sourcingCards.first();
    await expect(firstCard.locator('h3 a[href^="/shop/products/"]')).toBeVisible();
    await expect(firstCard.locator('dl')).toBeVisible();
    await expect(firstCard.locator('dl')).toContainText('From');
    await expect(firstCard.locator('dl')).toContainText('MOQ');
    await expect(firstCard.locator('dl')).toContainText('Lead time');
    await expect(firstCard).toContainText('Octopus Verified Factory');
    await expect(firstCard.getByRole('link', { name: /Request quote/i })).toBeVisible();
    const cartBtn = firstCard.getByTestId('card-add-to-cart');
    await expect(cartBtn).toHaveAttribute('aria-label', /^Add .+ to cart$/);
    const cartBox = await cartBtn.boundingBox();
    expect(cartBox?.width).toBeGreaterThanOrEqual(44);
    expect(cartBox?.height).toBeGreaterThanOrEqual(44);

    // Check image ratio agreement on 1:1 product cards
    const imgRatios = await sourcingCards.evaluateAll((els) =>
      els.slice(0, 4).map((el) => {
        const img = el.querySelector('img');
        if (!img) return null;
        const r = img.getBoundingClientRect();
        return {
          wAttr: Number(img.getAttribute('width')),
          hAttr: Number(img.getAttribute('height')),
          boxW: Math.round(r.width),
          boxH: Math.round(r.height),
        };
      }),
    );
    for (const ir of imgRatios) {
      if (ir) {
        expect(ir.wAttr).toBe(ir.hAttr);
        expect(Math.abs(ir.boxW - ir.boxH)).toBeLessThanOrEqual(2);
      }
    }

    // Check card hover does not use transform / scale
    await firstCard.hover();
    const hoverTransform = await firstCard.evaluate((el) => getComputedStyle(el).transform);
    expect(hoverTransform).toBe('none');

    // Category filter desktop wrapping + label check
    await expect(page.getByText('Filter products by category')).toBeVisible();
    const chipMetrics1440 = await page.getByTestId('category-chips').evaluate((nav) => {
      const links = [...nav.querySelectorAll('a[href]')];
      const maxRight = Math.max(...links.map((l) => l.getBoundingClientRect().right));
      const minHeight = Math.min(...links.map((l) => l.getBoundingClientRect().height));
      return {
        allLinks: links.length > 0 && nav.querySelectorAll('button').length === 0,
        maxRight: Math.round(maxRight),
        minHeight: Math.round(minHeight),
        overflowsViewport: nav.scrollWidth > nav.clientWidth + 1,
      };
    });
    expect(chipMetrics1440.allLinks).toBe(true);
    expect(chipMetrics1440.maxRight).toBeLessThanOrEqual(1440);
    expect(chipMetrics1440.minHeight).toBeGreaterThanOrEqual(44);
    expect(chipMetrics1440.overflowsViewport).toBe(false);

    // Check interactive targets >= 24px at 1440
    const under24At1440 = await page.evaluate(() =>
      [...document.querySelectorAll('a[href],button')]
        .map((e) => {
          const r = e.getBoundingClientRect();
          return { text: (e.textContent ?? '').trim().slice(0, 40), w: Math.round(r.width), h: Math.round(r.height) };
        })
        .filter((x) => x.w && (x.w < 24 || x.h < 24)),
    );
    expect(under24At1440, 'interactive elements under 24px at 1440').toEqual([]);

    // Check headings, counts, banned strings, landmarks, skip link, images at 1440
    const docMetrics1440 = await page.evaluate(() => {
      const h1Count = document.querySelectorAll('h1').length;
      const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((h) => Number(h.tagName.slice(1)));
      let skipped = 0;
      for (let i = 1; i < headings.length; i++) {
        if (headings[i] - headings[i - 1] > 1) skipped++;
      }
      const badH2s = [...document.querySelectorAll('h2')]
        .map((h) => h.textContent ?? '')
        .filter((t) => /[a-z]\d/i.test(t));
      const bodyText = document.body.innerText;
      const productCountMatches = bodyText.match(/\b\d+\s*products?\b/gi) ?? [];
      const bannedPhrases = [
        'Rates not set yet',
        'In your quote',
        'Shenzhen warehouse',
        'collection agent',
        'factory-to-buyer',
        'Delivered DDP',
        'priced in US$',
      ].filter((p) => bodyText.toLowerCase().includes(p.toLowerCase()));
      const emptyStates = [...document.querySelectorAll('[data-testid="empty-state"]')];
      const emptyWithoutAction = emptyStates.filter((es) => es.querySelectorAll('a[href],button').length === 0).length;
      const imgsMissingAlt = [...document.querySelectorAll('img')].filter((i) => !i.hasAttribute('alt')).length;
      const brokenImgs = [...document.querySelectorAll('img')].filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.src);
      return {
        h1Count,
        skipped,
        mainCount: document.querySelectorAll('main').length,
        headerCount: document.querySelectorAll('header').length,
        footerCount: document.querySelectorAll('footer').length,
        badH2s,
        productCountMatches,
        bannedPhrases,
        emptyStatesCount: emptyStates.length,
        emptyWithoutAction,
        imgsMissingAlt,
        brokenImgs,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    expect(docMetrics1440.h1Count).toBe(1);
    expect(docMetrics1440.skipped).toBe(0);
    expect(docMetrics1440.mainCount).toBe(1);
    expect(docMetrics1440.headerCount).toBe(1);
    expect(docMetrics1440.footerCount).toBe(1);
    expect(docMetrics1440.badH2s).toEqual([]);
    expect(docMetrics1440.productCountMatches).toEqual([]);
    expect(docMetrics1440.bannedPhrases).toEqual([]);
    expect(docMetrics1440.emptyWithoutAction).toBe(0);
    expect(docMetrics1440.imgsMissingAlt).toBe(0);
    expect(docMetrics1440.brokenImgs).toEqual([]);
    expect(docMetrics1440.overflowX).toBe(false);

    // Check skip link is first tab stop
    await page.locator('body').focus().catch(() => {});
    await page.keyboard.press('Tab');
    const firstTabHref = await page.evaluate(() => document.activeElement?.getAttribute('href'));
    expect(firstTabHref).toBe('#main');

    // Check context-aware focus ring on 10+ light controls AND dark controls
    const lightControls: { label: string; outlineColor: string; outlineWidth: string; outlineOffset: string; ratioWhite: number; ratioCanvas: number }[] = [];
    const darkControls: { label: string; outlineColor: string; ratioNavy: number }[] = [];

    for (let i = 0; i < 28 && (lightControls.length < 12 || darkControls.length < 3); i++) {
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return null;
        const st = getComputedStyle(el);
        const isDark = Boolean(el.closest('[data-testid="shop-header"], [data-surface="dark"]'));
        return {
          label: (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 35),
          outlineColor: st.outlineColor,
          outlineWidth: st.outlineWidth,
          outlineOffset: st.outlineOffset,
          isDark,
        };
      });
      if (info) {
        const rgb = parseRgb(info.outlineColor);
        if (info.isDark) {
          const ratioNavy = contrast(rgb, [26, 23, 74]);
          darkControls.push({ label: info.label, outlineColor: info.outlineColor, ratioNavy });
          expect(ratioNavy, `Dark focus contrast on ${info.label}`).toBeGreaterThanOrEqual(3);
          expect(info.outlineColor).toBe('rgb(245, 158, 11)');
        } else {
          const ratioWhite = contrast(rgb, [255, 255, 255]);
          const ratioCanvas = contrast(rgb, [244, 246, 249]);
          lightControls.push({
            label: info.label,
            outlineColor: info.outlineColor,
            outlineWidth: info.outlineWidth,
            outlineOffset: info.outlineOffset,
            ratioWhite,
            ratioCanvas,
          });
          expect(ratioWhite, `Light focus contrast vs #FFFFFF on ${info.label}`).toBeGreaterThanOrEqual(3);
          expect(ratioCanvas, `Light focus contrast vs #F4F6F9 on ${info.label}`).toBeGreaterThanOrEqual(3);
          expect(info.outlineColor).toBe('rgb(26, 23, 74)');
          expect(info.outlineWidth).toBe('3px');
          expect(info.outlineOffset).toBe('2px');
        }
      }
      await page.keyboard.press('Tab');
    }
    expect(lightControls.length).toBeGreaterThanOrEqual(10);
    expect(darkControls.length).toBeGreaterThanOrEqual(2);

    // Also focus the dark RFQ catch-all CTA explicitly via keyboard/focus-visible
    const rfqCta = page.getByTestId('request-product').locator('a[href]');
    await rfqCta.scrollIntoViewIfNeeded();
    await page.locator('[data-testid="shop-footer"] a').first().focus().catch(() => {});
    // Shift+Tab back onto RFQ CTA
    await page.keyboard.press('Shift+Tab');
    const rfqOutline = await rfqCta.evaluate((el) => {
      const st = getComputedStyle(el);
      return { outlineColor: st.outlineColor, outlineWidth: st.outlineWidth, outlineOffset: st.outlineOffset };
    });
    expect(rfqOutline.outlineColor).toBe('rgb(245, 158, 11)');
    expect(contrast(parseRgb(rfqOutline.outlineColor), [26, 23, 74])).toBeGreaterThanOrEqual(3);

    // Check explainer link disambiguation (no identical text pointing to different routes)
    const linkPairs = await page.evaluate(() =>
      [...document.querySelectorAll('a[href]')].map((a) => ({
        name: (a.textContent ?? '').replace(/\s+/g, ' ').trim(),
        href: a.getAttribute('href') ?? '',
      })),
    );
    const byName = new Map<string, Set<string>>();
    for (const lp of linkPairs) {
      if (!lp.name) continue;
      const set = byName.get(lp.name) ?? new Set<string>();
      set.add(lp.href);
      byName.set(lp.name, set);
    }
    const ambiguous = [...byName.entries()].filter(([, hrefs]) => hrefs.size > 1).map(([name, hrefs]) => ({ name, hrefs: [...hrefs] }));
    expect(ambiguous, 'ambiguous repeated link names with different destinations').toEqual([]);

    await axe(page, '/shop @1440');
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
      window.scrollTo(0, 0);
    });
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/shop-home-1440.png`, fullPage: true });

    // ───────── 2. Check 390x844 mobile viewport, above-the-fold first card, 2-across, scroll fade ─────────
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);

    const firstCardTop390 = await page.evaluate(() => {
      const card = document.querySelector('[aria-label="Sourcing products items"] article');
      if (!card) return -1;
      return Math.round(card.getBoundingClientRect().top + window.scrollY);
    });
    expect(firstCardTop390).toBeGreaterThan(0);
    expect(firstCardTop390).toBeLessThan(844);

    // Verify 2-across at 390
    const mobileCardColumns = await sourcingCards.evaluateAll((els) => {
      const row1 = els.slice(0, 2).map((e) => Math.round(e.getBoundingClientRect().top));
      return { row1DistinctTops: new Set(row1).size };
    });
    expect(mobileCardColumns.row1DistinctTops).toBe(1);

    // Mobile horizontal scroll + visible right-edge fade mask on category filter
    const mobileChips = await page.evaluate(() => {
      const nav = document.querySelector('[data-testid="category-chips"]');
      const ul = nav?.querySelector('ul');
      const fade = document.querySelector('[data-testid="category-scroll-fade"]');
      return {
        scrollsSideways: ul ? ul.scrollWidth > ul.clientWidth : false,
        fadeVisible: fade ? getComputedStyle(fade).display !== 'none' : false,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    expect(mobileChips.scrollsSideways).toBe(true);
    expect(mobileChips.fadeVisible).toBe(true);
    expect(mobileChips.overflowX).toBe(false);

    // Interactive targets >= 24px at 390
    const under24At390 = await page.evaluate(() =>
      [...document.querySelectorAll('a[href],button')]
        .map((e) => {
          const r = e.getBoundingClientRect();
          return { text: (e.textContent ?? '').trim().slice(0, 40), w: Math.round(r.width), h: Math.round(r.height) };
        })
        .filter((x) => x.w && (x.w < 24 || x.h < 24)),
    );
    expect(under24At390, 'interactive elements under 24px at 390').toEqual([]);

    await axe(page, '/shop @390');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/shop-home-390.png`, fullPage: true });

    // ───────── 3. Every rendered category chip returns >= 1 product + empty state check ─────────
    await page.setViewportSize({ width: 1440, height: 900 });
    const chipLinks = await page
      .getByTestId('category-chips')
      .locator('a[data-testid^="chip-"]:not([data-testid="chip-all"])')
      .evaluateAll((els) => els.map((e) => ({ slug: e.getAttribute('data-testid')!.replace('chip-', ''), href: e.getAttribute('href')! })));
    expect(chipLinks.length).toBeGreaterThanOrEqual(1);

    const categoryResults: { slug: string; sourcingCards: number }[] = [];
    for (const c of chipLinks) {
      await open(page, c.href);
      await expect(page.getByTestId(`chip-${c.slug}`)).toHaveAttribute('aria-current', 'page');
      const count = await page.locator('[aria-label="Sourcing products items"] article').count();
      expect(count, `Category ${c.slug} must return at least 1 product`).toBeGreaterThanOrEqual(1);
      categoryResults.push({ slug: c.slug, sourcingCards: count });
      // Every empty state shown when filtered must have an action link/button
      const emptyNoAct = await page.evaluate(
        () => [...document.querySelectorAll('[data-testid="empty-state"]')].filter((es) => es.querySelectorAll('a[href],button').length === 0).length,
      );
      expect(emptyNoAct).toBe(0);
    }

    // Filtered empty state when visiting an unstocked category URL directly
    await open(page, '/shop?category=fasteners');
    const emptyOnFasteners = page.locator('[data-service="sourcing"] [data-testid="empty-state"]');
    await expect(emptyOnFasteners).toBeVisible();
    await expect(emptyOnFasteners.getByRole('link', { name: 'Show all categories' })).toHaveAttribute('href', '/shop');

    // Return to /shop: verify no supplier/cost leaks and test icon-only add-to-cart button
    await open(page, '/shop');
    const shopHtml = await page.content();
    expect(shopHtml.match(/("supplier_id"|"cost_cents"|"margin_(?:cents|pct|bps|percent)"|"factory_model"|"purchase_price"|"model_no")/)).toBeNull();
    const db = pgClient();
    await db.connect();
    try {
      await assertStagingDatabase(db);
      const suppliers = (await db.query('select legal_name as name, code from suppliers limit 1000')).rows as { name: string | null; code: string | null }[];
      for (const s of suppliers) {
        if (s.name && s.name.trim().length > 3) expect(shopHtml.includes(s.name.trim()), `supplier name leak: ${s.name}`).toBe(false);
        if (s.code && s.code.trim().length > 3) expect(shopHtml.includes(s.code.trim()), `supplier code leak: ${s.code}`).toBe(false);
      }
    } finally {
      await db.end();
    }

    const firstAddBtn = page.locator('[aria-label="Sourcing products items"] article').first().getByTestId('card-add-to-cart');
    await firstAddBtn.click();
    await expect(page.locator('[aria-label="Sourcing products items"] article').first().locator('[role="status"]')).toContainText(/Added .+ to your cart/i);
    await expect(page.getByTestId('shop-cart')).toContainText('1');

    expect(consoleErrors, 'console errors').toEqual([]);
    expect(pageErrors, 'page errors').toEqual([]);

    // Log measured Definition-of-Done summary for verification output
    console.log(
      JSON.stringify(
        {
          firstCardTop390,
          sourcingCount1440: sourcingCount,
          renderedCategoryChips: categoryResults,
          lightFocusSample: lightControls.slice(0, 4),
          darkFocusSample: darkControls.slice(0, 2),
          under24At1440: under24At1440.length,
          under24At390: under24At390.length,
          badH2s: docMetrics1440.badH2s.length,
          productCountMatches: docMetrics1440.productCountMatches.length,
          bannedPhrases: docMetrics1440.bannedPhrases.length,
          emptyStatesChecked: docMetrics1440.emptyStatesCount,
          emptyWithoutAction: docMetrics1440.emptyWithoutAction,
          h1Count: docMetrics1440.h1Count,
          skippedHeadingLevels: docMetrics1440.skipped,
          landmarks: { main: docMetrics1440.mainCount, header: docMetrics1440.headerCount, footer: docMetrics1440.footerCount },
          firstTabHref,
          imgsMissingAlt: docMetrics1440.imgsMissingAlt,
          consoleErrors: consoleErrors.length,
        },
        null,
        2,
      ),
    );
  });
});
