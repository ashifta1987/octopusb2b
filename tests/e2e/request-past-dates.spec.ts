import { test, expect, type Page } from '@playwright/test';
import { formatDate } from '../../packages/ui/src/format';
import { createTempCustomer, customerLogin, pgClient, purgeTestOrgs, type TempCustomer } from './helpers/customer';
import { createTempStaff, deleteTempStaff, staffLogin, type TempStaff } from './helpers/staff';
import { odsPreview } from './helpers/ods';
import { waitForHydration } from './helpers/settled';
import { assertStagingDatabase, assertStagingOrThrow } from '../../scripts/lib-staging-guard.mjs';
import { localTodayIso } from '../../lib/brand-projects';

/**
 * QA BUG-5 (STAGING ONLY):
 *  - /request/sourcing ("Needed by"), /request/qc ("Preferred inspection date"), and /request/factory-audit ("Preferred audit date")
 *    set date input min = buyer's local today and reject past dates with "You cannot submit a request for a date in the past."
 *    while allowing today / future / blank dates across both classic and ODS themes.
 *  - Sourcing stores `rfqs.needed_by` (without appending "Needed by:" to `details`), and both buyer detail
 *    (/account/sourcing/[ref], /account/requests/[ref]) and staff RFQ screen (/office/rfqs/[id], classic & ODS) show
 *    the date (or "Not set" when empty).
 */
test.describe.configure({ mode: 'serial' });

let classicBuyer: TempCustomer | null = null;
let odsBuyer: TempCustomer | null = null;
let opsStaff: TempStaff | null = null;

function shiftIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return localTodayIso(d);
}

async function openConfirmModal(page: Page) {
  await page.getByRole('button', { name: /Submit (?:RFQ|request)|Pay and submit/i }).click();
  const dlg = page.getByRole('dialog');
  await dlg.waitFor({ state: 'visible', timeout: 10_000 });
  return dlg;
}

test.beforeAll(async () => {
  await assertStagingOrThrow();
  classicBuyer = await createTempCustomer(`bug5-c-${Date.now().toString(36)}`);
  odsBuyer = await createTempCustomer(`bug5-o-${Date.now().toString(36)}`);
  opsStaff = await createTempStaff('operations');
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    // RFQs live in the SRC division; staff RLS (in_division) hides them from non-members
    await db.query(
      `insert into public.division_members(user_id, division_id, role) values ($1, division_id_of('SRC'), 'staff') on conflict do nothing`,
      [opsStaff!.id],
    );
    for (const b of [classicBuyer, odsBuyer]) {
      await db.query(
        `select post_journal('e2e bug5 wallet top-up (test)', jsonb_build_array(jsonb_build_object('account', cash_account(current_platform_currency()), 'debit', 5000000, 'credit', 0), jsonb_build_object('account', wallet_account($1::uuid, current_platform_currency()), 'debit', 0, 'credit', 5000000, 'org', $1::text)), null, 'topup', 'organization', $1::uuid)`,
        [b.orgId],
      );
    }
  } finally {
    await db.end();
  }
});

test.afterAll(async () => {
  const orgs = [classicBuyer?.orgId, odsBuyer?.orgId].filter(Boolean) as string[];
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    if (orgs.length) {
      const rfqIds = (await db.query(`select id from rfqs where org_id = any($1::uuid[])`, [orgs])).rows.map((r) => r.id as string);
      const svcIds = (await db.query(`select id from service_requests where org_id = any($1::uuid[])`, [orgs])).rows.map((r) => r.id as string);
      const allIds = [...rfqIds, ...svcIds];
      if (allIds.length) {
        const jIds = (
          await db.query(`select id from journals where ref_type in ('rfq', 'service_request') and ref_id = any($1::uuid[])`, [allIds])
        ).rows.map((r) => r.id as string);
        if (jIds.length) {
          await db.query(`delete from ledger_entries where journal_id = any($1::uuid[])`, [jIds]);
          await db.query(`delete from journals where id = any($1::uuid[])`, [jIds]);
        }
        await db.query(`delete from outbox_events where aggregate_id = any($1::uuid[])`, [allIds]);
        await db.query(`delete from status_history where entity_id = any($1::uuid[])`, [allIds]);
      }
      if (rfqIds.length) await db.query(`delete from rfqs where id = any($1::uuid[])`, [rfqIds]);
      if (svcIds.length) await db.query(`delete from service_requests where id = any($1::uuid[])`, [svcIds]);
    }
  } finally {
    await db.end();
  }
  await purgeTestOrgs(orgs, [classicBuyer?.id, odsBuyer?.id].filter(Boolean) as string[]);
  if (opsStaff) await deleteTempStaff(opsStaff).catch(() => {});
});

