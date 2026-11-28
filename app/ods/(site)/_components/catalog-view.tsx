import Link from 'next/link';
import { PackageSearch, Send, X } from 'lucide-react';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { Card } from '@octopus/ui/components/card';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { ProductCardSkeleton, type ProductCardBadge } from '@octopus/ui/components/product-card';
import { Icon } from '@octopus/ui/icon';
import { isOptimizableImage } from '@octopus/ui/image-url';
import { buttonClass } from '@octopus/ui/styles';
import { odsControlClass } from '@octopus/ui/form-utils';
import { cx } from '@octopus/ui/cx';
import { categoryPath, descendantIds, type Category } from '@/lib/content';
import { toCents } from '@/lib/format';
import { stockTotals } from '@/lib/category-stock';
import { getStoreContent } from '@/components/store/currency';
import { getCategoryCounts, getTags, listProducts, PAGE_SIZE, type CardProduct, type ListFilters, type TagRef } from '@/components/store/data';
import { breadcrumbLd, JsonLd, parts } from '@/components/store/seo';
import { OdsAdSlot, type AdPlacement } from './ad-slot';
import { Container } from './blocks';
import { CatalogFilterAutoForm, CatalogFiltersSheetButton, CatalogSortSelect, CatalogSourcingCard } from './catalog-controls';

export type CatalogSP = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const many = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);
const num = (v: string) => {
  const n = Number(v);
  return v !== '' && Number.isFinite(n) && n >= 0 ? n : undefined;
};

const SORTS: [string, string][] = [
  ['best', 'Best match'],
  ['price_asc', 'Price: low to high'],
  ['price_desc', 'Price: high to low'],
  ['moq_asc', 'Lowest MOQ'],
  ['newest', 'Newest'],
];
const MOQS = [10, 50, 100, 500, 1000, 5000];
const FILTER_KEYS = ['q', 'c', 'min', 'max', 'moq', 'cert', 'ds', 'rts', 'verified', 'sort', 'pool'];

function qs(sp: CatalogSP, patch: Record<string, string | null>) {
  const u = new URLSearchParams();
  for (const k of FILTER_KEYS) many(sp[k]).forEach((v) => v && u.append(k, v));
  for (const [k, v] of Object.entries(patch)) {
    u.delete(k);
    if (v) u.set(k, v);
  }
  const s = u.toString();
  return s ? `?${s}` : '';
}

function unitSingle(unit: string) {
  if (unit === 'pcs') return 'pc';
  return unit.length > 2 && unit.endsWith('s') ? unit.slice(0, -1) : unit;
}

function cardBadges(p: CardProduct): ProductCardBadge[] {
  const out: ProductCardBadge[] = [];
  if (p.factory?.verified) out.push({ label: 'Verified supplier', tone: 'success' });
  if (p.ready_to_ship) out.push({ label: 'Ready to ship', tone: 'neutral' });
  if (p.octopus_dropship) out.push({ label: 'Dropshipping', tone: 'info' });
  if (p.tags?.some((t) => t.slug === 'customisable')) out.push({ label: 'Customisable', tone: 'neutral' });
  return out.slice(0, 3);
}

/**
 * Public ODS Catalogue view — shared by /products, /c/[...slug] and /search.
 * Reuses existing cached reads (`listProducts`, `getStoreContent`, `getTags`, `getCategoryCounts`),
 * renders ODS `<SourcingCard>` from `@octopus/ui/components/product-card`, and preserves all filters,
 * SEO breadcrumbs/JSON-LD, white-label constraints, and `pool=1` / empty-category test IDs.
 */
