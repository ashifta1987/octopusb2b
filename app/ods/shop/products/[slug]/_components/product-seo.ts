import { SITE_URL } from '@/components/store/seo';
import type { PriceTier } from '../../_lib/price';
import type { ProductQuestion } from '../../_lib/types';

export type ProductSeoInput = {
  slug: string;
  id: string;
  title: string;
  description: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  imageUrls: string[];
  categoryPathNames: string[];
  moq: number;
  unit: string;
  currencyCode: string;
  incoterm: string | null;
  tiers: PriceTier[];
  specs: { name: string; value: string }[];
  brandName?: string;
};

/** Build SEO meta description guaranteed to cite "from US$ X.XX" when priced and keep factory/supplier private. */
export function buildProductMetaDescription(p: ProductSeoInput): string {
  if (p.seoDescription && /from\s+(US\$|USD|\$)/i.test(p.seoDescription)) {
    return p.seoDescription.slice(0, 155);
  }
  const positive = p.tiers.filter((t) => t.unitCents > 0);
  const lowCents = positive.length ? Math.min(...positive.map((t) => t.unitCents)) : null;
  const term = p.incoterm ?? 'FOB';
  const curPrefix = p.currencyCode === 'USD' ? 'US$' : p.currencyCode;
  const pricePhrase = lowCents != null ? `from ${curPrefix} ${(lowCents / 100).toFixed(2)} per ${p.unit}` : 'price on request';
  const base = `${p.title} direct from verified China factory (${term} China), ${pricePhrase}, MOQ ${p.moq.toLocaleString('en-US')}. Request bulk RFQ, MOQ pool or sample.`;
  return base.length <= 155 ? base : `${base.slice(0, 152).trimEnd()}...`;
}

/**
 * Schema.org Product JSON-LD with per-band Offers (priceSpecification + eligibleQuantity), ZERO reviews or ratings (§9.1, §9.3 #7/#10).
 */
export function buildProductJsonLd(p: ProductSeoInput) {
  const materialSpec = p.specs.find((s) => /\bmaterial\b/i.test(s.name))?.value;
  const sortedTiers = [...p.tiers].filter((t) => t.unitCents > 0).sort((a, b) => a.minQty - b.minQty);
  const offers = sortedTiers.map((tier, idx) => {
    const next = sortedTiers[idx + 1];
    const priceStr = (tier.unitCents / 100).toFixed(2);
    return {
      '@type': 'Offer',
      url: `${SITE_URL}/p/${p.slug}`,
      price: priceStr,
      priceCurrency: p.currencyCode || 'USD',
      availability: 'https://schema.org/InStock',
      eligibleQuantity: {
        '@type': 'QuantitativeValue',
        minValue: tier.minQty,
        ...(next ? { maxValue: next.minQty - 1 } : {}),
        unitText: p.unit,
      },
      priceSpecification: {
        '@type': 'UnitPriceSpecification',
        price: priceStr,
        priceCurrency: p.currencyCode || 'USD',
        referenceQuantity: {
          '@type': 'QuantitativeValue',
          value: 1,
          unitText: p.unit,
        },
        ...(tier.minQty ? { eligibleQuantity: { '@type': 'QuantitativeValue', minValue: tier.minQty, unitText: p.unit } } : {}),
      },
      seller: { '@type': 'Organization', name: p.brandName ?? 'Octopus B2B' },
    };
  });

  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: p.title,
    description: p.description ?? buildProductMetaDescription(p),
    sku: p.slug,
    url: `${SITE_URL}/p/${p.slug}`,
    image: p.imageUrls.length ? p.imageUrls : undefined,
    category: p.categoryPathNames.join(' > ') || undefined,
    material: materialSpec || undefined,
    brand: { '@type': 'Brand', name: p.brandName ?? 'Octopus B2B' },
    offers: offers.length ? offers : undefined,
  };
}

/** Schema.org BreadcrumbList JSON-LD matching page navigation hierarchy. */
export function buildBreadcrumbJsonLd(items: { name: string; href: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: item.href.startsWith('http') ? item.href : `${SITE_URL}${item.href}`,
    })),
  };
}

/** Schema.org FAQPage JSON-LD marking up the exact visible FAQ items only (§9.1). */
export function buildFaqJsonLd(questions: readonly ProductQuestion[]) {
  if (!questions.length) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: questions.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.a,
      },
    })),
  };
}
