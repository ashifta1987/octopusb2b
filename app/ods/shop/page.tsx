import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ServiceSectionBoundary } from '@octopus/ui/components/service-section-boundary';
import { buttonClass } from '@octopus/ui/styles';
import { Skeleton } from '@octopus/ui/components/states';
import {
  getShopFrameData,
  getStockedShopCategories,
  loadSectionItems,
  resolveCategory,
} from './_lib/loaders';
import { categoryProductsHref, seeAllHref, SHOP_SECTIONS } from './_lib/sections';
import { CategoryFilterLinks } from './_components/category-filter-links';
import { ShopHomeContextBar } from './_components/shop-home-context-bar';
import {
  ShopHomeRfqBand,
  ShopHomeServiceBanner,
  ShopHomeShelf,
  type ShelfSectionKey,
} from './_components/shop-home-sections';
import './_components/shop-home-v2.css';

/**
 * Authenticated Shop Home (/shop), rewritten here by proxy.ts when ODS is enabled.
 * Order (brief + owner rules):
 *  1. Utility header (in layout.tsx)
 *  2. Quiet one-line context bar (company name + quiet verified status; no greeting hero or KYC prompt)
 *  3. Page heading (one h1 + one line of supporting copy + secondary button to full catalogue)
 *  4. Server-filtered category filter links (only categories with live product count > 0)
 *  5. Sourcing products grid (16 cards, 4 across desktop / 2 across mobile, first content above the fold)
 *  6. MOQ pools shelf (4 cards)
 *  7. Dropshipping shelf (4 cards)
 *  8. Turnkey projects shelf (4 cards)
 *  9. Make My Brand (service banner, not product cards)
 * 10. Warehouse (3PL) (service banner, not product cards)
 * 11. RFQ catch-all band (navy gradient)
 * 12. Footer (in layout.tsx)
 */
export const metadata: Metadata = { title: { absolute: 'Shop · Octopus B2B' } };

const SHELVES: readonly { key: ShelfSectionKey; order: number; limit: number }[] = [
  { key: 'sourcing', order: 1, limit: 16 },
  { key: 'pools', order: 2, limit: 4 },
  { key: 'dropship', order: 3, limit: 4 },
  { key: 'turnkey', order: 4, limit: 4 },
];

type SP = Promise<Record<string, string | string[] | undefined>>;

export default function ShopMainPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<MainFallback />}>
      <Main searchParams={searchParams} />
    </Suspense>
  );
}

function MainFallback() {
  return (
    <div data-testid="shop-main" className="shop-home-v2 flex min-w-0 flex-col">
      <div className="border-b border-ods-line bg-ods-surface">
        <div className="mx-auto flex min-h-[38px] max-w-ods-content items-center justify-between gap-3 px-ods-pad-page py-1.5 ods-tablet:h-[56px]">
          <Skeleton className="h-4 w-40" label="Loading shop" />
          <Skeleton silent className="h-5 w-28 rounded-ods-pill" />
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-ods-content min-w-0 flex-col gap-4 px-ods-pad-page pt-3 pb-6 ods-tablet:gap-6 ods-tablet:py-6">
        <div className="flex flex-col gap-2 ods-tablet:flex-row ods-tablet:items-center ods-tablet:justify-between">
          <div className="flex flex-col gap-1.5">
            <Skeleton silent className="h-7 w-56" />
            <Skeleton silent className="h-4 w-72 max-w-full" />
          </div>
          <Skeleton silent className="h-11 w-44 rounded-ods-control" />
        </div>
        <div className="flex gap-2">
          <Skeleton silent className="h-11 w-32 rounded-ods-pill" />
          <Skeleton silent className="h-11 w-28 rounded-ods-pill" />
          <Skeleton silent className="h-11 w-28 rounded-ods-pill" />
        </div>
        {SHELVES.map(({ key, order }) => (
          <ShopHomeShelf
            key={key}
            service={key}
            order={order}
            status="loading"
            category={null}
            canAct={false}
          />
        ))}
      </div>
    </div>
  );
}

