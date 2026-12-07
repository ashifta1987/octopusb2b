import type { Metadata, ResolvingMetadata } from 'next';
import { getSiteData } from '@/lib/ods-site';
import { shareMetadata } from '@/lib/og';
import { ServicePage } from '../_components/service-page';
import { siteService } from '../_components/services';
import { TurnkeyCategoryGrid } from './_components/category-grid';

const s = siteService('turnkey')!;

export async function generateMetadata(_props: unknown, parent: ResolvingMetadata): Promise<Metadata> {
  return { title: s.name, description: s.line, alternates: { canonical: '/turnkey' }, ...(await shareMetadata('turnkey', '/turnkey', parent)) };
}

/** /turnkey — Turnkey projects, same layout as the other service pages (owner decision D4 keeps the URL). */
export default async function TurnkeyRoute() {
  const { settings } = await getSiteData();
  return <ServicePage service={s} settings={settings} afterHero={<TurnkeyCategoryGrid />} />;
}
