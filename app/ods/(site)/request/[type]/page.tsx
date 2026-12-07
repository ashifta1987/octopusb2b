import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { Card } from '@octopus/ui/components/card';
import { Skeleton } from '@octopus/ui/components/states';
import { buttonClass } from '@octopus/ui/styles';
import { isDropshipV2UiEnabled } from '@/lib/dropship';
import { shareImage } from '@/lib/site-images';
import { block } from '@/lib/content';
import { getStoreContent } from '@/components/store/currency';
import { getSession } from '@/lib/auth';
import { getWalletFunds } from '@/components/account/data';
import { COUNTRY_NAMES, money } from '@/lib/format';
import { getProductById, getServices } from '@/components/store/data';
import { isRequestType, SERVICE_CODE, type RequestType } from '@/components/store/request-schema';
import { parts } from '@/components/store/seo';
import { submitRequest } from '@/app/(store)/request/[type]/actions';
import { OdsAdSlot } from '../../_components/ad-slot';
import { Container } from '../../_components/blocks';
import { PageHeader } from '../../_components/page-header';
import { OdsDropshipComingSoon } from '../_components/dropship-coming-soon';
import { OdsPublicDropshipPage } from '../_components/public-dropship';
import { OdsRequestForm } from '../_components/request-form';
import { OdsRequestTabs } from '../_components/request-tabs';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';

type Params = Promise<{ type: string }>;
type SP = Promise<{ product?: string; qty?: string; title?: string; country?: string; city?: string; category?: string }>;

const HEAD: Record<RequestType, string> = {
  sourcing: "Tell us the product. We'll find the factory.|Matched, verified factories quote within 24 hours. You compare and choose; we inspect and ship.",
  dropship:
    'Dropshipping is coming soon|Sell our verified products in your store and we pack each order under your brand. Store connection and dropship ordering are not open yet: leave your email and we will tell you when they launch.',
  sample: 'Order a sample before you buy in bulk|Check quality, packaging and finish in your hands before you commit to a bulk order.',
  qc: 'Book a quality inspection|Our inspectors check the goods at the factory, with photos and video, before anything ships.',
  certification: 'Get your product certified for your market|CE, FCC, RoHS, SASO and more, arranged with accredited labs.',
  'factory-audit':
    'Audit a factory before you order|Our auditors visit the factory and check licences, capacity, quality system and working conditions, with a photo report.',
};

const DROPSHIP_STEPS =
  'Create your account|Free, takes two minutes.;Choose products|Pick from the dropship catalogue of verified factories.;Connect your store|Coming soon: Shopify and WooCommerce store connection.;Top up your wallet|Product, shipping and fulfilment are paid from it per order. Top up by bank transfer.;We pack and ship|Packed under your brand, tracked to your customer.';

const FALLBACK: Record<RequestType, string> = {
  sourcing: 'Product sourcing|Find a product we don’t list yet',
  dropship: 'Dropshipping|Ship straight to your customers',
  sample: 'Sample request|Check quality before bulk',
  qc: 'QC inspection|Inspect before it ships',
  certification: 'Certification|CE, FCC, RoHS and more',
  'factory-audit': 'Factory audit|Check the factory before you order',
};

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { type } = await params;
  if (!isRequestType(type)) return { title: 'Request Center', robots: { index: false } };
  if (type === 'dropship' && (await isDropshipV2UiEnabled())) {
    return {
      title: 'Dropshipping, early access',
      description: 'Sell Octopus products in your store. See the full landed cost to each country, pay from one wallet, and ship under your brand.',
      alternates: { canonical: '/request/dropship' },
    };
  }
  if (type === 'dropship') {
    const og = shareImage('share-dropship');
    const t = 'Dropshipping: you sell, we ship to your customer';
    const d = 'Connect your store and we fulfil each order from our China warehouse, so you never hold stock. Coming soon: join the launch list.';
    return {
      title: t,
      description: d,
      alternates: { canonical: '/request/dropship' },
      openGraph: { title: t, description: d, url: '/request/dropship', type: 'website', images: [og] },
      twitter: { card: 'summary_large_image', title: t, description: d, images: [og.url] },
    };
  }
  const { blocks } = await getStoreContent();
  const [title, sub] = parts(blocks, `request.type.${type}`, FALLBACK[type]);
  return { title: `${title} · Request Center`, description: `${sub}. ${block(blocks, 'request.subtitle')}`.slice(0, 160), alternates: { canonical: `/request/${type}` } };
}

