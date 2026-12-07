import { Suspense } from 'react';
import type { Metadata, ResolvingMetadata } from 'next';
import { notFound } from 'next/navigation';
import { getSiteData } from '@/lib/ods-site';
import { shareMetadata } from '@/lib/og';
import { PoolsPage } from '../../_components/pools-page';
import { ServicePage } from '../../_components/service-page';
import { siteService } from '../../_components/services';
import { Container } from '../../_components/blocks';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';

/** /services/<name> (Part 4.2). Turnkey lives at /turnkey (owner decision D4). */
const NAMES = ['sourcing', 'pools', 'dropship', 'warehouse', 'brand'] as const;

type Params = Promise<{ name: string }>;
const find = (name: string) => ((NAMES as readonly string[]).includes(name) ? siteService(name) : undefined);

export function generateStaticParams() {
  return NAMES.map((name) => ({ name }));
}

export async function generateMetadata({ params }: { params: Params }, parent: ResolvingMetadata): Promise<Metadata> {
  const { name } = await params;
  const s = find(name);
  if (!s) return { title: 'Not found', robots: { index: false } };
  return {
    title: s.name,
    description: s.line,
    alternates: { canonical: `/services/${name}` },
    ...(await shareMetadata(name as (typeof NAMES)[number], `/services/${name}`, parent)),
  };
}

/** params are URL data: read inside <Suspense> so navigations stay instant (Cache Components). Prerendered per name. */
export default function ServiceRoute({ params }: { params: Params }) {
  return (
    <Suspense fallback={<div aria-busy="true" className="min-h-screen bg-ods-canvas" />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: Params }) {
  const { name } = await params;
  const s = find(name);
  if (!s) notFound();
  const { settings } = await getSiteData();
  // site v2: the MOQ Pool has its own page (teaches what an MOQ is first); the other services keep ServicePage
  if (name === 'pools') return <PoolsPage settings={settings} />;
  return (
    <ServicePage
      service={s}
      settings={settings}
      afterHero={
        name === 'brand' ? (
          <Container className="py-6">
            <Suspense fallback={null}>
              <CalculatorEmbedLoader code="D" title="Estimate" loginHref="/login?next=%2Frequest%2Fbrand" />
            </Suspense>
          </Container>
        ) : name === 'warehouse' ? (
          <Container className="py-6">
            <Suspense fallback={null}>
              <CalculatorEmbedLoader
                code="H"
                title="Estimate — Estimated monthly 3PL cost (before applying)"
                loginHref="/login?next=%2F3pl%2Fapply"
                initialInputs={{ mode: 'estimate', days_in_month: 30, currency: 'USD' }}
              />
            </Suspense>
          </Container>
        ) : undefined
      }
    />
  );
}
