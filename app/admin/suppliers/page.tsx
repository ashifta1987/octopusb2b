import Link from 'next/link';
import { requireStaff, can } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { withHiddenColumns } from '@/components/backoffice/hidden-columns';
import { getDivisionScope } from '@/lib/divisions/scope';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { Card, PageHeader, EmptyState, StatusBadge, Table } from '@/components/ui';
import { Field, CountryTag } from '@/components/admin/ui';
import { ActionForm, RunButton, ToggleSetting } from '@/components/admin/client';
import { COUNTRY_NAMES, fmtDate } from '@/lib/format';
import { cn } from '@/lib/cn';
import { createSupplier, updateSupplier, setSwitch, setArchived, deleteSupplier, requestSupplierVerification, decideSupplierVerification } from './actions';
import { setCanonicalName } from '../import/actions';
import { Notice } from '@/components/ui';
import { supplierProductCounts } from '@/app/ods/admin/_catalogue/core';

export const metadata = { title: 'Suppliers' };

const SWITCHES: { key: string; label: string }[] = [
  { key: 'portal_login', label: 'Portal login' }, { key: 'product_upload', label: 'Product upload' }, { key: 'rfq_replies', label: 'RFQ replies' },
  { key: 'listings_live', label: 'Listings live' }, { key: 'ai_tools', label: 'AI tools' },
];
type Sup = Record<string, unknown> & { id: string; code: string; legal_name: string; country: string; verified: boolean; archived_at: string | null; created_at: string; division_id?: string };

