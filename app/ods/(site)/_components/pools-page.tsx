import Link from 'next/link';
import type { SiteSettings } from '@/lib/ods-site';
import { FINAL_CTA, poolsV2 } from './copy';
import { GoogleCta } from './google-cta';
import { CtaBand, FactStripLight, InfoNote, InkKeyValues, InkPageHead, JourneySteps, Sec, SiteFaq, TeachBlocks } from './v2';

/**
 * /services/pools — public site v2 (design/site-v2/moq-pools.dc.html). Pool-specific: it teaches what an MOQ is before
 * selling anything. The other four service names keep the generic ServicePage. Every figure is a settings read
 * (copy.ts poolsV2); `data-testid="service-page"` + `data-service="pools"` stay for the e2e suite.
 */
export function PoolsPage({ settings }: { settings: SiteSettings }) {
  const c = poolsV2(settings);
  return (
    <div data-testid="service-page" data-service="pools">
      <InkPageHead
        crumbs={[{ label: 'Home', href: '/' }, { label: 'Services', href: '/#family' }, { label: 'MOQ Pool' }]}
        title={c.head.title}
        lede={c.head.lede}
      >
        <GoogleCta look="site-btn site-btn--on-ink" testId="service-cta">
          {c.head.primary}
        </GoogleCta>
        <a href={c.head.secondary.href} className="site-btn site-btn--ghost-ink">
          {c.head.secondary.label}
        </a>
      </InkPageHead>

      <FactStripLight facts={c.facts} />

      <Sec id="why" label={c.why.eyebrow} title={c.why.title} lede={c.why.lede}>
        <TeachBlocks blocks={c.why.blocks} />
      </Sec>

      <Sec id="how" tone="white" label={c.how.eyebrow} title={c.how.title}>
        <JourneySteps steps={c.how.steps} />
      </Sec>

      <Sec id="pay" tone="ink" label={c.pay.eyebrow} title={c.pay.title} lede={c.pay.lede}>
        <div className="grid grid-cols-1 gap-5 min-[700px]:grid-cols-2">
          <InkKeyValues rows={c.pay.rows} />
          <ul className="grid content-start gap-3">
            {c.pay.notes.map((n) => (
              <li key={n.text}>
                <InfoNote onInk={!n.warn} warn={n.warn}>
                  {n.text}
                </InfoNote>
              </li>
            ))}
          </ul>
        </div>
      </Sec>

      <Sec id="faq" tone="white" label="Common questions" title="Questions">
        <SiteFaq items={c.faq} />
      </Sec>

      <CtaBand title={FINAL_CTA.title} body={FINAL_CTA.body}>
        <GoogleCta look="site-btn site-btn--on-ink">{FINAL_CTA.primary}</GoogleCta>
        <Link href={FINAL_CTA.secondary.href} className="site-btn site-btn--ghost-ink">
          {FINAL_CTA.secondary.label}
        </Link>
      </CtaBand>
    </div>
  );
}
