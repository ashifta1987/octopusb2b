'use client';
// ODS T9 · Dropship products & HS review queue (StaffCatalog.html).
import Link from 'next/link';
import { FileInput, Plus, Search, ShieldCheck, X } from 'lucide-react';
import { actionClass } from '@octopus/ui/actions';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import type { DropshipOrgOption, ReviewProductPayload } from '@/app/office/dropship/catalog-review-drawer';
import { money } from '@/lib/format';
import { hsSourceLabel, productStatusTone } from '../_lib/dropship-core';
import { BulkSourcingImages } from './bulk-sourcing-images';
import { BulkArchive } from './bulk-archive';
import { CatalogReviewPanel } from './review-panel';
import { DsScrollRegion, InlineNotice, ODS_INPUT_CLS, SalesPageHead } from './ds-ods-ui';

export type CatalogProductRow = {
  id: string;
  model_no: string;
  title: string;
  category: string | null;
  status: string;
  fulfilment_type: string;
  source_type: string;
  visible_to_org_id: string | null;
  is_test: boolean;
  hs_code: string | null;
  hs_code_source: string | null;
  needsHsReview: boolean;
  needsData: boolean;
  flags: string[];
  stockText: string;
  routeSummary: string;
  // staff-only fields (strictly null/absent when !canSeeCosts)
  supplierLabel: string | null;
  sourcingSku: string | null;
  unitCostCents: number | null;
};

export type CatalogSupplierOption = { id: string; code: string; legal_name: string };

export type CatalogScreenProps = {
  basePath?: string;
  canEdit: boolean;
  canSeeCosts: boolean;
  isSupportOnly: boolean;
  supplierPausedCount: number;
  counts: { all: number; hsReview: number; missingData: number; drafts: number };
  filters: { q: string; status: string; supplier: string; view: string };
  suppliers: CatalogSupplierOption[];
  rows: CatalogProductRow[];
  selectedReview: ReviewProductPayload | null;
  orgs: DropshipOrgOption[];
  bulkArchiveAction?: (fd: FormData) => Promise<void>;
  fixture?: boolean;
};

