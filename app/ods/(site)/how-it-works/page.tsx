import type { Metadata } from 'next';
import Link from 'next/link';
import { getSiteData } from '@/lib/ods-site';
import { FINAL_CTA, homeV2, howV2 } from '../_components/copy';
import { GoogleCta } from '../_components/google-cta';
import { CtaBand, DataTable, FamilyGrid, InfoNote, InkCards, InkPageHead, JourneySteps, PhotoBand, Sec, SiteFaq } from '../_components/v2';

export const metadata: Metadata = {
  title: 'How it works',
  description: 'The whole process, stage by stage: who does what, what it costs, when money moves, and what happens if something is wrong.',
  alternates: { canonical: '/how-it-works' },
};

/** /how-it-works — public site v2 (design/site-v2/how-it-works.dc.html). Every figure is a settings read (copy.ts howV2). */
export default async function HowItWorksPage() {
  const { settings, company } = await getSiteData();
  const c = howV2(settings);
  const family = homeV2(settings).family;
  return (
    <>
      <InkPageHead crumbs={[{ label: 'Home', href: '/' }, { label: 'How it works' }]} title={c.head.title} lede={c.head.lede}>
        <GoogleCta look="site-btn site-btn--on-ink">{c.head.primary}</GoogleCta>
        <Link href={c.head.secondary.href} className="site-btn site-btn--ghost-ink">
          {c.head.secondary.label}
        </Link>
      </InkPageHead>

      <Sec id="journey" tone="white" label={c.journey.eyebrow} title={c.journey.title} lede={c.journey.lede}>
        <JourneySteps steps={c.journey.steps} />
      </Sec>

      <Sec id="money" tone="ink" label={c.money.eyebrow} title={c.money.title} lede={c.money.lede}>
        <InkCards cards={c.money.cards} />
        {company?.legal_name ? (
          <InfoNote onInk className="mt-[26px]">
            You buy from {company.legal_name}
            {company.brand ? `, trading as ${company.brand}` : ''} — one UAE counterparty, rather than several Chinese entities your accountant has to
            reconcile.
          </InfoNote>
        ) : null}
      </Sec>

      <Sec id="need" tone="white" label={c.need.eyebrow} title={c.need.title} lede={c.need.lede}>
        <DataTable head={c.need.head} rows={c.need.rows} hint={c.need.hint} />
      </Sec>

      <Sec id="family" label={c.family.eyebrow} title={c.family.title} lede={c.family.lede}>
        <FamilyGrid settings={settings} lines={family.lines} rowLabels={family.rowLabels} />
      </Sec>

      <PhotoBand id="team" img="/images/site-v2/life/factory-visit.webp" alt={c.team.alt} label={c.team.label} title={c.team.title} body={c.team.body} />

      <Sec id="faq" tone="white" label="Common questions" title="Questions">
        <SiteFaq items={c.faq} />
      </Sec>

      <CtaBand title={FINAL_CTA.title} body={FINAL_CTA.body}>
        <GoogleCta look="site-btn site-btn--on-ink">{FINAL_CTA.primary}</GoogleCta>
        <Link href={FINAL_CTA.secondary.href} className="site-btn site-btn--ghost-ink">
          {FINAL_CTA.secondary.label}
        </Link>
      </CtaBand>
    </>
  );
}