export async function OdsCatalogView({
  basePath,
  category,
  sp,
  placement,
  title,
}: {
  basePath: string;
  category: Category | null;
  sp: CatalogSP;
  placement: AdPlacement;
  title?: string;
}) {
  const [{ categories, blocks, ctx }, tags, counts] = await Promise.all([getStoreContent(), getTags(), getCategoryCounts()]);
  const q = one(sp.q).trim();
  const page = Math.max(1, Math.floor(num(one(sp.page)) ?? 1));
  const min = num(one(sp.min));
  const max = num(one(sp.max));
  const moq = num(one(sp.moq));
  const certs = many(sp.cert);
  const sort = SORTS.some(([k]) => k === one(sp.sort)) ? one(sp.sort) : 'best';

  const filters: ListFilters = {
    q: q || undefined,
    categoryIds: category ? descendantIds(categories, category.id) : undefined,
    minCents: min != null ? toCents(min) : undefined,
    maxCents: max != null ? toCents(max) : undefined,
    moqMax: moq,
    tagSlugs: certs.length ? certs : undefined,
    dropship: one(sp.ds) === '1',
    ready: one(sp.rts) === '1',
    verified: one(sp.verified) === '1',
    sort,
    page,
  };
  const { items, total } = await listProducts(filters);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const totals = stockTotals(categories, counts);
  const countOf = (id: string) => totals.get(id) ?? 0;

  const path = category ? categoryPath(categories, category.id) : [];
  const catHref = (c: Category) => `/c/${categoryPath(categories, c.id).map((x) => x.slug).join('/')}`;

  const crumbs = [
    { name: 'Home', href: '/' },
    { name: 'Product sourcing', href: '/services/sourcing' },
    { name: 'Products', href: '/products' },
    ...path.map((c) => ({ name: c.name, href: catHref(c) })),
    ...(basePath === '/search' ? [{ name: q ? `Search: “${q}”` : 'Search' }] : []),
  ];
  const heading = title ?? category?.name ?? (q ? `Results for “${q}”` : 'All products');
  const openPath = new Set(path.map((c) => c.id));
  const linked = categories
    .filter((c) => countOf(c.id) > 0 || openPath.has(c.id))
    .sort((a, b) => countOf(b.id) - countOf(a.id) || a.sort - b.sort);
  const chips = category ? linked.filter((c) => c.parent_id === category.id) : linked.filter((c) => c.level === 1);
  const emptyCategory = !!category && countOf(category.id) === 0;
  const certTags = tags.filter((t) => t.kind === 'certification');
  const keep = (k: string) => (basePath === '/search' ? one(sp[k]) : '');
  const [ctaTitle, ctaBody, ctaBtn] = parts(
    blocks,
    'products.cta',
    "Didn't find the right product?|Send one request and get quotes from several verified suppliers.|Request a product",
  );
  const poolMode = one(sp.pool) === '1';
  const activeCount =
    (q ? 1 : 0) +
    (min != null ? 1 : 0) +
    (max != null ? 1 : 0) +
    (moq != null ? 1 : 0) +
    certs.length +
    (filters.dropship ? 1 : 0) +
    (filters.ready ? 1 : 0) +
    (filters.verified ? 1 : 0);
  const active = activeCount > 0;
  const clearHref = basePath === '/search' ? `/search${qs({}, { q: keep('q') || null, c: keep('c') || null })}` : basePath;
  const sortHrefs = Object.fromEntries(SORTS.map(([k]) => [k, `${basePath}${qs(sp, { sort: k === 'best' ? null : k, page: null })}`]));

  const filterFormBody = (formId: string) => (
    <CatalogFilterAutoForm id={formId} action={basePath} className="flex flex-col gap-5">
      {poolMode ? <input type="hidden" name="pool" value="1" /> : null}
      {basePath === '/search' ? (
        <>
          <input type="hidden" name="q" value={q} />
          {one(sp.c) ? <input type="hidden" name="c" value={one(sp.c)} /> : null}
        </>
      ) : null}

      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-2 text-ods-label font-semibold text-ods-navy">Category</legend>
        <CategoryTree
          categories={linked}
          activePath={path.map((c) => c.id)}
          hrefFor={(c) => `${catHref(c)}${qs(sp, { q: null, c: null, page: null })}`}
          countOf={countOf}
        />
      </fieldset>

      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="mb-1 text-ods-label font-semibold text-ods-navy">Supplier</legend>
        <FilterCheck name="verified" label="Verified suppliers only" checked={!!filters.verified} />
      </fieldset>

      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="mb-1 text-ods-label font-semibold text-ods-navy">Services</legend>
        <FilterCheck name="rts" label="Ready to ship" checked={!!filters.ready} />
        <FilterCheck name="ds" label="Available for dropshipping" checked={!!filters.dropship} />
      </fieldset>

      {certTags.length > 0 ? (
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="mb-1 text-ods-label font-semibold text-ods-navy">Certifications</legend>
          {certTags.map((t: TagRef) => (
            <FilterCheck key={t.slug} name="cert" value={t.slug} label={t.name} checked={certs.includes(t.slug)} />
          ))}
        </fieldset>
      ) : null}

      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-2 text-ods-label font-semibold text-ods-navy">Price ({ctx.currency} per unit)</legend>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor={`${formId}-min`} className="sr-only">
              Minimum price
            </label>
            <input
              id={`${formId}-min`}
              name="min"
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              placeholder="Min"
              defaultValue={min ?? ''}
              className={odsControlClass('h-ods-control')}
            />
          </div>
          <div>
            <label htmlFor={`${formId}-max`} className="sr-only">
              Maximum price
            </label>
            <input
              id={`${formId}-max`}
              name="max"
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              placeholder="Max"
              defaultValue={max ?? ''}
              className={odsControlClass('h-ods-control')}
            />
          </div>
        </div>
      </fieldset>

      <div>
        <label htmlFor={`${formId}-moq`} className="mb-2 block text-ods-label font-semibold text-ods-navy">
          Max MOQ
        </label>
        <select id={`${formId}-moq`} name="moq" defaultValue={moq ?? ''} className={odsControlClass('h-ods-control')}>
          <option value="">Any</option>
          {MOQS.map((m) => (
            <option key={m} value={m}>
              {m.toLocaleString('en-US')} or less
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={buttonClass('secondary', 'sm')}>
          Apply filters
        </button>
        {active ? (
          <Link href={clearHref} className="inline-flex min-h-11 items-center text-ods-small font-semibold text-ods-info underline underline-offset-4 ods-tablet:min-h-0">
            Clear all
          </Link>
        ) : null}
      </div>
    </CatalogFilterAutoForm>
  );

  return (
    <div className="bg-ods-canvas py-6" data-testid="products-page">
      <JsonLd data={breadcrumbLd(crumbs)} />
      <Container className="flex flex-col gap-5">
        <Breadcrumbs
          items={crumbs.map((c, i, arr) =>
            i === arr.length - 1 ? { label: c.name } : { label: c.name, href: c.href },
          )}
        />

        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="m-0 text-ods-h1 font-bold text-ods-navy">{heading}</h1>
            {poolMode ? (
              <p className="m-0 mt-1 text-ods-body font-semibold text-ods-svc-pools" data-testid="pool-mode">
                Choose a product to start a group-buying pool
              </p>
            ) : null}
            <p className="m-0 mt-1 max-w-[70ch] text-ods-body text-ods-slate">
              Products from verified factories. Compare prices by quantity, request a quote, or start an MOQ pool.
            </p>
          </div>
          <Link href="/request/sourcing" className={buttonClass('primary')}>
            <Icon icon={Send} />
            <span>Request a product we don’t list</span>
          </Link>
        </header>

        <form method="get" action={basePath === '/search' ? '/search' : basePath} role="search" aria-label="Search products" className="relative">
          {poolMode ? <input type="hidden" name="pool" value="1" /> : null}
          {basePath === '/search' && one(sp.c) ? <input type="hidden" name="c" value={one(sp.c)} /> : null}
          <label htmlFor="public-products-q" className="sr-only">
            Search products
          </label>
          <span className="pointer-events-none absolute inset-y-0 start-3 flex items-center text-ods-slate">
            <Icon icon={PackageSearch} />
          </span>
          <input
            id="public-products-q"
            name="q"
            type="search"
            defaultValue={q}
            maxLength={100}
            placeholder="Search products, materials or HS codes"
            className={odsControlClass('h-ods-control ps-10')}
          />
        </form>

        {chips.length > 0 ? (
          <nav aria-label="Categories" className="-mx-ods-pad-page overflow-x-auto px-ods-pad-page">
            <ul role="list" className="m-0 flex list-none gap-2 p-0 pb-1 whitespace-nowrap">
              {category ? (
                <li>
                  <Link
                    href={path.length > 1 ? catHref(path[path.length - 2]) : '/products'}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-ods-pill border border-ods-line-strong bg-ods-surface px-4 text-ods-small font-semibold text-ods-navy no-underline hover:border-ods-navy ods-tablet:min-h-0 ods-tablet:h-[calc(var(--ods-control-h)-4px)]"
                  >
                    ← {path.length > 1 ? path[path.length - 2].name : 'All categories'}
                  </Link>
                </li>
              ) : (
                <li>
                  <span
                    aria-current="page"
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-ods-pill border border-ods-navy bg-ods-navy px-4 text-ods-small font-semibold text-white ods-tablet:min-h-0 ods-tablet:h-[calc(var(--ods-control-h)-4px)]"
                  >
                    All categories <span className="opacity-80 tabular-nums">{total}</span>
                  </span>
                </li>
              )}
              {chips.map((c) => (
                <li key={c.id}>
                  <Link
                    href={`${catHref(c)}${qs(sp, { q: null, c: null, page: null })}`}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-ods-pill border border-ods-line-strong bg-ods-surface px-4 text-ods-small font-semibold text-ods-navy no-underline hover:border-ods-navy ods-tablet:min-h-0 ods-tablet:h-[calc(var(--ods-control-h)-4px)]"
                  >
                    {c.name} <span className="text-ods-slate font-normal tabular-nums">{countOf(c.id)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}

        <div className="grid items-start gap-6 ods-desktop:grid-cols-[256px_minmax(0,1fr)]">
          <aside aria-label="Filters" className="hidden rounded-ods-card border border-ods-line bg-ods-surface p-ods-pad-card shadow-ods-card ods-desktop:sticky ods-desktop:top-20 ods-desktop:block">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="m-0 text-ods-h2 text-ods-navy">Filters</h2>
            </div>
            {filterFormBody('filters-desktop')}
          </aside>

          <section aria-labelledby="catalog-results-h" className="flex min-w-0 flex-col gap-4">
            <h2 id="catalog-results-h" className="sr-only">
              Products
            </h2>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="m-0 text-ods-body text-ods-text" role="status" aria-live="polite" data-testid="result-count">
                {total.toLocaleString('en-US')} {total === 1 ? 'product' : 'products'} · Prices in {ctx.currency} per unit
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <div className="ods-desktop:hidden">
                  <CatalogFiltersSheetButton activeCount={activeCount}>
                    {filterFormBody('filters-mobile')}
                  </CatalogFiltersSheetButton>
                </div>
                <CatalogSortSelect value={sort} options={SORTS} hrefs={sortHrefs} />
              </div>
            </div>

            {active ? (
              <div className="flex flex-wrap items-center gap-2" data-testid="active-filters">
                <Link
                  href={clearHref}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-ods-pill bg-ods-blue-tint px-3 text-ods-small font-semibold text-ods-navy underline underline-offset-4 ods-tablet:min-h-[calc(var(--ods-control-h)-8px)]"
                >
                  <Icon icon={X} size="xs" />
                  Clear filters ({activeCount})
                </Link>
              </div>
            ) : null}

            <OdsAdSlot placement={placement} />

            {items.length ? (
              <ul role="list" className="m-0 grid list-none grid-cols-1 gap-4 p-0 ods-tablet:grid-cols-2 ods-desktop:grid-cols-3" data-testid="products-grid">
                {items.map((p) => {
                  const tierMin = p.tiers.reduce<number | null>((m, t) => (m == null || t.unit_price_cents < m ? t.unit_price_cents : m), null);
                  const rawCents = p.min_price_cents ?? tierMin;
                  const fromPrice = rawCents != null && rawCents > 0 ? rawCents / 100 : null;
                  const days = p.lead_time_days;
                  const delivery = days != null && days > 0 ? `${days} days` : 'On request';
                  return (
                    <li key={p.id} className="flex min-w-0">
                      <CatalogSourcingCard
                        title={p.title}
                        href={`/p/${p.slug}`}
                        image={p.image_url ? { src: p.image_url, alt: p.title, unoptimized: !isOptimizableImage(p.image_url) } : undefined}
                        badges={cardBadges(p)}
                        showService={false}
                        fromPrice={fromPrice}
                        unit={unitSingle(p.unit)}
                        unitPlural={p.unit}
                        moq={Number(p.moq) || 1}
                        delivery={delivery}
                        quoteAction={
                          poolMode
                            ? { label: 'Start pool', href: `/pools/start?product=${p.id}` }
                            : { label: 'Request quote', href: `/request/sourcing?product=${p.id}` }
                        }
                        className="h-full w-full"
                        data-testid="product-card"
                      />
                    </li>
                  );
                })}
              </ul>
            ) : emptyCategory && !active ? (
              <Card data-testid="empty-category">
                <EmptyState
                  icon={PackageSearch}
                  title={`We don't list ${category!.name} yet`}
                  description="Tell us what you need and we'll source it from verified factories in China."
                  action={
                    <Link href={`/request/sourcing?category=${encodeURIComponent(category!.slug)}`} className={buttonClass('primary')}>
                      Request {category!.name.toLowerCase()}
                    </Link>
                  }
                />
              </Card>
            ) : (
              <Card data-testid="products-empty">
                <EmptyState
                  icon={PackageSearch}
                  title={active ? 'No products match these filters' : 'No products here yet'}
                  description={
                    active
                      ? 'Try removing a filter or widening the price range. Or tell us what you need and we will source it.'
                      : 'Tell us what you need and our team will find suppliers who can quote.'
                  }
                  action={
                    <div className="flex flex-wrap justify-center gap-2">
                      {active ? (
                        <Link href={clearHref} className={buttonClass('secondary')}>
                          Clear filters
                        </Link>
                      ) : null}
                      <Link href="/request/sourcing" className={buttonClass('primary')}>
                        Request a product
                      </Link>
                    </div>
                  }
                />
              </Card>
            )}

            {pages > 1 ? (
              <Pagination
                page={page}
                pages={pages}
                href={(p) => `${basePath}${qs(sp, { page: p > 1 ? String(p) : null })}`}
              />
            ) : null}

            <section className="flex flex-wrap items-center justify-between gap-4 rounded-ods-card bg-ods-navy px-ods-pad-card py-6 text-white">
              <div>
                <h2 className="m-0 text-ods-h2 font-bold text-white">{ctaTitle}</h2>
                <p className="m-0 mt-1 text-ods-table text-white/85">{ctaBody}</p>
              </div>
              <Link href="/request/sourcing" className={buttonClass('accent')}>
                {ctaBtn}
              </Link>
            </section>
          </section>
        </div>
      </Container>
    </div>
  );
}

function FilterCheck({ name, label, checked, value = '1' }: { name: string; label: string; checked: boolean; value?: string }) {
  const id = `cf-${name}-${value}`;
  return (
    <label htmlFor={id} className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 text-ods-table text-ods-text ods-tablet:min-h-[calc(var(--ods-control-h)-8px)]">
      <input id={id} type="checkbox" name={name} value={value} defaultChecked={checked} className="size-4 accent-ods-blue" />
      <span>{label}</span>
    </label>
  );
}

function CategoryTree({
  categories,
  activePath,
  hrefFor,
  countOf,
}: {
  categories: Category[];
  activePath: string[];
  hrefFor: (c: Category) => string;
  countOf: (id: string) => number;
}) {
  const render = (parent: string | null, depth: number): React.ReactNode => {
    const kids = categories.filter((c) => c.parent_id === parent);
    if (!kids.length) return null;
    return (
      <ul className={depth ? 'ms-3 mt-1 border-s border-ods-line ps-2 space-y-1' : 'space-y-1'}>
        {kids.map((c) => {
          const on = activePath.includes(c.id);
          const current = activePath[activePath.length - 1] === c.id;
          return (
            <li key={c.id}>
              <Link
                href={hrefFor(c)}
                aria-current={current ? 'page' : undefined}
                className={cx(
                  'flex min-h-11 items-center justify-between gap-2 text-ods-small hover:text-ods-info ods-tablet:min-h-0 ods-tablet:py-1',
                  current ? 'font-bold text-ods-info underline underline-offset-4' : on ? 'font-semibold text-ods-navy' : 'text-ods-text',
                )}
              >
                <span>{c.name}</span>
                <span className="text-xs text-ods-slate tabular-nums">{countOf(c.id)}</span>
              </Link>
              {on ? render(c.id, depth + 1) : null}
            </li>
          );
        })}
      </ul>
    );
  };
  return <>{render(null, 0)}</>;
}

function Pagination({ page, pages, href }: { page: number; pages: number; href: (p: number) => string }) {
  const nums = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages));
  const list = [...nums].sort((a, b) => a - b);
  return (
    <nav aria-label="Pagination" className="flex flex-wrap items-center justify-center gap-2 pt-2" data-testid="pagination">
      {page > 1 ? (
        <Link href={href(page - 1)} rel="prev" className={buttonClass('secondary', 'sm')}>
          Previous
        </Link>
      ) : (
        <span className={buttonClass('secondary', 'sm')} aria-disabled="true">
          Previous
        </span>
      )}
      {list.map((p, i) => (
        <span key={p} className="flex items-center gap-2">
          {i > 0 && p - list[i - 1] > 1 ? <span aria-hidden>…</span> : null}
          {p === page ? (
            <span aria-current="page" className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-ods-control bg-ods-navy px-3 text-ods-label font-semibold text-white ods-tablet:min-h-[calc(var(--ods-control-h)-8px)] ods-tablet:min-w-9">
              {p}
            </span>
          ) : (
            <Link href={href(p)} aria-label={`Page ${p}`} className={buttonClass('secondary', 'sm')}>
              {p}
            </Link>
          )}
        </span>
      ))}
      {page < pages ? (
        <Link href={href(page + 1)} rel="next" className={buttonClass('secondary', 'sm')}>
          Next
        </Link>
      ) : (
        <span className={buttonClass('secondary', 'sm')} aria-disabled="true">
          Next
        </span>
      )}
    </nav>
  );
}

export function OdsCatalogSkeleton() {
  return (
    <div className="bg-ods-canvas py-6" aria-busy="true" aria-label="Loading products">
      <Container className="flex flex-col gap-5">
        <Skeleton className="h-4 w-48" />
        <Skeleton silent className="h-9 w-72" />
        <div className="grid gap-6 ods-desktop:grid-cols-[256px_minmax(0,1fr)]">
          <Skeleton silent className="hidden h-[480px] rounded-ods-card ods-desktop:block" />
          <div className="grid grid-cols-1 gap-4 ods-tablet:grid-cols-2 ods-desktop:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <ProductCardSkeleton key={i} silent={i > 0} />
            ))}
          </div>
        </div>
      </Container>
    </div>
  );
}
