// Editable item-master shipping / customs data (migration 300) — DB checks. STAGING ONLY, one rolled-back transaction.
//  - only Sourcing staff (can products/edit) may check or save; a merchant never;
//  - free text is normalised ("285G", "23.5kg", "70*80*175mm", "63个/箱"); unreadable text is refused with the raw string;
//  - the brief's impossible data (75 units × 285 g in a 250 g carton) is refused, and the error states the arithmetic;
//  - carton volume < units × product volume, retail box < product, are refused; > 40% heavier carton warns (needs confirming);
//  - a save needs a reason, writes the item and the linked dropship items, recomputes the routes' shipping estimate,
//    notifies, and records old → new per field (append-only).
// Run: node --env-file=.env.staging supabase/tests/item-master-edit.test.mjs
import { config } from 'dotenv';
import pg from 'pg';
import fs from 'node:fs';
import { assertStagingDatabase } from '../../scripts/lib-staging-guard.mjs';

config({ path: process.env.DB_ENV ?? '.env.staging', quiet: true, override: true });
if (process.env.APP_ENVIRONMENT !== 'staging' || !process.env.DATABASE_URL) { console.error('✘ refused: needs .env.staging'); process.exit(1); }
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await assertStagingDatabase(db);
let failed = 0;
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) failed++; };
const one = async (q, p) => (await db.query(q, p)).rows[0];
const owner = async () => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', '', true)`); };
const as = async (uid) => { await db.query('reset role'); await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2' })]); await db.query('set local role authenticated'); };
const tryq = async (q, p) => {
  await db.query('savepoint sp');
  try { const r = await db.query(q, p); await db.query('release savepoint sp'); return { err: null, rows: r.rows }; }
  catch (e) { await db.query('rollback to savepoint sp'); return { err: e.message, rows: [] }; }
};
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MIG = '20261101000300_item_master_edit.sql';

try {
  await db.query('begin');
  if (!(await one(`select count(*)::int n from _migrations where name = $1`, [MIG])).n) { await db.query(fs.readFileSync(`supabase/migrations/${MIG}`, 'utf8')); console.log('  (300 applied inside this transaction)'); }
  const mkUser = async (tag, role) => {
    const id = (await one(`insert into auth.users(id, email, aud, role, instance_id) values (gen_random_uuid(), $1, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000') returning id`, [`im-${tag}-${stamp}@test.local`])).id;
    await db.query(`insert into profiles(id, full_name, email) values ($1, $2, $3) on conflict (id) do nothing`, [id, `IM ${tag}`, `im-${tag}@test.local`]);
    if (role) await db.query(`insert into user_roles(user_id, role_code) values ($1, $2)`, [id, role]);
    return id;
  };
  const staff = await mkUser('admin', 'admin');
  const merchant = await mkUser('merchant');
  const org = (await one(`insert into organizations (name, country, kyc_status, is_seed) values ($1, 'GB', 'verified', true) returning id`, [`TEST – IM ${stamp}`])).id;
  await db.query(`insert into org_members (org_id, user_id, member_role) values ($1, $2, 'owner')`, [org, merchant]);

  const f8 = await one(`select p.id product_id, p.item_id, im.weight_g, im.qty_per_carton, im.carton_gross_g, im.carton_l_cm from products p join item_master im on im.id = p.item_id where p.sku = 'CN-GD-BWJ-F8'`);
  ok(Boolean(f8), `fixture CN-GD-BWJ-F8 (backfilled: net ${f8?.weight_g} g, ${f8?.qty_per_carton}/carton, carton gross ${f8?.carton_gross_g} g, carton L ${f8?.carton_l_cm} cm)`);
  const linked = await one(`select count(distinct dp.id)::int n from dropship_products dp join dropship_variants dv on dv.product_id = dp.id where dv.item_id = any(im_linked_items($1))`, [f8.item_id]);

  // role gate
  await as(merchant);
  const mErr = await tryq(`select im_shipping_check($1, '{}'::jsonb) r`, [f8.item_id]);
  const mSave = await tryq(`select im_save_shipping($1, '{"gross_weight":"20kg"}'::jsonb, 'merchant tries', true) r`, [f8.item_id]);
  ok(/FORBIDDEN/.test(mErr.err ?? '') && /FORBIDDEN/.test(mSave.err ?? ''), 'a merchant can neither check nor save item data');

  await as(staff);
  // parsing
  const parsed = (await one(`select im_shipping_check($1, $2::jsonb) r`, [f8.item_id, JSON.stringify({ net_weight: '285G', gross_weight: '23.5kg', product_size: '70*80*175mm', qty_per_carton: '63个/箱', carton_size: '565*339*380mm' })])).r;
  ok(parsed.values.net_weight_g === 285 && parsed.values.gross_weight_g === 23500 && parsed.values.qty_per_carton === 63
     && JSON.stringify(parsed.values.product_cm) === '[7,8,17.5]' && JSON.stringify(parsed.values.carton_cm) === '[56.5,33.9,38]',
    `free text normalised to numbers: ${JSON.stringify(parsed.values).slice(0, 170)}`);
  const bad = (await one(`select im_shipping_check($1, $2::jsonb) r`, [f8.item_id, JSON.stringify({ net_weight: '285', carton_size: 'about 50cm', qty_per_carton: 'a lot' })])).r;
  ok(!bad.ok && bad.errors.some((e) => e.includes('"285"')) && bad.errors.some((e) => e.includes('"about 50cm"')) && bad.errors.some((e) => e.includes('"a lot"')),
    `unreadable values refused with the raw text: ${bad.errors.join(' | ').slice(0, 220)}`);

  // the brief's impossible carton: 75 units × 285 g in a 250 g, 10×10×5 cm carton
  const imp = (await one(`select im_save_shipping($1, $2::jsonb, 'supplier sheet', false) r`, [f8.item_id, JSON.stringify({ net_weight: '285g', qty_per_carton: '75', gross_weight: '250g', carton_size: '100*100*50mm' })])).r;
  ok(imp.ok === false && imp.errors.some((e) => /250 g is less than 75 units × 285 g net = 21375 g/.test(e)) && imp.errors.some((e) => /Carton volume .* is less than 75 units/.test(e)),
    `75/carton with a 250 g carton is refused with the arithmetic: "${imp.errors[0]}"`);
  const box = (await one(`select im_shipping_check($1, $2::jsonb) r`, [f8.item_id, JSON.stringify({ product_size: '70*80*175mm', retail_box: '60*60*100mm' })])).r;
  ok(!box.ok && box.errors.some((e) => /Retail box .* is smaller than the product/.test(e)), `retail box smaller than the product is refused: "${box.errors.find((e) => /Retail/.test(e))}"`);
  const heavy = (await one(`select im_save_shipping($1, $2::jsonb, 'supplier re-weighed', false) r`, [f8.item_id, JSON.stringify({ net_weight: '285g', qty_per_carton: '50', gross_weight: '23.5kg', product_size: '60*60*170mm' })])).r;
  ok(heavy.ok === false && heavy.needs_confirmation === true && /more than 50 units × 285 g net/.test(heavy.warnings[0] ?? ''), `a carton > 40% heavier warns and needs confirming: "${heavy.warnings[0]}"`);
  const noReason = await tryq(`select im_save_shipping($1, '{"gross_weight":"23.4kg"}'::jsonb, '', false) r`, [f8.item_id]);
  ok(/REASON_REQUIRED/.test(noReason.err ?? ''), 'a save without a reason is refused');

  // a real correction: carton re-measured (and the product size — the supplier sheet's 70×80×175 mm product is larger than its
  // own 68×63×175 mm retail box, which the new rule refuses)
  await owner();
  const routesBefore = await one(`select coalesce(sum(est_shipping_cents), 0)::bigint s, count(*)::int n from dropship_routes r join dropship_products dp on dp.id = r.product_id
     join dropship_variants dv on dv.product_id = dp.id where dv.item_id = any(im_linked_items($1))`, [f8.item_id]);
  await as(staff);
  const save = (await one(`select im_save_shipping($1, $2::jsonb, 'Supplier re-measured the carton and the unit weight (email 5 Dec)', true) r`,
    [f8.item_id, JSON.stringify({ net_weight: '300g', qty_per_carton: '75pcs/CTN', gross_weight: '24.2kg', carton_size: '565*339*380mm', product_size: '60*60*170mm' })])).r;
  if (!save.ok) console.log('   save result:', JSON.stringify(save));
  await owner();
  const after = await one(`select weight_g, qty_per_carton, carton_gross_g from item_master where id = $1`, [f8.item_id]);
  const dsItems = await one(`select count(*)::int n, count(*) filter (where weight_g = 300)::int ok from item_master where id = any(im_linked_items($1))`, [f8.item_id]);
  const srcText = await one(`select net_weight, gross_weight, qty_per_carton from products where id = $1`, [f8.product_id]);
  const audit = await one(`select count(*)::int n, string_agg(field || ':' || coalesce(old_value, '—') || '→' || new_value, ', ' order by field) f, min(reason) reason, bool_and(changed_by = $2) who
     from item_master_changes where item_id = $1`, [f8.item_id, staff]);
  ok(save.ok && after.weight_g === 300 && after.carton_gross_g === 24200 && dsItems.n === dsItems.ok, `saved: item + ${dsItems.n - 1} linked dropship item(s) now 300 g; carton gross 24200 g`);
  ok(srcText.net_weight === '300g' && srcText.gross_weight === '24200g' && srcText.qty_per_carton === '75pcs/CTN', `the Sourcing record shows the corrected figures (${JSON.stringify(srcText)})`);
  ok(audit.n >= 2 && /net_weight_g:285→300/.test(audit.f) && /gross_weight_g:23500→24200/.test(audit.f) && audit.who && /re-measured/.test(audit.reason),
    `audit: ${audit.f} — by the staff user, with the reason`);
  ok(save.affected === linked.n, `${save.affected} linked dropship product(s) reported before / changed by the save; ${save.routes_recomputed} route estimate(s) recomputed (of ${routesBefore.n})`);
  const notified = await one(`select count(*)::int n from staff_notifications where kind = 'item_master_changed' and created_at > now() - interval '1 minute'`);
  ok(linked.n === 0 || (notified && notified.n >= 1), `owners notified (${notified?.n ?? 'n/a'})`);
  // propagation on an item that feeds dropship products (staging: whichever Sourcing item is linked to a dropship variant)
  const fed = await one(`select p.item_id, p.sku, im.weight_g, im.box_l_cm, im.box_w_cm, im.box_h_cm from products p join item_master im on im.id = p.item_id
     join supplier_products sp on sp.product_id = p.id join dropship_variants dv on dv.supplier_product_id = sp.id
     join dropship_routes r on r.product_id = dv.product_id where im.weight_g is not null order by p.sku limit 1`);
  if (fed) {
    const n = (await one(`select count(distinct dp.id)::int n from dropship_products dp join dropship_variants dv on dv.product_id = dp.id where dv.item_id = any(im_linked_items($1))`, [fed.item_id])).n;
    const before = await one(`select string_agg(r.est_shipping_cents::text, ',' order by r.id) s from dropship_routes r join dropship_variants dv on dv.product_id = r.product_id where dv.item_id = any(im_linked_items($1))`, [fed.item_id]);
    await as(staff);
    const pre = (await one(`select im_shipping_check($1, $2::jsonb) r`, [fed.item_id, JSON.stringify({ net_weight: `${fed.weight_g * 4}g` })])).r;
    const sv = (await one(`select im_save_shipping($1, $2::jsonb, 'Re-weighed at the warehouse: 4× the sheet', true) r`, [fed.item_id, JSON.stringify({ net_weight: `${fed.weight_g * 4}g` })])).r;
    await owner();
    const after2 = await one(`select string_agg(r.est_shipping_cents::text, ',' order by r.id) s from dropship_routes r join dropship_variants dv on dv.product_id = r.product_id where dv.item_id = any(im_linked_items($1))`, [fed.item_id]);
    const dsw = await one(`select bool_and(im.weight_g = $2) ok from item_master im where im.id = any(im_linked_items($1))`, [fed.item_id, fed.weight_g * 4]);
    const note = await one(`select count(*)::int n from staff_notifications where kind = 'item_master_changed' and created_at >= now() - interval '1 minute'`);
    ok(pre.affected_products.length === n && n > 0 && sv.ok && sv.affected === n && dsw.ok,
      `${fed.sku}: the preview names ${n} linked dropship product(s) (${pre.affected_products.map((x) => x.model_no).join(', ')}); after saving they carry the new weight`);
    ok(sv.routes_recomputed > 0 && before.s !== after2.s && note.n >= 1,
      `billed weight + route shipping estimates recomputed (${before.s} → ${after2.s}); ${note.n} owner notification(s)`);
    await as(staff);
  }
  const tamper = await tryq(`update item_master_changes set reason = 'x' where item_id = $1`, [f8.item_id]);
  await owner();
  const tamperOwner = await tryq(`delete from item_master_changes where item_id = $1`, [f8.item_id]);
  ok(/permission denied/.test(tamper.err ?? '') && /AUDIT_IMMUTABLE/.test(tamperOwner.err ?? ''), 'the change log is append-only (staff have no write grant; even the database owner is refused)');
  const delUser = await tryq(`delete from auth.users where id = $1`, [staff]);
  const kept = await one(`select count(*)::int n, count(changed_by)::int with_user from item_master_changes where item_id = $1`, [f8.item_id]);
  ok(!delUser.err && kept.n >= 2 && kept.with_user === 0, `deleting the staff user keeps every audit row (who becomes empty)${delUser.err ? ' — ' + delUser.err : ''}`);
} catch (e) {
  failed++;
  console.log('✘ unexpected error:', e.message);
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
console.log(failed ? `\nitem-master-edit: ${failed} check(s) failed` : '\nall checks passed (everything rolled back)');
process.exit(failed ? 1 : 0);
