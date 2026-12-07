import { test, expect, type Page } from '@playwright/test';
import { createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { odsPreview } from './helpers/ods';
import { waitForHydration } from './helpers/settled';
import { assertStagingDatabase, assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * QA BUG-2 + BUG-4 (STAGING ONLY):
 *  - Variant + delivery address are required across all 3 pool flows: product drawer, /pools/start, and join (/pool/[code] + /shop/pools/[id]).
 *  - "Target unit price (indicative)" label is visible (replaces "Maximum unit price you accept"), rollover stays untouched.
 *  - /account/pools lists variant, short delivery address, and target unit price, linking to /account/pools/[id].
 *  - /account/pools/[id] shows all captured fields (and "Not provided" when variant is null).
 *  - Another buyer gets HTTP 404 on /account/pools/[id] in both classic and ODS themes.
 */
test.describe.configure({ mode: 'serial' });

let buyerA: TempCustomer | null = null;
let buyerB: TempCustomer | null = null;
let productId = '';
let productSlug = '';
let existingPoolId = '';
let legacyPledgeId = '';
let createdStartPoolId = '';
let createdStartPledgeId = '';

const ACCEPT_WALLET = async (page: Page) => {
  const dlg = page.getByRole('dialog');
  await dlg.waitFor({ state: 'visible', timeout: 10_000 });
  await dlg.getByRole('button', { name: /^Confirm/i }).click();
};

test.beforeAll(async () => {
  await assertStagingOrThrow();
  buyerA = await createTempCustomer(`bug24-a-${Date.now().toString(36)}`);
  buyerB = await createTempCustomer(`bug24-b-${Date.now().toString(36)}`);
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    for (const b of [buyerA, buyerB]) {
      await db.query(
        `select post_journal('e2e bug24 wallet top-up (test)', jsonb_build_array(jsonb_build_object('account', cash_account(current_platform_currency()), 'debit', 5000000, 'credit', 0), jsonb_build_object('account', wallet_account($1::uuid, current_platform_currency()), 'debit', 0, 'credit', 5000000, 'org', $1::text)), null, 'topup', 'organization', $1::uuid)`,
        [b.orgId],
      );
      await db.query(
        `insert into addresses(org_id, label, line1, city, postal_code, country, is_default) values ($1, 'WH-A', 'Plot 10', 'Dubai', '10101', 'AE', true)`,
        [b.orgId],
      );
    }
    const p = (
      await db.query(`
        select p.id, p.slug, p.moq
        from products p join suppliers s on s.id = p.supplier_id
        where p.status = 'live' and p.archived_at is null and s.verified = true
          and exists (select 1 from price_tiers t where t.product_id = p.id)
        order by p.created_at asc limit 1
      `)
    ).rows[0] as { id: string; slug: string; moq: number };
    productId = p.id;
    productSlug = p.slug;

    const poolRow = (
      await db.query(`
        select id, code from pools
        where status = 'open' and deadline_at > now() + interval '1 hour'
          and (select count(*) from pool_pledges pl where pl.pool_id = pools.id and pl.status in ('pending','paid')) < max_buyers
          and currency = current_platform_currency()
        order by created_at asc limit 1
      `)
    ).rows[0] as { id: string; code: string } | undefined;
    if (poolRow) {
      existingPoolId = poolRow.id;
    }

    // Legacy null-variant pledge owned by buyerA (uses an existing open pool if present, else created after startPool)
    if (existingPoolId) {
      legacyPledgeId = (
        await db.query(
          `insert into pool_pledges(pool_id, org_id, buyer_user_id, qty, deposit_minor, currency, pay_source, status, variant)
           values ($1, $2, $3, 50, 1000, current_platform_currency(), 'card', 'withdrawn', null) returning id`,
          [existingPoolId, buyerA.orgId, buyerA.id],
        )
      ).rows[0].id as string;
    }
  } finally {
    await db.end();
  }
});

test.afterAll(async () => {
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    const orgs = [buyerA?.orgId, buyerB?.orgId].filter(Boolean) as string[];
    if (orgs.length) {
      const startedPools = (await db.query(`select id from pools where starter_org_id = any($1)`, [orgs])).rows.map((r) => r.id as string);
      const allPledges = (
        await db.query(`select id, pool_id, qty, status::text, joined_at from pool_pledges where org_id = any($1) or pool_id = any($2)`, [orgs, startedPools])
      ).rows as { id: string; pool_id: string; qty: number; status: string; joined_at: string }[];
      const buyerCodes = (await db.query(`select id, buyer_code from organizations where id = any($1)`, [orgs])).rows as { id: string; buyer_code: string | null }[];
      for (const pl of allPledges.filter((x) => !startedPools.includes(x.pool_id) && ['pending', 'paid'].includes(x.status))) {
        await db.query('begin');
        await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: buyerA!.id, role: 'authenticated', aal: 'aal1' })]);
        await db.query('set local role authenticated');
        await db.query(`select public.withdraw_pledge($1)`, [pl.id]).catch(() => {});
        await db.query('reset role');
        await db.query('commit');
      }
      const pIds = allPledges.map((p) => p.id);
      if (pIds.length) {
        const jIds = (await db.query(`select id from journals where ref_type = 'pool_pledge' and ref_id = any($1)`, [pIds])).rows.map((r) => r.id as string);
        if (jIds.length) {
          await db.query(`delete from ledger_entries where journal_id = any($1)`, [jIds]);
          await db.query(`delete from journals where id = any($1)`, [jIds]);
        }
        await db.query(`delete from status_history where entity_id = any($1)`, [pIds]);
        await db.query(`delete from pool_pledges where id = any($1)`, [pIds]);
      }
      if (startedPools.length) {
        await db.query(`delete from outbox_events where aggregate_id = any($1)`, [startedPools]);
        await db.query(`delete from status_history where entity_id = any($1)`, [startedPools]);
        await db.query(`delete from pool_events where pool_id = any($1)`, [startedPools]);
        await db.query(`delete from pools where id = any($1)`, [startedPools]);
      }
      for (const pl of allPledges.filter((x) => !startedPools.includes(x.pool_id))) {
        for (const bc of buyerCodes) {
          if (bc.buyer_code) await db.query(`delete from pool_events where pool_id = $1 and body like $2`, [pl.pool_id, `${bc.buyer_code} %`]);
        }
      }
    }
  } finally {
    await db.end();
  }
  await purgeTestOrgs([buyerA?.orgId, buyerB?.orgId].filter(Boolean) as string[], [buyerA?.id, buyerB?.id].filter(Boolean) as string[]);
});

