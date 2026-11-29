import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { can, type Session } from '@/lib/auth';
import { getDivisionScope } from '@/lib/divisions/scope';
import { loadCatalogCounts } from '@/lib/catalogue/divisions';
import { CatalogManager, type CatRow, type TagRow } from './catalog-manager';
import * as actions from './catalog-actions';

/** Loads categories (incl. hidden), tags and division-scoped usage counts for the shared Catalog screen. */
export async function CatalogScreen({ session }: { session: Session }) {
  const [scope, sb] = await Promise.all([getDivisionScope(session), createClient()]);
  const [{ data: cats }, { data: tags }, { categoryCounts, tagCounts }] = await Promise.all([
    sb.from('categories').select('id, name, slug, parent_id, level, hs_code, sort, active').order('sort'),
    sb.from('tags').select('id, name, kind').order('name'),
    loadCatalogCounts(sb, scope),
  ]);
  return (
    <CatalogManager
      categories={(cats ?? []).map((c) => ({ ...c, products: categoryCounts.get(c.id) ?? 0 })) as CatRow[]}
      tags={(tags ?? []).map((t) => ({ ...t, products: tagCounts.get(t.id) ?? 0 })) as TagRow[]}
      canEdit={can(session, 'catalog', 'edit')}
      actions={{
        createCategory: actions.createCategory, updateCategory: actions.updateCategory, moveCategory: actions.moveCategory,
        setCategoryActive: actions.setCategoryActive, mergeCategory: actions.mergeCategory, saveTag: actions.saveTag, deleteTag: actions.deleteTag,
      }}
    />
  );
}
