import { Suspense } from 'react';
import type { Metadata } from 'next';
import { Skeleton } from '@octopus/ui/components/states';
import { activateMyDropship } from '@/lib/dropship';
import { countryName, getShopFrameData, loadDropshipCatalogCards, loadSectionItems, resolveCategory } from '../_lib/loaders';
import type { DropshipCardModel } from '../_lib/cards';
import { DropshipView } from './_components/dropship-view';

export const metadata: Metadata = { title: 'Dropshipping products', robots: { index: false, follow: false } };

type SP = Promise<{ category?: string }>;

/**
 * ODS T4 · /shop/dropship.
 * Open access: when Dropship v2 UI is ON and the customer has not yet visited Dropshipping (and isn't paused/closed),
 * visiting /shop/dropship activates Dropship self-serve immediately and displays the catalogue with landed costs.
 * Without v2 UI (Live flag off) or when paused/closed, only public dropship titles/images are shown (no prices).
 */
export default function ShopDropshipPage({ searchParams }: { searchParams: SP }) {
  return (
    <div className="mx-auto w-full max-w-ods-content px-ods-pad-page py-6">
      <Suspense fallback={<Skeleton lines={8} label="Loading dropshipping products" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Content({ searchParams }: { searchParams: SP }) {
  const [sp, { viewer }] = await Promise.all([searchParams, getShopFrameData()]);
  let hasAccess = viewer.dropshipAccess;
  if (viewer.dropshipV2 && !hasAccess && !viewer.dropshipPausedOrClosed) {
    const act = await activateMyDropship();
    if (act.ok) hasAccess = true;
  }
  let items: DropshipCardModel[] = [];
  let total = 0;
  let error = false;
  try {
    if (hasAccess && !viewer.dropshipAccess) {
      const cat = sp.category ? await resolveCategory(sp.category) : null;
      const r = await loadDropshipCatalogCards({ country: viewer.country, category: cat?.name ?? null, requestHref: viewer.dropshipRequestHref, limit: 48 });
      items = r.items;
      total = r.total;
    } else {
      const r = await loadSectionItems('dropship', { category: sp.category ?? null, limit: 48 });
      items = r.items.filter((m): m is DropshipCardModel => m.kind === 'dropship');
      total = r.total;
    }
  } catch {
    error = true;
  }
  return (
    <DropshipView
      hasAccess={hasAccess}
      requestHref={viewer.dropshipRequestHref}
      countryName={hasAccess ? countryName(viewer.country) : undefined}
      items={items}
      total={total}
      error={error}
    />
  );
}
