import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { waitForHydration } from './helpers/settled';
import { odsPreview } from './helpers/ods';
import { adminClient, createTempCustomer, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

/**
 * Product Sourcing Page v2 Acceptance Suite (Spec §§3–5, §9.3 #1–#10).
 * Captures screenshots when `PP_SHOTS` env var is set. STAGING / LOCAL ONLY.
 */
const SHOTS = process.env.PP_SHOTS;

async function axe(page: Page, label: string) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(250);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad, `${label} axe: ${JSON.stringify(bad.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => n.target) })))}`).toEqual([]);
}

async function checkTapTargets44(page: Page, scope: string, label: string) {
  const bad = await page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return [];
    const out: string[] = [];
    for (const el of root.querySelectorAll('a[href], button')) {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.display === 'inline') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cls = el.getAttribute('class') ?? '';
      if ((el.tagName === 'BUTTON' || /rounded-|inline-flex|min-h-/.test(cls)) && (r.width < 43.5 || r.height < 43.5)) {
        out.push(`${el.tagName}:${(el.textContent ?? '').trim().slice(0, 28)}(${Math.round(r.width)}x${Math.round(r.height)})`);
      }
    }
    return out.slice(0, 10);
  }, scope);
  expect(bad, `${label} touch targets < 44px`).toEqual([]);
}

