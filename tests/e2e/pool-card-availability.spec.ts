import { test, expect } from '@playwright/test';
import { createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { odsPreview } from './helpers/ods';
import { waitForHydration } from './helpers/settled';
import { assertStagingDatabase, assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * Pool Card Availability (STAGING ONLY):
 *  - When NO enabled payment_provider_settings row includes 'card' in methods:
 *      · Classic & ODS /pools/start, /pool/[code], ODS drawer-pool offer Wallet ONLY and show ZERO pay-source radios.
 *      · ODS /shop/pools/[id] join-form tells buyers deposit is paid from wallet (no card / bank-transfer option).
 *  - When an enabled provider row supports 'card':
 *      · Classic & ODS /pools/start, /pool/[code], and ODS drawer-pool show both Wallet and Card radio choices.
 */
test.describe.configure({ mode: 'serial' });

let buyer: TempCustomer | null = null;
let productId = '';
let productSlug = '';
let poolCode = '';
let createdPoolId = '';
type ProviderSnap = { provider: string; enabled: boolean; methods: string[] };
let providerSnapshot: ProviderSnap[] | null = null;

async function restoreProviders(db: ReturnType<typeof pgClient>) {
  if (!providerSnapshot) return;
  for (const row of providerSnapshot) {
    await db.query(`update payment_provider_settings set enabled = $2, methods = $3 where provider = $1`, [row.provider, row.enabled, row.methods]);
  }
}

test.beforeAll(async () => {
  await assertStagingOrThrow();
  buyer = await createTempCustomer(`pool-card-${Date.now().toString(36)}`);
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    providerSnapshot = (await db.query(`select provider, enabled, methods from payment_provider_settings`)).rows as ProviderSnap[];
    await db.query(
      `select post_journal('e2e pool card wallet top-up (test)', jsonb_build_array(jsonb_build_object('account', cash_account(current_platform_currency()), 'debit', 5000000, 'credit', 0), jsonb_build_object('account', wallet_account($1::uuid, current_platform_currency()), 'debit', 0, 'credit', 5000000, 'org', $1::text)), null, 'topup', 'organization', $1::uuid)`,
      [buyer.orgId],
    );
    await db.query(
      `insert into addresses(org_id, label, line1, city, postal_code, country, is_default) values ($1, 'WH-Main', 'Plot 7', 'Dubai', '10101', 'AE', true)`,
      [buyer.orgId],
    );
    const prod = (
      await db.query(`
        select p.id, p.slug
        from products p join suppliers s on s.id = p.supplier_id
        where p.status = 'live' and p.archived_at is null and s.verified = true
          and exists (select 1 from price_tiers t where t.product_id = p.id)
        order by p.created_at asc limit 1
      `)
    ).rows[0] as { id: string; slug: string };
    productId = prod.id;
    productSlug = prod.slug;

    // Create one open pool from another org so our temp buyer still sees the join form on /pool/[code] and /shop/pools/[id]
    const open = (
      await db.query(`
        select code from pools
        where status = 'open' and deadline_at > now() + interval '1 hour'
          and currency = current_platform_currency()
          and (select count(*) from pool_pledges pl where pl.pool_id = pools.id and pl.status in ('pending','paid')) < max_buyers
        order by created_at asc limit 1
      `)
    ).rows[0] as { code: string } | undefined;
    if (open) poolCode = open.code;
  } finally {
    await db.end();
  }
});

test.afterAll(async () => {
  test.setTimeout(240_000);
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    await restoreProviders(db);
    if (buyer?.orgId) {
      const pools = createdPoolId
        ? [createdPoolId]
        : (await db.query(`select id from pools where starter_org_id = $1`, [buyer.orgId])).rows.map((r) => r.id as string);
      const pledges = (
        await db.query(`select id from pool_pledges where org_id = $1 or pool_id = any($2::uuid[])`, [buyer.orgId, pools])
      ).rows.map((r) => r.id as string);
      if (pledges.length) {
        const jIds = (await db.query(`select id from journals where ref_type = 'pool_pledge' and ref_id = any($1::uuid[])`, [pledges])).rows.map((r) => r.id as string);
        if (jIds.length) {
          await db.query(`delete from ledger_entries where journal_id = any($1::uuid[])`, [jIds]);
          await db.query(`delete from journals where id = any($1::uuid[])`, [jIds]);
        }
        await db.query(`delete from status_history where entity_id = any($1::uuid[])`, [pledges]);
        await db.query(`delete from pool_pledges where id = any($1::uuid[])`, [pledges]);
      }
      if (pools.length) {
        await db.query(`delete from outbox_events where aggregate_id = any($1::uuid[])`, [pools]);
        await db.query(`delete from status_history where entity_id = any($1::uuid[])`, [pools]);
        await db.query(`delete from pool_events where pool_id = any($1::uuid[])`, [pools]);
        await db.query(`delete from pools where id = any($1::uuid[])`, [pools]);
      }
    }
  } finally {
    await db.end();
  }
  await purgeTestOrgs([buyer?.orgId].filter(Boolean) as string[], [buyer?.id].filter(Boolean) as string[]);
});

