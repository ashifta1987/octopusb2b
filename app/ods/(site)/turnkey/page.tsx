import type { Metadata, ResolvingMetadata } from 'next';
import { getSiteData } from '@/lib/ods-site';
import { OG_IMAGES } from '@/lib/og';
import { ServicePage } from '../_components/service-page';
import { siteService } from '../_components/services';

const s = siteService('turnkey')!;

export async function generateMetadata(_props: unknown, parent: ResolvingMetadata): Promise<Metadata> {
  // og:title / og:description stay the inherited ones (shallow merge: spread the parent's); only the image is per page
  const { openGraph, twitter } = await parent;
  return {
    title: s.name,
    description: s.line,
    alternates: { canonical: '/turnkey' },
    openGraph: { ...(openGraph as Metadata['openGraph']), images: [OG_IMAGES.turnkey] },
    twitter: { ...(twitter as Metadata['twitter']), images: [OG_IMAGES.turnkey] },
  };
}

/** /turnkey — Turnkey projects, same layout as the other service pages (owner decision D4 keeps the URL). */
export default async function TurnkeyRoute() {
  const { settings } = await getSiteData();
  return <ServicePage service={s} settings={settings} />;
}