test.describe('Product Page v2 · Public /p/[slug] layout, SEO, fonts, axe & white-label', () => {
  test('renders spec layout @1280 & @390, single 1:1 image, Rubik/Inter fonts, JSON-LD (no reviews), "from" pricing, white-label', async ({ page, context }) => {
    test.setTimeout(120_000);
    await odsPreview(context, 'on');

    const db = pgClient();
    await db.connect();
    let targetSlug = '';
    let ownCode = '';
    let ownLegalName = '';
    let otherSupCode = '';
    try {
      await assertStagingDatabase(db);
      const row = (
        await db.query(`
          select p.slug, s.code, s.legal_name
          from products p
          join suppliers s on s.id = p.supplier_id
          where p.status = 'live' and p.archived_at is null and s.verified = true and p.selling_points_raw is not null and p.image_url is not null
          order by p.created_at desc
          limit 1
        `)
      ).rows[0] as { slug: string; code: string; legal_name: string } | undefined;
      const fallback = row
        ? row
        : ((
            await db.query(`
              select p.slug, s.code, s.legal_name
              from products p
              join suppliers s on s.id = p.supplier_id
              where p.status = 'live' and p.archived_at is null and s.verified = true
              limit 1
            `)
          ).rows[0] as { slug: string; code: string; legal_name: string });
      targetSlug = fallback.slug;
      ownCode = fallback.code;
      ownLegalName = fallback.legal_name;
      const other = (
        await db.query(`select code from suppliers where code is not null and code <> $1 and length(code) > 3 limit 1`, [ownCode])
      ).rows[0] as { code?: string } | undefined;
      otherSupCode = other?.code ?? '';
    } finally {
      await db.end();
    }

    // 1. Desktop 1280px check (capture every network text response to audit white-label §9.3 #4)
    const networkPayloads: string[] = [];
    page.on('response', async (response) => {
      try {
        const ct = response.headers()['content-type'] ?? '';
        if (/json|text|rsc/i.test(ct)) {
          networkPayloads.push(await response.text());
        }
      } catch {
        /* ignore streaming/redirect bodies */
      }
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    const res = await page.goto(`/p/${targetSlug}`);
    expect(res?.status()).toBe(200);
    const html = (await res?.text()) ?? '';
    await waitForHydration(page);

    await expect(page.locator('[data-theme="ods"]').first()).toBeVisible();
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByTestId('product-service-strip')).toContainText('Sourcing');
    await expect(page.getByTestId('product-service-strip')).not.toContainText('MOQ pools');

    // Single 1:1 image (no thumbnails), top-left badges, factory chip with own supplier code
    const heroImg = page.getByTestId('product-hero-image');
    await expect(heroImg).toBeVisible();
    await expect(page.getByTestId('gallery-thumbs')).toHaveCount(0);
    await expect(page.getByTestId('factory-code-chip')).toContainText(ownCode);
    await expect(page.getByTestId('verified-factory-panel')).toContainText('Quote this number · name released with your quote');
    await expect(page.getByTestId('verified-factory-panel')).toContainText('Seller: Octopus (principal)');
    await expect(page.getByTestId('how-order-structured')).toContainText('Octopus is the seller on every order');

    // Spec 9.3 #5: "from" price in panel, guide, similar products & meta description
    await expect(page.getByTestId('unit-price')).toContainText(/From\s+US\$/i);
    const metaDesc = await page.locator('meta[name="description"]').getAttribute('content');
    expect(metaDesc ?? '').toMatch(/from\s+US\$/i);

    // Font scoping check: Rubik body, Inter headings
    const fonts = await page.evaluate(() => {
      const root = document.querySelector('.pp-v2');
      const h1 = root?.querySelector('h1');
      return {
        body: root ? getComputedStyle(root).fontFamily : '',
        heading: h1 ? getComputedStyle(h1).fontFamily : '',
      };
    });
    expect(fonts.body).toMatch(/Rubik/i);
    expect(fonts.heading).toMatch(/Inter/i);

    // White-label check on initial HTML + DOM + network payloads (§9.3 #4)
    const combinedPayloads = `${html}\n${networkPayloads.join('\n')}`;
    if (ownLegalName.length > 3) expect(combinedPayloads).not.toContain(ownLegalName);
    if (otherSupCode) expect(combinedPayloads).not.toContain(otherSupCode);
    expect(combinedPayloads).not.toMatch(/"(?:supplier_id|factory_model|cost_cents|margin_)/);
    expect(combinedPayloads).not.toMatch(/collection agent|not the seller|factory-to-buyer|factory to buyer|logistics agent|sourcing agent/i);

    // JSON-LD: Product + Offer[] + BreadcrumbList + FAQPage, ZERO review/rating markup (§9.3 #7, #10)
    const ldBlocks = await page.locator('script[type="application/ld+json"]').allTextContents();
    const joinedLd = ldBlocks.join('\n');
    expect(joinedLd).toContain('"@type":"Product"');
    expect(joinedLd).toContain('"@type":"Offer"');
    expect(joinedLd).toContain('"@type":"BreadcrumbList"');
    expect(joinedLd).toContain('"@type":"FAQPage"');
    expect(joinedLd).toContain('Octopus is the seller on every order');
    expect(joinedLd).not.toMatch(/aggregateRating|Review|ratingValue/i);
    await expect(page.locator('[aria-label*="star rating" i]')).toHaveCount(0);

    // Quantity sync + below-MOQ inline pool offer (§9.3 #1)
    const qtyInput = page.getByTestId('qty-input');
    const origMoq = Number(await qtyInput.inputValue());
    if (origMoq > 1) {
      await qtyInput.fill('1');
      await expect(page.getByTestId('calc-reason')).toContainText(/Below the .* minimum/i);
      await page.getByTestId('request-quote').click();
      await expect(page.getByTestId('rfq-below-moq-pool-offer')).toBeVisible();
      await page.getByTestId('rfq-switch-to-pool').click();
      await expect(page.getByTestId('drawer-pool')).toBeVisible();
      await page.keyboard.press('Escape');
      await qtyInput.fill(String(origMoq));
    }

    // Scroll to trigger sticky bar, verify synced quantity/total & test axe @1280
    await page.evaluate(() => window.scrollTo(0, 1100));
    const sticky = page.getByTestId('sticky-bar');
    await expect(sticky).toBeVisible();
    await sticky.locator('#sticky-qty-input').fill(String(origMoq + 100));
    await expect(page.getByTestId('qty-input')).toHaveValue(String(origMoq + 100));
    await expect(sticky).toContainText(/From\s+US\$/i);
    await qtyInput.fill(String(origMoq));
    await axe(page, '/p/[slug] @1280');
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SHOTS}/p-public-1280.png`, fullPage: true });
    }

    // 2. Mobile 390px check + tap targets + sticky bar clearance (§9.2, §9.3)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByTestId('product-mobile-accordion')).toBeVisible();
    await checkTapTargets44(page, '.pp-v2', '/p/[slug] @390');
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(200);
    const faqBottomClear = await page.evaluate(() => {
      const faq = document.querySelector('[data-testid="product-faq"]');
      const bar = document.querySelector('[data-testid="sticky-bar"]');
      if (!faq || !bar) return true;
      const fr = faq.getBoundingClientRect();
      const br = bar.getBoundingClientRect();
      return fr.bottom <= br.top + 2;
    });
    expect(faqBottomClear, 'sticky bar at 390px should not cover FAQ body copy at page bottom').toBe(true);
    await axe(page, '/p/[slug] @390');
    if (SHOTS) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SHOTS}/p-public-390.png`, fullPage: true });
    }
  });
});

