import { Suspense } from 'react';
import Link from 'next/link';
import { requireStaff } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { portalProducts } from '@/components/backoffice/hidden-columns';
import { HsCode } from '@/components/hs-badge';
import { ProductGallery } from '@/components/store/product-gallery';
import { Card, PageHeader, StatusBadge, EmptyState, Money, Notice } from '@/components/ui';
import { ReasonButton, RunButton } from '@/components/backoffice/action-form';
import { one } from '@/components/backoffice/server-utils';
import { fmtDate, money } from '@/lib/format';
import { getCurrencyContext, toPlatform } from '@/lib/currency';
import { getDivisionScope } from '@/lib/divisions/scope';
import { fetchAllRows } from '@/lib/supabase/paginate';
import {
  applyModerationTabFilter,
  loadDropshipModerationSummary,
  loadModerationCounts,
  loadSuppliersInScope,
} from '@/lib/catalogue/divisions';
import { MODERATION_TABS, moderationActions, parseModerationTab } from '@/app/ods/admin/_catalogue/core';
import { cn } from '@/lib/cn';
import { actionClass } from '@octopus/ui/actions';
import { CircleX, CloudUpload, ShieldCheck } from 'lucide-react';
import { moderateProduct } from '../actions';

export const metadata = { title: 'Product moderation' };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ModerationContent({ searchParams }: { searchParams: Promise<{ p?: string; tab?: string; supplier?: string }> }) {
  const s = await requireStaff('products', 'approve', '/office/products');
  const [{ p: selId, tab: rawTab, supplier: rawSupplier }, scope, sb] = await Promise.all([
    searchParams,
    getDivisionScope(s),
    createClient(),
  ]);
  const tab = parseModerationTab(rawTab);
  const suppliers = await loadSuppliersInScope(sb, scope);
  const matchedSup = rawSupplier
    ? suppliers.find((x) => (UUID_RE.test(rawSupplier) ? x.id === rawSupplier : x.code.toLowerCase() === rawSupplier.toLowerCase())) ?? null
    : null;
  const supplierId = matchedSup?.id ?? null;

  const [countsRes, rowsRes, dropshipSummary] = await Promise.all([
    loadModerationCounts(sb, scope, supplierId),
    fetchAllRows<{
      id: string; title: string; status: string; updated_at: string; image_url: string | null; moderation_hold: boolean;
      suppliers: { code: string; country: string } | { code: string; country: string }[] | null;
    }>((from, to) => {
      let q = portalProducts(sb).select('id, title, status, updated_at, image_url, moderation_hold, suppliers!products_supplier_id_fkey(code, country)');
      if (!scope.all) q = q.eq('division_id', scope.division.id);
      if (supplierId) q = q.eq('supplier_id', supplierId);
      q = applyModerationTabFilter(q, tab);
      return q.order('updated_at', { ascending: true }).order('id', { ascending: true }).range(from, to);
    }),
    !scope.all && scope.division.code === 'DS' ? loadDropshipModerationSummary(sb) : Promise.resolve(null),
  ]);

  const queue = rowsRes.data;
  const queueError = rowsRes.error?.message ?? countsRes.error;
  const sel = selId ?? queue?.[0]?.id;
  const { data: p } = sel ? await portalProducts(sb)
    .select('id, external_id, title, description, status, moderation_hold, moderation_hold_reason, hs_code_status, hs_code_source, hs_code_note, unit, moq, lead_time_days, incoterm, origin_country, hs_code, net_weight, colour_box_mm, octopus_dropship, ready_to_ship, seo_title, seo_description, image_url, updated_at, rejection_reason, suppliers!products_supplier_id_fkey(code, legal_name, country, verified, supplier_switches(listings_live)), categories(name), currency, price_tiers(min_qty, unit_price_cents, currency), product_specs(name, value, sort), product_media(url, sort, kind), product_tags(tags(name)), product_certificates(certificates(name, status))')
    .eq('id', sel).maybeSingle() : { data: null };
  const { data: im } = p ? await sb
    .from('item_master')
    .select('weight_g, box_l_cm, box_w_cm, box_h_cm, origin_country, has_battery, has_liquid, has_magnet, has_powder, is_fragile')
    .eq('sourcing_product_id', p.id)
    .maybeSingle() : { data: null };
  const sup = p ? one(p.suppliers as unknown as { code: string; legal_name: string; country: string; verified: boolean; supplier_switches: { listings_live: boolean } | { listings_live: boolean }[] | null } | null) : null;
  const { data: blocker } = p ? await sb.rpc('product_publish_blocker', { p_product: p.id }) : { data: null };
  const listingsOff = sup ? one(sup.supplier_switches)?.listings_live === false : false;
  const tiers = ((p?.price_tiers ?? []) as { min_qty: number; unit_price_cents: number; currency: string }[]).sort((a, b) => a.min_qty - b.min_qty);
  const cx = await getCurrencyContext();
  const lowest = tiers[tiers.length - 1];
  const lowestPlatform = lowest && lowest.currency !== cx.currency ? toPlatform(cx, lowest.unit_price_cents, lowest.currency) : null;
  const media = ((p?.product_media ?? []) as { url: string; sort: number; kind: string }[]).filter((m) => m.kind === 'image').sort((a, b) => a.sort - b.sort);
  const issues = p ? [
    !p.description || p.description.length < 80 ? 'Description is short (under 80 characters)' : null,
    !tiers.length ? 'No price tiers' : null,
    !media.length && !p.image_url ? 'No photos' : null,
    !p.hs_code ? 'Missing HS code' : null,
    p.hs_code && p.hs_code_status === 'suggested' ? `HS code ${p.hs_code} is a suggestion — check it (does not block approval)` : null,
    !one(p.categories as unknown as { name: string } | null) ? 'No category' : null,
  ].filter(Boolean) as string[] : [];
  const acts = p ? moderationActions({ status: String(p.status), moderation_hold: !!p.moderation_hold }) : null;

  const hrefFor = (patch: { tab?: string; supplier?: string | null; p?: string | null }) => {
    const u = new URLSearchParams();
    const nextTab = patch.tab !== undefined ? patch.tab : tab;
    const nextSup = patch.supplier !== undefined ? patch.supplier : supplierId;
    if (nextTab && nextTab !== 'all') u.set('tab', nextTab);
    if (nextSup) u.set('supplier', nextSup);
    if (patch.p) u.set('p', patch.p);
    const qs = u.toString();
    return `/office/products${qs ? `?${qs}` : ''}`;
  };

  return (
    <>
      <PageHeader title="Product moderation" subtitle="Check listings before they go live. Approve publishes to the storefront; reject sends the reason back to the distributor." />
      {!scope.all && scope.division.code === 'DS' && (
        <div className="mb-4">
          <Notice tone="blue">
            {dropshipSummary ? (
              <>
                Showing <b>Dropshipping</b> only. {dropshipSummary.productsTotal} dropship catalogue product(s) and {dropshipSummary.submissionsPending} pending supplier submission(s) are reviewed in{' '}
                <Link href="/office/dropship" className="font-semibold underline">Dropshipping → Products</Link> and <Link href="/office/dropship/approvals" className="font-semibold underline">Supplier approvals</Link>.
              </>
            ) : (
              <>
                Showing <b>Dropshipping</b> only. Review dropshipping products in <Link href="/office/dropship" className="font-semibold underline">Dropshipping → Products</Link>.
              </>
            )}
          </Notice>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <nav aria-label="Moderation status" className="flex flex-wrap gap-2">
          {MODERATION_TABS.map(([t, label]) => (
            <Link key={t} href={hrefFor({ tab: t, p: null })} className={cn('px-3 py-1.5 rounded-full text-sm border', tab === t ? 'bg-ink text-white border-ink font-semibold' : 'bg-white border-line hover:bg-pearl')}>
              {label} <span className="mono text-xs opacity-80">{countsRes.counts[t]}</span>
            </Link>
          ))}
        </nav>
        <form action="/office/products" className="flex items-center gap-2">
          {tab !== 'all' && <input type="hidden" name="tab" value={tab} />}
          <label htmlFor="classic-sup" className="text-sm text-muted">Supplier</label>
          <select id="classic-sup" name="supplier" defaultValue={supplierId ?? ''} className="input w-auto">
            <option value="">All suppliers ({suppliers.length})</option>
            {suppliers.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.legal_name}{x.archived_at ? ' (archived)' : ''}</option>)}
          </select>
          <button type="submit" className={actionClass('secondary', 'outline', 'sm')}>Filter</button>
        </form>
      </div>
      <div className="grid lg:grid-cols-[360px_1fr] gap-6 items-start">
        <Card title={`Queue · ${queue?.length ?? 0}`}>
          {queueError ? <div className="px-5 pb-5"><Notice tone="red">The moderation queue could not be loaded: {queueError}</Notice></div> : !queue?.length ? <EmptyState title={!scope.all && scope.division.code === 'DS' ? 'No sourced products in Dropshipping' : 'Queue is clear'} body="Matching products appear here." /> : (
            <ul className="border-t border-line divide-y divide-line max-h-[70vh] overflow-y-auto">
              {queue.map((q) => (
                <li key={q.id}>
                  <Link href={hrefFor({ p: q.id })} aria-current={q.id === sel ? 'true' : undefined}
                    className={cn('flex gap-3 px-5 py-3 border-l-[3px]', q.id === sel ? 'bg-tint border-coral-text' : 'border-transparent hover:bg-pearl')}>
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-sm line-clamp-2">{q.title}</div>
                      <div className="text-xs text-muted mono">{one(q.suppliers as unknown as { code: string } | null)?.code} · {fmtDate(q.updated_at, true)}</div>
                    </div>
                    {q.moderation_hold ? <StatusBadge status="on_hold" label="On hold" tone="amber" /> : <StatusBadge status={q.status} />}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {p ? (
          <section className="card p-6">
            <div className="flex flex-wrap justify-between gap-3">
              <div>
                <div className="mono text-xs text-muted">{sup?.code} · {sup?.legal_name} · {sup?.country}{sup?.verified ? ' · verified' : ''}</div>
                <h2 className="text-2xl font-semibold mt-1">{p.title}</h2>
                <div className="text-sm text-muted">{one(p.categories as unknown as { name: string } | null)?.name ?? 'No category'} · updated {fmtDate(p.updated_at, true)}</div>
              </div>
              <StatusBadge status={p.status} />
            </div>
            {p.moderation_hold && <div className="mt-4" data-testid="moderation-hold"><Notice tone="amber"><b>On hold:</b> {p.moderation_hold_reason ?? 'waiting for owner confirmation'}. It cannot be approved until an Admin releases the hold.</Notice></div>}
            {blocker && <div className="mt-4" data-testid="publish-blocker"><Notice tone="red"><b>Cannot be approved yet:</b> {String(blocker)}. You can review it now; approval works once this is resolved.</Notice></div>}
            {listingsOff && <div className="mt-4"><Notice tone="red">This supplier&apos;s “listings live” switch is off — approval will fail until it is turned on.</Notice></div>}
            {issues.length > 0 && <div className="mt-4"><Notice tone="amber"><b>Check:</b> {issues.join(' · ')}</Notice></div>}
            <div className="grid md:grid-cols-[260px_1fr] gap-6 mt-5">
              <div>
                {(media.length || p.image_url)
                  ? <ProductGallery images={media.length ? media.map((m) => ({ url: m.url, alt: null })) : [{ url: p.image_url!, alt: null }]} title={p.title} framed={false} />
                  : <p className="text-sm text-muted" data-testid="no-photo">No photo uploaded</p>}
              </div>
              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold mb-2">Price tiers{tiers[0] ? <span className="ml-2 text-xs font-normal text-muted">entered in {tiers[0].currency}</span> : null}</h3>
                  {tiers.length ? (
                    <table className="w-full text-sm"><tbody>
                      {tiers.map((t, i) => <tr key={t.min_qty} className="border-b border-line"><td className="py-1.5">{t.min_qty.toLocaleString()}{tiers[i + 1] ? `–${(tiers[i + 1].min_qty - 1).toLocaleString()}` : '+'} {p.unit}</td><td className="py-1.5 text-right"><Money cents={t.unit_price_cents} currency={t.currency} /></td></tr>)}
                    </tbody></table>
                  ) : <p className="text-sm text-bad">No tiers</p>}
                </div>
                <dl className="grid grid-cols-2 gap-2 text-sm">
                  {[['Product Id', p.external_id], ['MOQ', `${p.moq} ${p.unit}`], ['Lead time', p.lead_time_days ? `${p.lead_time_days} days` : '—'], ['Incoterm', p.incoterm], ['Origin', im?.origin_country ? String(im.origin_country).trim() : p.origin_country], ['HS code', <HsCode key="hs" code={p.hs_code} status={p.hs_code_status} source={p.hs_code_source} note={p.hs_code_note} />],
                    ['Weight & box', im?.weight_g && im?.box_l_cm && im?.box_w_cm && im?.box_h_cm ? `${im.weight_g} g · ${im.box_l_cm} × ${im.box_w_cm} × ${im.box_h_cm} cm` : (p.net_weight || p.colour_box_mm ? `${p.net_weight ?? '—'} / ${p.colour_box_mm ?? '—'} (legacy)` : '—')],
                    ['Shipping flags', [im?.has_battery && 'Battery', im?.has_liquid && 'Liquid', im?.has_magnet && 'Magnet', im?.has_powder && 'Powder', im?.is_fragile && 'Fragile'].filter(Boolean).join(', ') || 'None'],
                    ['Flags', [p.octopus_dropship && 'Octopus Dropship', p.ready_to_ship && 'Ready to ship'].filter(Boolean).join(', ') || '—']]
                    .map(([l, v]) => <div key={l as string}><dt className="text-muted">{l}</dt><dd className="font-medium">{v || '—'}</dd></div>)}
                </dl>
                <div className="flex flex-wrap gap-1">
                  {((p.product_tags ?? []) as { tags: { name: string } | { name: string }[] | null }[]).map((t, i) => <span key={i} className="text-xs rounded-full bg-tint text-coral-text px-2 py-0.5 font-semibold">{one(t.tags)?.name}</span>)}
                  {((p.product_certificates ?? []) as { certificates: { name: string; status: string } | { name: string; status: string }[] | null }[]).map((c, i) => { const x = one(c.certificates); return <span key={`c${i}`} className="text-xs rounded-full bg-ok-bg text-ok px-2 py-0.5 font-semibold">{x?.name} · {x?.status}</span>; })}
                </div>
              </div>
            </div>
            <div className="mt-5">
              <h3 className="font-semibold mb-1">Description</h3>
              <p className="text-sm whitespace-pre-line">{p.description || <span className="text-muted">—</span>}</p>
            </div>
            {((p.product_specs ?? []) as { name: string; value: string; sort: number }[]).length > 0 && (
              <div className="mt-4">
                <h3 className="font-semibold mb-1">Specifications</h3>
                <dl className="grid sm:grid-cols-2 gap-x-6 text-sm">
                  {((p.product_specs ?? []) as { name: string; value: string; sort: number }[]).sort((a, b) => a.sort - b.sort).map((s) => <div key={s.name} className="flex justify-between border-b border-line py-1"><dt className="text-muted">{s.name}</dt><dd>{s.value}</dd></div>)}
                </dl>
              </div>
            )}
            <div className="mt-4 rounded-[10px] bg-pearl p-4 text-sm">
              <div className="text-xs text-muted">Search preview</div>
              <div className="text-coral-text font-semibold">{p.seo_title || p.title}</div>
              <div className="text-muted">{p.seo_description || '—'}</div>
              {tiers[0] && <div className="text-xs text-muted mt-1">From {money(lowest.unit_price_cents, lowest.currency)} / {p.unit}{lowestPlatform != null ? ` · storefront ≈ ${money(lowestPlatform, cx.currency)} (converted)` : ''}</div>}
            </div>
            {(acts?.startReview || acts?.reject || acts?.approve) && (
              <div className="border-t border-line mt-6 pt-5 flex flex-wrap gap-3 justify-end">
                {acts.startReview && <RunButton className={actionClass('verify', 'outline')} action={moderateProduct.bind(null, p.id, 'in_review', '')}><ShieldCheck className="act-i" aria-hidden="true" />Start review</RunButton>}
                {acts.reject && <ReasonButton action={moderateProduct.bind(null, p.id, 'rejected')} label={<><CircleX className="act-i" aria-hidden="true" />Reject</>} title="Reject listing" placeholder="Reason (sent to the distributor)" className={actionClass('destructive', 'outline')} danger confirmLabel="Reject" />}
                {acts.approve && <RunButton className={actionClass('publish', 'solid')} action={moderateProduct.bind(null, p.id, 'live', '')} confirm="Publish this listing to the storefront?"><CloudUpload className="act-i" aria-hidden="true" />Approve &amp; publish</RunButton>}
              </div>
            )}
          </section>
        ) : <Card><EmptyState title="Select a product" /></Card>}
      </div>
    </>
  );
}

export default function Moderation(props: Parameters<typeof ModerationContent>[0]) {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading…</div>}>
      <ModerationContent {...props} />
    </Suspense>
  );
}