test('all 3 pool flows enforce Variant + Address, show Target unit price (indicative), and render ODS + classic /account/pools + 404 isolation', async ({ page, context }) => {
  test.setTimeout(240_000);

  // ── 1. Classic /pools/start + Classic /pool/[code] + Classic /account/pools & [id] ──
  await odsPreview(context, 'off');
  await customerLogin(page, buyerA!, `/pools/start?product=${productId}`);
  await page.goto(`/pools/start?product=${productId}`);
  await waitForHydration(page);

  await expect(page.getByText(/Maximum unit price you accept/i)).toHaveCount(0);
  await expect(page.getByLabel(/Target unit price \(indicative\)/i)).toBeVisible();
  await expect(page.locator('#start-ship option[value="none"]')).toHaveCount(1);
  await expect(page.getByText(/Roll into the next pool if this one misses its deadline/i)).toBeVisible();

  // Attempt submit without variant -> stays on page and shows validation error under Variant
  await page.getByLabel(/Group Buy Terms/i).check();
  await page.getByRole('button', { name: /Open pool/i }).click();
  await expect(page.getByText(/Enter the variant/i)).toBeVisible();

  // Fill variant + target unit price + rollover (keeping saved delivery address) -> open pool
  await page.locator('#variant').fill('Classic Red / EU plug');
  await page.locator('#maxUnitPrice').fill('3.25');
  await page.getByLabel(/Roll into the next pool/i).check();
  await page.getByRole('button', { name: /Open pool/i }).click();
  await ACCEPT_WALLET(page);
  await page.waitForURL(/\/pool\/POOL-\d+/, { timeout: 25_000 });
  const classicPoolCode = page.url().match(/POOL-\d+/)![0];

  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    const pRow = (await db.query(`select id from pools where code = $1`, [classicPoolCode])).rows[0] as { id: string };
    createdStartPoolId = pRow.id;
    const plRow = (
      await db.query(`select id, variant, max_unit_price_minor, rollover_next, address_id from pool_pledges where pool_id = $1 and org_id = $2`, [createdStartPoolId, buyerA!.orgId])
    ).rows[0] as { id: string; variant: string; max_unit_price_minor: string; rollover_next: boolean; address_id: string };
    createdStartPledgeId = plRow.id;
    expect(plRow.variant).toBe('Classic Red / EU plug');
    expect(Number(plRow.max_unit_price_minor)).toBe(325);
    expect(plRow.rollover_next).toBe(true);
    expect(plRow.address_id).toBeTruthy();

    if (!legacyPledgeId) {
      legacyPledgeId = (
        await db.query(
          `insert into pool_pledges(pool_id, org_id, buyer_user_id, qty, deposit_minor, currency, pay_source, status, variant)
           values ($1, $2, $3, 50, 1000, current_platform_currency(), 'card', 'withdrawn', null) returning id`,
          [createdStartPoolId, buyerA!.orgId, buyerA!.id],
        )
      ).rows[0].id as string;
    }
  } finally {
    await db.end();
  }

  // Classic /account/pools list + detail + legacy null variant -> "Not provided"
  await page.goto('/account/pools');
  const classicRow = page.getByTestId(`pledge-row-${createdStartPledgeId}`);
  await expect(classicRow).toContainText('Classic Red / EU plug');
  await expect(classicRow).toContainText('WH-A · Dubai · AE');
  await expect(classicRow).toContainText('US$ 3.25');
  await page.getByTestId(`pledge-detail-link-${createdStartPledgeId}`).click();
  await expect(page).toHaveURL(new RegExp(`/account/pools/${createdStartPledgeId}$`));
  await expect(page.getByTestId('detail-variant')).toHaveText('Classic Red / EU plug');
  await expect(page.getByTestId('detail-address')).toContainText('Plot 10, Dubai');
  await expect(page.getByTestId('detail-target-price')).toHaveText('US$ 3.25');
  await expect(page.getByTestId('detail-rollover')).toContainText('Roll into the next pool');

  await page.goto(`/account/pools/${legacyPledgeId}`);
  await expect(page.getByTestId('detail-variant')).toHaveText('Not provided');
  await expect(page.getByTestId('detail-address')).toHaveText('Not provided yet');

  // ── 2. Authorization check + ODS flows (/pools/start, /pool/[code], /shop/pools/[id], drawer) as buyerB ──
  await customerLogin(page, buyerB!, `/account/pools`);
  const resClassic404 = await page.goto(`/account/pools/${createdStartPledgeId}`);
  expect(resClassic404?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: /couldn.t find that page/i })).toBeVisible();

  await odsPreview(context, 'on');
  const resOds404 = await page.goto(`/account/pools/${createdStartPledgeId}`);
  expect(resOds404?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: /couldn.t find that page/i })).toBeVisible();

  // ODS /pools/start: no-address option restored, variant stays required
  await page.goto(`/pools/start?product=${productId}`);
  await waitForHydration(page);
  await expect(page.getByText(/Maximum unit price you accept/i)).toHaveCount(0);
  await expect(page.getByLabel(/Target unit price \(indicative\)/i)).toBeVisible();
  await expect(page.locator('#start-ship option[value="none"]')).toHaveCount(1);
  await page.getByLabel(/Group Buy Terms/i).check();
  await page.getByRole('button', { name: /Open pool/i }).click();
  await expect(page.getByText(/Enter the variant/i)).toBeVisible();

  // ODS /pool/[code] join: no-address option restored, variant stays required
  await page.goto(`/pool/${classicPoolCode}`);
  await waitForHydration(page);
  await expect(page.getByText(/Maximum unit price you accept/i)).toHaveCount(0);
  await expect(page.getByLabel(/Target unit price \(indicative\)/i)).toBeVisible();
  await expect(page.locator('#ship-to option[value="none"]')).toHaveCount(1);
  await page.getByLabel(/Group Buy Terms/i).check();
  await page.getByRole('button', { name: /Join pool/i }).click();
  await expect(page.getByText(/Enter the variant/i)).toBeVisible();

  // ODS /shop/pools/[id] join-form requires variant + shows Target unit price (indicative)
  await page.goto(`/shop/pools/${classicPoolCode}`);
  await waitForHydration(page);
  const jf = page.getByTestId('join-form');
  await expect(jf).toContainText('Target unit price (indicative)');
  await expect(jf).not.toContainText(/Maximum unit price you accept/i);
  await jf.getByTestId('join-submit').click();
  await expect(jf.getByText(/Enter the variant/i)).toBeVisible();

  // ODS product-page pool drawer: no-address option restored, variant stays required, Target unit price (indicative)
  await page.goto(`/shop/products/${productSlug}`);
  await waitForHydration(page);
  await page.getByTestId('path-card-pool').click();
  const drawer = page.getByTestId('drawer-pool');
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText('Target unit price (indicative)');
  await expect(drawer).not.toContainText(/Maximum unit price you accept/i);
  await expect(drawer.locator('select option[value="none"]')).toHaveCount(1);
  await page.getByTestId('pool-submit').click();
  await expect(drawer.getByText(/Enter the variant/i)).toBeVisible();

  // ── 3. Classic /pool/[code] join WITH NO ADDRESS ('none') + "Not provided yet" on classic & ODS /account/pools ──
  await odsPreview(context, 'off');
  await page.goto(`/pool/${classicPoolCode}`);
  await expect(page.getByText(/Maximum unit price you accept/i)).toHaveCount(0);
  await expect(page.getByLabel(/Target unit price \(indicative\)/i)).toBeVisible();
  await expect(page.locator('#ship-to option[value="none"]')).toHaveCount(1);
  await page.getByLabel(/Group Buy Terms/i).check();
  await page.getByRole('button', { name: /Join pool/i }).click();
  await expect(page.getByText(/Enter the variant/i)).toBeVisible();

  await page.locator('#pledge-variant').fill('Blue / UK plug');
  await page.locator('#ship-to').selectOption('none');
  await page.getByRole('button', { name: /Join pool/i }).click();
  await ACCEPT_WALLET(page);
  await expect(page.getByText(/You joined the pool|Pledge reserved|Deposit paid/i)).toBeVisible({ timeout: 25_000 });

  const dbB = pgClient();
  await dbB.connect();
  let buyerBPledgeId = '';
  try {
    await assertStagingDatabase(dbB);
    const bRow = (
      await dbB.query(`select id, variant, address_id from pool_pledges where pool_id = $1 and org_id = $2`, [createdStartPoolId, buyerB!.orgId])
    ).rows[0] as { id: string; variant: string; address_id: string | null };
    buyerBPledgeId = bRow.id;
    expect(bRow.variant).toBe('Blue / UK plug');
    expect(bRow.address_id).toBeNull();
  } finally {
    await dbB.end();
  }

  await page.goto('/account/pools');
  await expect(page.getByTestId(`pledge-row-${buyerBPledgeId}`)).toContainText('Not provided yet');
  await page.goto(`/account/pools/${buyerBPledgeId}`);
  await expect(page.getByTestId('detail-variant')).toHaveText('Blue / UK plug');
  await expect(page.getByTestId('detail-address')).toHaveText('Not provided yet');

  await odsPreview(context, 'on');
  await page.goto('/account/pools');
  await waitForHydration(page);
  await expect(page.getByTestId(`pledge-row-${buyerBPledgeId}`)).toContainText('Not provided yet');
  await page.goto(`/account/pools/${buyerBPledgeId}`);
  await waitForHydration(page);
  await expect(page.getByTestId('detail-variant')).toHaveText('Blue / UK plug');
  await expect(page.getByTestId('detail-address')).toHaveText('Not provided yet');

  // Log back in as buyerA under ODS preview to verify ODS account nav ("Group buys"), list, detail, and "Not provided"
  await odsPreview(context, 'off');
  await customerLogin(page, buyerA!, '/account/pools');
  await odsPreview(context, 'on');
  await page.goto('/account/pools');
  await waitForHydration(page);
  await expect(page.getByTestId('account-sidebar').getByRole('link', { name: 'Group buys' })).toHaveAttribute('aria-current', 'page');
  const odsRow = page.getByTestId(`pledge-row-${createdStartPledgeId}`);
  await expect(odsRow).toContainText('Classic Red / EU plug');
  await expect(odsRow).toContainText('WH-A · Dubai · AE');
  await expect(odsRow).toContainText('US$ 3.25');
  await page.getByTestId(`pledge-detail-link-${createdStartPledgeId}`).click();
  await expect(page).toHaveURL(new RegExp(`/account/pools/${createdStartPledgeId}$`));
  await expect(page.getByTestId('detail-variant')).toHaveText('Classic Red / EU plug');
  await expect(page.getByTestId('detail-address')).toContainText('Plot 10, Dubai');
  await expect(page.getByTestId('detail-target-price')).toHaveText('US$ 3.25');
  await expect(page.getByTestId('detail-rollover')).toContainText('Roll into the next pool');

  await page.goto(`/account/pools/${legacyPledgeId}`);
  await expect(page.getByTestId('detail-variant')).toHaveText('Not provided');
  await expect(page.getByTestId('detail-address')).toHaveText('Not provided yet');
});
