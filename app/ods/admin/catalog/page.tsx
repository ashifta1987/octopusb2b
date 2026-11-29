// ODS T9 · Catalogue › Categories & tags. Replaces the T8 re-export of app/admin/catalog/page.tsx inside the ODS Back Office
// frame. Same guard (requireStaff('catalog','view')), division-scoped product and tag counts (getDivisionScope +
// loadCatalogCounts), today's catalog actions unchanged (components/backoffice/catalog-actions); editing with catalog:edit.
import { Suspense } from 'react';
import { requireStaff, can } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { getDivisionScope } from '@/lib/divisions/scope';
import { loadCatalogCounts } from '@/lib/catalogue/divisions';
import * as catalogActions from '@/components/backoffice/catalog-actions';
import { catTree, type CatRow, type TagRow } from '../_catalogue/core';
import { CatalogScreen } from './_components/catalog-screen';

export const metadata = { title: 'Categories & tags' };

const ACTIONS = {
  createCategory: catalogActions.createCategory, updateCategory: catalogActions.updateCategory, moveCategory: catalogActions.moveCategory,
  setCategoryActive: catalogActions.setCategoryActive, mergeCategory: catalogActions.mergeCategory, saveTag: catalogActions.saveTag, deleteTag: catalogActions.deleteTag,
};

async function CatalogContent() {
  const s = await requireStaff('catalog', 'view', '/admin/catalog');
  const [scope, sb] = await Promise.all([getDivisionScope(s), createClient()]);
  const [{ data: cats }, { data: tags }, { categoryCounts, tagCounts, totalProducts }] = await Promise.all([
    sb.from('categories').select('id, name, slug, parent_id, level, hs_code, sort, active').order('sort'),
    sb.from('tags').select('id, name, kind').order('name'),
    loadCatalogCounts(sb, scope),
  ]);
  const categories = (cats ?? []).map((c) => ({ ...c, products: categoryCounts.get(c.id as string) ?? 0 })) as CatRow[];
  const tree = catTree(categories);
  const inTree = [...(tree.children.get(null) ?? [])].reduce((a, x) => a + (tree.totals.get(x.id) ?? 0), 0);
  return (
    <CatalogScreen
      state="ok"
      categories={categories}
      tags={(tags ?? []).map((t) => ({ ...t, products: tagCounts.get(t.id as string) ?? 0 })) as TagRow[]}
      canEdit={can(s, 'catalog', 'edit')}
      division={{ code: scope.all ? null : scope.division.code, name: scope.all ? null : scope.division.name }}
      uncategorizedCount={Math.max(0, totalProducts - inTree)}
      actions={ACTIONS}
    />
  );
}

export default function AdminCatalogPage() {
  return (
    <Suspense fallback={<CatalogScreen state="loading" categories={[]} tags={[]} canEdit={false} actions={ACTIONS} />}>
      <CatalogContent />
    </Suspense>
  );
}
