import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getSiteContent, type Category } from '@/lib/content';
import { getCategoryCounts } from '@/components/store/data';
import { isStocked } from '@/lib/category-stock';
import { OdsCatalogSkeleton, OdsCatalogView, type CatalogSP } from '../../_components/catalog-view';

type Params = Promise<{ slug: string[] }>;

function resolve(categories: Category[], slugs: string[]): Category | null {
  let parent: string | null = null;
  let cur: Category | null = null;
  for (const s of slugs) {
    cur = categories.find((c) => c.parent_id === parent && c.slug === decodeURIComponent(s)) ?? null;
    if (!cur) return null;
    parent = cur.id;
  }
  return cur;
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const [{ categories }, counts] = await Promise.all([getSiteContent(), getCategoryCounts()]);
  const cat = resolve(categories, slug);
  if (!cat) return { title: 'Category not found', robots: { index: false } };
  return {
    ...(isStocked(categories, counts, cat.id) ? {} : { robots: { index: false, follow: true } }),
    title: `${cat.name} — wholesale${cat.hs_code ? ` (HS ${cat.hs_code})` : ''}`,
    description: `Buy ${cat.name.toLowerCase()} wholesale from verified suppliers. Tiered pricing, MOQ and lead times on every listing.`,
    alternates: { canonical: `/c/${slug.join('/')}` },
  };
}

/** `/c/[...slug]` — ODS category listing. */
export default function OdsCategoryPage({ params, searchParams }: { params: Params; searchParams: Promise<CatalogSP> }) {
  return (
    <Suspense fallback={<OdsCatalogSkeleton />}>
      <Content params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ params, searchParams }: { params: Params; searchParams: Promise<CatalogSP> }) {
  const [{ slug }, sp, { categories }] = await Promise.all([params, searchParams, getSiteContent()]);
  const cat = resolve(categories, slug);
  if (!cat) notFound();
  return <OdsCatalogView basePath={`/c/${slug.join('/')}`} category={cat} sp={sp} placement="category_banner" />;
}
