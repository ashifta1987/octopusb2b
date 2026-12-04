#!/usr/bin/env node
// Sourcing → Dropship images — catalogue-wide DRY RUN report (writes nothing). Per dropship product with a Sourcing
// link: Sourcing photos found (image_url + product_media + product_images), images it would gain, duplicates already
// present (by SHA-256 of the source bytes), photos previously removed by staff (skipped on automatic runs), the 10-image
// cap, and total bytes of the source files. The real copy goes through the app (bulk action) — this only measures.
// Usage: node scripts/dropship-sourcing-images-report.mjs [--live] [--out report.md]
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { config } from 'dotenv';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { planImageAdd } from '../lib/dropship-images.ts';

const live = process.argv.includes('--live');
const outIdx = process.argv.indexOf('--out');
const outPath = outIdx > 0 ? process.argv[outIdx + 1] : null;
config({ path: live ? '.env.live' : '.env.staging', quiet: true, override: true });
if (!live && process.env.APP_ENVIRONMENT !== 'staging') { console.error('✘ refused: .env.staging must say APP_ENVIRONMENT=staging'); process.exit(1); }
const base = process.env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, '');
const sb = createClient(base, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
await db.query('begin read only');

const prods = (await db.query(`
  select dp.id, dp.model_no, dp.status, coalesce(dp.images, '{}') images, p.id src_id, p.sku, p.image_url
    from dropship_products dp
    join lateral (select v.supplier_product_id from dropship_variants v where v.product_id = dp.id and v.supplier_product_id is not null order by v.sort limit 1) v on true
    join supplier_products sp on sp.id = v.supplier_product_id
    join products p on p.id = sp.product_id
   order by dp.model_no`)).rows;
const hasCopies = (await db.query(`select to_regclass('public.dropship_image_copies') is not null ok`)).rows[0].ok;

const pathOf = (url) => {
  const prefix = `${base}/storage/v1/object/public/`;
  if (!url || !url.startsWith(prefix)) return null;
  const rest = decodeURIComponent(url.slice(prefix.length).split('?')[0]);
  const i = rest.indexOf('/');
  return i > 0 ? { bucket: rest.slice(0, i), path: rest.slice(i + 1) } : null;
};

const lines = [`# Sourcing → Dropship images — DRY RUN (${live ? 'LIVE' : 'staging'}, ${new Date().toISOString()})`, '', 'Nothing was written.', ''];
let tAdd = 0, tDup = 0, tBytes = 0, tNo = 0;
for (const r of prods) {
  const media = (await db.query(`select storage_path, url from product_media where product_id = $1 and coalesce(kind, 'image') = 'image' order by sort`, [r.src_id])).rows;
  const imgs = (await db.query(`select storage_path, url from product_images where product_id = $1 order by position`, [r.src_id])).rows;
  const photos = [];
  const add = (ph) => { if (ph && !photos.some((x) => x.bucket === ph.bucket && x.path === ph.path)) photos.push(ph); };
  add(pathOf(r.image_url));
  for (const m of [...media, ...imgs]) add(m.storage_path ? { bucket: 'product-media', path: m.storage_path } : pathOf(m.url));
  const cands = [];
  const failures = [];
  for (const ph of photos) {
    const { data, error } = await sb.storage.from(ph.bucket).download(ph.path);
    if (error || !data) { failures.push(`${ph.path}: ${error?.message ?? 'not found'}`); continue; }
    const buf = Buffer.from(await data.arrayBuffer());
    cands.push({ hash: createHash('sha256').update(buf).digest('hex'), sourcePath: `${ph.bucket}/${ph.path}`, bytes: buf.byteLength, url: null });
  }
  const copies = hasCopies ? (await db.query(`select content_hash hash, public_url url, removed_at is not null removed from dropship_image_copies where product_id = $1`, [r.id])).rows : [];
  if (hasCopies && cands.length) {
    const objs = (await db.query(`select content_hash, public_url from dropship_image_objects where content_hash = any($1)`, [cands.map((c) => c.hash)])).rows;
    for (const c of cands) c.url = objs.find((o) => o.content_hash === c.hash)?.public_url ?? null;
  }
  const plan = planImageAdd(r.images, cands, copies, 'bulk');
  if (!photos.length) tNo++;
  tAdd += plan.add.length; tDup += plan.alreadyPresent.length; tBytes += plan.bytes;
  lines.push(`- **${r.model_no}** (${r.status}) · Sourcing ${r.sku}: ${photos.length} photo(s) · has ${r.images.length} image(s) · would gain **${plan.add.length}** · already present ${plan.alreadyPresent.length} · removed before ${plan.previouslyRemovedSkipped.length} · over cap ${plan.overCap.length} · ${Math.round(plan.bytes / 1024)} KB${failures.length ? ` · unreadable: ${failures.join('; ')}` : ''}`);
}
lines.push('', `Totals: ${prods.length} linked product(s), ${tNo} without a Sourcing photo · would add ${tAdd} image(s) · ${tDup} already present · ${(tBytes / 1024 / 1024).toFixed(2)} MB of source files.`);
await db.query('rollback');
await db.end();
const out = lines.join('\n');
if (outPath) { fs.writeFileSync(outPath, out); console.log(`report written to ${outPath}`); } else console.log(out);
