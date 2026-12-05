'use server';
import { getSession, can } from '@/lib/auth';
import { getDivisionScope } from '@/lib/divisions/scope';
import { createClient } from '@/lib/supabase/server';

/**
 * Pending moderation: products submitted or in review, not archived, scoped by the active Division bar.
 * Only for staff who can approve products; read with their RLS client. Returns null when the caller may not see it.
 */
export async function moderationPendingCount(): Promise<number | null> {
  const s = await getSession();
  if (!s || !s.isStaff || s.aal !== 'aal2' || !can(s, 'products', 'approve')) return null;
  const [scope, sb] = await Promise.all([getDivisionScope(s), createClient()]);
  let q = sb.from('products').select('id', { count: 'exact', head: true }).in('status', ['submitted', 'in_review']).is('archived_at', null);
  if (!scope.all) q = q.eq('division_id', scope.division.id);
  const { count, error } = await q;
  return error ? null : count ?? 0;
}
