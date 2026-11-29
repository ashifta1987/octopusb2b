import 'server-only';
import { createClient } from '@/lib/supabase/server';
import type { DivisionScope } from '@/lib/divisions/scope';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { emptyModerationCounts, type ModerationCounts, type ModerationTab } from '@/app/ods/admin/_catalogue/core';

type SessionClient = Awaited<ReturnType<typeof createClient>>;

export type DropshipModerationSummary = {
  productsTotal: number;
  productsActive: number;
  productsDraft: number;
  productsReview: number;
  submissionsPending: number;
};

/**
 * Counts non-archived products per category & tag within the active Division scope (paged to avoid PostgREST row caps).
 * Uses the caller's session client so distributor RLS isolation stays enforced on /distributor/catalog.
 */
export async function loadCatalogCounts(sb: SessionClient, scope: DivisionScope) {
  const [prodRes, tagRes] = await Promise.all([
    fetchAllRows<{ category_id: string | null }>((from, to) => {
      let pq = sb.from('products').select('category_id').is('archived_at', null).neq('status', 'archived');
      if (!scope.all) pq = pq.eq('division_id', scope.division.id);
      return pq.order('id').range(from, to);
    }),
    fetchAllRows<{ tag_id: string }>((from, to) => {
      let tq = sb
        .from('product_tags')
        .select('tag_id, products!inner(id)')
        .is('products.archived_at', null)
        .neq('products.status', 'archived');
      if (!scope.all) tq = tq.eq('products.division_id', scope.division.id);
      return tq.order('product_id').order('tag_id').range(from, to);
    }),
  ]);

  const categoryCounts = new Map<string, number>();
  for (const p of prodRes.data) {
    if (p.category_id) categoryCounts.set(p.category_id, (categoryCounts.get(p.category_id) ?? 0) + 1);
  }
  const tagCounts = new Map<string, number>();
  for (const t of tagRes.data) {
    tagCounts.set(t.tag_id, (tagCounts.get(t.tag_id) ?? 0) + 1);
  }
  return { categoryCounts, tagCounts, totalProducts: prodRes.data.length };
}

/** Applies one of the 9 Moderation status tabs to a `products` / `portal_products()` PostgREST filter chain. */
export function applyModerationTabFilter<
  Q extends {
    eq: (col: string, v: unknown) => Q;
    neq: (col: string, v: unknown) => Q;
    is: (col: string, v: unknown) => Q;
    or: (filters: string) => Q;
  },
>(q: Q, tab: ModerationTab): Q {
  switch (tab) {
    case 'all':
      return q.neq('status', 'archived').is('archived_at', null);
    case 'submitted':
      return q.eq('status', 'submitted').eq('moderation_hold', false).is('archived_at', null);
    case 'in_review':
      return q.eq('status', 'in_review').eq('moderation_hold', false).is('archived_at', null);
    case 'hold':
      return q.eq('moderation_hold', true).neq('status', 'archived').is('archived_at', null);
    case 'live':
      return q.eq('status', 'live').eq('moderation_hold', false).is('archived_at', null);
    case 'draft':
      return q.eq('status', 'draft').eq('moderation_hold', false).is('archived_at', null);
    case 'rejected':
      return q.eq('status', 'rejected').eq('moderation_hold', false).is('archived_at', null);
    case 'paused':
      return q.eq('status', 'paused').eq('moderation_hold', false).is('archived_at', null);
    case 'archived':
      return q.or('status.eq.archived,archived_at.not.is.null');
  }
}

/** Exact per-tab counts from Postgres (`moderation_tab_counts` RPC, migration 268) for the active division & supplier. */
export async function loadModerationCounts(
  sb: SessionClient,
  scope: DivisionScope,
  supplierId: string | null,
): Promise<{ counts: ModerationCounts; error: string | null }> {
  const { data, error } = await sb.rpc('moderation_tab_counts', {
    p_division: scope.all ? null : scope.division.id,
    p_supplier: supplierId || null,
  });
  if (error || !data) {
    return { counts: emptyModerationCounts(), error: error?.message ?? 'Failed to load moderation counts' };
  }
  const raw = data as Record<string, unknown>;
  const counts: ModerationCounts = {
    all: Number(raw.all ?? 0),
    submitted: Number(raw.submitted ?? 0),
    in_review: Number(raw.in_review ?? 0),
    hold: Number(raw.hold ?? 0),
    live: Number(raw.live ?? 0),
    draft: Number(raw.draft ?? 0),
    rejected: Number(raw.rejected ?? 0),
    paused: Number(raw.paused ?? 0),
    archived: Number(raw.archived ?? 0),
  };
  return { counts, error: null };
}

/** Non-throwing Dropshipping summary shown on Moderation only when the Dropshipping division is active. */
export async function loadDropshipModerationSummary(sb: SessionClient): Promise<DropshipModerationSummary | null> {
  try {
    const [{ data: prods, error: pe }, { data: subs }] = await Promise.all([
      sb.from('dropship_products').select('status, needs_review'),
      sb.rpc('ds_staff_approvals_page', { p_tab: 'review' }),
    ]);
    if (pe && !subs) return null;
    const rows = (prods ?? []) as { status: string; needs_review: boolean }[];
    const nonArch = rows.filter((r) => r.status !== 'archived');
    const subCounts = (subs as { counts?: { review?: number } } | null)?.counts;
    return {
      productsTotal: nonArch.length,
      productsActive: nonArch.filter((r) => r.status === 'active').length,
      productsDraft: nonArch.filter((r) => r.status === 'draft').length,
      productsReview: nonArch.filter((r) => Boolean(r.needs_review)).length,
      submissionsPending: Number(subCounts?.review ?? 0),
    };
  } catch {
    return null;
  }
}

/** Suppliers visible within the active Division scope (for filter dropdowns). */
export async function loadSuppliersInScope(sb: SessionClient, scope: DivisionScope) {
  let q = sb.from('suppliers').select('id, code, legal_name, archived_at').order('code');
  if (!scope.all) q = q.eq('division_id', scope.division.id);
  const { data } = await q;
  return ((data ?? []) as { id: string; code: string; legal_name: string; archived_at: string | null }[]);
}
