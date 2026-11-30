#!/usr/bin/env node
// QA BUG-3 backfill (owner-approved 30 Nov): copy the Make My Brand fields that were written into brand_projects.note by
// the product-page brand drawer ("Brand: X · Carries brand: a, b · Artwork route: send ready · Needed by: 2026-12-06")
// into the real columns added by migration 273. Rules:
//   - only rows whose note uses that exact "Key: value · Key: value" format and whose brand_name is still empty;
//   - every value is read directly from the note; nothing is guessed or inferred;
//   - the one transformation is reversing the app's own display step for the artwork route ("send ready" → send_ready);
//     a value that does not map to an allowed route, or a date that is not YYYY-MM-DD, is left empty;
//   - past needed-by dates are copied as written (no special cases); the note itself is left unchanged;
//   - idempotent (re-running changes nothing), audit-logged, before-state saved.
// Usage: node scripts/backfill-brand-fields.mjs --staging|--live [--dry-run]
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { loadLiveEnvOrExit, loadStagingEnvOrExit, assertLiveDatabase, assertStagingDatabase } from './lib-staging-guard.mjs';

const live = process.argv.includes('--live');
const staging = process.argv.includes('--staging');
const dryRun = process.argv.includes('--dry-run');
if (live === staging) {
  console.error('✘ pass exactly one of --staging / --live');
  process.exit(1);
}
if (live) loadLiveEnvOrExit();
else loadStagingEnvOrExit();

const ROUTES = new Set(['send_ready', 'design_for_me', 'logo_only']);

/** Pure: parse the drawer's note format. Returns null when the note is not in that format. */
export function parseBrandNote(note) {
  if (typeof note !== 'string' || !note.startsWith('Brand: ')) return null;
  const fields = {};
  for (const part of note.split(' · ')) {
    const i = part.indexOf(': ');
    if (i <= 0) return null;
    fields[part.slice(0, i)] = part.slice(i + 2);
  }
  const brand = (fields['Brand'] ?? '').trim();
  if (!brand) return null;
  const carriers = (fields['Carries brand'] ?? '')
    .split(', ')
    .map((s) => s.trim())
    .filter(Boolean);
  const routeRaw = (fields['Artwork route'] ?? '').trim().replace(/ /g, '_');
  const neededRaw = (fields['Needed by'] ?? '').trim();
  return {
    brand_name: brand.slice(0, 120),
    brand_carriers: carriers.slice(0, 10).map((s) => s.slice(0, 40)),
    artwork_route: ROUTES.has(routeRaw) ? routeRaw : null,
    needed_by: /^\d{4}-\d{2}-\d{2}$/.test(neededRaw) ? neededRaw : null,
  };
}

const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: live ? { rejectUnauthorized: false } : undefined });
await db.connect();
if (live) await assertLiveDatabase(db);
else await assertStagingDatabase(db);

const rows = (await db.query(`select id, ref, note, brand_name, brand_carriers, artwork_route, needed_by from brand_projects order by created_at`)).rows;
const before = rows.map(({ id, ref, note, brand_name, brand_carriers, artwork_route, needed_by }) => ({ id, ref, note, brand_name, brand_carriers, artwork_route, needed_by }));
const plan = [];
for (const r of rows) {
  if (r.brand_name) continue; // already filled — never overwrite
  const v = parseBrandNote(r.note);
  if (!v) continue;
  plan.push({ id: r.id, ref: r.ref, ...v });
}
console.table(plan.map(({ ref, brand_name, brand_carriers, artwork_route, needed_by }) => ({ ref, brand_name, brand_carriers: brand_carriers.join(', '), artwork_route, needed_by })));
const skipped = rows.filter((r) => !r.brand_name && !plan.some((p) => p.id === r.id)).map((r) => r.ref);
console.log(`rows: ${rows.length} · to fill: ${plan.length} · left empty (no parsable note): ${skipped.join(', ') || 'none'}`);

if (!dryRun && plan.length) {
  fs.mkdirSync('backups', { recursive: true });
  const snap = path.join('backups', `brand-fields-before-${live ? 'production' : 'staging'}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(snap, JSON.stringify(before, null, 2));
  console.log(`before-state saved: ${snap}`);
  await db.query('begin');
  try {
    for (const p of plan) {
      await db.query(
        `update brand_projects set brand_name = $2, brand_carriers = $3, artwork_route = $4, needed_by = $5
          where id = $1 and brand_name is null`,
        [p.id, p.brand_name, p.brand_carriers, p.artwork_route, p.needed_by],
      );
    }
    await db.query(`insert into audit_log (action, entity, entity_id, details) values ('brand_project.fields_backfilled', 'brand_projects', 'qa-bug-3', $1::jsonb)`, [
      JSON.stringify({ filled: plan.map((p) => p.ref), left_empty: skipped, source: 'note', migration: '20261101000273' }),
    ]);
    await db.query('commit');
    console.log(`✔ filled ${plan.length} row(s)`);
  } catch (e) {
    await db.query('rollback');
    console.error('✘ rolled back:', e.message);
    process.exitCode = 1;
  }
} else if (dryRun) {
  console.log('[DRY RUN] nothing written');
}
await db.end();
