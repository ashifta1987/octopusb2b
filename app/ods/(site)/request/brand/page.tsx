import { Suspense } from 'react';
import type { Metadata } from 'next';
import { User } from 'lucide-react';
import { Card } from '@octopus/ui/components/card';
import { Skeleton } from '@octopus/ui/components/states';
import { Icon } from '@octopus/ui/icon';
import { getSession } from '@/lib/auth';
import { createPublicClient } from '@/lib/supabase/server';
import { getStoreContent } from '@/components/store/currency';
import { COUNTRY_NAMES } from '@/lib/format';
import type { BrandProduct } from '@/components/store/brand-request';
import { MMB_STEPS, brandMethods, replyHours } from '@/components/store/make-my-brand/content';
import { Container } from '../../_components/blocks';
import { PageHeader } from '../../_components/page-header';
import { OdsRequestTabs } from '../_components/request-tabs';
import { OdsBrandRequestWizard } from './_components/brand-request-wizard';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';

export const metadata: Metadata = {
  title: 'Make My Brand · Request Center',
  description: 'Start a brand project: pick a verified product, add your logo and packaging, and get a quote before you pay anything.',
  alternates: { canonical: '/request/brand' },
};

type SP = Promise<{ product?: string; model?: string; title?: string; method?: string }>;
const UUID = /^[0-9a-f-]{36}$/i;
const DS_MODEL = /^DS-\d{6}(?:-\d{2})?$/i;

/** `/request/brand` — ODS Make My Brand request wizard. */
export default function OdsBrandRequestPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense
      fallback={
        <div aria-busy="true" aria-label="Loading" className="bg-ods-canvas py-12">
          <Container>
            <Skeleton className="h-10 w-2/3" />
            <div className="mt-8 grid gap-6 ods-desktop:grid-cols-[minmax(0,1fr)_320px]">
              <Skeleton silent className="h-[520px] rounded-ods-card" />
              <Skeleton silent className="h-[420px] rounded-ods-card" />
            </div>
          </Container>
        </div>
      }
    >
      <BrandRequest searchParams={searchParams} />
    </Suspense>
  );
}