async function Main({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const slug = typeof sp.category === 'string' ? sp.category : null;
  const [frame, stockedCategories, category] = await Promise.all([
    getShopFrameData(),
    getStockedShopCategories(),
    resolveCategory(slug),
  ]);
  const cat = category ? { slug: category.slug, name: category.name } : null;
  const v = frame.viewer;
  const fullCatalogueHref = cat ? categoryProductsHref(cat.slug) : '/shop/products';

  return (
    <div data-testid="shop-main" className="shop-home-v2 flex min-w-0 flex-col">
      <ShopHomeContextBar orgName={v.orgName} verified={v.verified} />

      <div className="mx-auto flex w-full max-w-ods-content min-w-0 flex-col gap-3 px-ods-pad-page pt-2.5 pb-6 ods-tablet:gap-5 ods-tablet:py-6">
        <div className="flex flex-col gap-1 ods-tablet:flex-row ods-tablet:items-center ods-tablet:justify-between ods-tablet:gap-4">
          <div className="flex min-w-0 items-center justify-between gap-2 ods-tablet:block">
            <div className="min-w-0">
              <h1 className="m-0 text-[20px] leading-tight font-bold text-ods-navy ods-tablet:text-ods-h1">
                {cat ? cat.name : 'Shop wholesale products'}
              </h1>
              <p className="m-0 mt-0.5 hidden text-ods-small text-ods-slate ods-tablet:block ods-tablet:text-ods-body">
                Order directly from Octopus across verified factories, MOQ pools, dropshipping and turnkey lines.
              </p>
            </div>
            <div className="shrink-0 ods-tablet:hidden">
              <Link
                href={fullCatalogueHref}
                data-testid="browse-full-catalogue-mobile"
                className={buttonClass('secondary', 'sm')}
              >
                All products
              </Link>
            </div>
          </div>
          <p className="m-0 text-[13px] leading-snug text-ods-slate ods-tablet:hidden">
            Verified Chinese factories, sold directly by Octopus.
          </p>
          <div className="hidden shrink-0 ods-tablet:block">
            <Link
              href={fullCatalogueHref}
              data-testid="browse-full-catalogue"
              className={buttonClass('secondary', 'md')}
            >
              Browse full catalogue
            </Link>
          </div>
        </div>

        <CategoryFilterLinks
          categories={stockedCategories.map((c) => ({ slug: c.slug, name: c.name }))}
          selectedSlug={cat?.slug ?? null}
        />

        {SHELVES.map(({ key, order, limit }) => {
          const meta = SHOP_SECTIONS[key];
          return (
            <ServiceSectionBoundary
              key={`${key}-${cat?.slug ?? 'all'}`}
              service={key}
              id={meta.anchor}
              title={meta.title}
              explainer={meta.explainer}
              seeAllHref={seeAllHref(key, cat?.slug)}
              seeAllLabel={meta.seeAllLabel}
            >
              <Suspense
                fallback={
                  <ShopHomeShelf
                    service={key}
                    order={order}
                    status="loading"
                    category={cat}
                    canAct={v.canAct}
                  />
                }
              >
                <ShelfSection
                  service={key}
                  order={order}
                  limit={limit}
                  category={cat}
                  canAct={v.canAct}
                />
              </Suspense>
            </ServiceSectionBoundary>
          );
        })}

        <ShopHomeServiceBanner service="brand" order={5} />
        <ShopHomeServiceBanner service="3pl" order={6} />

        <ShopHomeRfqBand />
      </div>
    </div>
  );
}

async function ShelfSection({
  service,
  order,
  limit,
  category,
  canAct,
}: {
  service: ShelfSectionKey;
  order: number;
  limit: number;
  category: { slug: string; name: string } | null;
  canAct: boolean;
}) {
  const res = await loadSectionItems(service, {
    category: category?.slug ?? null,
    limit,
  }).catch(() => null);

  if (!res) {
    return (
      <ShopHomeShelf
        service={service}
        order={order}
        status="error"
        category={category}
        canAct={canAct}
      />
    );
  }

  return (
    <ShopHomeShelf
      service={service}
      order={order}
      status="ready"
      items={res.items}
      category={category}
      canAct={canAct}
    />
  );
}