/** Admin → Suppliers: legal details, contacts, verification and on/off switches (staff only — buyers never see these). */
export default async function SuppliersPage({ searchParams }: { searchParams: Promise<{ id?: string; new?: string; q?: string; archived?: string }> }) {
  const s = await requireStaff('suppliers', 'view', '/admin/suppliers');
  const [sp, scope, sb] = await Promise.all([searchParams, getDivisionScope(s), createClient()]);
  let q = sb.from('suppliers').select('*, supplier_switches(*)').order('code');
  if (!scope.all) q = q.eq('division_id', scope.division.id);
  if (!sp.archived) q = q.is('archived_at', null);
  const [{ data }, countRes, { data: divs }] = await Promise.all([
    q,
    fetchAllRows<{ id: string; status: string }>((from, to) => {
      let pq = sb.from('products').select('id, status').neq('status', 'archived').is('archived_at', null);
      if (!scope.all) pq = pq.eq('division_id', scope.division.id);
      return pq.order('id').range(from, to);
    }),
    sb.from('divisions').select('id, code, name').eq('status', 'active').order('sort_order'),
  ]);
  const counts = await withHiddenColumns<{ id: string; status: string }, { supplier_id: string }>('products', countRes.data, 'supplier_id');
  const divList = (divs ?? []) as { id: string; code: string; name: string }[];
  const divMap = new Map(divList.map((d) => [d.id, d]));
  let list = (data ?? []) as (Sup & { supplier_switches: Record<string, boolean> | Record<string, boolean>[] | null })[];
  if (sp.q) { const t = sp.q.toLowerCase(); list = list.filter((x) => `${x.code} ${x.legal_name} ${x.country} ${x.city ?? ''}`.toLowerCase().includes(t)); }
  const prodCount = supplierProductCounts(counts);
  const sel = sp.new ? null : list.find((x) => x.id === sp.id) ?? null;
  const { data: variants } = sel ? await sb.from('supplier_name_variants').select('id, variant_name, variant_address, seen_in, is_canonical').eq('supplier_id', sel.id).order('created_at') : { data: [] };
  const pendingVerif = sel
    ? await sb.from('supplier_verification_requests').select('id, requested_by, requested_at, request_note').eq('supplier_id', sel.id).eq('status', 'pending').maybeSingle().then((r) => r.data as { id: string; requested_by: string; requested_at: string; request_note: string | null } | null, () => null)
    : null;
  const needsIdentity = sel?.identity_status === 'needs_identity_review';
  type DelPreview = { code: string; products: number; products_by_status: Record<string, number>; in_moderation: number; photos: number; skus_released: number; contacts: number; name_variants: number; certificates: number; import_jobs: number; import_runs: number; distributors: number; blockers: string[]; can_delete: boolean };
  const delPreview = sel && s.isAdmin ? ((await sb.rpc('supplier_delete_preview', { p_supplier: sel.id })).data as DelPreview | null) : null;
  const edit = can(s, 'suppliers', 'edit');
  const canApproveVerify = can(s, 'suppliers', 'approve');
  const countries = Object.entries(COUNTRY_NAMES).sort((a, b) => a[1].localeCompare(b[1]));
  const sw = (x: (typeof list)[number]) => (Array.isArray(x.supplier_switches) ? x.supplier_switches[0] : x.supplier_switches) ?? {};
  const srcId = divList.find((d) => d.code === 'SRC')?.id;

  return (
    <>
      <PageHeader title="Suppliers" subtitle="Legal names, contacts and verification are staff-only. Buyers see only 'Verified factory · China (region)'."
        actions={can(s, 'suppliers', 'create') && <Link href="/admin/suppliers?new=1" className="btn btn-primary">+ Add supplier</Link>} />

      <form action="/admin/suppliers" className="flex flex-wrap gap-3 mb-6">
        <label htmlFor="sq" className="sr-only">Search suppliers</label>
        <input id="sq" name="q" defaultValue={sp.q ?? ''} className="input max-w-sm" placeholder="Search code, name, country" />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="archived" value="1" defaultChecked={!!sp.archived} /> Include archived</label>
        <button className="btn btn-ghost" type="submit">Search</button>
      </form>

      {sel && (variants ?? []).length > 0 && (
        <Card title="Legal-name variants" className="mb-6">
          <div className="px-6 pb-6 grid gap-3">
            {needsIdentity
              ? <Notice tone="amber"><b>{(variants ?? []).length} legal names in use — resolve before the first order ships.</b> None of this supplier&apos;s imported products can be published until you choose the entity that signs contracts.</Notice>
              : <Notice tone="green">Canonical legal name chosen: <b>{String(sel.legal_name)}</b></Notice>}
            <ul className="grid gap-2">
              {(variants ?? []).map((v) => (
                <li key={v.id} className="flex flex-wrap items-start justify-between gap-3 border border-line rounded-[10px] px-4 py-3">
                  <div className="text-sm"><div className="font-semibold">{v.variant_name} {v.is_canonical && <StatusBadge status="canonical" tone="green" label="Canonical" />}</div>
                    {v.variant_address && <div className="text-muted">{v.variant_address}</div>}<div className="text-xs text-muted">Seen in: {String(v.seen_in ?? '').replace(/_/g, ' ')}</div></div>
                  {edit && !v.is_canonical && <RunButton className="btn btn-ghost btn-sm" confirm={`Make "${v.variant_name}" the canonical legal name? It becomes the supplier's legal name on contracts and documents.`} action={setCanonicalName.bind(null, sel.id, v.id)}>Use this name</RunButton>}
                </li>
              ))}
            </ul>
          </div>
        </Card>
      )}
      {(sp.new || sel) && (
        <Card title={sel ? `Edit ${sel.code}` : 'New supplier'} className="mb-6" action={<Link href="/admin/suppliers" className="text-sm text-coral-text">Close</Link>}>
          <ActionForm key={sel?.id ?? 'new'} action={sel ? updateSupplier : createSupplier} className="px-6 pb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" submitLabel={sel ? 'Save supplier' : 'Create supplier'} hideSubmit={sel ? !edit : false} resetOnSuccess={!sel}>
            {sel && <input type="hidden" name="id" value={sel.id} />}
            <Field label="Legal name" htmlFor="su-name" className="lg:col-span-2"><input id="su-name" name="legal_name" className="input" required defaultValue={String(sel?.legal_name ?? '')} /></Field>
            <Field label="Country" htmlFor="su-country">
              <select id="su-country" name="country" className="input" required defaultValue={String(sel?.country ?? '')}>
                <option value="" disabled>Select…</option>{countries.map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}
              </select>
            </Field>
            <Field label="City" htmlFor="su-city"><input id="su-city" name="city" className="input" defaultValue={String(sel?.city ?? '')} /></Field>
            {divList.length > 0 && (
              <Field label="Division" htmlFor="su-div">
                <select id="su-div" name="division_id" className="input" defaultValue={String(sel?.division_id ?? (scope.all ? srcId : scope.division.id) ?? '')}>
                  {divList.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}
                </select>
              </Field>
            )}
            <Field label="Type" htmlFor="su-type">
              <select id="su-type" name="supplier_type" className="input" defaultValue={String(sel?.supplier_type ?? 'Manufacturer')}>
                {['Manufacturer', 'Wholesaler', 'Trading company', '3PL partner', 'Service partner'].map((t) => <option key={t}>{t}</option>)}
              </select>
            </Field>
            <Field label="Main categories" htmlFor="su-cats"><input id="su-cats" name="main_categories" className="input" defaultValue={String(sel?.main_categories ?? '')} /></Field>
            <Field label="Contact name" htmlFor="su-cn"><input id="su-cn" name="contact_name" className="input" defaultValue={String(sel?.contact_name ?? '')} /></Field>
            <Field label="Contact email" htmlFor="su-ce"><input id="su-ce" name="contact_email" type="email" className="input" defaultValue={String(sel?.contact_email ?? '')} /></Field>
            <Field label="Contact phone" htmlFor="su-cp"><input id="su-cp" name="contact_phone" className="input" defaultValue={String(sel?.contact_phone ?? '')} /></Field>
            <div className="sm:col-span-2 lg:col-span-3 text-sm text-muted">
              Verification: <b>{sel?.verified ? 'Verified (two-person approved)' : 'Not verified'}</b>{!sel && ' — new suppliers start unverified; two staff members approve verification after creation.'}
            </div>
          </ActionForm>
          {sel && !sel.verified && (edit || canApproveVerify) && (
            <div className="px-6 pb-4 flex flex-wrap items-center gap-3">
              {!pendingVerif ? (
                <RunButton className="btn btn-secondary btn-sm" confirm={`Request verification for ${sel.code}? A different colleague with suppliers:approve must approve it.`} action={requestSupplierVerification.bind(null, sel.id, undefined)}>Request verification</RunButton>
              ) : pendingVerif.requested_by === s.userId ? (
                <span className="text-sm text-amber-700">Verification requested by you — waiting for a second colleague with suppliers:approve.</span>
              ) : canApproveVerify ? (
                <>
                  <RunButton className="btn btn-primary btn-sm" confirm={`Approve verification for ${sel.code}? Buyers will see the Verified factory badge.`} action={decideSupplierVerification.bind(null, sel.id, true, undefined)}>Approve verification</RunButton>
                  <RunButton className="btn btn-ghost btn-sm text-bad" prompt="Reason for rejecting verification:" action={decideSupplierVerification.bind(null, sel.id, false)}>Reject verification</RunButton>
                </>
              ) : (
                <span className="text-sm text-muted">Verification requested — waiting for a colleague with suppliers:approve.</span>
              )}
            </div>
          )}
          {sel && edit && (
            <div className="px-6 pb-5">
              <RunButton confirm={sel.archived_at
                ? 'Restore this supplier? Products archived with it come back: live ones as paused (resume them in Moderation), ones that were in moderation go back to the queue, drafts stay drafts.'
                : (() => { const c = prodCount.get(sel.id); return c?.total ? `Archive ${sel.code}? All ${c.total} of its products will be archived too — ${c.live} live, ${c.review} in moderation, ${c.total - c.live - c.review} other. They disappear from the storefront, the moderation queue and the distributor portal. You can restore the supplier later.` : `Archive ${sel.code}? It has no active products.`; })()} action={setArchived.bind(null, sel.id, !sel.archived_at)}>{sel.archived_at ? 'Restore supplier' : 'Archive supplier'}</RunButton>
            </div>
          )}
          {sel && delPreview && (
            <div className="mx-6 mb-6 rounded-[10px] border-2 border-bad/40 bg-bad-bg p-5" data-testid="delete-supplier">
              <h3 className="font-semibold text-bad">Delete {delPreview.code} permanently</h3>
              <p className="text-sm mt-1">Erases the supplier and everything below from the platform. This cannot be undone. The code <b className="mono">{delPreview.code}</b> is then given to the next new supplier.</p>
              <ul className="text-sm mt-3 grid sm:grid-cols-2 gap-x-6 gap-y-1">
                <li><b>{delPreview.products}</b> product{delPreview.products === 1 ? '' : 's'}{Object.keys(delPreview.products_by_status ?? {}).length ? ` (${Object.entries(delPreview.products_by_status).map(([k, n]) => `${n} ${k.replace('_', ' ')}`).join(', ')})` : ''}</li>
                <li><b>{delPreview.in_moderation}</b> in moderation</li>
                <li><b>{delPreview.photos}</b> product photo{delPreview.photos === 1 ? '' : 's'}</li>
                <li><b>{delPreview.skus_released}</b> product ID{delPreview.skus_released === 1 ? '' : 's'} released for reuse</li>
                <li><b>{delPreview.contacts}</b> contact(s), <b>{delPreview.name_variants}</b> legal-name variant(s), <b>{delPreview.certificates}</b> certificate(s)</li>
                <li><b>{delPreview.import_jobs + delPreview.import_runs}</b> import(s), <b>{delPreview.distributors}</b> distributor assignment(s)</li>
                <li className="sm:col-span-2 text-muted">The audit log keeps one &ldquo;supplier deleted&rdquo; entry (code, who, when, counts); older entries are scrubbed of names and contacts.</li>
              </ul>
              {delPreview.can_delete ? (
                <ActionForm action={deleteSupplier} submitLabel={`Delete ${delPreview.code} permanently`} submitClass="btn bg-bad text-white"
                  confirm={`Permanently delete ${delPreview.code} and its ${delPreview.products} products? This cannot be undone.`} className="mt-4">
                  <input type="hidden" name="id" value={sel.id} />
                  <Field label={`Type ${delPreview.code} to confirm`} htmlFor="del-code">
                    <input id="del-code" name="confirm_code" className="input max-w-xs mono" autoComplete="off" placeholder={delPreview.code} required />
                  </Field>
                </ActionForm>
              ) : (
                <div className="mt-4"><Notice tone="amber"><b>Cannot be deleted:</b> {delPreview.blockers.join(', ')}. Records with buyers or money attached must stay — archive the supplier instead.</Notice></div>
              )}
            </div>
          )}
        </Card>
      )}

      <Card title="All suppliers" action={<span className="mono text-xs text-muted">{list.length} suppliers</span>}>
        <Table head={['Supplier', 'Division', 'Contact', 'Products', 'Verified', ...SWITCHES.map((x) => x.label), '']} empty={<EmptyState title="No suppliers match" />}>
          {list.map((x) => {
            const swv = sw(x);
            const pc = prodCount.get(x.id) ?? { live: 0, total: 0 };
            const divCode = x.division_id ? divMap.get(x.division_id)?.code ?? 'SRC' : 'SRC';
            return (
              <tr key={x.id} className={cn(sel?.id === x.id && 'bg-tint', x.archived_at && 'opacity-60')}>
                <td className="td"><div className="font-semibold">{x.legal_name}</div><div className="flex items-center gap-2 text-xs text-muted"><span className="mono">{x.code}</span><CountryTag code={x.country} />{String(x.city ?? '')}{x.archived_at && <StatusBadge status="archived" />}</div></td>
                <td className="td mono text-xs">{divCode}</td>
                <td className="td text-sm">{String(x.contact_name ?? '—')}<div className="mono text-xs text-muted">{String(x.contact_email ?? '')}</div></td>
                <td className="td text-sm">{pc.live} live / {pc.total}</td>
                <td className="td"><StatusBadge status={x.verified ? 'verified' : 'pending'} label={x.verified ? 'Verified' : 'Not verified'} /></td>
                {SWITCHES.map((k) => (
                  <td key={k.key} className="td">
                    <ToggleSetting checked={swv[k.key] !== false} label={`${k.label} · ${x.code}`} disabled={!edit} onToggle={setSwitch.bind(null, x.id, k.key)} />
                  </td>
                ))}
                <td className="td text-right"><Link href={`/admin/suppliers?id=${x.id}`} className="btn btn-ghost btn-sm">Edit</Link><div className="text-xs text-muted mt-1">since {fmtDate(x.created_at)}</div></td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