export function CatalogScreen({
  basePath = '/office/dropship',
  canEdit,
  canSeeCosts,
  isSupportOnly,
  supplierPausedCount,
  counts,
  filters,
  suppliers,
  rows,
  selectedReview,
  orgs,
  bulkArchiveAction,
  fixture = false,
}: CatalogScreenProps) {
  const chipHref = (v: string) => {
    const p = new URLSearchParams();
    if (filters.q) p.set('q', filters.q);
    if (filters.status) p.set('status', filters.status);
    if (canSeeCosts && filters.supplier) p.set('supplier', filters.supplier);
    if (v) p.set('view', v);
    const qs = p.toString();
    return qs ? `${basePath}${basePath.includes('?') ? '&' : '?'}${qs}` : basePath;
  };

  const reviewHref = (id: string) => {
    const p = new URLSearchParams();
    if (filters.q) p.set('q', filters.q);
    if (filters.status) p.set('status', filters.status);
    if (canSeeCosts && filters.supplier) p.set('supplier', filters.supplier);
    if (filters.view) p.set('view', filters.view);
    p.set('review', id);
    return `${basePath}${basePath.includes('?') ? '&' : '?'}${p.toString()}`;
  };

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid="staff-dropship-list">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping' }, { label: 'Products' }]}
        title="Dropship products"
        subtitle="What merchants can buy, and what they must never see."
        meta={
          !canEdit ? (
            <StatusPill tone="neutral">
              Read-only ({isSupportOnly ? 'Support — cost & supplier hidden' : 'Finance'})
            </StatusPill>
          ) : undefined
        }
        actions={
          canEdit ? (
            <>
              <Button variant="secondary" intent="utility" appearance="outline" size="sm" iconStart={FileInput} href={fixture ? '#import' : '/office/dropship/import'} data-testid="csv-import-link">
                Import products
              </Button>
              <Button intent="create" appearance="solid" size="sm" iconStart={Plus} href={fixture ? '#new' : '/office/dropship/new'} data-testid="add-product-link">
                Add product
              </Button>
            </>
          ) : undefined
        }
      />

      <KpiStrip
        variant="strip"
        label="Dropship catalogue summary"
        items={[
          { label: 'All products', value: counts.all },
          { label: 'HS review queue', value: counts.hsReview, hint: 'needs code verification' },
          { label: 'Missing data', value: counts.missingData, hint: 'weight, box or photos' },
          { label: 'Drafts', value: counts.drafts },
          ...(canSeeCosts ? [{ label: 'Supplier paused', value: supplierPausedCount, hint: 'hidden from merchants' }] : []),
        ]}
      />

      {canSeeCosts && supplierPausedCount > 0 ? (
        <InlineNotice tone="danger" role="status" testId="supplier-paused-banner">
          <strong className="text-ods-navy">
            {supplierPausedCount} {supplierPausedCount === 1 ? 'product' : 'products'} paused.
          </strong>{' '}
          Their supplier is no longer verified in Sourcing. Merchants can&apos;t import them; pushed products show as out of stock.
        </InlineNotice>
      ) : null}

      <div className="flex flex-wrap gap-2" data-testid="staff-filter-chips">
        {[
          ['', `All (${counts.all})`],
          ['hs_review', `HS review (${counts.hsReview})`],
          ['missing_data', `Missing data (${counts.missingData})`],
          ['drafts', `Drafts (${counts.drafts})`],
        ].map(([val, label]) => {
          const active = filters.view === val;
          return (
            <Link
              key={val || 'all'}
              href={chipHref(val)}
              aria-current={active ? 'true' : undefined}
              data-testid={`chip-${val || 'all'}`}
              className={`inline-flex min-h-ods-control items-center gap-1.5 rounded-ods-pill border px-3.5 text-ods-table font-semibold whitespace-nowrap no-underline transition-colors ${
                active
                  ? 'border-ods-navy bg-ods-navy text-white hover:bg-ods-navy-hover'
                  : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:bg-ods-canvas'
              }`}
            >
              {label}
            </Link>
          );
        })}
      </div>

      <Panel>
        <form action={basePath} className="grid items-end gap-3 ods-tablet:grid-cols-2 ods-desktop:grid-cols-4" data-testid="staff-dropship-filters">
          {filters.view ? <input type="hidden" name="view" value={filters.view} /> : null}
          <div className="flex flex-col gap-1">
            <label htmlFor="ds-q" className="text-ods-label font-semibold text-ods-navy">Search</label>
            <input id="ds-q" name="q" defaultValue={filters.q} placeholder="Title, DS model no. or category" className={ODS_INPUT_CLS} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="ds-status" className="text-ods-label font-semibold text-ods-navy">Status</label>
            <select id="ds-status" name="status" defaultValue={filters.status} className={ODS_INPUT_CLS}>
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="draft">Draft</option>
              <option value="archived">Archived</option>
            </select>
          </div>
          {canSeeCosts ? (
            <div className="flex flex-col gap-1">
              <label htmlFor="ds-sup" className="text-ods-label font-semibold text-ods-navy">Supplier</label>
              <select id="ds-sup" name="supplier" defaultValue={filters.supplier} className={ODS_INPUT_CLS}>
                <option value="">All suppliers</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.code} · {s.legal_name}</option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" intent="secondary" appearance="outline" iconStart={Search} size="sm">Filter</Button>
            {filters.q || filters.status || (canSeeCosts && filters.supplier) || filters.view ? (
              <Button variant="secondary" intent="secondary" appearance="ghost" iconStart={X} size="sm" href={basePath}>Clear</Button>
            ) : null}
          </div>
        </form>
      </Panel>

      <Panel
        title={`${rows.length} ${rows.length === 1 ? 'product' : 'products'}`}
        headingLevel={2}
        bodyClassName="p-0"
        actions={
          canEdit && rows.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {!fixture ? <BulkSourcingImages formId="ds-bulk-archive-form" /> : null}
              {!fixture ? <BulkArchive formId="ds-bulk-archive-form" /> : null}
            </div>
          ) : undefined
        }
      >
        <form id="ds-bulk-archive-form" action={bulkArchiveAction}>
          {rows.length === 0 ? (
            <EmptyState
              title="No Dropshipping products match these filters"
              description="Try clearing the search or choosing another filter chip."
              headingLevel={3}
            />
          ) : (
            <DsScrollRegion label="Dropship products">
              <table className="ds-tbl min-w-[1100px]">
                <thead>
                  <tr>
                    {canEdit ? <th scope="col" className="w-10">Select</th> : null}
                    <th scope="col" className="min-w-[240px]">Product</th>
                    {canSeeCosts ? (
                      <>
                        <th scope="col">Source (staff only)</th>
                        <th scope="col" className="text-end pe-6">Sourcing cost</th>
                      </>
                    ) : null}
                    <th scope="col" className="ps-4">Suggested HS code</th>
                    <th scope="col">Where it came from</th>
                    <th scope="col">Flags</th>
                    <th scope="col">Stock &amp; routes</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => {
                    const isSelected = selectedReview?.id === p.id;
                    const st = productStatusTone(p.status, p.needsHsReview || p.needsData);
                    return (
                      <tr key={p.id} className={isSelected ? 'bg-ods-blue-tint' : undefined} data-testid="staff-product-row">
                        {canEdit ? (
                          <td>
                            <input
                              type="checkbox"
                              name="ids"
                              value={p.id}
                              aria-label={`Select ${p.title}`}
                              className="size-4 accent-ods-navy"
                            />
                          </td>
                        ) : null}
                        <td className="min-w-[240px]">
                          <Link
                            href={fixture ? '#edit' : `/office/dropship/${p.id}`}
                            className="font-bold text-ods-navy underline underline-offset-2 hover:text-ods-info"
                          >
                            {p.title}
                          </Link>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-ods-small text-ods-slate">
                            <span className="capitalize">{p.status}</span>
                            <span>·</span>
                            <span className="font-mono font-medium">{p.model_no}</span>
                            {p.visible_to_org_id ? <StatusPill tone="info">1 merchant only</StatusPill> : null}
                            {p.is_test ? <StatusPill tone="warning">TEST</StatusPill> : null}
                          </div>
                        </td>

                        {canSeeCosts ? (
                          <>
                            <td data-testid="staff-supplier">
                              {p.supplierLabel ? (
                                <div>
                                  <div className="font-medium">{p.supplierLabel}</div>
                                  {p.sourcingSku ? <div className="font-mono text-ods-small text-ods-slate">Sourcing: {p.sourcingSku}</div> : null}
                                </div>
                              ) : p.source_type === 'own_warehouse' ? (
                                <span>Own warehouse</span>
                              ) : (
                                <span className="text-ods-slate">Unlinked</span>
                              )}
                            </td>
                            <td className="num font-semibold whitespace-nowrap pe-6" data-testid="staff-unit-cost">
                              {p.unitCostCents != null ? money(p.unitCostCents, 'USD') : 'Not linked'}
                            </td>
                          </>
                        ) : null}

                        <td className="ps-4 font-mono whitespace-nowrap">
                          {p.hs_code || <span className="text-ods-slate">Missing</span>}
                        </td>
                        <td className="text-ods-small text-ods-slate">{hsSourceLabel(p.hs_code_source)}</td>
                        <td>
                          {p.flags.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {p.flags.map((fl) => <StatusPill key={fl} tone="warning">{fl}</StatusPill>)}
                            </div>
                          ) : (
                            <StatusPill tone="neutral">None</StatusPill>
                          )}
                        </td>
                        <td className="text-ods-small whitespace-nowrap">
                          <div>{p.stockText}</div>
                          <div className="text-ods-slate">{p.routeSummary}</div>
                        </td>
                        <td className="whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <StatusPill tone={st.tone}>{st.label}</StatusPill>
                            <Link href={reviewHref(p.id)} className={actionClass('verify', 'soft', 'sm')}>
                              <ShieldCheck className="act-i" aria-hidden="true" />
                              Inspect
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DsScrollRegion>
          )}
        </form>
      </Panel>

      {selectedReview ? (
        <CatalogReviewPanel
          key={selectedReview.id}
          selected={selectedReview}
          orgs={orgs}
          canEdit={canEdit}
          canSeeCosts={canSeeCosts}
          fixture={fixture}
        />
      ) : null}
    </div>
  );
}