test('pool forms hide Card and payment radios when no card provider is enabled, and show them once enabled', async ({ page, context }) => {
  test.setTimeout(240_000);
  const db = pgClient();
  await db.connect();
  await assertStagingDatabase(db);
  if (!providerSnapshot) {
    providerSnapshot = (await db.query(`select provider, enabled, methods from payment_provider_settings`)).rows as ProviderSnap[];
  }

  try {
    // ── Phase 1: disable all card providers -> all pool flows show Wallet ONLY and ZERO radios ──
    await db.query(`update payment_provider_settings set enabled = false where 'card' = any(methods)`);

    await odsPreview(context, 'off');
    await customerLogin(page, buyer!, `/pools/start?product=${productId}`);

    // Ensure there is an open pool if staging had none
    await page.goto(`/pools/start?product=${productId}`);
    await waitForHydration(page);
    await expect(page.locator('input[name="spay"]')).toHaveCount(0);
    await expect(page.getByText(/Bank transfer|Pay deposit by card/i)).toHaveCount(0);
    await expect(page.locator('form[aria-label="Start a pool"]')).toContainText('Wallet');

    if (!poolCode) {
      await page.locator('#variant').fill('Pool Card Check');
      await page.getByLabel(/Group Buy Terms/i).check();
      await page.getByRole('button', { name: /Open pool/i }).click();
      const dlg = page.getByRole('dialog');
      await dlg.waitFor({ state: 'visible', timeout: 10_000 });
      await dlg.getByRole('button', { name: /^Confirm/i }).click();
      await page.waitForURL(/\/pool\/POOL-\d+/, { timeout: 25_000 });
      poolCode = page.url().match(/POOL-\d+/)![0];
      createdPoolId = ((await db.query(`select id from pools where code = $1`, [poolCode])).rows[0] as { id: string }).id;
    }

    if (poolCode) {
      await page.goto(`/pool/${poolCode}`);
      await waitForHydration(page);
      const joinForm = page.locator(`form[aria-label="Join pool ${poolCode}"]`);
      if (await joinForm.count()) {
        await expect(joinForm.locator('input[name="pay"]')).toHaveCount(0);
        await expect(joinForm).toContainText('Wallet');
        await expect(joinForm).not.toContainText(/Bank transfer|\bCard\b/);
      }
    }

    // ODS forms without card provider
    await odsPreview(context, 'on');
    await page.goto(`/pools/start?product=${productId}`);
    await waitForHydration(page);
    await expect(page.locator('input[name="spay"]')).toHaveCount(0);
    await expect(page.locator('form[aria-label="Start a pool"]')).toContainText('Wallet');
    await expect(page.locator('form[aria-label="Start a pool"]')).not.toContainText(/Bank transfer|\bCard\b/);

    if (poolCode) {
      await page.goto(`/pool/${poolCode}`);
      await waitForHydration(page);
      const odsJoin = page.locator(`form[aria-label="Join pool ${poolCode}"]`);
      if (await odsJoin.count()) {
        await expect(odsJoin.locator('input[name="pay"]')).toHaveCount(0);
        await expect(odsJoin).toContainText('Wallet');
        await expect(odsJoin).not.toContainText(/Bank transfer|\bCard\b/);
      }

      await page.goto(`/shop/pools/${poolCode}`);
      await waitForHydration(page);
      const shopJoin = page.getByTestId('join-form');
      if (await shopJoin.count()) {
        await expect(shopJoin).toContainText(/from your wallet/i);
        await expect(shopJoin).not.toContainText(/choose.*how to pay/i);
      }
    }

    await page.goto(`/shop/products/${productSlug}`);
    await waitForHydration(page);
    await page.getByTestId('path-card-pool').click();
    const drawer = page.getByTestId('drawer-pool');
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('input[name="poolPay"]')).toHaveCount(0);
    await expect(drawer).toContainText(/Deposit reserved from your\s*Wallet/i);
    await expect(drawer).not.toContainText(/bank transfer|\bCard\b/i);

    // ── Phase 2: enable a card provider -> Wallet & Card radios appear ──
    await db.query(`update payment_provider_settings set enabled = true, methods = array['card', 'local_transfer']::text[] where provider = 'mock'`);

    await odsPreview(context, 'off');
    await page.goto(`/pools/start?product=${productId}`);
    await waitForHydration(page);
    await expect(page.locator('input[name="spay"]')).toHaveCount(2);
    await expect(page.locator('form[aria-label="Start a pool"]')).toContainText('Card');

    await odsPreview(context, 'on');
    await page.goto(`/pools/start?product=${productId}`);
    await waitForHydration(page);
    await expect(page.locator('input[name="spay"]')).toHaveCount(2);
    await expect(page.locator('form[aria-label="Start a pool"]')).toContainText('Card');

    await page.goto(`/shop/products/${productSlug}`);
    await waitForHydration(page);
    await page.getByTestId('path-card-pool').click();
    const drawerOn = page.getByTestId('drawer-pool');
    await expect(drawerOn.locator('input[name="poolPay"]')).toHaveCount(2);
    await expect(drawerOn).toContainText(/Card/i);
  } finally {
    await restoreProviders(db);
    await db.end();
  }
});
