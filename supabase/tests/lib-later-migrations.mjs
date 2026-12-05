// Down → up checks in the DB tests take one migration (or a chain) down and up again. Migrations applied AFTER the
// newest one a test knows about may build on the objects being dropped (e.g. 196's dropship_seller_profiles uses the
// division write guard from 192 and division_id_of from 189), so they are unwound first — newest first, with their own
// down files — and re-applied afterwards, in order. Everything still runs inside the caller's rolled-back transaction.
import fs from 'node:fs';

/** Applied migrations newer than `file` (by name), oldest first. */
export async function appliedAfter(db, file) {
  const applied = new Set((await db.query(`select name from public._migrations`)).rows.map((r) => r.name));
  return fs.readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql') && f > file && applied.has(f)).sort();
}

/** Above this many later migrations, unwinding them all in one transaction exceeds max_locks_per_transaction ("out of
 * shared memory"). The down → up check is then skipped: every migration's own up → down was verified with
 * check-migration-roundtrip.mjs when it was installed. Callers treat an error with `skipRoundTrip` as a skip. */
export const MAX_UNWIND = 25;

/** Some down files restore stricter CHECKs that real data no longer meets (294: approver / reviewer / accepter ids may be NULL
 * once the staff user was deleted). Inside the caller's rolled-back transaction those rows get a placeholder user first, so the
 * stricter CHECK can be re-added and the chain re-applied. Nothing is kept: the caller rolls everything back. */
const PRE_DOWN_FIXUPS = {
  '20261101000294_audit_checks_survive_user_deletion.sql': [
    `update public.wh_stock_counts set approved_by = (select id from auth.users order by created_at limit 1) where status = 'approved' and approved_by is null`,
    `update public.wh_stock_counts set rejected_by = (select id from auth.users order by created_at limit 1) where status = 'rejected' and rejected_by is null`,
    `update public.dropship_image_copies set review_cleared_by = (select id from auth.users order by created_at limit 1) where not needs_brand_review and review_cleared_by is null`,
    `update public.hs_suggestion_runs set accepted_by = (select id from auth.users order by created_at limit 1) where accepted_index is not null and accepted_by is null`,
  ],
  // 301's down restores "approver ≠ proposer"; owner-override approvals (approver = proposer) exist once 301 has been used
  '20261101000301_fee_owner_override.sql': [
    `alter table public.fee_versions disable trigger user`,
    `update public.fee_versions f set approved_by = (select u.id from auth.users u where u.id <> f.proposed_by order by u.created_at limit 1)
      where f.approved_by is not null and f.approved_by = f.proposed_by`,
    `update public.fee_versions set status = 'rejected' where status = 'withdrawn'`,
    `alter table public.fee_versions enable trigger user`,
  ],
};

/** Runs the down files of `later` newest first. Pass `max` (e.g. MAX_UNWIND) to skip when too many are applied. */
export async function unwind(db, later, max = Infinity) {
  if (later.length > max) {
    console.log(`  (down → up check skipped: ${later.length} later migrations are applied — each was round-trip checked at install)`);
    throw Object.assign(new Error('SKIP_ROUNDTRIP'), { skipRoundTrip: true });
  }
  for (const f of [...later].reverse()) {
    // deferred stock-ledger checks queued by one down file (W7 posts movements) must run before the next ALTER TABLE
    await db.query('set constraints all immediate');
    for (const q of PRE_DOWN_FIXUPS[f] ?? []) await db.query(q);
    await db.query(fs.readFileSync(`supabase/migrations/down/${f.replace(/\.sql$/, '.down.sql')}`, 'utf8'));
    await db.query('set constraints all deferred');
  }
}

/** Re-applies `later` oldest first. */
export async function reapply(db, later) {
  for (const f of later) await db.query(fs.readFileSync(`supabase/migrations/${f}`, 'utf8'));
}
