import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import {
  addToQuoteList,
  recordView,
  submitDropshipProductRequest,
  submitSample,
  submitPrivatePoolRequest,
  submitShopRfq,
} from '@/app/shop/actions';
import { getShopActor, loadProductPage, loadProductRow } from '../_lib/data';
import { ProductPageView } from './_components/product-view';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';
import { ProductPageError, ProductPageSkeleton } from './_components/product-states';
import { loadSimilarProducts } from './actions';
import { cartAdd, quoteAdd } from '../../cart/actions';

type Params = Promise<{ slug: string }>;
type SP = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const p = await loadProductRow(slug).catch(() => null);
  // The public /p/… page is canonical & indexed; the signed-in Shop copy points canonical there and stays noindex.
  return {
    title: p?.title ?? 'Product not found',
    alternates: { canonical: `/p/${slug}` },
    robots: { index: false, follow: false },
  };
}

export default function ShopProductPage({ params, searchParams }: { params: Params; searchParams: SP }) {
  return (
    <Suspense fallback={<ProductPageSkeleton />}>
      <Content params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ params, searchParams }: { params: Params; searchParams: SP }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const actor = await getShopActor();
  let product: Awaited<ReturnType<typeof loadProductPage>>;
  try {
    product = await loadProductPage(slug, { mode: 'shop' });
  } catch {
    return <ProductPageError retryHref={`/shop/products/${encodeURIComponent(slug)}`} />;
  }
  if (!product) notFound();
  const q = Number(Array.isArray(sp.qty) ? sp.qty[0] : sp.qty);
  const openRaw = Array.isArray(sp.open) ? sp.open[0] : sp.open;
  const openPathInitial =
    openRaw && ['rfq', 'pool', 'sample', 'brand', 'dropship'].includes(openRaw)
      ? (openRaw as 'rfq' | 'pool' | 'sample' | 'brand' | 'dropship')
      : null;

  return (
    <ProductPageView
      product={product}
      actor={actor}
      submitRfq={submitShopRfq}
      submitSample={submitSample}
      submitDropship={submitDropshipProductRequest}
      submitPrivatePool={actor.privateDropship ? submitPrivatePoolRequest : undefined}
      addToCart={addToQuoteList}
      quoteAdd={quoteAdd}
      cartAdd={cartAdd}
      loadSimilar={loadSimilarProducts}
      onView={recordView}
      initialQuantity={Number.isInteger(q) && q > 0 ? q : undefined}
      openQuote={sp.quote === '1'}
      openPathInitial={openPathInitial}
      estimatePanel={
        <Suspense fallback={null}>
          <CalculatorEmbedLoader
            code="C"
            title="Estimate"
            initialInputs={{ product_id: product.id, qty: product.moq, currency: product.currencyCode }}
          />
        </Suspense>
      }
    />
  );
}