test.describe('Product Page v2 · Authenticated 5 request paths, Wallet hold & Keyboard RFQ (@writes)', () => {
  test.describe.configure({ mode: 'serial' });
  let customer: TempCustomer | null = null;
  let productId = '';
  let productSlug = '';
  let supplierCode = '';
  let supplierName = '';
  let existingPoolId = '';
  let existingPoolCode = '';

  test.beforeAll(async () => {
    customer = await createTempCustomer(`ppv2-${Date.now().toString(36)}`);
    const db = pgClient();
    await db.connect();
    try {
      await assertStagingDatabase(db);
      await db.query(
        `select post_journal('e2e pp-v2 wallet top-up (test)', jsonb_build_array(jsonb_build_object('account', cash_account(current_platform_currency()), 'debit', 5000000, 'credit', 0), jsonb_build_object('account', wallet_account($1::uuid, current_platform_currency()), 'debit', 0, 'credit', 5000000, 'org', $1::text)), null, 'topup', 'organization', $1::uuid)`,
        [customer.orgId],
      );
      await db.query(
        `insert into addresses(org_id, label, line1, city, country, is_default) values ($1, 'Dubai WH', 'Jebel Ali Plot 5', 'Dubai', 'AE', true)`,
        [customer.orgId],
      );
      const poolProd = (
        await db.query(`
          select p.id, p.slug, s.code, s.legal_name, pl.id as pool_id, pl.code as pool_code
          from pools pl
          join products p on p.id = pl.product_id
          join suppliers s on s.id = p.supplier_id
          where pl.status = 'open' and pl.deadline_at > now() and p.status = 'live' and p.archived_at is null and s.verified = true
          limit 1
        `)
      ).rows[0] as { id: string; slug: string; code: string; legal_name: string; pool_id: string; pool_code: string } | undefined;

      if (poolProd) {
        productId = poolProd.id;
        productSlug = poolProd.slug;
        supplierCode = poolProd.code;
        supplierName = poolProd.legal_name;
        existingPoolId = poolProd.pool_id;
        existingPoolCode = poolProd.pool_code;
      } else {
        const p = (
          await db.query(`
            select p.id, p.slug, s.code, s.legal_name
            from products p
            join suppliers s on s.id = p.supplier_id
            where p.status = 'live' and p.archived_at is null and s.verified = true
            limit 1
          `)
        ).rows[0] as { id: string; slug: string; code: string; legal_name: string };
        productId = p.id;
        productSlug = p.slug;
        supplierCode = p.code;
        supplierName = p.legal_name;
      }
    } finally {
      await db.end();
    }
  });

  test.afterAll(async () => {
    if (customer) {
      const admin = adminClient();
      const { data: rows } = await admin.from('brand_projects').select('logo_paths').eq('org_id', customer.orgId);
      const paths = (rows ?? []).flatMap((r) => (r.logo_paths as string[]) ?? []);
      if (paths.length) await admin.storage.from('brand-logos').remove(paths);
      await admin.from('brand_projects').delete().eq('org_id', customer.orgId);

      // Withdraw every active pledge via withdraw_pledge (releases escrow hold & restores shared pool filled_qty cleanly)
      // and delete any test-created pools/pledges/events/journals before purgeTestOrgs.
      const db = pgClient();
      await db.connect();
      try {
        await assertStagingDatabase(db);
        const buyerCode =
          ((await db.query(`select buyer_code from organizations where id = $1`, [customer.orgId])).rows[0]
            ?.buyer_code as string | undefined) ?? '';
        const startedPools = (await db.query(`select id from pools where starter_org_id = $1`, [customer.orgId])).rows.map(
          (r) => r.id as string,
        );
        const allOrgPledges = (
          await db.query(
            `select id, pool_id, qty, status::text, joined_at from pool_pledges where org_id = $1 or pool_id = any($2)`,
            [customer.orgId, startedPools],
          )
        ).rows as { id: string; pool_id: string; qty: number; status: string; joined_at: string }[];

        // Call withdraw_pledge as customer on active external-pool pledges first so filled_qty & pool_price_minor update properly
        const extActive = allOrgPledges.filter((p) => !startedPools.includes(p.pool_id) && ['pending', 'paid'].includes(p.status));
        if (extActive.length) {
          await db.query('begin');
          await db.query(`select set_config('request.jwt.claims', $1, true)`, [
            JSON.stringify({ sub: customer.id, role: 'authenticated', aal: 'aal1' }),
          ]);
          await db.query('set local role authenticated');
          for (const pl of extActive) {
            await db.query(`select public.withdraw_pledge($1)`, [pl.id]);
          }
          await db.query('reset role');
          await db.query('commit');
        }

        const pledgeIds = allOrgPledges.map((p) => p.id);
        if (pledgeIds.length) {
          const pj = (
            await db.query(`select id from journals where ref_type = 'pool_pledge' and ref_id = any($1)`, [pledgeIds])
          ).rows.map((r) => r.id as string);
          if (pj.length) {
            await db.query(`delete from ledger_entries where journal_id = any($1)`, [pj]);
            await db.query(`delete from journals where id = any($1)`, [pj]);
          }
          for (const pl of allOrgPledges) {
            if (!startedPools.includes(pl.pool_id)) {
              if (buyerCode) {
                await db.query(`delete from pool_events where pool_id = $1 and body like $2`, [
                  pl.pool_id,
                  `${buyerCode} %`,
                ]);
              } else {
                await db.query(
                  `delete from pool_events where pool_id = $1 and abs(qty) = $2 and created_at >= $3::timestamptz - interval '5 seconds'`,
                  [pl.pool_id, pl.qty, pl.joined_at],
                );
              }
            }
          }
          await db.query(`delete from status_history where entity_id = any($1)`, [pledgeIds]);
          await db.query(`delete from pool_pledges where id = any($1)`, [pledgeIds]);
        }
        if (startedPools.length) {
          await db.query(`delete from escrow_holds where pool_id = any($1)`, [startedPools]);
          await db.query(`delete from outbox_events where aggregate_id = any($1)`, [startedPools]);
          await db.query(`delete from status_history where entity_id = any($1)`, [startedPools]);
          await db.query(`delete from pool_events where pool_id = any($1)`, [startedPools]);
          await db.query(`delete from pools where id = any($1)`, [startedPools]);
        }
      } finally {
        await db.end();
      }

      await purgeTestOrgs([customer.orgId], [customer.id]);
    }
  });

  test('submits all 5 paths on /shop/products/[slug] (including keyboard-only RFQ & wallet hold pool), plus /p/[slug] guest roundtrip @writes', async ({
    page,
    context,
  }) => {
    test.setTimeout(240_000);

    // First verify signed-out /p/[slug] form draft -> sign-in -> restored form (§5.6)
    await odsPreview(context, 'on');
    await page.setViewportSize({ width: 1280, height: 960 });
    await page.goto(`/p/${productSlug}`);
    await waitForHydration(page);
    await page.getByTestId('request-quote').click();
    const guestDrawer = page.getByTestId('drawer-rfq');
    await expect(guestDrawer).toBeVisible();
    await guestDrawer.locator('input[name="targetPrice"]').fill('2.45');
    await guestDrawer.locator('select[name="country"]').selectOption('AE');
    await page.getByTestId('rfq-submit').click();
    await page.waitForURL(/\/login\?next=/, { timeout: 20_000 });
    await waitForHydration(page);
    await page.getByLabel(/email/i).filter({ visible: true }).first().fill(customer!.email);
    const cont = page.getByTestId('email-continue');
    if (await cont.isVisible().catch(() => false)) {
      await cont.click();
      await page.getByLabel(/^password/i).filter({ visible: true }).first().waitFor({ timeout: 10_000 });
    }
    await page.getByLabel(/^password/i).filter({ visible: true }).first().fill(customer!.password);
    await page.getByRole('button', { name: /^(log|sign) in$/i }).first().click();
    await page.waitForURL(new RegExp(`/p/${productSlug}`), { timeout: 30_000 });
    await waitForHydration(page);
    await expect(page.getByTestId('drawer-rfq')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('drawer-rfq').locator('input[name="targetPrice"]')).toHaveValue('2.45');
    await page.keyboard.press('Escape');

    // Now open /shop/products/[slug] and verify all 5 paths end-to-end
    await page.goto(`/shop/products/${productSlug}`);
    await waitForHydration(page);
    await expect(page.getByTestId('factory-code-chip')).toContainText(supplierCode);
    if (supplierName.length > 3) expect(await page.content()).not.toContain(supplierName);
    await axe(page, '/shop/products/[slug] @1280');

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: `${SHOTS}/shop-product-1280.png`, fullPage: true });
    }

    // 1. Keyboard-only RFQ submission (§9.3 #8)
    const rfqBtn = page.getByTestId('request-quote');
    await rfqBtn.focus();
    await page.keyboard.press('Enter');
    const rfqDrawer = page.getByTestId('drawer-rfq');
    await expect(rfqDrawer).toBeVisible();
    // Wait for Drawer's requestAnimationFrame initial focus before moving focus to targetPrice
    await expect(rfqDrawer.locator('input[name="quantity"]')).toBeFocused();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/drawer-rfq-1280.png` });
    const targetInput = rfqDrawer.locator('input[name="targetPrice"]');
    await targetInput.focus();
    await expect(targetInput).toBeFocused();
    await page.keyboard.type('2.10');
    await rfqDrawer.locator('select[name="country"]').selectOption('AE');
    await page.getByTestId('rfq-submit').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('rfq-done')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('rfq-done')).toContainText('24 working hours');
    await page.keyboard.press('Escape');

    // 2. MOQ Pool (places Wallet hold!)
    await page.getByTestId('path-card-pool').click();
    const poolDrawer = page.getByTestId('drawer-pool');
    await expect(poolDrawer).toBeVisible();
    await expect(poolDrawer).toContainText('Target unit price (indicative)');
    await poolDrawer.locator('input[name="commitment"]').fill('600');
    await poolDrawer.locator('input[name="variant"]').fill('Matte Black / EU plug');
    await poolDrawer.locator('input[name="maxUnitPrice"]').fill('3.20');
    await page.getByTestId('pool-submit').click();
    await expect(page.getByTestId('pool-done')).toBeVisible({ timeout: 25_000 });
    await page.keyboard.press('Escape');

    // 3. Sample request
    if (await page.locator('[data-testid="path-card-sample"]').isVisible()) {
      await page.getByTestId('path-card-sample').click();
      const sDrawer = page.getByTestId('drawer-sample');
      await expect(sDrawer).toBeVisible();
      await sDrawer.locator('input[placeholder*="Street"]').fill('Jebel Ali Industrial Plot 5');
      await sDrawer.locator('select[name="sampleCountry"]').selectOption('AE');
      await sDrawer.getByLabel(/^City/i).fill('Dubai');
      await page.getByTestId('sample-submit').click();
      await expect(page.getByTestId('sample-done')).toBeVisible({ timeout: 25_000 });
      await page.keyboard.press('Escape');
    }

    // 4. Make My Brand request
    await page.getByTestId('path-card-brand').click();
    const bDrawer = page.getByTestId('drawer-brand');
    await expect(bDrawer).toBeVisible();
    await bDrawer.locator('input[name="brandName"]').fill('OctoTest Brand');
    await page.getByTestId('brand-submit').click();
    await expect(page.getByTestId('brand-done')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('brand-done')).toContainText(/MB-\d+/);
    await page.keyboard.press('Escape');

    // 5. Dropshipping request (open-access self-activation + service_requests)
    await page.getByTestId('path-card-dropship').click();
    const dDrawer = page.getByTestId('drawer-dropship');
    await expect(dDrawer).toBeVisible();
    await dDrawer.locator('input[name="storeUrl"]').fill('https://e2e-store-demo.myshopify.com');
    await page.getByTestId('dropship-submit').click();
    await expect(page.getByTestId('dropship-done')).toBeVisible({ timeout: 25_000 });
    await page.keyboard.press('Escape');

    // Verify real database persistence across existing tables (§9.3 #2, #3)
    const db = pgClient();
    await db.connect();
    try {
      await assertStagingDatabase(db);
      const rfqRow = (await db.query(`select code, status, product_id from rfqs where org_id = $1 and product_id = $2`, [customer!.orgId, productId])).rows[0];
      expect(rfqRow?.code).toMatch(/^RFQ-/);
      const pledge = (await db.query(`select id, qty, deposit_minor, status from pool_pledges where org_id = $1`, [customer!.orgId])).rows[0];
      expect(pledge?.qty).toBe(600);
      expect(pledge?.status).toBe('paid');
      expect(Number(pledge?.deposit_minor)).toBeGreaterThan(0);
      if (existingPoolId && existingPoolCode) {
        const journal = (
          await db.query(`select id, stream from journals where ref_type = 'pool_pledge' and ref_id = $1`, [pledge.id])
        ).rows[0] as { id?: string; stream?: string } | undefined;
        expect(journal?.id).toBeTruthy();
        expect(journal?.stream).toBe('pools');
      }
      const srvs = (await db.query(`select service_code, code from service_requests where org_id = $1`, [customer!.orgId])).rows as {
        service_code: string;
        code: string;
      }[];
      expect(srvs.map((s) => s.service_code)).toContain('sample');
      expect(srvs.map((s) => s.service_code)).toContain('dropship');
      const mb = (await db.query(`select ref from brand_projects where org_id = $1`, [customer!.orgId])).rows[0];
      expect(mb?.ref).toMatch(/^MB-/);
      const ds = (await db.query(`select status from company_services where org_id = $1 and service = 'dropship'`, [customer!.orgId])).rows[0];
      expect(ds?.status).toBe('on');
    } finally {
      await db.end();
    }
  });
});
