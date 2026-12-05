import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { adminClient, pgClient } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { assertStagingOrThrow, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

/**
 * Release 1 · EA-1 E2E (STAGING ONLY) — design v2 StaffRateCards / StaffFees (the duty screens were removed with the duty
 * module, migration 308):
 *  1. 3PL staff import a carrier price list (paste → map → check → send for approval); the proposer can't approve;
 *     a Dropship editor approves and the cards go live; test quote shows billed weight; deactivate needs a reason.
 *  2. Support: /office/shipping/rates is forbidden, fees are read-only; the old customs address redirects to Shipping
 *     rates (so Support lands on forbidden too).
 *  3. axe (serious/critical) clean on rates and fees at 1280 px and 390 px.
 * Everything created here is removed in afterAll (cards of carrier "ea1e2e", their imports).
 */
test.describe.configure({ mode: 'serial' });

const CARRIER = 'ea1e2e';
let wh: TempStaff | null = null;
let ds: TempStaff | null = null;
let sup: TempStaff | null = null;
let originalFlag: { value: unknown }[] = [];

async function checkAxe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious, `${label} axe: ${JSON.stringify(serious.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.slice(0, 2).map((n) => n.target) })))}`).toEqual([]);
}

async function cleanup() {
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    await db.query(`delete from shipping_rate_cards where carrier_code = $1`, [CARRIER]);
    const ids = [wh?.id, ds?.id].filter(Boolean);
    if (ids.length) await db.query(`delete from rate_card_imports where proposed_by = any($1::uuid[])`, [ids]);
  } finally {
    await db.end();
  }
}

test.beforeAll(async () => {
  await assertStagingOrThrow();
  wh = await createTempStaff('warehouse');
  ds = await createTempStaff('operations');
  sup = await createTempStaff('support');
  const sb = adminClient();
  const { data: flag } = await sb.from('site_settings').select('value').eq('key', 'dropship_v2_ui');
  originalFlag = (flag ?? []) as { value: unknown }[];
  await sb.from('site_settings').upsert({ key: 'dropship_v2_ui', value: true, description: 'EA-1 e2e' });
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    await db.query(`insert into division_members(user_id, division_id, role) values ($1, division_id_of('3PL'), 'manager') on conflict (user_id, division_id) do update set role = 'manager'`, [wh.id]);
    await db.query(`insert into division_members(user_id, division_id, role) values ($1, division_id_of('DS'), 'staff') on conflict (user_id, division_id) do update set role = 'staff'`, [ds.id]);
    await db.query(`insert into carriers(code, name, active) values ($1, 'EA1 E2E Carrier', true) on conflict (code) do nothing`, [CARRIER]);
  } finally {
    await db.end();
  }
});

test.afterAll(async () => {
  await cleanup();
  const sb = adminClient();
  if (originalFlag.length) await sb.from('site_settings').upsert({ key: 'dropship_v2_ui', value: originalFlag[0].value });
  else await sb.from('site_settings').delete().eq('key', 'dropship_v2_ui');
  const db = pgClient();
  await db.connect();
  try {
    await db.query(`delete from carriers where code = $1 and not exists (select 1 from shipping_rate_cards where carrier_code = $1)`, [CARRIER]);
  } finally {
    await db.end();
  }
  for (const t of [wh, ds, sup]) await deleteTempStaff(t);
});

