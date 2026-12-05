// ODS T9 · Catalogue › Suppliers. Replaces the T8 re-export of app/admin/suppliers/page.tsx inside the ODS Back Office frame.
// Same guard (requireStaff('suppliers','view')), division-scoped via getDivisionScope, product counts with hidden
// products.supplier_id via withHiddenColumns, legal-name variants and Admin-only delete preview; today's actions unchanged.
import { Suspense } from 'react';
import { requireStaff, can } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { withHiddenColumns } from '@/components/backoffice/hidden-columns';
import { getDivisionScope } from '@/lib/divisions/scope';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { COUNTRY_NAMES } from '@/lib/format';
import { createSupplier, updateSupplier, setSwitch, setArchived, deleteSupplier, requestSupplierVerification, decideSupplierVerification } from '@/app/admin/suppliers/actions';
import { setCanonicalName } from '@/app/admin/import/actions';
import { supplierProductCounts } from '../_catalogue/core';
import { SuppliersScreen, type DelPreview, type SupplierRow, type Variant } from './_components/suppliers-screen';

export const metadata = { title: 'Suppliers' };

const ACTIONS = { create: createSupplier, update: updateSupplier, setSwitch, setArchived, remove: deleteSupplier, setCanonical: setCanonicalName };
type SP = Promise<{ id?: string; new?: string; q?: string; archived?: string }>;
const COUNTRIES = Object.entries(COUNTRY_NAMES).sort((a, b) => a[1].localeCompare(b[1])) as [string, string][];

async function SuppliersContent({ searchParams }: { searchParams: SP }) {
  const s = await requireStaff('suppliers', 'view', '/admin/suppliers');
  const [sp, scope, sb] = await Promise.all([searchParams, getDivisionScope(s), createClient()]);
  let q = sb.from('suppliers').select('*, supplier_switches(*)').order('code');
  if (!scope.all) q = q.eq('division_id', scope.division.id);
  if (!sp.archived) q = q.is('archived_at', null);
  const [{ data, error }, countRes, { data: divs }] = await Promise.all([
    q,
    fetchAllRows<{ id: string; status: string }>((from, to) => {
      let pq = sb.from('products').select('id, status').neq('status', 'archived').is('archived_at', null);
      if (!scope.all) pq = pq.eq('division_id', scope.division.id);
      return pq.order('id').range(from, to);
    }),
    sb.from('divisions').select('id, code, name').eq('status', 'active').order('sort_order'),
  ]);
  const countRows = countRes.data;
  const divMap = new Map(((divs ?? []) as { id: string; code: string; name: string }[]).map((d) => [d.id, d]));
  for (const d of scope.options) {
    if (!divMap.has(d.id)) divMap.set(d.id, { id: d.id, code: d.code, name: d.name });
  }
  // products.supplier_id is hidden from session reads (migration 195): added with the service role for the rows RLS returned — as today
  const counts = supplierProductCounts(await withHiddenColumns<{ id: string; status: string }, { supplier_id: string }>('products', countRows, 'supplier_id'));
  const rows: SupplierRow[] | null = error
    ? null
    : ((data ?? []) as Record<string, unknown>[]).map((x) => {
        const sw = (Array.isArray(x.supplier_switches) ? x.supplier_switches[0] : x.supplier_switches) as Record<string, boolean> | null;
        const divId = (x.division_id as string | undefined) ?? undefined;
        const div = divId ? divMap.get(divId) : undefined;
        return {
          id: String(x.id), code: String(x.code ?? ''), legal_name: String(x.legal_name ?? ''), country: String(x.country ?? ''), city: (x.city as string | null) ?? null,
          supplier_type: (x.supplier_type as string | null) ?? null, main_categories: (x.main_categories as string | null) ?? null, contact_name: (x.contact_name as string | null) ?? null,
          contact_email: (x.contact_email as string | null) ?? null, contact_phone: (x.contact_phone as string | null) ?? null, verified: !!x.verified, archived_at: (x.archived_at as string | null) ?? null,
          created_at: String(x.created_at), identity_status: (x.identity_status as string | null) ?? null,
          division_id: divId, division_code: div?.code ?? null, division_name: div?.name ?? null,
          switches: sw ?? {}, counts: counts.get(String(x.id)) ?? { live: 0, total: 0, review: 0 },
        };
      });
  const sel = sp.new ? null : (rows ?? []).find((x) => x.id === sp.id) ?? null;
  const [{ data: variants }, delPreview, pendingVerif] = sel
    ? await Promise.all([
        sb.from('supplier_name_variants').select('id, variant_name, variant_address, seen_in, is_canonical').eq('supplier_id', sel.id).order('created_at'),
        // delete-for-good preview: Admin only (supplier_delete_preview, migration 170) — as today
        s.isAdmin ? sb.rpc('supplier_delete_preview', { p_supplier: sel.id }).then((r) => (r.data as DelPreview | null) ?? null) : Promise.resolve(null),
        sb.from('supplier_verification_requests').select('id, requested_by, requested_at, request_note').eq('supplier_id', sel.id).eq('status', 'pending').maybeSingle()
          .then((r) => (r.data as { id: string; requested_by: string; requested_at: string; request_note: string | null } | null) ?? null, () => null),
      ])
    : [{ data: [] }, null, null];
  const srcId = [...divMap.values()].find((d) => d.code === 'SRC')?.id;
  return (
    <SuppliersScreen
      state="ok"
      rows={rows}
      includeArchived={!!sp.archived}
      q={sp.q ?? ''}
      selected={sel ? { id: sel.id, variants: (variants ?? []) as Variant[], delPreview, pendingVerif } : null}
      creating={!!sp.new}
      countries={COUNTRIES}
      perms={{ canCreate: can(s, 'suppliers', 'create'), canEdit: can(s, 'suppliers', 'edit'), canApprove: can(s, 'suppliers', 'approve'), isAdmin: s.isAdmin, userId: s.userId }}
      division={{ code: scope.all ? null : scope.division.code, name: scope.all ? null : scope.division.name }}
      divisionOptions={[...divMap.values()]}
      defaultDivisionId={scope.all ? srcId : scope.division.id}
      actions={ACTIONS}
      verification={{ request: requestSupplierVerification, decide: decideSupplierVerification }}
    />
  );
}

export default function SuppliersPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<SuppliersScreen state="loading" rows={[]} includeArchived={false} q="" selected={null} creating={false} countries={[]} perms={{ canCreate: false, canEdit: false, isAdmin: false }} actions={ACTIONS} />}>
      <SuppliersContent searchParams={searchParams} />
    </Suspense>
  );
}
