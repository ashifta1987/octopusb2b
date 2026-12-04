// Stock flow — two parallel reservations of the LAST unit: exactly one succeeds. STAGING ONLY.
// Unlike stock-flow.test.mjs this one has to COMMIT: two separate connections can't see each other's uncommitted rows,
// and the stock ledger is append-only (by design, nothing can delete it afterwards). So it uses a fresh throwaway item
// and leaves it at zero: 1 item_master row, its warehouse_stock row (0 on hand, 0 reserved) and 4 movement rows
// (inbound 1 → reserve 1 → release 1 → adjust_out 1), all with reasons starting "TEST stock-flow concurrency".
// The reservation path is record_warehouse_stock_movement(), which locks the warehouse_stock row FOR UPDATE.
// Warehouse-order reservations (octopus.wh_order_id) are used because they need no store order rows.
// Run: node --env-file=.env.staging supabase/tests/stock-flow-concurrency.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) {
  console.error('✘ refused: needs .env.staging with APP_ENVIRONMENT=staging');
  process.exit(1);
}
const mk = () => new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const setup = mk(), A = mk(), B = mk();
await Promise.all([setup.connect(), A.connect(), B.connect()]);
await assertStagingDatabase(setup);

let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const WH = 'FS-01';
const R = 'TEST stock-flow concurrency';

try {
  const item = (await setup.query(`insert into item_master default values returning id`)).rows[0].id;
  await setup.query(`select record_warehouse_stock_movement($1, 'inbound', 1, $2, $3, null)`, [item, `${R} · 1 unit in`, WH]);
  console.log(`  throwaway item ${item}: 1 unit on hand`);

  const reserve = async (c, order) => {
    await c.query('begin');
    await c.query(`select set_config('octopus.wh_internal', 'true', true), set_config('octopus.wh_order_id', $1, true)`, [order]);
    try {
      await c.query(`select record_warehouse_stock_movement($1, 'reserve', 1, $2, $3, null)`, [item, `${R} · reserve`, WH]);
      await new Promise((r) => setTimeout(r, 1500));  // hold the row lock so the other connection has to wait on it
      await c.query('commit');
      return { ok: true, order };
    } catch (e) {
      await c.query('rollback');
      return { ok: false, order, err: e.message };
    }
  };
  const [oA, oB] = [randomUUID(), randomUUID()];
  const results = await Promise.all([reserve(A, oA), reserve(B, oB)]);
  const wins = results.filter((r) => r.ok);
  const loss = results.find((r) => !r.ok);
  const st = (await setup.query(`select on_hand_qty, reserved_qty from warehouse_stock where warehouse_id = $1 and item_id = $2`, [WH, item])).rows[0];
  ok(wins.length === 1 && /INSUFFICIENT_AVAILABLE_STOCK/.test(loss?.err ?? '') && st.on_hand_qty === 1 && st.reserved_qty === 1,
    `two parallel reservations of the last unit: exactly one succeeded, the other got "${loss?.err?.slice(0, 70)}"; on hand 1, reserved 1`);

  // leave the throwaway item at zero (append-only: undo by appending, never by deleting)
  await setup.query('begin');
  await setup.query(`select set_config('octopus.wh_internal', 'true', true), set_config('octopus.wh_order_id', $1, true)`, [wins[0]?.order ?? oA]);
  await setup.query(`select record_warehouse_stock_movement($1, 'release', 1, $2, $3, null)`, [item, `${R} · release`, WH]);
  await setup.query('commit');
  await setup.query(`select record_warehouse_stock_movement($1, 'adjust_out', 1, $2, $3, null)`, [item, `${R} · back to zero`, WH]);
  const end = (await setup.query(`select on_hand_qty, reserved_qty, (select count(*)::int from warehouse_stock_movements where item_id = $2) n from warehouse_stock where warehouse_id = $1 and item_id = $2`, [WH, item])).rows[0];
  ok(end.on_hand_qty === 0 && end.reserved_qty === 0 && end.n === 4, `throwaway item left at 0 on hand / 0 reserved (${end.n} ledger rows)`);
} catch (e) {
  failed++;
  console.error('✘ crashed:', e.message);
} finally {
  await Promise.all([setup.end(), A.end(), B.end()]);
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