test('EA-1 rate cards: price list → second person approves → live; test quote; deactivate needs a reason', async ({ page, browser }) => {
  await staffLogin(page, wh!, '/office/shipping/rates');
  await page.goto('/office/shipping/rates');
  await expect(page.locator('h1')).toContainText('Shipping rates');
  // department homes: Shipping rates is in the Shipping department menu
  await expect(page.getByTestId('shipping-sidebar').getByRole('link', { name: 'Shipping rates' })).toHaveAttribute('aria-current', 'page');

  const csv = [
    'carrier_code,method,carrier_service_code,service_label,country,base_usd,per_100g_usd,step_g,max_weight_g,volumetric_divisor,days_min,days_max,battery,liquid,magnet,powder,fuel_pct,remote_area_fee_usd',
    `${CARRIER},economy,EA1-EC,EA1 Economy,AE,4.00,0.50,100,2000,5000,6,10,yes,no,no,no,10,`,
    `${CARRIER},express,EA1-EX,EA1 Express,KW,9.00,1.00,100,30000,5000,3,5,no,no,no,no,0,15.00`,
    `${CARRIER},express,EA1-BAD,Bad row,Kuwait,9.00,1.00,100,30000,5000,3,5,no,no,no,no,0,`,
  ].join('\n');
  await page.getByTestId('rate-csv-text').fill(csv);
  await page.getByTestId('rate-next-map').click();
  await expect(page.getByTestId('map-carrier_code')).toBeVisible();
  await page.getByTestId('rate-next-check').click();
  const check = page.getByTestId('rate-check');
  await expect(check).toBeVisible();
  await expect(page.getByTestId('check-rows-in-file')).toHaveText('3');
  await expect(page.getByTestId('check-new')).toHaveText('2');
  await expect(page.getByTestId('check-errors')).toHaveText('1');
  await expect(page.getByTestId('rate-download-errors')).toBeVisible();
  await page.getByTestId('rate-send-approval').click();
  await expect(page.getByTestId('rates-msg')).toContainText('Sent for approval');

  // the proposer can't approve their own change
  const waiting = page.getByTestId('rate-waiting');
  await expect(waiting).toContainText('2 new, 0 changed');
  await expect(waiting.getByRole('button', { name: 'Approve' }).first()).toBeDisabled();
  await expect(waiting).toContainText('You can’t approve a change you proposed.');
  const db = pgClient();
  await db.connect();
  try {
    expect(Number((await db.query(`select count(*) n from shipping_rate_cards where carrier_code = $1`, [CARRIER])).rows[0].n)).toBe(0);
  } finally {
    await db.end();
  }

  // a Dropship editor approves → both cards live
  const ctx = await browser.newContext();
  const p2 = await ctx.newPage();
  try {
    await staffLogin(p2, ds!, '/office/shipping/rates');
    await p2.goto('/office/shipping/rates');
    const w2 = p2.getByTestId('rate-waiting');
    await w2.getByRole('button', { name: 'Approve' }).first().click();
    await expect(p2.getByTestId('rates-msg')).toContainText('Approved and published: 2 new');
    await expect(p2.getByTestId(`rate-card-${CARRIER}-economy-AE`)).toContainText('Active');
    await expect(p2.getByTestId(`rate-card-${CARRIER}-express-KW`)).toContainText('remote area US$ 15.00 may apply');

    // test quote: 22×16×11 ÷ 5000 = 0.78 kg → billed 0.8 kg; KW express 900 + 8×100 = US$17.00
    const tq = p2.getByTestId('test-quote');
    await tq.getByLabel('Country').selectOption('KW');
    await tq.getByLabel('Method').selectOption('express');
    await tq.getByLabel('Actual weight (g)').fill('500');
    await tq.getByLabel('Box L (cm)').fill('22');
    await tq.getByLabel('W (cm)').fill('16');
    await tq.getByLabel('H (cm)').fill('11');
    await tq.getByTestId('test-quote-run').click();
    const res = tq.getByTestId('test-quote-result').filter({ hasText: 'EA1-EX' });
    await expect(res).toContainText('0.8 kg (higher of the two, rounded up to 100 g)');
    await expect(res).toContainText('US$ 17.00');

    // deactivate needs a reason
    const row = p2.getByTestId(`rate-card-${CARRIER}-express-KW`);
    await row.getByRole('button', { name: 'Deactivate' }).click();
    await expect(row.getByRole('button', { name: 'Deactivate' })).toBeDisabled();
    await row.getByLabel('Reason').fill('EA1 E2E lane closed');
    await row.getByRole('button', { name: 'Deactivate' }).click();
    await expect(p2.getByTestId('rates-msg')).toContainText('Deactivated');
    await p2.getByTestId('rate-filter-deactivated').click();
    await expect(p2.getByTestId(`rate-card-${CARRIER}-express-KW`)).toContainText('Deactivated');
  } finally {
    await ctx.close();
  }
});

test('EA-1 Support: no rate cards; fees read-only; old customs address goes to Shipping rates', async ({ page }) => {
  await staffLogin(page, sup!, '/office/warehouse/fees');
  await page.goto('/office/warehouse/fees');
  await expect(page.locator('h1')).toContainText('Fees and plans');
  // DS16 added the shipping-markup card, which also says "Read only" for Support: both cards are read-only
  await expect(page.getByText('Read only').first()).toBeVisible();
  await expect(page.getByTestId('propose-fee')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Duty, tax and customs' })).toHaveCount(0);
  await page.goto('/office/shipping/rates');
  await expect(page).toHaveURL(/\/forbidden/);
  // duty module removed (migration 308): the old customs page redirects to Shipping rates, which Support can't open
  await page.goto('/office/shipping/customs');
  await expect(page).toHaveURL(/\/forbidden/);
});

test('EA-1 axe: rates and fees at 1280 px and 390 px', async ({ page }) => {
  await staffLogin(page, ds!, '/office/shipping/rates');
  for (const [w, h] of [[1280, 1000], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const route of ['/office/shipping/rates', '/office/warehouse/fees', '/office/dropship/requests']) {
      await page.goto(route);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('h1').filter({ visible: true })).toHaveCount(1);
      await checkAxe(page, `${route} @${w}`);
    }
  }
});
