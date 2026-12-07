// Dropship ← Sourcing auto-fill — DB checks against STAGING data (read-only transaction; nothing is written).
//  1. Category: CN-GD-BWJ-F8 resolves to Electronics through products.category_id → categories (the same lookup the
//     save path uses), and the alphabetically first category ("Adhesives & sealants") is NOT it.
// Run: node --env-file=.env.staging supabase/tests/dropship-autofill.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import fs from 'node:fs';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) {
  console.error('✘ refused: needs .env.staging with APP_ENVIRONMENT=staging');
  process.exit(1);
}
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];

try {
  await db.query('begin read only');
  // the same three steps as linkedSourcingCategory(): supplier_products → products.category_id → categories.id
  const sp = await one(`select sp.id from supplier_products sp join products p on p.id = sp.product_id where p.sku = 'CN-GD-BWJ-F8' limit 1`);
  ok(Boolean(sp), 'CN-GD-BWJ-F8 has a supplier_products link on staging');
  const prod = await one(`select p.category_id from supplier_products sp join products p on p.id = sp.product_id where sp.id = $1`, [sp.id]);
  const cat = await one(`select name from categories where id = $1`, [prod.category_id]);
  const first = await one(`select name from categories order by name limit 1`);
  ok(cat?.name === 'Electronics' && first.name !== cat.name,
    `F8 resolves by category_id to "${cat?.name}" (the old default would have been "${first.name}")`);
  await db.query('rollback');

  // ── 2. migration 291: Sourcing corrections reach item_master (strict, never blanking) ──
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = '20261101000291_dropship_sourcing_tier1_refresh.sql'`)).n) {
    await db.query(fs.readFileSync('supabase/migrations/20261101000291_dropship_sourcing_tier1_refresh.sql', 'utf8'));
    console.log('  (291 not applied on staging — applied inside this transaction; rolled back at the end)');
  }
  const strict = await one(`select sourcing_strict_weight_g('285G') a, sourcing_strict_weight_g('0.2855kg') b, sourcing_strict_weight_g('285 grams') c,
    sourcing_strict_weight_g('23.5kg') d, (select l_cm from sourcing_strict_box_cm('85.99*40.5*48mm')) e, (select array[l_cm,w_cm,h_cm]::text from sourcing_strict_box_cm('70*80*175mm')) f`);
  ok(strict.a === 285 && strict.b === null && strict.c === null && strict.d === 23500 && strict.e === null && strict.f === '{7.00,8.00,17.50}',
    `strict DB readers: 285G→285, 0.2855kg→blank (no rounding), "285 grams"→blank, 23.5kg→23500, 85.99mm→blank, 70*80*175mm→7×8×17.5 (${JSON.stringify(strict)})`);
  const f8 = await one(`select p.id, p.item_id from products p where p.sku = 'CN-GD-BWJ-F8'`);
  const before = await one(`select weight_g, box_l_cm, box_w_cm, box_h_cm, origin_country, hs_code, hs_verified from item_master where id = $1`, [f8.item_id]);
  await db.query(`update products set net_weight = '300G', colour_box_mm = '70*65*180mm' where id = $1`, [f8.id]);
  const after1 = await one(`select weight_g, box_l_cm::text l, box_w_cm::text w, box_h_cm::text h, hs_code from item_master where id = $1`, [f8.item_id]);
  ok(after1.weight_g === 300 && after1.l === '7.00' && after1.w === '6.50' && after1.h === '18.00' && after1.hs_code === before.hs_code,
    `a Sourcing correction reaches item_master: 285 g → ${after1.weight_g} g, box → ${after1.l} × ${after1.w} × ${after1.h} cm; HS untouched`);
  await db.query(`update products set net_weight = 'about 300g', colour_box_mm = '70*65mm' where id = $1`, [f8.id]);
  const after2 = await one(`select weight_g, box_l_cm::text l from item_master where id = $1`, [f8.item_id]);
  ok(after2.weight_g === 300 && after2.l === '7.00', 'an unreadable Sourcing value never blanks or changes what item_master holds');
  await db.query(`update products set colour_box_mm = null, product_size_mm = '70*80*175mm' where id = $1`, [f8.id]);
  const after3 = await one(`select box_l_cm::text l, box_w_cm::text w from item_master where id = $1`, [f8.item_id]);
  ok(after3.l === '7.00' && after3.w === '8.00', 'no retail box → the product size stands in');
  // a dropship product linked to F8 follows (legacy mirror + category by id)
  const elec = await one(`select id from categories where name = 'Electronics'`);
  const home = await one(`select id from categories where name = 'Home & Garden'`);
  const spId = (await one(`select id from supplier_products where product_id = $1 limit 1`, [f8.id])).id;
  const dp = (await one(`insert into dropship_products (title, category, source_type, fulfilment_type, status) values ('Autofill test', 'Adhesives & sealants', 'partner_supplier', 'extended_catalog', 'draft') returning id`)).id;
  await db.query(`insert into dropship_variants (product_id, options, supplier_product_id, item_id) values ($1, '{}'::jsonb, $2, $3)`, [dp, spId, f8.item_id]);
  await db.query(`update products set category_id = $2 where id = $1`, [f8.id, home.id]);
  await db.query(`update products set net_weight = '310G' where id = $1`, [f8.id]);
  const dpRow = await one(`select category, weight_g from dropship_products where id = $1`, [dp]);
  ok(dpRow.category === 'Home & Garden' && dpRow.weight_g === 310, `the linked dropship product follows: category "${dpRow.category}" (by id), weight ${dpRow.weight_g} g`);
  await db.query(`update products set category_id = $2 where id = $1`, [f8.id, elec.id]);
  ok((await one(`select category from dropship_products where id = $1`, [dp])).category === 'Electronics', 'and back to Electronics when Sourcing changes back');
  await db.query('rollback');

  // ── 3. migration 292: copied Sourcing images need a person's brand review before publishing ──
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = '20261101000292_dropship_sourcing_images.sql'`)).n) {
    await db.query(fs.readFileSync('supabase/migrations/20261101000292_dropship_sourcing_images.sql', 'utf8'));
    console.log('  (292 not applied on staging — applied inside this transaction; rolled back at the end)');
  }
  const tryq = async (q, p) => {
    await db.query('savepoint sp');
    try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
    catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
  };
  const url = 'https://example.invalid/dropship-media/test.jpg';
  const hash = 'a'.repeat(64);
  const dp2 = (await one(`insert into dropship_products (title, description, category, source_type, fulfilment_type, status, images) values ('Image test', 'desc', 'Electronics', 'partner_supplier', 'extended_catalog', 'draft', array[$1]) returning id`, [url])).id;
  await db.query(`insert into dropship_image_objects (storage_key, public_url, content_hash, bytes, content_type, source_bucket, source_path) values ('k.jpg', $1, $2, 100, 'image/jpeg', 'product-media', 'products/x.jpg')`, [url, hash]);
  const insReviewed = await tryq(`insert into dropship_image_copies (product_id, storage_key, public_url, source_bucket, source_path, content_hash, entry_point, needs_brand_review, review_cleared_by, review_cleared_at)
    values ($1, 'k.jpg', $2, 'product-media', 'products/x.jpg', $3, 'on_demand', false, (select id from auth.users limit 1), now())`, [dp2, url, hash]);
  await db.query(`insert into dropship_image_copies (product_id, storage_key, public_url, source_bucket, source_path, content_hash, entry_point) values ($1, 'k.jpg', $2, 'product-media', 'products/x.jpg', $3, 'on_demand')`, [dp2, url, hash]);
  const directClear = await tryq(`update dropship_image_copies set needs_brand_review = false, review_cleared_by = (select id from auth.users limit 1), review_cleared_at = now() where product_id = $1`, [dp2]);
  const chk = (await one(`select get_dropship_publish_checklist($1) c`, [dp2])).c;
  ok(/BRAND_REVIEW_FORBIDDEN/.test(insReviewed.err ?? '') && /BRAND_REVIEW_FORBIDDEN/.test(directClear.err ?? ''),
    'a copied image always starts unreviewed, and nothing but the review tick can clear the flag (even the service role / owner)');
  // the tick, by a Dropship editor
  const editor = (await one(`select dm.user_id from division_members dm join user_roles ur on ur.user_id = dm.user_id where dm.division_id = division_id_of('DS') limit 1`))?.user_id
    ?? (await one(`select user_id from user_roles where role_code = 'admin' limit 1`)).user_id;
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: editor, role: 'authenticated', aal: 'aal2' })]);
  await db.query('set local role authenticated');
  const publish = await tryq(`select publish_dropship_product($1)`, [dp2]);
  const tick = await tryq(`select ds_clear_image_brand_review($1, $2) r`, [dp2, url]);
  await db.query('reset role');
  await db.query(`select set_config('request.jwt.claims', '', true)`);
  ok(chk.blockers.includes('Auto-copied image not yet reviewed for supplier branding') && /PUBLISH_BLOCKED/.test(publish.err ?? ''),
    `publish checklist blocks "Auto-copied image not yet reviewed for supplier branding", and the publish gate refuses it (${JSON.stringify(chk.blockers)} / ${publish.err})`);
  const row = await one(`select needs_brand_review, review_cleared_by, review_cleared_at from dropship_image_copies where product_id = $1`, [dp2]);
  const chk2 = (await one(`select get_dropship_publish_checklist($1) c`, [dp2])).c;
  ok(tick.err === null && row.needs_brand_review === false && row.review_cleared_by === editor && !!row.review_cleared_at && !chk2.blockers.includes('Auto-copied image not yet reviewed for supplier branding'),
    `the brand-review tick by a named editor clears the flag, records who and when, and lifts the blocker${tick.err ? ` (${tick.err})` : ''}`);
  await db.query('rollback');
} catch (e) {
  failed++;
  console.error('✘ crashed:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
