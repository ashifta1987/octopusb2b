'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { CSSProperties, ReactNode } from 'react';
import {
  ArrowRight,
  Box,
  ClipboardCheck,
  FileText,
  Package,
  PackageCheck,
  PackageSearch,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Tag,
  type LucideIcon,
} from 'lucide-react';
import { cx } from '@octopus/ui/cx';
import { buttonClass } from '@octopus/ui/styles';
import { Icon, ODS_SERVICE_ICONS } from '@octopus/ui/icon';
import { EmptyState, ErrorState, Skeleton } from '@octopus/ui/components/states';
import type { ShopCardModel } from '../_lib/cards';
import { seeAllHref, SHOP_PATHS, SHOP_SECTIONS } from '../_lib/sections';
import {
  ShopHomeDropshipCard,
  ShopHomePoolCard,
  ShopHomeSourcingCard,
  ShopHomeTurnkeyCard,
} from './shop-home-cards';

export type ShelfSectionKey = 'sourcing' | 'pools' | 'dropship' | 'turnkey';

const SHELF_EXPLAINERS: Record<ShelfSectionKey, string> = {
  sourcing: 'Order through Octopus from Octopus Verified Factories. Ask for a quote; unit prices drop at higher quantities.',
  pools: 'Pool orders with other buyers to hit factory minimums and unlock bulk pricing.',
  dropship: 'Ready stock dispatched under your brand with no minimum order.',
  turnkey: 'Complete product lines managed by Octopus from specification and samples to QC and shipping.',
};

const EMPTY_COPY: Record<ShelfSectionKey, { unfilteredTitle: string; unfilteredDesc: string; ctaLabel: string; ctaHref: string }> = {
  sourcing: {
    unfilteredTitle: 'No products listed yet',
    unfilteredDesc: 'Tell us what you are looking for and Octopus will source it for you.',
    ctaLabel: 'Request a product',
    ctaHref: SHOP_PATHS.requestProduct,
  },
  pools: {
    unfilteredTitle: 'No open MOQ pools right now',
    unfilteredDesc: 'Browse sourcing products and start an MOQ pool from any product page.',
    ctaLabel: 'Browse sourcing products',
    ctaHref: '/shop/products',
  },
  dropship: {
    unfilteredTitle: 'No dropshipping products in this shelf yet',
    unfilteredDesc: 'Explore Dropshipping to view available stock, routes and store integrations.',
    ctaLabel: 'Explore Dropshipping',
    ctaHref: '/shop/dropship',
  },
  turnkey: {
    unfilteredTitle: 'No turnkey projects listed yet',
    unfilteredDesc: 'Describe your product line and Octopus will prepare a custom project plan.',
    ctaLabel: 'Start your own project',
    ctaHref: '/shop/turnkey/own/start',
  },
};

export type ShopHomeShelfProps = {
  service: ShelfSectionKey;
  order: number;
  status: 'ready' | 'loading' | 'error';
  items?: ShopCardModel[];
  category: { slug: string; name: string } | null;
  canAct: boolean;
  demo?: boolean;
};

/**
 * Product shelf section for /shop:
 * - No product counts in headings or anywhere on the page.
 * - Sourcing renders 2-across on mobile (390px) and 4-across on desktop (1440px).
 * - Other product shelves render 1-across on mobile, 2-across on tablet, 4-across on desktop.
 * - Every empty state holds at least one link or button.
 */
