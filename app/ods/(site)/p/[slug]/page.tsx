import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Skeleton } from '@octopus/ui/components/states';
import { submitDropshipProductRequest, submitSample, submitShopRfq } from '@/app/shop/actions';
import { JsonLd } from '@/components/store/seo';
import { Container } from '../../_components/blocks';
import { getPublicProductActor, loadProductPage, loadProductRow } from '../../../shop/products/_lib/data';
import { ProductPageView } from '../../../shop/products/[slug]/_components/product-view';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';
import { OG_DEFAULT } from '@/lib/og';
import {
  buildBreadcrumbJsonLd,
  buildFaqJsonLd,
  buildProductJsonLd,
  buildProductMetaDescription,
} from '../../../shop/products/[slug]/_components/product-seo';

type Params = Promise<{ slug: string }>;
type SP = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const p = await loadProductRow(slug).catch(() => null);
  if (!p) return { title: 'Product not found', robots: { index: false } };
  const title = p.seoTitle ?? p.title;
  const description = buildProductMetaDescription({
    slug: p.slug,
    id: p.id,
    title: p.title,
    description: p.description,
    seoTitle: p.seoTitle,
    seoDescription: p.seoDescription,
    imageUrls: p.images.map((i) => i.url),
    categoryPathNames: [],
    moq: p.moq,
    unit: p.unit,
    currencyCode: p.currencyCode,
    incoterm: p.incoterm,
    tiers: p.tiers,
    specs: p.specs,
  });
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: `/p/${p.slug}` },
    openGraph: {
      title,
      description,
      type: 'website',
      url: `/p/${p.slug}`,
      images: p.images[0]?.url ? [p.images[0].url] : [OG_DEFAULT],
    },
  };
}

/** `/p/[slug]` — Public SEO product sourcing page reusing the unified buyer product page & 5 request workflows. */
export default function OdsPublicProductPage({ params, searchParams }: { params: Params; searchParams: SP }) {
  return (
    <Suspense fallback={<ProductSkeleton />}>
      <Content params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ params, searchParams }: { params: Params; searchParams: SP }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const [product, actor] = await Promise.all([
    loadProductPage(slug, { mode: 'public' }),
    getPublicProductActor(),
  ]);
  if (!product) notFound();

  const categoryNames = product.breadcrumbs.slice(2, -1).map((b) => b.label);
  const seoInput = {
    slug: product.slug,
    id: product.id,
    title: product.title,
    description: product.description,
    imageUrls: product.images.map((i) => i.src),
    categoryPathNames: categoryNames,
    moq: product.moq,
    unit: product.unit,
    currencyCode: product.currencyCode,
    incoterm: product.incoterm,
    tiers: product.tiers,
    specs: product.specs,
  };
  const productLd = buildProductJsonLd(seoInput);
  const breadcrumbLd = buildBreadcrumbJsonLd(
    product.breadcrumbs.map((b) => ({ name: b.label, href: b.href ?? `/p/${product.slug}` })),
  );
  const faqLd = buildFaqJsonLd(product.questions);

  const q = Number(Array.isArray(sp.qty) ? sp.qty[0] : sp.qty);
  const openRaw = Array.isArray(sp.open) ? sp.open[0] : sp.open;
  const openPathInitial =
    openRaw && ['rfq', 'pool', 'sample', 'brand', 'dropship'].includes(openRaw)
      ? (openRaw as 'rfq' | 'pool' | 'sample' | 'brand' | 'dropship')
      : null;

  return (
    <>
      <JsonLd data={productLd} />
      <JsonLd data={breadcrumbLd} />
      {faqLd ? <JsonLd data={faqLd} /> : null}
      <ProductPageView
        product={product}
        actor={actor}
        submitRfq={submitShopRfq}
        submitSample={submitSample}
        submitDropship={submitDropshipProductRequest}
        initialQuantity={Number.isInteger(q) && q > 0 ? q : undefined}
        openQuote={sp.quote === '1'}
        openPathInitial={openPathInitial}
        estimatePanel={
          <Suspense fallback={null}>
            <CalculatorEmbedLoader
              code="C"
              title="Estimate"
              loginHref={`/login?next=${encodeURIComponent(`/p/${product.slug}`)}`}
              initialInputs={{ product_id: product.id, qty: product.moq, currency: product.currencyCode }}
            />
          </Suspense>
        }
      />
    </>
  );
}

function ProductSkeleton() {
  return (
    <div className="bg-white py-8" aria-busy="true" aria-label="Loading product">
      <Container className="flex flex-col gap-6">
        <Skeleton className="h-4 w-64" />
        <div className="grid gap-10 lg:grid-cols-2">
          <Skeleton silent className="aspect-square rounded-[16px]" />
          <div className="flex flex-col gap-4">
            <Skeleton silent className="h-10 w-4/5" />
            <Skeleton silent className="h-[460px] rounded-[16px]" />
          </div>
        </div>
      </Container>
    </div>
  );
}
