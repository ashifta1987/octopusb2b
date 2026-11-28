import { Suspense } from 'react';
import type { Metadata } from 'next';
import { OdsCatalogSkeleton, OdsCatalogView, type CatalogSP } from '../_components/catalog-view';

export const metadata: Metadata = {
  title: 'All products',
  description: 'Browse wholesale industrial supplies with tiered pricing, MOQ, certifications and verified suppliers.',
  alternates: { canonical: '/products' },
};

/** `/products` — ODS catalogue listing. */
export default function OdsProductsPage({ searchParams }: { searchParams: Promise<CatalogSP> }) {
  return (
    <Suspense fallback={<OdsCatalogSkeleton />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: Promise<CatalogSP> }) {
  const sp = await searchParams;
  return <OdsCatalogView basePath="/products" category={null} sp={sp} placement="category_banner" />;
}