export function ShopHomeShelf({
  service,
  order,
  status,
  items = [],
  category,
  canAct,
  demo,
}: ShopHomeShelfProps) {
  const router = useRouter();
  const meta = SHOP_SECTIONS[service];
  const headingId = `${meta.anchor}-heading`;
  const vars = { '--svc-c': `var(--svc-${service})`, '--svc-t': `var(--svc-${service}-tint)` } as CSSProperties;
  const filtered = meta.byCategory && category !== null;
  const emptyMeta = EMPTY_COPY[service];

  const gridClass =
    service === 'sourcing'
      ? 'm-0 grid list-none grid-cols-2 gap-2.5 p-0 ods-tablet:grid-cols-3 ods-tablet:gap-4 ods-desktop:grid-cols-4'
      : 'm-0 grid list-none grid-cols-1 gap-3 p-0 ods-tablet:grid-cols-2 ods-tablet:gap-4 ods-desktop:grid-cols-4';

  const compactHeader = service === 'sourcing';

  let body: ReactNode;
  if (status === 'error') {
    body = (
      <div className="rounded-ods-card bg-ods-surface">
        <ErrorState
          headingLevel={3}
          title={`We couldn\u2019t load ${meta.title.toLowerCase()}.`}
          description="Everything else on the page is unaffected. Try again in a moment."
          onRetry={() => {
            if (!demo) router.refresh();
          }}
        />
      </div>
    );
  } else if (status === 'loading') {
    body = (
      <div className={gridClass} aria-busy="true">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className={cx(
              'flex flex-col gap-3 rounded-ods-card border border-ods-line bg-ods-surface p-3 ods-tablet:p-4',
              i > 1 && 'hidden ods-tablet:flex',
            )}
          >
            <Skeleton silent className="aspect-square w-full" />
            <Skeleton silent className="h-4 w-4/5" />
            <Skeleton silent lines={3} />
            <Skeleton silent className="h-11 w-full" />
          </div>
        ))}
        <span role="status" className="sr-only">
          Loading {meta.title}
        </span>
      </div>
    );
  } else if (items.length === 0) {
    body = (
      <div className="rounded-ods-card bg-ods-surface" data-testid="empty-state">
        <EmptyState
          icon={PackageSearch}
          headingLevel={3}
          title={filtered ? `No ${meta.title.toLowerCase()} in ${category.name} yet` : emptyMeta.unfilteredTitle}
          description={filtered ? 'Clear the category filter to view all available items, or browse the full section.' : emptyMeta.unfilteredDesc}
          action={
            filtered ? (
              <div className="flex flex-wrap justify-center gap-2">
                <Link href="/shop" scroll={false} className={buttonClass('primary', 'md')}>
                  Show all categories
                </Link>
                <Link href={emptyMeta.ctaHref} className={buttonClass('secondary', 'md')}>
                  {emptyMeta.ctaLabel}
                </Link>
              </div>
            ) : (
              <Link href={emptyMeta.ctaHref} className={buttonClass('secondary', 'md')}>
                {emptyMeta.ctaLabel}
              </Link>
            )
          }
        />
      </div>
    );
  } else {
    body = (
      <div role="region" aria-label={`${meta.title} items`}>
        <ul role="list" className={gridClass}>
          {items.map((item) => (
            <li key={item.id} className="min-w-0">
              {item.kind === 'sourcing' ? (
                <ShopHomeSourcingCard model={item} canAct={canAct} demo={demo} />
              ) : item.kind === 'pools' ? (
                <ShopHomePoolCard model={item} />
              ) : item.kind === 'dropship' ? (
                <ShopHomeDropshipCard model={item} />
              ) : item.kind === 'turnkey' ? (
                <ShopHomeTurnkeyCard model={item} />
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <section
      id={meta.anchor}
      aria-labelledby={headingId}
      data-testid="service-section"
      data-service={service}
      data-order={order}
      data-category={category?.slug ?? 'all'}
      style={vars}
      className={cx(
        'flex min-w-0 scroll-mt-24 flex-col rounded-ods-card border border-ods-line border-s-[6px] border-s-(color:--svc-c) bg-(color:--svc-t)',
        compactHeader ? 'gap-2.5 p-3 ods-tablet:gap-4 ods-tablet:p-ods-pad-card' : 'gap-4 p-4 ods-tablet:p-ods-pad-card',
      )}
    >
      <div className={cx('flex items-center justify-between gap-x-2 gap-y-1.5', !compactHeader && 'flex-wrap')}>
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-grid size-8 shrink-0 place-items-center rounded-ods-control bg-(color:--svc-c) text-white ods-tablet:size-[calc(var(--ods-control-h)-4px)]"
          >
            <Icon icon={ODS_SERVICE_ICONS[service]} size={compactHeader ? 'md' : 'lg'} />
          </span>
          <div className="min-w-0">
            <h2 id={headingId} className="m-0 text-[18px] leading-tight font-bold text-ods-navy ods-tablet:text-ods-h2">
              {meta.title}
            </h2>
            <p className="m-0 mt-0.5 hidden text-ods-small text-ods-slate ods-tablet:block">
              {SHELF_EXPLAINERS[service]}
            </p>
          </div>
        </div>

        <Link
          href={seeAllHref(service, category?.slug)}
          className="inline-flex min-h-[44px] min-w-[24px] shrink-0 items-center gap-1 text-ods-label font-bold whitespace-nowrap text-(color:--svc-c) underline-offset-4 hover:underline"
        >
          {compactHeader ? (
            <span>
              See all<span className="sr-only ods-tablet:not-sr-only"> sourcing products</span>
            </span>
          ) : (
            <span>{meta.seeAllLabel}</span>
          )}
          <Icon icon={ArrowRight} size="sm" className="rtl:-scale-x-100" />
        </Link>
      </div>

      {!compactHeader ? (
        <p className="m-0 text-ods-small text-ods-slate ods-tablet:hidden">{SHELF_EXPLAINERS[service]}</p>
      ) : null}

      {category && !meta.byCategory ? (
        <p className="m-0 text-ods-small text-ods-slate">Shown across all categories.</p>
      ) : null}

      {body}
    </section>
  );
}

type BannerCapability = { icon: LucideIcon; title: string; detail: string };

const BRAND_CAPABILITIES: BannerCapability[] = [
  { icon: Tag, title: 'Pad or silk print', detail: 'Your logo printed directly on the product surface.' },
  { icon: ShieldCheck, title: 'Laser engraving', detail: 'A permanent mark cut into metal, wood or hard plastic.' },
  { icon: Box, title: 'Branded colour box', detail: 'Retail packaging printed with your artwork and product details.' },
  { icon: FileText, title: 'Inserts and manuals', detail: 'Thank-you cards, warranty cards and user manuals in your name.' },
];

const WAREHOUSE_CAPABILITIES: BannerCapability[] = [
  { icon: Package, title: 'Storage in our Foshan warehouse', detail: 'Pallet and shelf storage tracked inside your account.' },
  { icon: ClipboardCheck, title: 'Receiving and quality check', detail: 'Cartons counted and inspected on arrival at Foshan.' },
  { icon: PackageCheck, title: 'Pick, pack and dispatch', detail: 'Orders picked, packed and dispatched on your chosen carrier.' },
  { icon: RotateCcw, title: 'Returns handling', detail: 'Returned parcels inspected and restocked into your inventory.' },
];

export type BannerKind = 'brand' | '3pl';

/**
 * Service banner for Make My Brand and Warehouse (3PL):
 * - Not built from product cards.
 * - Eyebrow, h2, paragraph, right white CTA card (primary button + secondary link),
 *   and 4 plain icon-and-text capability items below a divider (no prices, no minimums, no per-item CTAs).
 */
export function ShopHomeServiceBanner({
  service,
  order,
}: {
  service: BannerKind;
  order: number;
}) {
  const isBrand = service === 'brand';
  const meta = SHOP_SECTIONS[service];
  const headingId = `${meta.anchor}-heading`;
  const vars = { '--svc-c': `var(--svc-${service})`, '--svc-t': `var(--svc-${service}-tint)` } as CSSProperties;
  const capabilities = isBrand ? BRAND_CAPABILITIES : WAREHOUSE_CAPABILITIES;

  return (
    <section
      id={meta.anchor}
      aria-labelledby={headingId}
      data-testid="service-section"
      data-service={service}
      data-order={order}
      style={vars}
      className="flex min-w-0 scroll-mt-24 flex-col gap-5 rounded-ods-card border border-ods-line border-s-[6px] border-s-(color:--svc-c) bg-(color:--svc-t) p-4 ods-tablet:p-ods-pad-card"
    >
      <div className="grid gap-5 ods-tablet:grid-cols-[minmax(0,1fr)_320px] ods-tablet:items-center">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="inline-grid size-9 shrink-0 place-items-center rounded-ods-control bg-(color:--svc-c) text-white"
            >
              <Icon icon={isBrand ? Sparkles : Package} size="md" />
            </span>
            <span className="shop-label text-[11px] font-semibold tracking-[0.08em] uppercase text-(color:--svc-c)">
              {isBrand ? 'Add-on service' : 'Logistics service'}
            </span>
          </div>

          <h2 id={headingId} className="m-0 text-ods-h2 text-ods-navy">
            {meta.title}
          </h2>

          <p className="m-0 max-w-[66ch] text-ods-body text-ods-text">
            {isBrand
              ? 'Apply custom logos, retail colour boxes and branded inserts to any sourcing or dropshipping order. Octopus prepares your artwork proof and pre-production sample with your quote before production begins.'
              : 'Store your bulk stock in our Foshan warehouse and dispatch replenishment pallets or direct-to-customer shipments as you sell. Storage and fulfilment rates are confirmed on the quote.'}
          </p>
        </div>

        <div className="flex flex-col gap-2.5 rounded-ods-card border border-ods-line bg-ods-surface p-4 shadow-ods-card">
          <p className="m-0 text-ods-small font-medium text-ods-slate">
            {isBrand
              ? 'Attached to your order · Proof approved first'
              : 'Foshan warehouse · Rates confirmed on the quote'}
          </p>
          <Link
            href={isBrand ? '/request/brand' : '/shop/warehouse?quote=storage'}
            className={buttonClass('primary', 'md', true)}
          >
            {isBrand ? 'Start a brand project' : 'Request warehouse quote'}
          </Link>
          <Link
            href={isBrand ? '/shop/brand' : '/shop/warehouse'}
            className="inline-flex min-h-[44px] min-w-[24px] items-center justify-center gap-1 rounded-ods-control text-ods-label font-semibold text-ods-blue underline underline-offset-4 hover:text-ods-navy"
          >
            <span>{isBrand ? 'See branding options' : 'See warehouse services'}</span>
            <Icon icon={ArrowRight} size="xs" className="rtl:-scale-x-100" />
          </Link>
        </div>
      </div>

      <ul
        role="list"
        className="m-0 grid list-none grid-cols-1 gap-3 border-t border-black/10 pt-4 p-0 ods-tablet:grid-cols-2 ods-desktop:grid-cols-4"
      >
        {capabilities.map((cap) => (
          <li key={cap.title} className="flex items-start gap-2.5 rounded-ods-control bg-white/70 p-3">
            <span
              aria-hidden="true"
              className="inline-grid size-8 shrink-0 place-items-center rounded-ods-control bg-ods-surface text-(color:--svc-c)"
            >
              <Icon icon={cap.icon} size="sm" />
            </span>
            <div className="min-w-0">
              <h3 className="m-0 text-ods-table font-semibold text-ods-navy">{cap.title}</h3>
              <p className="m-0 mt-0.5 text-ods-small text-ods-slate">{cap.detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Navy gradient RFQ catch-all band at the bottom of /shop.
 * Uses data-surface="dark" so focus rings inside switch to amber (#F59E0B).
 */
export function ShopHomeRfqBand() {
  return (
    <section
      aria-labelledby="request-heading"
      data-surface="dark"
      data-testid="request-product"
      className="flex flex-col gap-4 rounded-ods-card bg-linear-to-br from-ods-navy to-ods-navy-hover p-ods-pad-card text-white shadow-ods-card ods-tablet:flex-row ods-tablet:items-center ods-tablet:justify-between ods-tablet:p-8"
    >
      <div className="min-w-0">
        <p className="shop-label m-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ods-teal">
          Custom sourcing
        </p>
        <h2 id="request-heading" className="m-0 mt-1 text-ods-h2 text-white">
          Not in the catalogue? We will find it.
        </h2>
        <p className="m-0 mt-1.5 max-w-[65ch] text-ods-body text-white/85">
          Send us a product link, photo, quantity or target price. Octopus sources directly from verified factories and prepares your quote.
        </p>
      </div>
      <Link
        href={SHOP_PATHS.requestProduct}
        prefetch={false}
        className={`${buttonClass('accent', 'md')} shrink-0 self-start ods-tablet:self-center`}
      >
        <Icon icon={Send} />
        <span>Request a product</span>
      </Link>
    </section>
  );
}
