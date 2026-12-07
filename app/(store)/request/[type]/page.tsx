import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { isDropshipV2UiEnabled } from '@/lib/dropship';
import { PublicDropshipPage } from './public-dropship';
import { DropshipComingSoon } from '@/components/site/dropship-page';
import { shareImage } from '@/lib/site-images';
import { block } from '@/lib/content';
import { getStoreContent } from '@/components/store/currency';
import { getSession } from '@/lib/auth';
import { getWalletFunds } from '@/components/account/data';
import { COUNTRY_NAMES, money } from '@/lib/format';
import { Notice } from '@/components/ui';
import { getServices, getProductById } from '@/components/store/data';
import { isRequestType, SERVICE_CODE, type RequestType } from '@/components/store/request-schema';
import { RequestForm } from '@/components/store/request-form';
import { LaunchNotifyForm } from '@/components/store/launch-notify-form';
import { AdSlot } from '@/components/store/ad-slot';
import { parts } from '@/components/store/seo';
import { submitRequest } from './actions';
import { RequestTabs } from '@/components/store/request-tabs';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';

type Params = Promise<{ type: string }>;
type SP = Promise<{ product?: string; qty?: string; title?: string; country?: string; city?: string; category?: string }>;

/** ADDON-36 (M1): every request type has its own heading + one-line intro (CMS override: request.h1.<type> = "Title|Intro"). */
const HEAD: Record<RequestType, string> = {
  sourcing: "Tell us the product. We'll find the factory.|Matched, verified factories quote within 24 hours. You compare and choose; we inspect and ship.",
  dropship: 'Dropshipping is coming soon|Sell our verified products in your store and we pack each order under your brand. Store connection and dropship ordering are not open yet: leave your email and we will tell you when they launch.',
  sample: 'Order a sample before you buy in bulk|Check quality, packaging and finish in your hands before you commit to a bulk order.',
  qc: 'Book a quality inspection|Our inspectors check the goods at the factory, with photos and video, before anything ships.',
  certification: 'Get your product certified for your market|CE, FCC, RoHS, SASO and more, arranged with accredited labs.',
  'factory-audit': 'Audit a factory before you order|Our auditors visit the factory and check licences, capacity, quality system and working conditions, with a photo report.',
};
/** ADDON-36 (H2): dropshipping is an onboarding, not a quote request. */
/** W7 (owner, 26 Nov 2026): the old 3PL request form is gone — /request/3pl is a permanent redirect to /3pl (next.config.ts). */
const DROPSHIP_STEPS = 'Create your account|Free, takes two minutes.;Choose products|Pick from the dropship catalogue of verified factories.;Connect your store|Coming soon: Shopify and WooCommerce store connection.;Top up your wallet|Product, shipping and fulfilment are paid from it per order. Top up by bank transfer.;We pack and ship|Packed under your brand, tracked to your customer.';

const FALLBACK: Record<RequestType, string> = {
  sourcing: 'Product sourcing|Find a product we don’t list yet', dropship: 'Dropshipping|Ship straight to your customers',
  sample: 'Sample request|Check quality before bulk', qc: 'QC inspection|Inspect before it ships', certification: 'Certification|CE, FCC, RoHS and more',
  'factory-audit': 'Factory audit|Check the factory before you order',
};

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { type } = await params;
  if (!isRequestType(type)) return { title: 'Request Center', robots: { index: false } };
  if (type === 'dropship' && (await isDropshipV2UiEnabled())) {
    // EA-2 public page (indexable)
    return {
      title: 'Dropshipping, early access',
      description: 'Sell Octopus products in your store. See the full landed cost to each country, pay from one wallet, and ship under your brand.',
      alternates: { canonical: '/request/dropship' },
    };
  }
  if (type === 'dropship') {
    // design page 05 (Coming soon)
    const og = shareImage('share-dropship');
    const t = 'Dropshipping: you sell, we ship to your customer';
    const d = 'Connect your store and we fulfil each order from our China warehouse, so you never hold stock. Coming soon: join the launch list.';
    return { title: t, description: d, alternates: { canonical: '/request/dropship' }, openGraph: { title: t, description: d, url: '/request/dropship', type: 'website', images: [og] }, twitter: { card: 'summary_large_image', title: t, description: d, images: [og.url] } };
  }
  const { blocks } = await getStoreContent();
  const [title, sub] = parts(blocks, `request.type.${type}`, FALLBACK[type]);
  return { title: `${title} · Request Center`, description: `${sub}. ${block(blocks, 'request.subtitle')}`.slice(0, 160), alternates: { canonical: `/request/${type}` } };
}

