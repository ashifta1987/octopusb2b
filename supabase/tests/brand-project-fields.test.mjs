// BUG-3 part c (migration 273): brand_projects real fields + validation + RLS — runs on STAGING, rolled back.
// Run: node supabase/tests/brand-project-fields.test.mjs
import pg from 'pg';
import { loadStagingEnvOrExit, assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';
loadStagingEnvOrExit();

const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);

let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const as = async (sub) => {
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub, role: 'authenticated' })]);
  await db.query('set local role authenticated');
};
const owner = () => db.query('reset role');
const tryQ = async (sql, p) => {
  await db.query('savepoint s');
  try {
    const r = await db.query(sql, p);
    await db.query('release savepoint s');
    return { err: null, rows: r.rows };
  } catch (e) {
    await db.query('rollback to savepoint s');
    return { err: e.message, rows: [] };
  }
};

try {
  await db.query('begin');
  const mkUser = async (e) =>
    (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [e])).id;
  const t = Date.now();
  const u1 = await mkUser(`mb3-a-${t}@test.local`);
  const u2 = await mkUser(`mb3-b-${t}@test.local`);
  const o1 = (await one(`insert into organizations(name, country) values ('MB fields A', 'AE') returning id`)).id;
  const o2 = (await one(`insert into organizations(name, country) values ('MB fields B', 'AE') returning id`)).id;
  await db.query(`insert into org_members(org_id, user_id, member_role) values ($1, $2, 'owner'), ($3, $4, 'owner')`, [o1, u1, o2, u2]);
  const verifiedP = (await one(`select p.id from products p join suppliers s on s.id = p.supplier_id where s.verified and s.archived_at is null and p.status = 'live' limit 1`)).id;

  const base = {
    product_id: verifiedP,
    quantity: '500',
    markets: ['AE'],
    method: 'pad',
    packaging: 'colour_box',
    logo_paths: [`${o1}/logo.svg`],
    stock_destination: 'warehouse',
    stores: ['Shopify'],
  };

  await as(u1);
  // Required fields
  const noBrand = await tryQ(`select create_brand_project($1::jsonb)`, [JSON.stringify({ ...base, artwork_route: 'send_ready' })]);
  const blankBrand = await tryQ(`select create_brand_project($1::jsonb)`, [JSON.stringify({ ...base, brand_name: '   ', artwork_route: 'send_ready' })]);
  const noRoute = await tryQ(`select create_brand_project($1::jsonb)`, [JSON.stringify({ ...base, brand_name: 'Nordik Home' })]);
  const badRoute = await tryQ(`select create_brand_project($1::jsonb)`, [JSON.stringify({ ...base, brand_name: 'Nordik Home', artwork_route: 'sketch' })]);
  ok(/BRAND_NAME_REQUIRED/.test(String(noBrand.err)) && /BRAND_NAME_REQUIRED/.test(String(blankBrand.err)), 'missing/blank brand_name → BRAND_NAME_REQUIRED');
  ok(/ARTWORK_ROUTE_REQUIRED/.test(String(noRoute.err)) && /ARTWORK_ROUTE_REQUIRED/.test(String(badRoute.err)), 'missing/invalid artwork_route → ARTWORK_ROUTE_REQUIRED');

  // Needed-by validation: invalid & past rejected
  const badDate = await tryQ(`select create_brand_project($1::jsonb)`, [JSON.stringify({ ...base, brand_name: 'Nordik Home', artwork_route: 'logo_only', needed_by: 'not-a-date' })]);
  const pastDate = (await one(`select to_char(((now() at time zone 'Etc/GMT+12')::date - 2), 'YYYY-MM-DD') d`)).d;
  const pastRes = await tryQ(`select create_brand_project($1::jsonb)`, [JSON.stringify({ ...base, brand_name: 'Nordik Home', artwork_route: 'logo_only', needed_by: pastDate })]);
  ok(/NEEDED_BY_INVALID/.test(String(badDate.err)), 'invalid needed_by → NEEDED_BY_INVALID');
  ok(/NEEDED_BY_PAST/.test(String(pastRes.err)), `past needed_by (${pastDate}) → NEEDED_BY_PAST`);

  // Valid insert stores all 4 columns + colours
  const futureDate = (await one(`select to_char((current_date + 21), 'YYYY-MM-DD') d`)).d;
  const valid = await tryQ(`select create_brand_project($1::jsonb) r`, [JSON.stringify({
    ...base,
    brand_name: 'Nordik Home',
    needed_by: futureDate,
    artwork_route: 'design_for_me',
    brand_carriers: ['Product print', 'Retail box', 'Barcode / EAN'],
    colours: 'Pantone 2945 C',
  })]);
  ok(!valid.err && /^MB-\d{4,}$/.test(valid.rows[0]?.r?.ref), `valid project created (${valid.rows[0]?.r?.ref ?? valid.err})`);
  const createdId = valid.rows[0]?.r?.id;
  const ownRow = await one(`select brand_name, to_char(needed_by, 'YYYY-MM-DD') needed_by, artwork_route, brand_carriers, colours from brand_projects where id = $1`, [createdId]);
  ok(
    ownRow?.brand_name === 'Nordik Home' &&
    ownRow?.needed_by === futureDate &&
    ownRow?.artwork_route === 'design_for_me' &&
    JSON.stringify(ownRow?.brand_carriers) === JSON.stringify(['Product print', 'Retail box', 'Barcode / EAN']) &&
    ownRow?.colours === 'Pantone 2945 C',
    'all 4 new columns + colours stored and readable by customer',
  );

  // Older / historical past needed_by stays valid at table level and reads back unchanged
  await owner();
  await db.query(`update brand_projects set needed_by = '2025-05-10' where id = $1`, [createdId]);
  await as(u1);
  const oldRow = await one(`select to_char(needed_by, 'YYYY-MM-DD') needed_by from brand_projects where id = $1`, [createdId]);
  ok(oldRow?.needed_by === '2025-05-10', 'existing/past needed_by reads back as-is (no auto-fixing)');

  // RLS: another buyer cannot read them
  await as(u2);
  const leak = await db.query(`select id, brand_name, needed_by, artwork_route, brand_carriers, colours from brand_projects where id = $1`, [createdId]);
  await owner();
  ok(leak.rowCount === 0, 'RLS: another buyer cannot read the project or any of the 4 new columns');
} catch (e) {
  console.error(e);
  failed++;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nbrand-project-fields: ${failed} check(s) failed` : '\nbrand-project-fields: all passed');
process.exit(failed ? 1 : 0);
