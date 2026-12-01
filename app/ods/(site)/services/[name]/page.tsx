import { Suspense } from 'react';
import type { Metadata, ResolvingMetadata } from 'next';
import { notFound } from 'next/navigation';
import { getSiteData } from '@/lib/ods-site';
import { OG_IMAGES } from '@/lib/og';
import { ServicePage } from '../../_components/service-page';
import { siteService } from '../../_components/services';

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
  // og:title / og:description stay the inherited ones (metadata merges shallowly, so spread the parent's); only the image is per service
  const { openGraph, twitter } = await parent;
  const og = OG_IMAGES[name as (typeof NAMES)[number]];
  return {
    title: s.name,
    description: s.line,
    alternates: { canonical: `/services/${name}` },
    openGraph: { ...(openGraph as Metadata['openGraph']), images: [og] },
    twitter: { ...(twitter as Metadata['twitter']), images: [og] },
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
  return <ServicePage service={s} settings={settings} />;
}
