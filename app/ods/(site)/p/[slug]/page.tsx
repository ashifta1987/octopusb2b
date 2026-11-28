import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BadgeCheck, Box, Check, FileText, Layers, Package, Sparkles, Truck, Users } from 'lucide-react';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { Card } from '@octopus/ui/components/card';
import { Icon } from '@octopus/ui/icon';
import { Skeleton } from '@octopus/ui/components/states';
import { type ProductCardBadge } from '@octopus/ui/components/product-card';
import { isOptimizableImage } from '@octopus/ui/image-url';
import { buttonClass } from '@octopus/ui/styles';
import { cx } from '@octopus/ui/cx';
import { categoryPath, block } from '@/lib/content';
import { getStoreContent } from '@/components/store/currency';
import { COUNTRY_NAMES, fmtDate, money } from '@/lib/format';
import { cartonQty } from '@/lib/qty';
import { factoryLabel } from '@/lib/factory-label';
import { isDropshipV2UiEnabled } from '@/lib/dropship';
import { getMoreFromFactory, getProduct, getRecommendations, getServices, listOpenPools, type CardProduct, type Factory } from '@/components/store/data';
import { breadcrumbLd, JsonLd, parts, SITE_URL } from '@/components/store/seo';
import { Countdown } from '@/components/store/pools/countdown';
import { poolSettings } from '@/components/store/pools/shared';
import { safeSpecs } from '../../../shop/products/_lib/white-label';
import { OdsAdSlot } from '../../_components/ad-slot';
import { Container } from '../../_components/blocks';
import { CatalogSourcingCard } from '../../_components/catalog-controls';
import { OdsPublicPriceCalculator } from './_components/price-calculator';
import { OdsPublicGallery } from './_components/product-gallery';

type Params = Promise<{ slug: string }>;

const SERVICE_CTA: Record<string, string> = {
  sourcing: 'Request quote',
  sample: 'Request sample',
  qc: 'Book QC inspection',
  certification: 'Request certification',
  dropship: 'Request dropship',
};

function unitSingle(unit: string) {
  if (unit === 'pcs') return 'pc';
  return unit.length > 2 && unit.endsWith('s') ? unit.slice(0, -1) : unit;
}

function fmtQty(n: number, unit: string) {
  return `${n.toLocaleString('en-US')} ${unit}`;
}

function cardBadges(p: CardProduct): ProductCardBadge[] {
  const out: ProductCardBadge[] = [];
  if (p.factory?.verified) out.push({ label: 'Verified supplier', tone: 'success' });
  if (p.ready_to_ship) out.push({ label: 'Ready to ship', tone: 'neutral' });
  return out.slice(0, 3);
}

const factoryLine = (f: Factory) => factoryLabel(f);

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const p = await getProduct(slug);
  if (!p) return { title: 'Product not found', robots: { index: false } };
  const title = p.seo_title ?? p.title;
  const description = p.seo_description ?? p.description?.slice(0, 160) ?? undefined;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: `/p/${p.slug}` },
    openGraph: { title, description, type: 'website', url: `/p/${p.slug}`, images: p.image_url ? [p.image_url] : undefined },
  };
}