async function BrandRequest({ searchParams }: { searchParams: SP }) {
  const [sp, { blocks, settings }, session] = await Promise.all([searchParams, getStoreContent(), getSession()]);
  const sb = createPublicClient();
  const wanted = sp.product && UUID.test(sp.product) ? sp.product : null;
  const dsModel = sp.model && DS_MODEL.test(sp.model.trim()) ? sp.model.trim().toUpperCase() : null;
  const dsTitle = dsModel && sp.title ? sp.title.trim().slice(0, 140) : null;

  const [{ data: cand }, { data: one }] = await Promise.all([
    sb.from('products').select('id, title, image_url').eq('status', 'live').is('archived_at', null).not('image_url', 'is', null).order('featured', { ascending: false }).order('created_at', { ascending: false }).limit(60),
    wanted ? sb.from('products').select('id, title, image_url').eq('id', wanted).eq('status', 'live').maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const candIds = [...(cand ?? []).map((p) => p.id as string), ...(wanted ? [wanted] : [])];
  const { data: fac } = candIds.length ? await sb.from('product_factory').select('product_id').in('product_id', candIds).eq('verified', true) : { data: [] as { product_id: string }[] };
  const verifiedIds = new Set((fac ?? []).map((f) => f.product_id as string));
  const list = (cand ?? []).filter((p) => verifiedIds.has(p.id as string)).slice(0, 9);
  const chosenOk = !!one && verifiedIds.has(one.id as string);
  const products: BrandProduct[] = [
    ...(chosenOk ? [{ id: one!.id as string, title: one!.title as string, image_url: one!.image_url as string | null }] : []),
    ...((list ?? []) as BrandProduct[]).filter((p) => p.id !== wanted),
  ].slice(0, 9);
  const mode = !session ? 'guest' : !session.org ? 'no-org' : 'ready';
  const qs = chosenOk ? `?product=${wanted}` : dsModel ? `?model=${encodeURIComponent(dsModel)}${dsTitle ? `&title=${encodeURIComponent(dsTitle)}` : ''}` : '';
  const loginHref = `/login?next=${encodeURIComponent(`/request/brand${qs}`)}`;
  const reply = replyHours(settings);
  const countries = Object.entries(COUNTRY_NAMES).sort((a, b) => a[1].localeCompare(b[1])) as [string, string][];

  return (
    <div data-testid="request-brand">
      <PageHeader
        title="Put your brand on a verified product"
        intro="Tell us the product, your logo and where the stock goes. Your account manager sends a proof and a quote before you pay anything."
        crumbs={[{ label: 'Home', href: '/' }, { label: 'Request Center', href: '/request/sourcing' }, { label: 'Make My Brand' }]}
      >
        <OdsRequestTabs blocks={blocks} active="brand" qs={chosenOk ? `?product=${wanted}` : ''} />
      </PageHeader>

      <section aria-label="Make My Brand request" className="bg-ods-canvas py-10">
        <Container className="grid items-start gap-6 ods-desktop:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-w-0 flex-col gap-4">
            {wanted && !chosenOk ? (
              <Card className="border-ods-warning bg-ods-warning-tint">
                <p className="m-0 text-ods-table text-ods-navy">
                  That product is not from a verified supplier, so it cannot be branded. Choose one of these verified products or paste a link.
                </p>
              </Card>
            ) : null}
            {dsModel ? (
              <div data-testid="brand-ds-model-banner">
                <Card className="border-ods-info bg-ods-info-tint">
                  <p className="m-0 text-ods-table text-ods-navy">
                    Branding Dropship product <b className="tabular-nums">{dsModel}</b>
                    {dsTitle ? ` (${dsTitle})` : ''}. Your account manager links this model when preparing your proof and quote.
                  </p>
                </Card>
              </div>
            ) : null}

            <OdsBrandRequestWizard
              products={products}
              methods={brandMethods(settings)}
              initialProduct={chosenOk ? wanted : null}
              initialMethod={brandMethods(settings).some((m) => m.key === sp.method) ? sp.method! : null}
              initialDsModel={dsModel}
              initialDsTitle={dsTitle}
              orgId={session?.org?.id ?? null}
              mode={mode}
              loginHref={loginHref}
              countries={countries}
            />
            <Suspense fallback={null}>
              <CalculatorEmbedLoader
                code="D"
                title="Estimate"
                loginHref={loginHref}
                initialInputs={chosenOk && wanted ? { product_id: wanted } : undefined}
              />
            </Suspense>
          </div>

          <aside className="flex min-w-0 flex-col gap-4">
            <Card aria-labelledby="am-h">
              <div className="flex items-center gap-3">
                <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-full bg-ods-navy text-white">
                  <Icon icon={User} />
                </span>
                <div>
                  <h2 id="am-h" className="m-0 text-ods-body font-bold text-ods-navy">
                    Your account manager
                  </h2>
                  <p className="m-0 text-ods-small text-ods-slate">{reply ? `Replies within ${reply} working hours` : 'One person for your whole project'}</p>
                </div>
              </div>
            </Card>

            <section className="rounded-ods-card bg-ods-navy p-ods-pad-card text-white shadow-ods-card" aria-labelledby="mmb-steps-h">
              <h2 id="mmb-steps-h" className="m-0 text-ods-h2 font-bold text-white">
                What happens next
              </h2>
              <ol className="m-0 mt-4 list-none space-y-3 p-0">
                {MMB_STEPS.map((s, i) => (
                  <li key={s.title} className="flex gap-3">
                    <span
                      aria-hidden="true"
                      className="grid size-7 shrink-0 place-items-center rounded-full border-2 border-ods-teal text-[11px] font-bold text-ods-teal"
                    >
                      {i + 1}
                    </span>
                    <div>
                      <div className="text-ods-table font-semibold text-white">{s.title}</div>
                      <div className="text-ods-small text-white/80">{s.tag === 'You' ? 'You' : 'Octopus'}</div>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </aside>
        </Container>
      </section>
    </div>
  );
}