async function runPastDateChecks(page: Page, theme: 'classic' | 'ods', buyer: TempCustomer) {
  const today = localTodayIso();
  const past = shiftIso(-3);
  const future = shiftIso(10);
  const PAST_MSG = 'You cannot submit a request for a date in the past.';

  // ── 1. /request/sourcing (Needed by = today -> stored cleanly & shown on buyer detail) ──
  await page.goto('/request/sourcing');
  await waitForHydration(page);
  const srcDate = page.locator('#rq-needed_by');
  await expect(srcDate).toHaveAttribute('min', today);
  await page.locator('#rq-title').fill(`Stainless brackets (${theme})`);
  await page.locator('#rq-details').fill('304 brushed stainless steel, laser cut 2mm.');
  await page.locator('#rq-quantity').fill('1500');
  await page.locator('#rq-destination_country').selectOption('AE');
  await srcDate.fill(past);
  await srcDate.blur();
  await expect(page.getByText(PAST_MSG).first()).toBeVisible();

  let dlg = await openConfirmModal(page);
  await dlg.getByRole('button', { name: /^Confirm/i }).click();
  await expect(dlg.getByText(PAST_MSG)).toBeVisible();
  await dlg.getByRole('button', { name: /Cancel/i }).click();

  await srcDate.fill(today);
  dlg = await openConfirmModal(page);
  await dlg.getByRole('button', { name: /^Confirm/i }).click();
  await page.waitForURL(/\/account\/(?:sourcing|requests)\//, { timeout: 25_000 });
  const rfqWithDateUrl = page.url();
  const rfqWithDateId = rfqWithDateUrl.split('/').pop()!;
  await expect(page.getByTestId('rfq-needed-by')).toHaveText(formatDate(today));

  // Verify DB stores needed_by without polluting details
  const db = pgClient();
  await db.connect();
  try {
    await assertStagingDatabase(db);
    const row = (
      await db.query(`select id, to_char(needed_by, 'YYYY-MM-DD') nb, details from rfqs where org_id = $1 and (id::text = $2 or code = $2)`, [buyer.orgId, rfqWithDateId])
    ).rows[0] as { id: string; nb: string | null; details: string };
    expect(row.nb).toBe(today);
    expect(row.details).not.toContain('Needed by:');
  } finally {
    await db.end();
  }

  // Also submit one sourcing RFQ with omitted Needed by -> shows "Not set" on buyer detail
  await page.goto('/request/sourcing');
  await waitForHydration(page);
  await page.locator('#rq-title').fill(`Copper gaskets (${theme})`);
  await page.locator('#rq-details').fill('Annealed copper gasket pack.');
  await page.locator('#rq-quantity').fill('2000');
  await page.locator('#rq-destination_country').selectOption('AE');
  dlg = await openConfirmModal(page);
  await dlg.getByRole('button', { name: /^Confirm/i }).click();
  await page.waitForURL(/\/account\/(?:sourcing|requests)\//, { timeout: 25_000 });
  const rfqBlankRef = page.url().split('/').pop()!;
  await expect(page.getByTestId('rfq-needed-by')).toHaveText('Not set');

  // ── 2. /request/qc (Preferred inspection date) ──
  await page.goto('/request/qc');
  await waitForHydration(page);
  const qcDate = page.locator('#rq-inspection_date');
  await expect(qcDate).toHaveAttribute('min', today);
  await page.locator('#rq-product').fill(`LED Lamp (${theme})`);
  await page.locator('#rq-inspection_type').selectOption('Pre-shipment inspection');
  await qcDate.fill(past);
  await qcDate.blur();
  await expect(page.getByText(PAST_MSG).first()).toBeVisible();

  dlg = await openConfirmModal(page);
  await dlg.getByRole('button', { name: /^Confirm/i }).click();
  await expect(dlg.getByText(PAST_MSG)).toBeVisible();
  await dlg.getByRole('button', { name: /Cancel/i }).click();

  await qcDate.fill(future);
  dlg = await openConfirmModal(page);
  await dlg.getByRole('button', { name: /^Confirm/i }).click();
  await page.waitForURL(/\/account\/(?:sourcing|requests)\//, { timeout: 25_000 });

  // ── 3. /request/factory-audit (Preferred audit date) ──
  await page.goto('/request/factory-audit');
  await waitForHydration(page);
  const faDate = page.locator('#rq-audit_date');
  await expect(faDate).toHaveAttribute('min', today);
  await page.locator('#rq-product').fill(`Silicone trays (${theme})`);
  await page.locator('#rq-audit_type').selectOption('Factory capability audit');
  await page.locator('#rq-factory_location').fill('Shenzhen, China');
  await faDate.fill(past);
  await faDate.blur();
  await expect(page.getByText(PAST_MSG).first()).toBeVisible();

  dlg = await openConfirmModal(page);
  await dlg.getByRole('button', { name: /^Confirm/i }).click();
  await expect(dlg.getByText(PAST_MSG)).toBeVisible();
  await dlg.getByRole('button', { name: /Cancel/i }).click();

  await faDate.fill('');
  dlg = await openConfirmModal(page);
  await dlg.getByRole('button', { name: /^Confirm/i }).click();
  await page.waitForURL(/\/account\/(?:sourcing|requests)\//, { timeout: 25_000 });

  return { withDateRef: rfqWithDateId, blankRef: rfqBlankRef };
}

test('classic & ODS buyer forms reject past dates, store rfqs.needed_by, and display on buyer & staff RFQ screens', async ({ page, context }) => {
  test.setTimeout(240_000);
  const todayFormatted = formatDate(localTodayIso());

  await odsPreview(context, 'off');
  await customerLogin(page, classicBuyer!, '/request/sourcing');
  const classicRfqs = await runPastDateChecks(page, 'classic', classicBuyer!);

  await customerLogin(page, odsBuyer!, '/request/sourcing');
  await odsPreview(context, 'on');
  const odsRfqs = await runPastDateChecks(page, 'ods', odsBuyer!);

  // Resolve UUIDs for /office/rfqs/[id] checks
  const db = pgClient();
  await db.connect();
  let classicWithDateUuid = '';
  let odsBlankUuid = '';
  try {
    await assertStagingDatabase(db);
    classicWithDateUuid = (
      await db.query(`select id from rfqs where org_id = $1 and (id::text = $2 or code = $2)`, [classicBuyer!.orgId, classicRfqs.withDateRef])
    ).rows[0].id as string;
    odsBlankUuid = (
      await db.query(`select id from rfqs where org_id = $1 and (id::text = $2 or code = $2)`, [odsBuyer!.orgId, odsRfqs.blankRef])
    ).rows[0].id as string;
  } finally {
    await db.end();
  }

  // Staff /office/rfqs/[id] displays Needed by (date and "Not set") in both classic & ODS
  await context.clearCookies();
  await odsPreview(context, 'off');
  await staffLogin(page, opsStaff!, `/office/rfqs/${classicWithDateUuid}`);
  await expect(page.getByTestId('rfq-needed-by')).toHaveText(todayFormatted);
  await page.goto(`/office/rfqs/${odsBlankUuid}`);
  await expect(page.getByTestId('rfq-needed-by')).toHaveText('Not set');

  await odsPreview(context, 'on');
  await page.goto(`/office/rfqs/${classicWithDateUuid}`);
  await expect(page.getByTestId('rfq-needed-by')).toHaveText(todayFormatted);
  await page.goto(`/office/rfqs/${odsBlankUuid}`);
  await expect(page.getByTestId('rfq-needed-by')).toHaveText('Not set');
});