/** `/p/[slug]` — ODS public product detail page following Shop_ProductPage patterns + full white-label/SEO guarantees. */
export default function OdsPublicProductPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<ProductSkeleton />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: Params }) {
  const { slug } = await params;
  const p = await getProduct(slug);
  if (!p) notFound();

  const [{ categories, company, blocks, settings }, services, recs, more, dropshipLive] = await Promise.all([
    getStoreContent(),
    getServices(),
    getRecommendations(p.id, p.category_id),
    getMoreFromFactory(p.id),
    isDropshipV2UiEnabled(),
  ]);

  const verified = !!p.factory?.verified;
  const path = categoryPath(categories, p.category_id);
  const ldCrumbs = [
    { name: 'Home', href: '/' },
    { name: 'Product sourcing', href: '/services/sourcing' },
    { name: 'Products', href: '/products' },
    ...path.map((c, i) => ({ name: c.name, href: `/c/${path.slice(0, i + 1).map((x) => x.slug).join('/')}` })),
    { name: p.title, href: `/p/${p.slug}` },
  ];

  const u = unitSingle(p.unit);
  const wa = company?.whatsapp
    ? `https://wa.me/${company.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(`Hello Octopus B2B, I have a question about ${p.title} (${SITE_URL}/p/${p.slug})`)}`
    : null;
  const certTags = p.tags.filter((t) => t.kind === 'certification');
  const origin = p.origin_country ? (COUNTRY_NAMES[p.origin_country] ?? p.origin_country) : null;
  const prices = p.tiers.map((t) => t.unit_price_cents);
  const [shipT, shipA, shipB] = parts(blocks, 'product.shipping', 'Shipping and customs|Quotes include Incoterm, port and lead time.|');
  const images = p.media.length ? p.media : p.image_url ? [{ url: p.image_url, alt: p.title }] : [];

  const productLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: p.title,
    description: p.description ?? undefined,
    sku: p.id,
    url: `${SITE_URL}/p/${p.slug}`,
    image: images.length ? images.map((i) => i.url) : undefined,
    category: path.map((c) => c.name).join(' > ') || undefined,
    brand: { '@type': 'Brand', name: company?.brand ?? 'Octopus B2B' },
    countryOfOrigin: p.origin_country ?? undefined,
    offers: prices.length
      ? {
          '@type': 'AggregateOffer',
          priceCurrency: p.currency,
          lowPrice: (Math.min(...prices) / 100).toFixed(2),
          highPrice: (Math.max(...prices) / 100).toFixed(2),
          offerCount: p.tiers.length,
          availability: 'https://schema.org/InStock',
          url: `${SITE_URL}/p/${p.slug}`,
          eligibleQuantity: { '@type': 'QuantitativeValue', minValue: p.moq, unitText: p.unit },
          seller: { '@type': 'Organization', name: company?.brand ?? 'Octopus B2B' },
        }
      : undefined,
  };

  const facts: [string, string][] = [
    ['Minimum order', fmtQty(p.moq, p.unit)],
    ['Lead time', p.lead_time_days ? `${p.lead_time_days} days` : 'On request'],
    ['Incoterm', p.incoterm ?? 'On request'],
    ['Ships from', origin ?? '—'],
    ['HS code', p.hs_code ? (p.hs_code_indicative ? `${p.hs_code} (indicative)` : p.hs_code) : '—'],
    ['Unit', p.unit],
  ];

  const poolsOn = settings.pool_enabled !== false;
  const rfqFee = services.rfq?.priceCents ? { priceCents: services.rfq.priceCents, currency: services.rfq.currency } : null;
  const ways = [
    {
      key: 'way-bulk',
      icon: Box,
      tint: 'bg-ods-svc-sourcing-tint text-ods-svc-sourcing',
      title: 'Order through Sourcing',
      body: 'Tell us the quantity and your country. We send a quote in US dollars from this verified factory.',
      note: rfqFee ? <>Request fee <b className="text-ods-navy">{money(rfqFee.priceCents, rfqFee.currency)}</b></> : undefined,
      cta: 'Request a quote',
      href: `/request/sourcing?product=${p.id}`,
      primary: true,
    },
    ...(poolsOn
      ? [
          {
            key: 'way-pool',
            icon: Users,
            tint: 'bg-ods-svc-pools-tint text-ods-svc-pools',
            title: 'Share the factory minimum',
            body: 'Start an MOQ pool and let other buyers join, so you only pay for your share.',
            note: 'Refund if the pool does not fill',
            cta: 'Start a pool',
            href: `/pools/start?product=${p.id}`,
          },
        ]
      : []),
    ...(verified
      ? [
          {
            key: 'way-brand',
            icon: Sparkles,
            tint: 'bg-ods-svc-brand-tint text-ods-svc-brand',
            title: 'Put your brand on it',
            body: 'Your logo on the product and its box, made by this verified factory. We store the stock and ship it.',
            note: 'Free to request · quote before you pay',
            cta: 'Start a brand project',
            href: `/request/brand?product=${p.id}`,
          },
        ]
      : []),
    dropshipLive
      ? {
          key: 'way-dropship',
          icon: Truck,
          tint: 'bg-ods-svc-dropship-tint text-ods-svc-dropship',
          title: 'Dropship it',
          body: 'We ship each order to your customer under your packing slip. You hold no stock.',
          note: 'Costs per country in your dropship catalogue',
          cta: 'Dropship this product',
          href: `/request/dropship?product=${p.id}`,
        }
      : {
          key: 'way-dropship',
          icon: Truck,
          tint: 'bg-ods-svc-dropship-tint text-ods-svc-dropship',
          soon: true,
          title: 'Dropship it',
          body: 'We will ship each order to your customer under your packing slip. You hold no stock.',
          note: 'Coming soon',
          cta: 'Join the launch list',
          href: `/request/dropship?product=${p.id}`,
        },
    {
      key: 'way-3pl',
      icon: Package,
      tint: 'bg-ods-svc-3pl-tint text-ods-svc-3pl',
      title: 'Store it near your buyers',
      body: 'Send your stock to the Octopus warehouse. We pick, pack and ship each order from there.',
      note: 'Free to request · rates in your quote',
      cta: 'Get a 3PL quote',
      href: '/3pl/apply',
    },
  ];

  return (
    <div className="bg-ods-canvas py-6" data-testid="product-page">
      <JsonLd data={productLd} />
      <JsonLd data={breadcrumbLd(ldCrumbs)} />

      <Container className="flex flex-col gap-8">
        <Breadcrumbs
          items={ldCrumbs.map((c, i, arr) =>
            i === arr.length - 1 ? { label: c.name } : { label: c.name, href: c.href },
          )}
        />

        <div className="grid items-start gap-8 ods-desktop:grid-cols-2" data-testid="product-top">
          <div className="flex min-w-0 flex-col gap-4">
            <OdsPublicGallery images={images} title={p.title} />
            <Card title="Key facts" headingLevel={2}>
              <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-4">
                {facts.map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-ods-small text-ods-slate">{k}</dt>
                    <dd className="m-0 text-ods-body font-semibold text-ods-navy">{v}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          </div>

          <div className="flex min-w-0 flex-col gap-4 ods-desktop:sticky ods-desktop:top-20">
            <div className="flex flex-wrap gap-2">
              {p.octopus_dropship ? (
                <span className="inline-flex items-center rounded-ods-pill bg-ods-info-tint px-2.5 py-0.5 text-ods-small font-semibold text-ods-info">
                  Available for dropshipping
                </span>
              ) : null}
              {p.ready_to_ship ? (
                <span className="inline-flex items-center rounded-ods-pill bg-ods-success-tint px-2.5 py-0.5 text-ods-small font-semibold text-ods-success">
                  Ready to ship
                </span>
              ) : null}
            </div>

            <div>
              <div className="flex flex-wrap gap-x-4 text-ods-small text-ods-slate tabular-nums">
                {p.hs_code ? <span>HS {p.hs_code}</span> : null}
                {p.origin_country ? <span>Origin: {p.origin_country}</span> : null}
                {p.lead_time_days ? <span>Lead time: {p.lead_time_days} days</span> : null}
              </div>
              <h1 className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy">{p.title}</h1>
            </div>

            {p.factory ? (
              <div className="flex flex-col gap-1.5 rounded-ods-control border border-ods-line bg-ods-surface p-3.5" data-testid="factory-line">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    data-testid="verified-badge"
                    className={cx(
                      'inline-flex items-center gap-1 rounded-ods-pill px-2.5 py-0.5 text-ods-small font-semibold',
                      p.factory.verified ? 'bg-ods-success-tint text-ods-success' : 'bg-ods-canvas text-ods-slate',
                    )}
                  >
                    <Icon icon={BadgeCheck} size="xs" />
                    {p.factory.verified ? 'Verified factory' : 'Factory'}
                  </span>
                  <span className="text-ods-table font-medium text-ods-navy">{factoryLine(p.factory)}</span>
                </div>
                {p.factory.verified ? (
                  <p className="m-0 text-ods-small text-ods-slate">Octopus checked this factory: licence, site visit, QC record</p>
                ) : null}
              </div>
            ) : null}

            {certTags.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 text-ods-small">
                <span className="text-ods-slate">Certifications</span>
                {certTags.map((t) => (
                  <span
                    key={t.slug}
                    className="inline-flex items-center gap-1 rounded-ods-pill bg-ods-success-tint px-2.5 py-0.5 font-semibold text-ods-success"
                  >
                    <Icon icon={Check} size="xs" />
                    {t.name}
                  </span>
                ))}
              </div>
            ) : null}

            <OdsPublicPriceCalculator
              productId={p.id}
              tiers={p.tiers}
              currency={p.currency}
              feeCurrency={services.rfq?.currency ?? p.currency}
              unit={p.unit}
              unitOne={u}
              moq={p.moq}
              orderMultiple={cartonQty(p.qty_per_carton)}
              incoterm={p.incoterm}
              rfqFee={services.rfq?.priceCents ?? null}
              sampleFee={services.sample?.priceCents ?? null}
              whatsapp={wa}
            />

            <Suspense fallback={null}>
              <OdsProductPoolCard productId={p.id} moq={p.moq} unit={p.unit} />
            </Suspense>
          </div>
        </div>

        <section aria-labelledby="ways-h" data-testid="product-ways">
          <p className="m-0 text-ods-small font-bold tracking-wide text-ods-info uppercase">Octopus Sourcing</p>
          <h2 id="ways-h" className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy">
            What would you like to do with this product?
          </h2>
          <p className="m-0 mt-1 max-w-[680px] text-ods-body text-ods-slate">
            Each choice opens a request with this product already filled in. Every request gets a reference number you can follow in My account.
          </p>
          <ul className="m-0 mt-5 grid list-none gap-4 p-0 ods-tablet:grid-cols-2 ods-desktop:grid-cols-3">
            {ways.map((a) => (
              <li key={a.key} className="flex min-w-0" data-testid={a.key}>
                <Card className={cx('flex w-full flex-col', a.primary && 'border-2 border-ods-blue')}>
                  <div className="flex items-start justify-between gap-2">
                    <span aria-hidden="true" className={cx('grid size-10 place-items-center rounded-ods-control', a.tint)}>
                      <Icon icon={a.icon} />
                    </span>
                    {a.soon ? (
                      <span className="rounded-ods-pill bg-ods-warning-tint px-2.5 py-0.5 text-ods-small font-semibold text-ods-warning">
                        Coming soon
                      </span>
                    ) : null}
                  </div>
                  <h3 className="m-0 mt-3 text-ods-h2 font-bold text-ods-navy">{a.title}</h3>
                  <p className="m-0 mt-1 flex-1 text-ods-table text-ods-slate">{a.body}</p>
                  {a.note ? <p className="m-0 mt-2 text-ods-small text-ods-slate">{a.note}</p> : null}
                  <div className="mt-4">
                    <Link href={a.href} className={buttonClass(a.primary ? 'primary' : 'secondary', 'md', true)}>
                      {a.cta}
                    </Link>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </section>

        <section className="grid items-start gap-6 ods-desktop:grid-cols-[1.4fr_1fr]" aria-labelledby="addons-h">
          <div>
            <p className="m-0 text-ods-small font-bold tracking-wide text-ods-info uppercase">Add-ons</p>
            <h2 id="addons-h" className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy">
              Services for this product
            </h2>
            <Card bodyClassName="p-0" className="mt-4">
              <ul className="m-0 list-none divide-y divide-ods-line p-0">
                {(['sample', 'qc', 'certification'] as const).map((code) => {
                  const sv = services[code];
                  const [, title, body] = parts(blocks, `product.service.${code}`, `${code}|${sv?.name ?? code}|${sv?.description ?? ''}|`);
                  return (
                    <li key={code} className="flex flex-col justify-between gap-3 p-ods-pad-card ods-tablet:flex-row ods-tablet:items-center">
                      <div>
                        <div className="text-ods-body font-bold text-ods-navy">{title}</div>
                        <p className="m-0 mt-0.5 text-ods-small text-ods-slate">
                          {body}
                          {sv?.priceCents ? (
                            <>
                              {' '}
                              Fee <b className="text-ods-navy">{money(sv.priceCents, sv.currency)}</b>.
                            </>
                          ) : null}
                        </p>
                      </div>
                      <Link href={`/request/${code}?product=${p.id}`} className={buttonClass('secondary', 'sm')}>
                        {SERVICE_CTA[code]}
                        <span className="sr-only"> for {p.title}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Card>
          </div>

          <aside aria-labelledby="pay-h" data-testid="how-you-pay" className="rounded-ods-card border border-ods-line bg-ods-blue-tint p-ods-pad-card">
            <span aria-hidden="true" className="grid size-10 place-items-center rounded-ods-control bg-ods-surface text-ods-blue">
              <Icon icon={FileText} />
            </span>
            <h2 id="pay-h" className="m-0 mt-3 text-ods-h2 font-bold text-ods-navy">
              How you pay
            </h2>
            <p className="m-0 mt-1.5 text-ods-table text-ods-text">
              Prices in US dollars, paid from your Octopus wallet. Top up by bank transfer — no card payments.
            </p>
            <ul className="mt-3 flex flex-col gap-2 text-ods-small text-ods-text">
              <li className="flex items-start gap-2">
                <Icon icon={Check} size="sm" className="mt-0.5 shrink-0 text-ods-success" />
                Top up your wallet in My account › Wallet and invoices
              </li>
              <li className="flex items-start gap-2">
                <Icon icon={Check} size="sm" className="mt-0.5 shrink-0 text-ods-success" />
                Your wallet reference and our bank details are shown there
              </li>
            </ul>
            <Link href="/account/wallet" className="mt-3 inline-flex min-h-11 items-center font-semibold text-ods-info underline underline-offset-4 ods-tablet:min-h-0">
              Open my wallet →
            </Link>
          </aside>
        </section>

        <div className="grid items-start gap-6 ods-desktop:grid-cols-[1.6fr_1fr]">
          <div className="flex min-w-0 flex-col gap-6">
            <Card title="Specifications" headingLevel={2} bodyClassName={safeSpecs(p.specs).length ? 'p-0' : undefined}>
              {safeSpecs(p.specs).length ? (
                <div className="overflow-x-auto" role="region" aria-label="Specifications" tabIndex={0}>
                  <table className="w-full border-collapse text-ods-table">
                    <tbody>
                      {safeSpecs(p.specs).map((s) => (
                        <tr key={s.name} className="border-t border-ods-line first:border-t-0">
                          <th scope="row" className="w-[40%] px-ods-pad-card py-2.5 text-start font-normal text-ods-slate">
                            {s.name}
                          </th>
                          <td className="px-ods-pad-card py-2.5 text-ods-text">{s.value}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="m-0 text-ods-table text-ods-slate">No specifications listed yet. Ask for details in your RFQ.</p>
              )}
            </Card>

            {p.description ? (
              <Card title="Description" headingLevel={2}>
                <p className="m-0 whitespace-pre-line text-ods-body leading-relaxed text-ods-text">{p.description}</p>
              </Card>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            <Card title="Certificates" headingLevel={2}>
              {p.certificates.length ? (
                <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
                  {p.certificates.map((c) => (
                    <li key={c.id} className="rounded-ods-control border border-ods-line p-3">
                      <div className="text-ods-table font-semibold text-ods-navy">{c.name}</div>
                      <div className="text-ods-small text-ods-slate">
                        {[c.issuer, c.expires_at && `valid to ${fmtDate(c.expires_at)}`].filter(Boolean).join(' · ')}
                      </div>
                      <div className={cx('mt-0.5 text-ods-small font-semibold', c.status === 'verified' ? 'text-ods-success' : 'text-ods-warning')}>
                        {c.status === 'verified'
                          ? 'Verified by Octopus B2B'
                          : c.status === 'expiring'
                            ? 'Expiring soon'
                            : 'Supplier-provided, not yet checked'}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="m-0 text-ods-table text-ods-slate">No certificates on file yet.</p>
              )}
              <p className="m-0 mt-3 text-ods-small text-ods-slate">
                Need a certificate for your market?{' '}
                <Link href={`/request/certification?product=${p.id}`} className="font-semibold text-ods-blue underline underline-offset-4">
                  Request certification
                </Link>
                . Certificates are the manufacturer&apos;s documents; check they cover your import requirements.
              </p>
            </Card>

            {p.factory ? (
              <Card>
                <div className="flex items-center gap-3">
                  <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-full bg-ods-blue-tint text-ods-blue">
                    <Icon icon={Layers} />
                  </span>
                  <div>
                    <div className="font-semibold text-ods-navy">{factoryLine(p.factory)}</div>
                    <div className="mt-1">
                      <span
                        className={cx(
                          'inline-flex items-center gap-1 rounded-ods-pill px-2 py-0.5 text-ods-small font-semibold',
                          p.factory.verified ? 'bg-ods-success-tint text-ods-success' : 'bg-ods-canvas text-ods-slate',
                        )}
                      >
                        {p.factory.verified ? 'Verified' : 'Factory'}
                      </span>
                    </div>
                  </div>
                </div>
                <p className="m-0 mt-3 text-ods-small text-ods-slate">All messages and orders go through Octopus B2B.</p>
                {more.length > 0 ? (
                  <a href="#more-factory" className={cx(buttonClass('secondary', 'sm', true), 'mt-3')}>
                    More from this factory
                  </a>
                ) : null}
              </Card>
            ) : null}

            <Card title={shipT} headingLevel={2}>
              {shipA ? <p className="m-0 text-ods-small text-ods-slate">{shipA}</p> : null}
              {shipB ? <p className="m-0 mt-2 text-ods-small text-ods-slate">{shipB}</p> : null}
            </Card>
          </div>
        </div>

        <OdsAdSlot placement="product_side" />

        {more.length > 0 ? (
          <section id="more-factory" aria-labelledby="more-h" data-testid="more-factory">
            <p className="m-0 text-ods-small font-bold tracking-wide text-ods-info uppercase">
              Same {p.factory?.verified ? 'verified ' : ''}factory
            </p>
            <h2 id="more-h" className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy">
              More from this factory
            </h2>
            <ul className="m-0 mt-5 grid list-none gap-4 p-0 ods-tablet:grid-cols-3">
              {more.map((m) => {
                const rawLow = m.tiers.length ? Math.min(...m.tiers.map((t) => t.unit_price_cents)) : m.min_price_cents;
                const low = rawLow != null && rawLow > 0 ? rawLow / 100 : null;
                return (
                  <li key={m.id} className="flex min-w-0">
                    <CatalogSourcingCard
                      title={m.title}
                      href={`/p/${m.slug}`}
                      image={m.image_url ? { src: m.image_url, alt: m.title, unoptimized: !isOptimizableImage(m.image_url) } : undefined}
                      badges={cardBadges(m)}
                      showService={false}
                      fromPrice={low}
                      unit={unitSingle(m.unit)}
                      unitPlural={m.unit}
                      moq={Number(m.moq) || 1}
                      delivery={m.lead_time_days ? `${m.lead_time_days} days` : 'On request'}
                      quoteAction={{ label: 'Request quote', href: `/request/sourcing?product=${m.id}` }}
                      className="h-full w-full"
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <section aria-labelledby="rec-h">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 id="rec-h" className="m-0 text-ods-h1 font-bold text-ods-navy">
                Recommended products
              </h2>
              <p className="m-0 mt-1 text-ods-table text-ods-slate">
                {block(blocks, 'product.recommended.subtitle', `Often sourced together · Prices in ${p.currency}`)}
              </p>
            </div>
            <Link
              href={path.length ? `/c/${path.map((c) => c.slug).join('/')}` : '/products'}
              className="inline-flex min-h-11 items-center font-semibold text-ods-info underline underline-offset-4 ods-tablet:min-h-0"
            >
              View all products →
            </Link>
          </div>
          {recs.length ? (
            <ul className="m-0 grid list-none gap-4 p-0 ods-tablet:grid-cols-2 ods-desktop:grid-cols-3">
              {recs.slice(0, 6).map((r) => {
                const rawLow = r.tiers.length ? Math.min(...r.tiers.map((t) => t.unit_price_cents)) : r.min_price_cents;
                const low = rawLow != null && rawLow > 0 ? rawLow / 100 : null;
                return (
                  <li key={r.id} className="flex min-w-0">
                    <CatalogSourcingCard
                      title={r.title}
                      href={`/p/${r.slug}`}
                      image={r.image_url ? { src: r.image_url, alt: r.title, unoptimized: !isOptimizableImage(r.image_url) } : undefined}
                      badges={cardBadges(r)}
                      showService={false}
                      fromPrice={low}
                      unit={unitSingle(r.unit)}
                      unitPlural={r.unit}
                      moq={Number(r.moq) || 1}
                      delivery={r.lead_time_days ? `${r.lead_time_days} days` : 'On request'}
                      quoteAction={{ label: 'Request quote', href: `/request/sourcing?product=${r.id}` }}
                      className="h-full w-full"
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="m-0 text-ods-body text-ods-slate">No recommendations yet.</p>
          )}
        </section>
      </Container>
    </div>
  );
}

async function OdsProductPoolCard({ productId, moq, unit }: { productId: string; moq: number; unit: string }) {
  const [{ settings }, { items, total }] = await Promise.all([getStoreContent(), listOpenPools({ productId, sort: 'filled', limit: 1 })]);
  const rules = poolSettings(settings);
  if (!rules.enabled) return null;
  const p = items[0];
  const u = unitSingle(unit);
  const pct = p && p.target_qty > 0 ? Math.min(100, Math.round((p.filled_qty / p.target_qty) * 100)) : 0;

  return (
    <Card className="border-2 border-ods-svc-pools">
      <div className="flex items-start justify-between gap-3">
        <h2 className="m-0 inline-flex items-center gap-2 text-ods-body font-bold text-ods-navy">
          <Icon icon={Users} size="sm" className="text-ods-svc-pools" />
          MOQ too big? Join a group buy
        </h2>
        {total > 0 ? (
          <span className="rounded-ods-pill bg-ods-svc-pools-tint px-2.5 py-0.5 text-ods-small font-semibold text-ods-svc-pools whitespace-nowrap">
            {total} active {total === 1 ? 'pool' : 'pools'}
          </span>
        ) : null}
      </div>
      <p className="m-0 mt-2 text-ods-small text-ods-slate">
        Can&apos;t afford {moq.toLocaleString('en-US')} {unit} on your own? Share the minimum with other buyers. Pay a {rules.depositPct}% deposit now, pay the rest only if the pool fills.
      </p>
      {p ? (
        <>
          <div className="mt-3 rounded-ods-control border border-ods-line bg-ods-canvas p-3">
            <div className="flex items-center justify-between gap-2 text-ods-small">
              <Link href={`/pool/${p.code}`} className="font-semibold text-ods-navy underline underline-offset-4 tabular-nums">
                {p.code}
              </Link>
              <span className="font-semibold text-ods-svc-pools">
                <Countdown to={p.deadline_at} prefix="Closes in " />
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="Pool filled"
              aria-valuemin={0}
              aria-valuemax={p.target_qty}
              aria-valuenow={Math.min(p.filled_qty, p.target_qty)}
              className="mt-2 h-2 w-full overflow-hidden rounded-full bg-ods-line"
            >
              <span className="block h-full rounded-full bg-ods-success" style={{ width: `${pct}%` }} />
            </div>
            <div className="mt-1.5 flex justify-between text-ods-small text-ods-slate tabular-nums">
              <span>
                <strong className="text-ods-navy">{p.filled_qty.toLocaleString('en-US')}</strong> / {p.target_qty.toLocaleString('en-US')} {unit}
              </span>
              <span>
                {p.buyers} {p.buyers === 1 ? 'buyer' : 'buyers'} · from {money(p.target_price_minor ?? p.pool_price_minor, p.currency)}/{u}
              </span>
            </div>
          </div>
          <div className="mt-3 grid gap-2 ods-tablet:grid-cols-2">
            <Link href={`/pool/${p.code}`} className={buttonClass('primary', 'sm', true)}>
              Join this pool
            </Link>
            <Link href={`/pools/start?product=${productId}`} className={buttonClass('secondary', 'sm', true)}>
              Start your own pool
            </Link>
          </div>
        </>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Link href={`/pools/start?product=${productId}`} className={buttonClass('primary', 'sm')}>
            Start a pool
          </Link>
          <Link href="/services/pools" className={buttonClass('secondary', 'sm')}>
            About MOQ pools
          </Link>
        </div>
      )}
    </Card>
  );
}

function ProductSkeleton() {
  return (
    <div className="bg-ods-canvas py-6" aria-busy="true" aria-label="Loading product">
      <Container className="flex flex-col gap-6">
        <Skeleton className="h-4 w-64" />
        <div className="grid gap-8 ods-desktop:grid-cols-2">
          <Skeleton silent className="aspect-square rounded-ods-card" />
          <div className="flex flex-col gap-4">
            <Skeleton silent className="h-10 w-4/5" />
            <Skeleton silent className="h-[420px] rounded-ods-card" />
          </div>
        </div>
      </Container>
    </div>
  );
}
