import type { Metadata } from 'next';
import Link from 'next/link';
import { getSiteData } from '@/lib/ods-site';
import { FINAL_CTA, shippingFaq, shippingV2 } from '../_components/copy';
import { GoogleCta } from '../_components/google-cta';
import { BadgeCards, CountryPills, CtaBand, DataTable, InfoNote, InkPageHead, PhotoCards, Sec, SiteFaq, TeachBlocks } from '../_components/v2';

export const metadata: Metadata = {
  title: 'Shipping and duties',
  description: 'The figure you approve is the figure you pay: product, factory terms, shipping and any service fee — who sets each line and when you see it. Duty and import tax are paid by our shipping partner and included in the shipping price.',
  alternates: { canonical: '/shipping' },
};

/** /shipping — public site v2 (design/site-v2/shipping.dc.html). Countries and the fee line come from settings. */
export default async function ShippingPage() {
  const { settings } = await getSiteData();
  const c = shippingV2(settings);
  return (
    <>
      <InkPageHead crumbs={[{ label: 'Home', href: '/' }, { label: 'Shipping and duties' }]} title={c.head.title} lede={c.head.lede} />

      <Sec id="cost" tone="white" label={c.cost.eyebrow} title={c.cost.title} lede={c.cost.lede}>
        <DataTable head={c.cost.head} rows={c.cost.rows} hint={c.cost.hint} />
      </Sec>

      <Sec id="terms" label={c.terms.eyebrow} title={c.terms.title} lede={c.terms.lede}>
        <BadgeCards cards={c.terms.cards} weLabel={c.terms.weLabel} />
        <InfoNote className="mt-6">{c.terms.note}</InfoNote>
      </Sec>

      <Sec id="modes" tone="white" label={c.modes.eyebrow} title={c.modes.title} lede={c.modes.lede}>
        <PhotoCards cards={c.modes.cards} />
        <InfoNote className="mt-6">
          <strong>{c.modes.noteLead}</strong> {c.modes.note}
        </InfoNote>
      </Sec>

      <Sec id="duties" tone="ink" label={c.duties.eyebrow} title={c.duties.title}>
        <TeachBlocks blocks={[c.duties.block]} onInk startReversed />
      </Sec>

      <Sec id="countries" tone="white" label={c.countries.eyebrow} title={c.countries.title} lede={c.countries.lede}>
        <CountryPills countries={settings.deliveryCountries} empty={c.countries.empty} elsewhere={c.countries.elsewhere} href="/contact" />
      </Sec>

      <Sec id="faq" label="Common questions" title="Questions">
        <SiteFaq items={shippingFaq(settings)} />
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