/** `/request/[type]` — ODS Request Center. */
export default function OdsRequestPage({ params, searchParams }: { params: Params; searchParams: SP }) {
  return (
    <Suspense fallback={<RequestSkeleton />}>
      <Content params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ params, searchParams }: { params: Params; searchParams: SP }) {
  const [{ type }, sp] = await Promise.all([params, searchParams]);
  if (!isRequestType(type)) notFound();
  if (type === 'dropship') {
    if (await isDropshipV2UiEnabled()) {
      const who = await getSession();
      if (who && !who.isStaff) redirect('/account/dropship');
      return <OdsPublicDropshipPage />;
    }
    return <OdsDropshipComingSoon />;
  }
  return <RequestBody type={type} sp={sp} />;
}

async function RequestBody({ type, sp }: { type: RequestType; sp: Awaited<SP> }) {
  const [{ blocks, settings, company, ctx }, services, session, product] = await Promise.all([
    getStoreContent(),
    getServices(),
    getSession(),
    sp.product ? getProductById(sp.product) : Promise.resolve(null),
  ]);
  const walletEnabled = settings.wallet_enabled !== false;
  const svc = services[SERVICE_CODE[type]];
  const fee = svc?.priceCents ?? 0;
  const svcCurrency = svc?.currency ?? ctx.currency;
  let balance: number | null = null;
  let credit = 0;
  if (session?.org) {
    const funds = await getWalletFunds(svcCurrency);
    balance = funds.available;
    credit = funds.credit;
  }
  const prefill = new URLSearchParams(
    Object.entries({ title: product ? undefined : sp.title, qty: sp.qty, country: sp.country, city: sp.city, category: sp.category }).filter(
      ([, v]) => typeof v === 'string' && v,
    ) as [string, string][],
  ).toString();
  const productQs = product ? `?product=${product.id}${prefill ? `&${prefill}` : ''}` : prefill ? `?${prefill}` : '';
  const loginHref = `/login?next=${encodeURIComponent(`/request/${type}${productQs}`)}`;
  const mode = !session ? 'guest' : !session.org ? 'no-org' : 'ready';
  const orgCountry = session?.org?.country && session.org.country in COUNTRY_NAMES ? session.org.country : '';

  const defaults: Record<string, string> = {};
  if (product) {
    defaults.title = product.title;
    defaults.product = product.title;
    if (type === 'sourcing') defaults.quantity = String(sp.qty && /^\d+$/.test(sp.qty) ? sp.qty : product.moq);
  }
  if (orgCountry) {
    defaults.destination_country = orgCountry;
    defaults.target_market = orgCountry;
  }
  {
    const t = typeof sp.title === 'string' ? sp.title.trim().slice(0, 200) : '';
    if (t && !product) {
      defaults.title = t;
      defaults.product = t;
    }
    if (typeof sp.qty === 'string' && /^\d{1,9}$/.test(sp.qty)) defaults.quantity = sp.qty;
    const c = typeof sp.country === 'string' ? sp.country.toUpperCase() : '';
    if (c in COUNTRY_NAMES) {
      defaults.destination_country = c;
      defaults.target_market = c;
    }
    const city = typeof sp.city === 'string' ? sp.city.trim().slice(0, 120) : '';
    if (city) defaults.destination_city = city;
    const cat = typeof sp.category === 'string' && /^[a-z0-9-]{2,80}$/.test(sp.category) ? sp.category : '';
    if (cat && type === 'sourcing' && !defaults.details) defaults.details = `Category: ${cat.replace(/-/g, ' ')}\n`;
  }

  const [talkT, talkB] = parts(blocks, 'request.talk', 'Prefer to talk it through?|Message our sourcing team and share photos directly.');
  const [loginT, loginB] = parts(blocks, 'request.login', 'Sign in to submit|An account is needed to submit requests.');
  const wa = company?.whatsapp ? `https://wa.me/${company.whatsapp.replace(/\D/g, '')}` : null;
  const next =
    type === 'dropship'
      ? block(blocks, 'request.dropship.steps', DROPSHIP_STEPS)
          .split(';')
          .map((x) => x.split('|') as [string, string])
      : [1, 2, 3, 4, 5, 6].map((n) => parts(blocks, `request.next.${n}`)).filter((x) => x[0]);
  const [h1, intro] = parts(blocks, `request.h1.${type}`, HEAD[type]);

  return (
    <div data-testid="request-page">
      <PageHeader
        title={h1}
        intro={intro}
        crumbs={[{ label: 'Home', href: '/' }, { label: block(blocks, 'request.eyebrow', 'Request Center') }]}
      >
        <OdsRequestTabs blocks={blocks} active={type} qs={productQs} />
      </PageHeader>

      <section aria-label="Request details" className="bg-ods-canvas py-10">
        <Container className="grid items-start gap-6 ods-desktop:grid-cols-[minmax(0,1fr)_320px]">
          <Card as="section" className="flex flex-col gap-6" aria-label="Request form">
            <div className="flex flex-col gap-6">
              {mode === 'guest' ? (
                <div id="req-locked" className="rounded-ods-control border border-ods-info bg-ods-info-tint px-4 py-3 text-ods-table text-ods-navy">
                  <strong>{loginT}.</strong> {loginB}{' '}
                  <Link href={loginHref} className="font-semibold text-ods-info underline underline-offset-4">
                    Sign in or create an account
                  </Link>
                  .
                </div>
              ) : null}

              {mode === 'no-org' ? (
                <div id="req-locked" className="rounded-ods-control border border-ods-warning bg-ods-warning-tint px-4 py-3 text-ods-table text-ods-navy">
                  Please{' '}
                  <Link href="/welcome/setup" className="font-semibold text-ods-info underline underline-offset-4">
                    complete your company profile
                  </Link>{' '}
                  before submitting requests.
                </div>
              ) : null}

              {product ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-ods-control border border-ods-line bg-ods-canvas px-4 py-3 text-ods-small">
                  <span>
                    Request for{' '}
                    <Link href={`/p/${product.slug}`} className="font-semibold text-ods-info underline underline-offset-4">
                      {product.title}
                    </Link>
                  </span>
                  <Link href={`/request/${type}`} className="font-semibold text-ods-slate underline underline-offset-4 hover:text-ods-navy">
                    Remove product
                  </Link>
                </div>
              ) : null}

              {session?.org ? (
                <div>
                  <h2 className="m-0 mb-3 text-ods-h2 font-bold text-ods-navy">Your company</h2>
                  <dl className="m-0 grid gap-4 text-ods-table ods-tablet:grid-cols-2 ods-desktop:grid-cols-4">
                    <div>
                      <dt className="text-ods-small text-ods-slate">Company</dt>
                      <dd className="m-0 font-semibold text-ods-navy">{session.org.name}</dd>
                    </div>
                    <div>
                      <dt className="text-ods-small text-ods-slate">Country</dt>
                      <dd className="m-0 font-semibold text-ods-navy">{(session.org.country && COUNTRY_NAMES[session.org.country]) ?? session.org.country ?? '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-ods-small text-ods-slate">Email</dt>
                      <dd className="m-0 break-all font-semibold text-ods-navy">{session.email ?? '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-ods-small text-ods-slate">WhatsApp / phone</dt>
                      <dd className="m-0 font-semibold text-ods-navy">{session.profile?.phone ?? '—'}</dd>
                    </div>
                  </dl>
                  <p className="m-0 mt-2 text-ods-small text-ods-slate">
                    Wrong details? Update them in{' '}
                    <Link href="/account" className="font-semibold text-ods-info underline underline-offset-4">
                      your account
                    </Link>
                    .
                  </p>
                </div>
              ) : null}

              <OdsRequestForm
                key={type}
                type={type}
                action={submitRequest}
                defaults={defaults}
                productId={product?.id ?? null}
                feeCents={fee}
                serviceName={svc?.name ?? 'Service fee'}
                feeLabel={
                  fee > 0
                    ? `${type === 'sourcing' ? 'RFQ fee' : svc?.name ?? 'Fee'} ${money(fee, svcCurrency)}, charged ${walletEnabled ? 'from your wallet' : 'on your next invoice'} when you submit.`
                    : 'Free to submit.'
                }
                balanceCents={balance}
                creditCents={credit}
                walletEnabled={walletEnabled}
                currency={svcCurrency}
                mode={mode}
                loginHref={loginHref}
              />
              {(type === 'sourcing' || type === 'sample') && (
                <Suspense fallback={null}>
                  <CalculatorEmbedLoader
                    code="B"
                    title="Estimate"
                    loginHref={loginHref}
                    initialInputs={{
                      request_kind: type === 'sample' ? 'sample' : 'rfq',
                      qty: defaults.quantity ? Number(defaults.quantity) : 1,
                      country: defaults.destination_country ?? '',
                      currency: svcCurrency,
                    }}
                  />
                </Suspense>
              )}
            </div>
          </Card>

          <aside className="flex min-w-0 flex-col gap-4" aria-label="About your request">
            {next.length > 0 ? (
              <section className="rounded-ods-card bg-ods-navy p-ods-pad-card text-white shadow-ods-card" aria-labelledby="next-h">
                <h2 id="next-h" className="m-0 text-ods-h2 font-bold text-white">
                  What happens next
                </h2>
                <ol className="relative m-0 mt-5 list-none p-0">
                  {next.map(([t, b], i) => (
                    <li key={i} className="relative pb-5 ps-10 last:pb-0">
                      {i < next.length - 1 ? <span className="absolute start-[13px] top-7 bottom-0 w-px bg-white/25" aria-hidden="true" /> : null}
                      <span
                        aria-hidden="true"
                        className="absolute start-0 top-0 grid size-7 place-items-center rounded-full border-2 border-ods-teal text-[11px] font-bold text-ods-teal"
                      >
                        {i + 1}
                      </span>
                      <div className="font-semibold text-white">{t}</div>
                      <div className="mt-0.5 text-ods-small text-white/80">{(b ?? '').replace('{currency}', svcCurrency)}</div>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}

            <OdsAdSlot placement="product_side" layout="card" />

            {wa ? (
              <Card title={talkT} headingLevel={2}>
                <p className="m-0 text-ods-small text-ods-slate">{talkB}</p>
                <a href={wa} target="_blank" rel="noopener noreferrer" className={`${buttonClass('secondary', 'md', true)} mt-4`}>
                  Chat on WhatsApp
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              </Card>
            ) : null}
          </aside>
        </Container>
      </section>
    </div>
  );
}

function RequestSkeleton() {
  return (
    <div className="bg-ods-canvas py-10" aria-busy="true" aria-label="Loading">
      <Container className="flex flex-col gap-6">
        <Skeleton className="h-12 w-2/3" />
        <div className="grid gap-6 ods-desktop:grid-cols-[minmax(0,1fr)_320px]">
          <Skeleton silent className="h-[560px] rounded-ods-card" />
          <Skeleton silent className="h-[420px] rounded-ods-card" />
        </div>
      </Container>
    </div>
  );
}
