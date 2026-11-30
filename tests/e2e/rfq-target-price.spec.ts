import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { odsPreview } from './helpers/ods';
import { waitForHydration } from './helpers/settled';
import { assertStagingDatabase, assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';

/**
 * QA BUG-1 (STAGING ONLY):
 *  - Buyer request detail (/account/requests/[ref] in ODS and /account/sourcing/[ref] in classic) displays:
 *    - RFQ-level rfqs.target_price_cents ("Not set" when missing)
 *    - Line-level rfq_lines.target_price_minor ("Not set" when missing)
 *    - Label "Target unit price (indicative)" + hint "Indicative only — the supplier's quote sets the final price."
 */
test.describe.configure({ mode: 'serial' });

let buyer: TempCustomer | null = null;
let pricedRfqId = '';
let pricedRfqCode = '';
let unpricedRfqId = '';
let unpricedRfqCode = '';

const HINT = "Indicative only — the supplier's quote sets the final price.";

test.beforeAll(async () => {
  await assertStagingOrThrow();
  buyer = await createTempCustomer(`bug1-rfq-${Date.now().toString(36)}`);
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    const products = (
      await db.query(`
        select p.id, p.title, coalesce(p.unit, 'pcs') unit
        from products p join suppliers s on s.id = p.supplier_id
        where p.status = 'live' and p.archived_at is null and s.verified = true
        order by p.created_at asc limit 2
      `)
    ).rows as { id: string; title: string; unit: string }[];
    const p1 = products[0];
    const p2 = products[1] ?? products[0];
    const stamp = Date.now().toString().slice(-6);

    const r1 = (
      await db.query(
        `insert into rfqs(org_id, created_by, product_id, code, title, quantity, unit, target_price_cents, currency, destination_country, status)
         values ($1, $2, $3, $4, 'BUG-1 Multi-line RFQ', 1200, $5, 250, 'USD', 'AE', 'submitted')
         returning id, code`,
        [buyer.orgId, buyer.id, p1.id, `RFQ-B1-${stamp}A`, p1.unit],
      )
    ).rows[0] as { id: string; code: string };
    pricedRfqId = r1.id;
    pricedRfqCode = r1.code;

    await db.query(
      `insert into rfq_lines(rfq_id, line_no, product_id, title, quantity, unit, target_price_minor, notes)
       values ($1, 1, $2, $3, 800, $4, 410, 'Custom logo'), ($1, 2, $5, $6, 400, $7, null, 'Standard pack')`,
      [pricedRfqId, p1.id, p1.title, p1.unit, p2.id, p2.title, p2.unit],
    );

    const r2 = (
      await db.query(
        `insert into rfqs(org_id, created_by, product_id, code, title, quantity, unit, target_price_cents, currency, destination_country, status)
         values ($1, $2, $3, $4, 'BUG-1 Unpriced RFQ', 500, $5, null, 'USD', 'AE', 'submitted')
         returning id, code`,
        [buyer.orgId, buyer.id, p1.id, `RFQ-B1-${stamp}B`, p1.unit],
      )
    ).rows[0] as { id: string; code: string };
    unpricedRfqId = r2.id;
    unpricedRfqCode = r2.code;
  } finally {
    await db.end();
  }
});

test.afterAll(async () => {
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    const ids = [pricedRfqId, unpricedRfqId].filter(Boolean);
    if (ids.length) {
      await db.query(`delete from rfq_lines where rfq_id = any($1)`, [ids]);
      await db.query(`delete from status_history where entity_id = any($1)`, [ids]);
      await db.query(`delete from rfqs where id = any($1)`, [ids]);
    }
  } finally {
    await db.end();
  }
  if (buyer) await purgeTestOrgs([buyer.orgId], [buyer.id]);
});

test('classic /account/sourcing/[ref] and ODS /account/requests/[ref] display RFQ + line indicative target price and "Not set" fallback', async ({ page, context }) => {
  test.setTimeout(120_000);

  // ── 1. Classic /account/sourcing/[ref] ──
  await odsPreview(context, 'off');
  await customerLogin(page, buyer!, `/account/sourcing/${pricedRfqCode}`);
  await page.goto(`/account/sourcing/${pricedRfqCode}`);
  await waitForHydration(page);

  await expect(page.getByText('Target unit price (indicative)').first()).toBeVisible();
  await expect(page.getByText(HINT).first()).toBeVisible();
  await expect(page.getByTestId('rfq-target-price')).toHaveText('US$ 2.50');

  const classicLines = page.getByTestId('rfq-lines');
  await expect(classicLines).toContainText('Target unit price (indicative)');
  await expect(page.getByTestId('rfq-line-target-1')).toHaveText('US$ 4.10');
  await expect(page.getByTestId('rfq-line-target-2')).toHaveText('Not set');

  await page.goto(`/account/sourcing/${unpricedRfqCode}`);
  await waitForHydration(page);
  await expect(page.getByText('Target unit price (indicative)').first()).toBeVisible();
  await expect(page.getByText(HINT).first()).toBeVisible();
  await expect(page.getByTestId('rfq-target-price')).toHaveText('Not set');

  // ── 2. ODS /account/requests/[ref] ──
  await odsPreview(context, 'on');
  await page.goto(`/account/requests/${pricedRfqCode}`);
  await waitForHydration(page);

  await expect(page.getByText('Target unit price (indicative)').first()).toBeVisible();
  await expect(page.getByText(HINT).first()).toBeVisible();
  await expect(page.getByTestId('rfq-target-price')).toHaveText('US$ 2.50');

  const odsLines = page.getByTestId('rfq-lines');
  await expect(odsLines).toContainText('Target unit price (indicative)');
  await expect(page.getByTestId('rfq-line-target-1')).toHaveText('US$ 4.10');
  await expect(page.getByTestId('rfq-line-target-2')).toHaveText('Not set');

  const axeRes = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = axeRes.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad, JSON.stringify(bad.map((v) => ({ id: v.id, help: v.help })))).toEqual([]);

  await page.goto(`/account/requests/${unpricedRfqCode}`);
  await waitForHydration(page);
  await expect(page.getByText('Target unit price (indicative)').first()).toBeVisible();
  await expect(page.getByText(HINT).first()).toBeVisible();
  await expect(page.getByTestId('rfq-target-price')).toHaveText('Not set');
});