/** Request.png — Request Center (public; submitting requires sign-in + company profile). */
export default function RequestPage({ params, searchParams }: { params: Params; searchParams: SP }) {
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
    // Batch 3 (F-15) + EA-2: once Octopus Dropship is open (dropship_v2_ui ON) there is no "coming soon" request.
    // Signed-in customers go to the app (Activate); signed-out visitors (and staff) see the short public page.
    if (await isDropshipV2UiEnabled()) {
      const who = await getSession();
      if (who && !who.isStaff) redirect('/account/dropship');
      return <PublicDropshipPage />;
    }
    // design page 05 (Coming soon) with the launch list sign-up (migration 203)
    return <DropshipComingSoon />;
  }
  return <RequestBody type={type} sp={sp} />;
}

/** Request Center form for every other request type (unchanged). */
async function RequestBody({ type, sp }: { type: RequestType; sp: Awaited<SP> }) {
  const [{ blocks, settings, company, ctx }, services, session, product] = await Promise.all([
    getStoreContent(), getServices(), getSession(), sp.product ? getProductById(sp.product) : Promise.resolve(null),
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
  const prefill = new URLSearchParams(Object.entries({ title: product ? undefined : sp.title, qty: sp.qty, country: sp.country, city: sp.city, category: sp.category }).filter(([, v]) => typeof v === 'string' && v) as [string, string][]).toString();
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
  if (orgCountry) { defaults.destination_country = orgCountry; defaults.target_market = orgCountry; }
  // home "Get quotes in 24 h" form: ?title=&qty=&country= prefill the sourcing request (validated, never trusted)
  // ADDON-36 (C2, C3): every request type reads title / qty / country / city from the query string (validated, unknown keys ignored)
  {
    const t = typeof sp.title === 'string' ? sp.title.trim().slice(0, 200) : '';
    if (t && !product) { defaults.title = t; defaults.product = t; }
    if (typeof sp.qty === 'string' && /^\d{1,9}$/.test(sp.qty)) defaults.quantity = sp.qty;
    const c = typeof sp.country === 'string' ? sp.country.toUpperCase() : '';
    if (c in COUNTRY_NAMES) { defaults.destination_country = c; defaults.target_market = c; }
    const city = typeof sp.city === 'string' ? sp.city.trim().slice(0, 120) : '';
    if (city) defaults.destination_city = city;
    const cat = typeof sp.category === 'string' && /^[a-z0-9-]{2,80}$/.test(sp.category) ? sp.category : '';
    if (cat && type === 'sourcing' && !defaults.details) defaults.details = `Category: ${cat.replace(/-/g, ' ')}\n`;
  }

  const [talkT, talkB] = parts(blocks, 'request.talk', 'Prefer to talk it through?|Message our sourcing team and share photos directly.');
  const [loginT, loginB] = parts(blocks, 'request.login', 'Sign in to submit|An account is needed to submit requests.');
  const wa = company?.whatsapp ? `https://wa.me/${company.whatsapp.replace(/\D/g, '')}` : null;
  const next = type === 'dropship'
    ? block(blocks, 'request.dropship.steps', DROPSHIP_STEPS).split(';').map((x) => x.split('|') as [string, string])
    : [1, 2, 3, 4, 5, 6].map((n) => parts(blocks, `request.next.${n}`)).filter((x) => x[0]);
  const [h1, intro] = parts(blocks, `request.h1.${type}`, HEAD[type]);

  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-8 py-10 sm:py-12">
      <div className="eyebrow">{block(blocks, 'request.eyebrow', 'Request Center')}</div>
      <h1 className="text-[34px] sm:text-[44px] font-extrabold leading-[1.1] mt-3 max-w-[780px]">{h1}</h1>
      <p className="text-[17px] text-black mt-4 max-w-[760px] leading-relaxed">{intro}</p>

      <RequestTabs blocks={blocks} active={type} qs={productQs} />

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_300px] items-start">
        <section className="card p-6 sm:p-8 space-y-6 min-w-0" aria-label="Request form">
          {mode === 'guest' && type !== 'dropship' && (
            <div id="req-locked"><Notice tone="blue"><strong>{loginT}.</strong> {loginB} <Link href={loginHref} className="underline font-semibold">Sign in or create an account</Link>.</Notice></div>
          )}
          {mode === 'no-org' && type !== 'dropship' && (
            <div id="req-locked"><Notice tone="amber">Please <Link href="/onboarding" className="underline font-semibold">complete your company profile</Link> before submitting requests.</Notice></div>
          )}
          {product && (
            <div className="rounded-[10px] border border-line bg-pearl px-4 py-3 text-sm flex flex-wrap justify-between gap-2">
              <span>Request for <Link href={`/p/${product.slug}`} className="font-semibold text-coral-text">{product.title}</Link></span>
              <Link href={`/request/${type}`} className="text-muted underline">Remove product</Link>
            </div>
          )}
          {session?.org && (
            <div>
              <h2 className="text-xl font-semibold mb-3">Your company</h2>
              <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-[14px]">
                <div><dt className="text-muted text-[12px]">Company</dt><dd className="font-semibold">{session.org.name}</dd></div>
                <div><dt className="text-muted text-[12px]">Country</dt><dd className="font-semibold">{(session.org.country && COUNTRY_NAMES[session.org.country]) ?? session.org.country ?? '—'}</dd></div>
                <div><dt className="text-muted text-[12px]">Email</dt><dd className="font-semibold break-all">{session.email ?? '—'}</dd></div>
                <div><dt className="text-muted text-[12px]">WhatsApp / phone</dt><dd className="font-semibold">{session.profile?.phone ?? '—'}</dd></div>
              </dl>
              <p className="text-[12px] text-muted mt-2">Wrong details? Update them in <Link href="/account" className="underline">your account</Link>.</p>
            </div>
          )}
          {type === 'dropship' ? (
            // 20 Nov 2026: dropship onboarding is not open yet — honest Coming soon + launch sign-up (migration 203)
            <div id="notify" className="scroll-mt-28 space-y-3" data-testid="dropship-coming-soon">
              <div className="flex items-center gap-2"><span className="pill bg-warn-bg text-warn">Coming soon</span><h2 className="text-xl font-semibold">Get notified when dropshipping launches</h2></div>
              <p className="text-[15px] text-black">We are finishing store connection (Shopify and WooCommerce) and dropship ordering. Leave your email and we will send you one message when you can start.</p>
              <LaunchNotifyForm feature="dropship" source="request-page" />
              <p className="text-[13px] text-muted">Want to see the products first? <Link href="/products" className="underline font-semibold">Browse the catalogue</Link>.</p>
            </div>
          ) : (
          <RequestForm
            key={type}
            type={type} action={submitRequest} defaults={defaults} productId={product?.id ?? null}
            feeCents={fee} serviceName={svc?.name ?? 'Service fee'}
            feeLabel={fee > 0 ? `${type === 'sourcing' ? 'RFQ fee' : svc?.name ?? 'Fee'} ${money(fee, svcCurrency)}, charged ${walletEnabled ? 'from your wallet' : 'on your next invoice'} when you submit.` : 'Free to submit.'}
            balanceCents={balance} creditCents={credit} walletEnabled={walletEnabled} currency={svcCurrency} mode={mode} loginHref={loginHref}
          />
          )}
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
        </section>

        <aside className="space-y-4 min-w-0" aria-label="About your request">
          {next.length > 0 && (
            <section className="rounded-[14px] bg-ink text-white p-7" aria-labelledby="next-h">
              <h2 id="next-h" className="!text-white text-xl font-semibold">{type === 'dropship' ? 'How dropshipping will work' : 'What happens next'}</h2>
              <ol className="mt-5 relative">
                {next.map(([t, b], i) => (
                  <li key={i} className="relative pl-10 pb-5 last:pb-0">
                    {i < next.length - 1 && <span className="absolute left-[13px] top-7 bottom-0 w-px bg-coral/60" aria-hidden />}
                    <span className="absolute left-0 top-0 w-7 h-7 rounded-full border-2 border-coral flex items-center justify-center text-[11px] font-semibold" aria-hidden>{i + 1}</span>
                    <div className="font-semibold">{t}</div>
                    <div className="text-[13px] text-on-ink mt-0.5">{(b ?? '').replace('{currency}', svcCurrency)}</div>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <AdSlot placement="product_side" layout="card" />
          {wa && (
            <section className="card p-6" aria-labelledby="talk-h">
              <h2 id="talk-h" className="text-base font-semibold">{talkT}</h2>
              <p className="text-[13px] text-muted mt-2">{talkB}</p>
              <a href={wa} target="_blank" rel="noopener noreferrer" className="btn btn-ghost w-full mt-4 !border-ok text-ok">Chat on WhatsApp</a>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

function RequestSkeleton() {
  return (
    <div className="max-w-[1280px] mx-auto px-4 sm:px-8 py-12" aria-busy="true" aria-label="Loading">
      <div className="h-4 w-32 bg-line rounded" /><div className="h-12 w-2/3 bg-line rounded mt-4" />
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-2 mt-8">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="card h-[84px]" />)}</div>
      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_300px]"><div className="card h-[640px]" /><div className="rounded-[14px] bg-ink h-[520px]" /></div>
    </div>
  );
}
