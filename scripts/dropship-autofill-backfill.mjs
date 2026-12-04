#!/usr/bin/env node
// Dropship ← Sourcing backfill — DRY RUN ONLY. Reports, per existing dropship product with a Sourcing link, what the
// auto-fill rules would change (Tier 1: category, weight, shipping box, origin, HS code on the shared item_master and the
// legacy dropship_products mirror columns) and flags white-label problems in the CURRENT title / description. Tier 2
// copy (title, description, images) of existing products is NOT rewritten by the backfill — a live listing's copy must
// not change under the merchant.
// Default = DRY RUN in a READ ONLY transaction. --apply (owner-approved 5 Dec) writes, in ONE transaction, only what is
// safe to automate:
//  - weight / shipping box / origin on the shared item_master when the Sourcing value reads cleanly ('sourcing' state);
//  - the legacy dropship_products mirror columns (weight_g, dimensions_cm, origin_country) from the result;
//  - category resolved by category_id (an existing category is never blanked when Sourcing has none).
// It NEVER writes: the HS code (a legal declaration — a 4-digit Sourcing heading must not replace a longer code), any
// title / description / image, and any product whose weight would jump by more than 50% (a likely wrong link — skipped
// whole and listed). Unreadable Sourcing values never blank a stored value.
// Usage: node scripts/dropship-autofill-backfill.mjs [--live] [--apply] [--out report.md]
import fs from 'node:fs';
import { config } from 'dotenv';
import pg from 'pg';
import { parseWeightG, shippingBox } from '../lib/sourcing-parse.ts';
import { tier1Field } from '../lib/dropship-autofill.ts';
import { scrubText, sourcingIdentifiers } from '../lib/dropship-whitelabel.ts';

const live = process.argv.includes('--live');
const apply = process.argv.includes('--apply');
const outIdx = process.argv.indexOf('--out');
const outPath = outIdx > 0 ? process.argv[outIdx + 1] : null;
config({ path: live ? '.env.live' : '.env.staging', quiet: true, override: true });
if (!process.env.DATABASE_URL) { console.error('✘ no DATABASE_URL'); process.exit(1); }
if (!live && process.env.APP_ENVIRONMENT !== 'staging') { console.error('✘ refused: .env.staging must say APP_ENVIRONMENT=staging'); process.exit(1); }

const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await db.query('begin read only');

const rows = (await db.query(`
  select dp.id, dp.model_no, dp.status, dp.title, dp.description, dp.category as dp_category, dp.weight_g as dp_weight,
         dp.dimensions_cm as dp_dims, dp.origin_country as dp_origin,
         v.supplier_product_id, v.item_id as variant_item,
         im.weight_g as im_weight, im.box_l_cm, im.box_w_cm, im.box_h_cm, im.origin_country as im_origin, im.hs_code as im_hs,
         p.id as src_id, p.sku, p.factory_model, p.net_weight, p.colour_box_mm, p.product_size_mm, p.origin_country as src_origin,
         sim.hs_code as src_hs, c.name as src_category, sp.supplier_model, p.moq as factory_moq, dp.min_order_qty
    from dropship_products dp
    join lateral (select * from dropship_variants dv where dv.product_id = dp.id and dv.supplier_product_id is not null order by dv.sort limit 1) v on true
    left join item_master im on im.id = v.item_id
    left join supplier_products sp on sp.id = v.supplier_product_id
    left join products p on p.id = sp.product_id
    left join item_master sim on sim.id = p.item_id
    left join categories c on c.id = p.category_id
   order by dp.model_no`)).rows;
const unlinked = Number((await db.query(`select count(*) n from dropship_products dp where not exists (select 1 from dropship_variants v where v.product_id = dp.id and v.supplier_product_id is not null)`)).rows[0].n);
await db.query('rollback');
if (apply) await db.query('begin');
const writes = [];

