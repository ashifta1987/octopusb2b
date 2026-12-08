'use client';

import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CircleX, CloudUpload, Copy, ShieldCheck, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Drawer } from '@octopus/ui/components/drawer';
import { Field } from '@octopus/ui/components/field';
import { Select } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { OctopusDataGrid, type GridColumn } from '@octopus/ui/components/data-grid';
import { Tabs } from '@octopus/ui/components/tabs';
import { formatDate } from '@octopus/ui/format';
import {
  MODERATION_TABS, matchesModerationTab, moderationActions, moderationIssues, productPill, tierRanges,
  type ModerationCounts, type ModerationTab,
} from '../../../admin/_catalogue/core';
import { KV, Note, NoPermission, PageHead, PillView, RunMsg, useConfirm, useRun } from '../../../admin/_catalogue/kit';

export type QueueRow = {
  id: string; title: string; status: string; updated_at: string; image_url: string | null; moderation_hold: boolean;
  supplier_id?: string | null; supplier_code: string | null; supplier_country: string | null;
  division_code?: string | null; archived_at?: string | null;
};
export type SupplierFilterOption = { id: string; code: string; legal_name: string; archived_at: string | null };
export type DropshipSummaryInfo = {
  productsTotal: number; productsActive: number; productsDraft: number; productsReview: number; submissionsPending: number;
};
export type ProductDetail = {
  id: string; external_id: string | null; title: string; description: string | null; status: string; moderation_hold: boolean; moderation_hold_reason: string | null;
  hs_code: string | null; hs_code_status: string | null; hs_code_source: string | null; hs_code_note: string | null; hs_tariff?: string | null; unit: string; moq: number | null; lead_time_days: number | null;
  incoterm: string | null; origin: string | null; weight_box: string; shippingFlags: string; flags: string; seo_title: string | null; seo_description: string | null; image_url: string | null; updated_at: string;
  supplier: { code: string; legal_name: string; country: string; verified: boolean } | null; category: string | null;
  tiers: { min_qty: number; unit_price_cents: number; currency: string }[]; lowestPlatform: { minor: number; currency: string } | null;
  specs: { name: string; value: string }[]; media: string[]; tags: string[]; certificates: string[];
  blocker: string | null; listingsOff: boolean;
};
type R = { ok: boolean; error?: string; message?: string };
export type ModerationActions = { moderate: (productId: string, to: 'in_review' | 'live' | 'rejected', reason: string) => Promise<R> };
export type ModerationScreenProps = {
  state: 'ok' | 'loading' | 'forbidden';
  queue: QueueRow[] | null;
  queueError?: string | null;
  selected: ProductDetail | null;
  actions: ModerationActions;
  activeTab?: ModerationTab;
  tabCounts?: ModerationCounts | null;
  suppliers?: SupplierFilterOption[];
  selectedSupplier?: string | null;
  division?: { code: string | null; name: string | null };
  dropshipSummary?: DropshipSummaryInfo | null;
  basePath?: string;
  extraParams?: Record<string, string>;
  fixture?: boolean;
};
const fmtMoney = (minor: number, cur: string) => `${({ USD: 'US$', CNY: 'CN¥' } as Record<string, string>)[cur] ?? cur} ${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const CRUMBS = [{ label: 'Catalogue', href: '/office/products' }, { label: 'Product moderation' }];

/**
 * ODS T9 · Catalogue › Product moderation. Division-scoped and supplier-filtered status tabs backed by Postgres counts
 * + product record drawer with today's checks (hold, publish blocker, supplier listings switch, Check list) and moderateProduct.
 */
export function ModerationScreen({
  state,
  queue,
  queueError,
  selected,
  actions,
  activeTab = 'all',
  tabCounts,
  suppliers,
  selectedSupplier = null,
  division,
  dropshipSummary,
  basePath = '/office/products',
  extraParams,
  fixture,
}: ModerationScreenProps) {
  const router = useRouter();
  const [nav, startNav] = useTransition();
  const [fixtureTab, setFixtureTab] = useState<ModerationTab>(activeTab);
  const [fixtureSupplier, setFixtureSupplier] = useState<string>(selectedSupplier ?? '');
  const tab = fixture ? fixtureTab : activeTab;
  const sup = fixture ? fixtureSupplier : (selectedSupplier ?? '');

  const buildHref = (patch: { tab?: ModerationTab; supplier?: string | null; p?: string | null }) => {
    const p = new URLSearchParams(extraParams);
    const nextTab = patch.tab !== undefined ? patch.tab : tab;
    const nextSup = patch.supplier !== undefined ? (patch.supplier ?? '') : sup;
    if (nextTab && nextTab !== 'all') p.set('tab', nextTab);
    if (nextSup) p.set('supplier', nextSup);
    if (patch.p) p.set('p', patch.p);
    const qs = p.toString();
    return `${basePath}${qs ? `?${qs}` : ''}`;
  };

  const open = (id: string | null) => startNav(() => router.push(buildHref({ p: id }), { scroll: false }));

  const onTabChange = (next: string) => {
    const t = next as ModerationTab;
    if (fixture) {
      setFixtureTab(t);
      return;
    }
    startNav(() => router.push(buildHref({ tab: t, p: null }), { scroll: false }));
  };

  const onSupplierChange = (nextSup: string) => {
    if (fixture) {
      setFixtureSupplier(nextSup);
      return;
    }
    startNav(() => router.push(buildHref({ supplier: nextSup || null, p: null }), { scroll: false }));
  };

  const supplierOptions = useMemo(() => {
    if (suppliers) return suppliers;
    const seen = new Map<string, SupplierFilterOption>();
    for (const q of queue ?? []) {
      const key = q.supplier_id ?? q.supplier_code;
      if (key && q.supplier_code && !seen.has(key)) {
        seen.set(key, { id: key, code: q.supplier_code, legal_name: q.supplier_code, archived_at: null });
      }
    }
    return [...seen.values()].sort((a, b) => a.code.localeCompare(b.code));
  }, [suppliers, queue]);

  const rows = useMemo(() => {
    const base = queue ?? [];
    if (!fixture && tabCounts) return base;
    return base.filter((q) => {
      if (sup && (q.supplier_id ?? q.supplier_code) !== sup) return false;
      return matchesModerationTab(q, tab);
    });
  }, [queue, fixture, tabCounts, sup, tab]);

  const counts = useMemo<ModerationCounts | null>(() => {
    if (!queue) return null;
    if (!fixture && tabCounts) return tabCounts;
    const bySup = sup ? queue.filter((q) => (q.supplier_id ?? q.supplier_code) === sup) : queue;
    return Object.fromEntries(MODERATION_TABS.map(([t]) => [t, bySup.filter((q) => matchesModerationTab(q, t)).length])) as ModerationCounts;
  }, [queue, fixture, tabCounts, sup]);

  if (state === 'forbidden') return <NoPermission crumbs={CRUMBS} title="Product moderation" what="the moderation queue (Products approve)" />;

  const isDsScope = division?.code === 'DS';
  const scopeLabel = division?.name ?? 'All divisions';
  const columns: GridColumn<QueueRow>[] = [
    { id: 'title', header: 'Product', width: 300, accessor: (q) => q.title, cell: (q) => <button type="button" onClick={() => open(q.id)} className="truncate text-start font-semibold text-ods-navy hover:underline">{q.title}</button> },
    { id: 'supplier', header: 'Supplier', width: 120, accessor: (q) => q.supplier_code ?? '', cell: (q) => <span className="font-mono">{q.supplier_code ?? '—'}</span> },
    { id: 'country', header: 'Country', width: 90, accessor: (q) => q.supplier_country ?? '' },
    { id: 'division', header: 'Division', width: 95, accessor: (q) => q.division_code ?? 'SRC', cell: (q) => <span className="font-mono text-ods-small">{q.division_code ?? 'SRC'}</span> },
    { id: 'status', header: 'Status', width: 120, accessor: (q) => (q.moderation_hold ? 'hold' : q.status), cell: (q) => <PillView p={productPill(q.status, q.moderation_hold)} /> },
    { id: 'updated', header: 'Waiting since', width: 140, accessor: (q) => q.updated_at, cell: (q) => formatDate(q.updated_at) },
  ];

  const emptyTitle = isDsScope
    ? 'No sourced products in Dropshipping'
    : tab === 'submitted' || tab === 'in_review'
      ? 'Queue is clear'
      : 'No products in this status';
  const emptyDescription = isDsScope
    ? 'Dropshipping products and partner-supplier submissions are reviewed under Dropshipping → Products and Supplier approvals.'
    : tab === 'submitted' || tab === 'in_review'
      ? 'Submitted products appear here.'
      : sup
        ? 'No products for this supplier match the selected status.'
        : 'Products in this division and status appear here.';

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="moderation-page">
      <PageHead
        crumbs={CRUMBS}
        title="Product moderation"
        subtitle="Check listings before they go live. Approve publishes to the storefront; reject sends the reason back to the distributor."
      />
      <KpiStrip
        data-testid="moderation-kpis"
        label="Moderation figures"
        variant="strip"
        loading={state === 'loading'}
        items={[
          { label: 'All products', value: String(counts?.all ?? '—'), hint: `${scopeLabel} · non-archived` },
          { label: 'Submitted & in review', value: String(counts ? counts.submitted + counts.in_review : '—'), hint: counts ? `${counts.submitted} submitted · ${counts.in_review} in review` : undefined },
          { label: 'Approved / Live', value: String(counts?.live ?? '—'), hint: counts ? `${counts.draft} draft · ${counts.rejected} rejected · ${counts.paused} paused` : undefined },
          { label: 'On hold', value: String(counts?.hold ?? '—'), hint: counts ? `${counts.archived} archived (not in All)` : 'an Admin releases holds' },
        ]}
      />
      {isDsScope ? (
        <Note tone="info" testId="moderation-ds-notice">
          {dropshipSummary ? (
            <>
              <b>Dropshipping catalogue:</b> {dropshipSummary.productsTotal} dropship product{dropshipSummary.productsTotal === 1 ? '' : 's'} ({dropshipSummary.productsActive} active, {dropshipSummary.productsDraft} draft{dropshipSummary.productsReview ? `, ${dropshipSummary.productsReview} needing HS/data review` : ''}) and {dropshipSummary.submissionsPending} pending supplier submission{dropshipSummary.submissionsPending === 1 ? '' : 's'}. Review them in{' '}
              <Link href="/office/dropship" className="font-semibold underline">Dropshipping → Products</Link> and{' '}
              <Link href="/office/dropship/approvals" className="font-semibold underline">Supplier approvals</Link>.
            </>
          ) : (
            <>
              Showing <b>Dropshipping</b> only. Dropshipping products and partner-supplier submissions are reviewed in{' '}
              <Link href="/office/dropship" className="font-semibold underline">Dropshipping → Products</Link> and{' '}
              <Link href="/office/dropship/approvals" className="font-semibold underline">Supplier approvals</Link>.
            </>
          )}
        </Note>
      ) : null}
      {queueError ? <Note tone="danger" role="alert">The moderation queue could not be loaded: {queueError}</Note> : null}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Supplier">
            <Select
              data-testid="moderation-supplier-filter"
              value={sup}
              onChange={(e) => onSupplierChange(e.target.value)}
              className="min-w-[240px]"
            >
              <option value="">All suppliers ({supplierOptions.length})</option>
              {supplierOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code}{s.legal_name && s.legal_name !== s.code ? ` · ${s.legal_name}` : ''}{s.archived_at ? ' (archived)' : ''}
                </option>
              ))}
            </Select>
          </Field>
          {sup ? (
            <Button size="sm" variant="ghost" intent="secondary" appearance="ghost" iconStart={X} onClick={() => onSupplierChange('')} data-testid="moderation-clear-supplier">
              Clear supplier
            </Button>
          ) : null}
        </div>
      </div>
      <Tabs
        data-testid="moderation-tabs"
        label="Moderation status"
        value={tab}
        onChange={onTabChange}
        items={MODERATION_TABS.map(([t, label]) => ({
          id: t,
          label,
          count: counts ? counts[t] : undefined,
          testId: `moderation-tab-${t}`,
          panel: () =>
            t === tab ? (
              <div className="pt-3">
                <OctopusDataGrid<QueueRow>
                  key={`${t}-${sup}`}
                  label="Moderation queue"
                  data-testid="products-grid"
                  rows={rows}
                  columns={columns}
                  getRowId={(q) => q.id}
                  loading={state === 'loading' || nav}
                  error={queue === null && !queueError && state === 'ok' ? 'We couldn’t load the queue. Try again.' : undefined}
                  onRetry={() => router.refresh()}
                  emptyTitle={emptyTitle}
                  emptyDescription={emptyDescription}
                  headingLevel={2}
                  onOpenRow={(q) => open(q.id)}
                  onOpenInDrawer={(q) => open(q.id)}
                  rowActions={(q) => [{ id: 'open', label: 'Review', onSelect: () => open(q.id) }]}
                  searchPlaceholder="Search product or supplier"
                  pagination
                  densityToggle
                />
              </div>
            ) : null,
        }))}
      />
      {selected ? <ProductDrawer key={selected.id} p={selected} onClose={() => open(null)} actions={actions} onDone={() => !fixture && router.refresh()} /> : null}
    </div>
  );
}

function ProductDrawer({ p, onClose, actions, onDone }: { p: ProductDetail; onClose: () => void; actions: ModerationActions; onDone: () => void }) {
  const q = useRun(onDone);
  const c = useConfirm();
  const can = moderationActions(p);
  const issues = moderationIssues({ description: p.description, tiers: p.tiers.length, photos: p.media.length, hasImageUrl: !!p.image_url, hs_code: p.hs_code, hs_code_status: p.hs_code_status, category: p.category });
  const sorted = [...p.tiers].sort((a, b) => a.min_qty - b.min_qty);
  const ranges = tierRanges(sorted, p.unit);
  const lowest = sorted[sorted.length - 1];
  const images = p.media.length ? p.media : p.image_url ? [p.image_url] : [];
  return (
    <Drawer
      open
      onClose={onClose}
      width={460}
      data-testid="product-drawer"
      title={p.title}
      description={<span className="inline-flex flex-wrap items-center gap-2">{p.category ?? 'No category'} · updated {formatDate(p.updated_at)} <PillView p={productPill(p.status, p.moderation_hold)} /></span>}
      footer={
        can.approve || can.startReview || can.reject ? (
          <div className="flex flex-wrap gap-2">
            {can.approve ? (
              <Button intent="publish" appearance="solid" iconStart={CloudUpload} loading={q.pending} onClick={() => c.open({ title: 'Approve & publish', text: 'Publish this listing to the storefront?', confirmLabel: 'Approve & publish', onYes: () => q.run(() => actions.moderate(p.id, 'live', ''), 'Published') })} data-testid="approve-product">
                Approve &amp; publish
              </Button>
            ) : null}
            {can.startReview ? <Button variant="secondary" intent="verify" appearance="outline" iconStart={ShieldCheck} loading={q.pending} onClick={() => q.run(() => actions.moderate(p.id, 'in_review', ''), 'In review')}>Start review</Button> : null}
            {can.reject ? (
              <Button variant="secondary" intent="destructive" appearance="outline" iconStart={CircleX} onClick={() => c.open({ title: 'Reject listing', text: 'The reason is sent to the distributor.', confirmLabel: 'Reject', destructive: true, input: { label: 'Reason (required)', required: true }, onYes: (why) => q.run(() => actions.moderate(p.id, 'rejected', why), 'Rejected') })} data-testid="reject-product">
                Reject
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="m-0 text-ods-small text-ods-slate">Moderation actions apply to submitted, in-review, or paused listings.</p>
        )
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="m-0 font-mono text-ods-small text-ods-slate">{[p.supplier?.code, p.supplier?.legal_name, p.supplier?.country].filter(Boolean).join(' · ')}{p.supplier?.verified ? ' · verified' : ''}</p>
          {p.external_id ? <Button size="sm" variant="ghost" intent="utility" appearance="ghost" iconStart={Copy} onClick={() => void navigator.clipboard?.writeText(p.external_id ?? '')}>Copy Product Id</Button> : null}
        </div>
        {p.moderation_hold ? <Note tone="warning" testId="moderation-hold"><b>On hold:</b> {p.moderation_hold_reason ?? 'waiting for owner confirmation'}. It cannot be approved until an Admin releases the hold.</Note> : null}
        {p.blocker ? <Note tone="danger" testId="publish-blocker"><b>Cannot be approved yet:</b> {p.blocker}. You can review it now; approval works once this is resolved.</Note> : null}
        {p.listingsOff ? <Note tone="danger">This supplier’s “listings live” switch is off — approval will fail until it is turned on.</Note> : null}
        {issues.length ? <Note tone="warning"><b>Check:</b> {issues.join(' · ')}</Note> : null}
        {images.length ? (
          <div className="flex gap-2 overflow-x-auto" role="list" aria-label="Product photos">
            {images.slice(0, 6).map((u, i) => (
              <div role="listitem" key={u} className="size-24 shrink-0 overflow-hidden rounded-ods-control border border-ods-line bg-ods-canvas">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt={`${p.title} — photo ${i + 1}`} width={96} height={96} loading="lazy" decoding="async" className="size-full object-cover" />
              </div>
            ))}
          </div>
        ) : <p className="m-0 text-ods-small text-ods-slate" data-testid="no-photo">No photo uploaded</p>}
        <section>
          <h3 className="m-0 mb-1 text-ods-label font-bold text-ods-navy">Price tiers{sorted[0] ? <span className="ms-2 font-normal text-ods-slate">entered in {sorted[0].currency}</span> : null}</h3>
          {sorted.length ? (
            <dl className="m-0">{sorted.map((t, i) => <KV key={t.min_qty} k={ranges[i]}>{fmtMoney(t.unit_price_cents, t.currency)}</KV>)}</dl>
          ) : <p className="m-0 text-ods-small text-ods-danger">No tiers</p>}
        </section>
        <dl className="m-0">
          <KV k="Product Id">{p.external_id ?? '—'}</KV>
          <KV k="MOQ">{p.moq ?? '—'} {p.unit}</KV>
          <KV k="Lead time">{p.lead_time_days ? `${p.lead_time_days} days` : '—'}</KV>
          <KV k="Incoterm">{p.incoterm ?? '—'}</KV>
          <KV k="Origin">{p.origin ?? '—'}</KV>
          <KV k="HS code"><span className="font-mono">{p.hs_code ?? '—'}</span>{p.hs_code_status === 'confirmed' && (p.hs_code_source === 'manual' || p.hs_code_source === 'sheet') ? ' · entered by staff' : p.hs_code_status ? ` · ${p.hs_code_status}` : ''}{p.hs_code_source && p.hs_code_source !== 'manual' && p.hs_code_source !== 'sheet' ? ` · ${p.hs_code_source}` : ''}{p.hs_tariff ? ` · ${p.hs_tariff}` : ' · not checked against the tariff'}{p.hs_code_note ? ` · ${p.hs_code_note}` : ''}</KV>
          <KV k="Weight & box">{p.weight_box}</KV>
          <KV k="Correct figures"><Link href={`/office/products/${p.id}/shipping`} className="font-semibold underline" data-testid="edit-item-shipping">Edit shipping &amp; customs data</Link></KV>
          <KV k="Shipping flags">{p.shippingFlags}</KV>
          <KV k="Flags">{p.flags || '—'}</KV>
        </dl>
        {p.tags.length || p.certificates.length ? (
          <div className="flex flex-wrap gap-1">
            {p.tags.map((t) => <PillView key={`t${t}`} p={{ label: t, tone: 'info' }} />)}
            {p.certificates.map((t) => <PillView key={`c${t}`} p={{ label: t, tone: 'success' }} />)}
          </div>
        ) : null}
        <section>
          <h3 className="m-0 mb-1 text-ods-label font-bold text-ods-navy">Description</h3>
          <p className="m-0 whitespace-pre-line text-ods-body">{p.description || <span className="text-ods-slate">—</span>}</p>
        </section>
        {p.specs.length ? (
          <section>
            <h3 className="m-0 mb-1 text-ods-label font-bold text-ods-navy">Specifications</h3>
            <dl className="m-0">{p.specs.map((s) => <KV key={s.name} k={s.name}>{s.value}</KV>)}</dl>
          </section>
        ) : null}
        <section className="rounded-ods-control bg-ods-canvas p-3 text-ods-small">
          <div className="text-ods-slate">Search preview</div>
          <div className="font-semibold text-ods-info">{p.seo_title || p.title}</div>
          <div className="text-ods-slate">{p.seo_description || '—'}</div>
          {lowest ? <div className="mt-1 text-ods-slate">From {fmtMoney(lowest.unit_price_cents, lowest.currency)} / {p.unit}{p.lowestPlatform ? ` · storefront ≈ ${fmtMoney(p.lowestPlatform.minor, p.lowestPlatform.currency)} (converted)` : ''}</div> : null}
        </section>
        <RunMsg msg={q.msg} testId="moderation-msg" />
      </div>
      {c.node}
    </Drawer>
  );
}