const num = (x) => (x == null ? null : Number(x));
const boxStr = (b) => (b ? `${b.l} × ${b.w} × ${b.h} cm` : '—');
const lines = [];
const say = (s = '') => lines.push(s);
let changeCount = 0, flagCount = 0, wlCount = 0;

say(`# Dropship ← Sourcing backfill — ${apply ? 'APPLIED' : 'DRY RUN'} (${live ? 'LIVE' : 'staging'}, ${new Date().toISOString()})`);
say();
say(`${apply ? 'Written in one transaction (rules in the script header).' : 'Nothing was written.'} ${rows.length} product(s) with a Sourcing link; ${unlinked} without a link (left alone).`);
say();
for (const r of rows) {
  const curBox = r.box_l_cm && r.box_w_cm && r.box_h_cm ? { l: num(r.box_l_cm), w: num(r.box_w_cm), h: num(r.box_h_cm) } : null;
  const box = shippingBox(r.colour_box_mm, r.product_size_mm);
  const originRaw = String(r.src_origin ?? '').trim().toUpperCase();
  const originP = !originRaw ? { state: 'empty' } : /^[A-Z]{2}$/.test(originRaw) ? { state: 'ok', value: originRaw, raw: originRaw } : { state: 'unreadable', raw: originRaw };
  const hsRaw = String(r.src_hs ?? '').trim();
  const hsP = hsRaw ? { state: 'ok', value: hsRaw, raw: hsRaw } : { state: 'empty' };
  const t1 = {
    weight: tier1Field(parseWeightG(r.net_weight), num(r.im_weight)),
    box: tier1Field(box.parsed, curBox),
    origin: tier1Field(originP, r.im_origin ?? null),
    hs: tier1Field(hsP, r.im_hs ?? null),
  };
  const changes = [];
  const flags = [];
  const cmp = (label, before, after, f) => {
    if (f?.message) flags.push(`${label}: ${f.message}`);
    if (JSON.stringify(before ?? null) !== JSON.stringify(after ?? null)) changes.push(`${label}: ${typeof before === 'object' && before ? boxStr(before) : before ?? '—'} → ${typeof after === 'object' && after ? boxStr(after) : after ?? '—'}`);
  };
  cmp('Category', r.dp_category, r.src_category ?? null);
  if (!r.src_category) flags.push('Category: the Sourcing item has no category — would become blank');
  cmp('Weight (item master, g)', num(r.im_weight), t1.weight.value, t1.weight);
  cmp(`Box (item master, ${box.source === 'colour_box' ? 'retail box' : 'product size'})`, curBox, t1.box.value, t1.box);
  cmp('Origin (item master)', r.im_origin ?? null, t1.origin.value, t1.origin);
  cmp('HS code (item master)', r.im_hs ?? null, t1.hs.value, t1.hs);
  if ((r.im_hs ?? null) !== t1.hs.value && r.im_hs) flags.push(`HS code: would change ${r.im_hs} → ${t1.hs.value ?? 'blank'} — customs-relevant, and the "checked against the tariff" tick would have to be redone`);
  if (num(r.im_weight) && t1.weight.value && t1.weight.state === 'sourcing' && Math.abs(num(r.im_weight) - t1.weight.value) / t1.weight.value > 0.5) flags.push(`Weight: ${num(r.im_weight)} g → ${t1.weight.value} g is a large jump — check the product is linked to the right Sourcing item`);
  cmp('Weight (legacy dropship column, g)', num(r.dp_weight), t1.weight.value ?? num(r.dp_weight));
  const dpDims = r.dp_dims && r.dp_dims.l ? { l: num(r.dp_dims.l), w: num(r.dp_dims.w), h: num(r.dp_dims.h) } : null;
  cmp('Box (legacy dropship column)', dpDims, t1.box.value);
  if (num(r.dp_weight) === 250 && t1.weight.value == null) flags.push('Weight (legacy dropship column): 250 g is the column default, not a real weight');
  if (r.variant_item && r.src_id) {
    // the product should share the Sourcing item's record; a separate item_master means corrections won't propagate
  }
  const ids = sourcingIdentifiers({ sku: r.sku, factoryModel: r.factory_model, supplierModel: r.supplier_model });
  const wl = [...scrubText(r.title ?? '', ids).removed, ...scrubText(r.description ?? '', ids).removed];
  if (r.factory_moq != null && Number(r.min_order_qty) === Number(r.factory_moq) && Number(r.factory_moq) > 1) flags.push(`MOQ: the merchant minimum equals the factory MOQ (${r.factory_moq}) — check it was not copied by hand`);

  // what --apply may write for this product
  const suspect = num(r.im_weight) && t1.weight.value && t1.weight.state === 'sourcing' && Math.abs(num(r.im_weight) - t1.weight.value) / t1.weight.value > 0.5;
  const plan = suspect ? null : {
    weight: t1.weight.state === 'sourcing' ? t1.weight.value : null,
    box: t1.box.state === 'sourcing' ? t1.box.value : null,
    origin: t1.origin.state === 'sourcing' ? t1.origin.value : null,
    category: r.src_category ?? null,
  };
  if (apply && plan && r.variant_item) writes.push({ r, plan });

  changeCount += changes.length; flagCount += flags.length; wlCount += wl.length;
  say(`## ${r.model_no} · ${r.status} · linked to ${r.sku ?? '(no SKU)'}`);
  say();
  if (apply) say(suspect ? '**SKIPPED** — weight would jump by more than 50%: check the Sourcing link first. Nothing written.' : 'Applied (HS code never written by the backfill):');
  else say(changes.length ? 'Would change:' : 'Would change: nothing.');
  for (const c of changes) say(`- ${c}`);
  if (flags.length) { say(); say('Needs a decision:'); for (const f of flags) say(`- ${f}`); }
  if (wl.length) { say(); say('White-label problem in the CURRENT copy (not changed by the backfill — fix by hand):'); for (const w of wl) say(`- "${w.term}" — ${w.reason}`); }
  say();
}
if (apply) {
  for (const { r, plan } of writes) {
    await db.query(`update item_master set weight_g = coalesce($2, weight_g),
        box_l_cm = coalesce($3, box_l_cm), box_w_cm = coalesce($4, box_w_cm), box_h_cm = coalesce($5, box_h_cm),
        origin_country = coalesce($6, origin_country) where id = $1`,
      [r.variant_item, plan.weight, plan.box?.l ?? null, plan.box?.w ?? null, plan.box?.h ?? null, plan.origin]);
    const im = (await db.query(`select weight_g, box_l_cm, box_w_cm, box_h_cm, origin_country from item_master where id = $1`, [r.variant_item])).rows[0];
    await db.query(`update dropship_products set weight_g = coalesce($2, weight_g),
        dimensions_cm = case when $3::numeric is not null then jsonb_build_object('l', $3::numeric, 'w', $4::numeric, 'h', $5::numeric) else dimensions_cm end,
        origin_country = coalesce($6, origin_country), category = coalesce($7, category), updated_at = now() where id = $1`,
      [r.id, im.weight_g, im.box_l_cm, im.box_w_cm, im.box_h_cm, im.origin_country, plan.category]);
    await db.query(`select write_audit('dropship.autofill_backfill', 'dropship_products', $1, $2::jsonb)`,
      [r.id, JSON.stringify({ model_no: r.model_no, sourcing_sku: r.sku, written: plan, hs_code: 'not written' })]);
  }
  await db.query('commit');
}
await db.end();
say(`Totals: ${changeCount} field change(s) found, ${flagCount} item(s) needing a decision, ${wlCount} white-label hit(s) in current copy.${apply ? ` Written for ${writes.length} product(s).` : ''}`);
const out = lines.join('\n');
if (outPath) { fs.writeFileSync(outPath, out); console.log(`report written to ${outPath}`); } else console.log(out);
