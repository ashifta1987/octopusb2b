import type { Metadata, ResolvingMetadata } from 'next';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { Icon } from '@octopus/ui/icon';
import { brandName, getSiteData, type SiteData } from '@/lib/ods-site';
import { shareMetadata } from '@/lib/og';
import { homeV2 } from './_components/copy';
import { GoogleCta } from './_components/google-cta';
import { CountryPills, CtaBand, FamilyGrid, Hero, PeopleRow, PhotoBand, ProblemTable, Sec, SiteFaq, TeachBlocks } from './_components/v2';

const TITLE = 'Octopus B2B — Source, store and sell from China';
const DESCRIPTION =
  'One account for sourcing from verified factories, MOQ pools, dropshipping, warehouse storage, turnkey projects and your own brand. Free to join with Google.';

export async function generateMetadata(_props: unknown, parent: ResolvingMetadata): Promise<Metadata> {
  return {
    title: { absolute: TITLE },
    description: DESCRIPTION,
    alternates: { canonical: '/' },
    robots: { index: true, follow: true },
    ...(await shareMetadata('home', '/', parent)),
  };
}

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000').replace(/\/$/, '');

function organizationLd({ company }: SiteData) {
  const ld: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: brandName(company),
    url: SITE_URL,
    logo: `${SITE_URL}/images/ods/octopus-b2b-logo.png`,
  };
  if (company?.legal_name) ld.legalName = company.legal_name;
  if (company?.email) ld.email = company.email;
  if (company?.phone) ld.telephone = company.phone;
  if (company?.address) ld.address = company.address;
  if (company?.tagline) ld.slogan = company.tagline;
  return ld;
}

/**
 * `/` — introduction, public site v2 (design/site-v2/index.html, brand system v1). Static: settings come from the
 * cached site content (getSiteData); every business figure on the page is a settings read (copy.ts homeV2).
 */
export default async function HomePage() {
  const data = await getSiteData();
  const { settings } = data;
  const c = homeV2(settings);

  return (
    <div data-testid="ods-home">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(organizationLd(data)).replace(/</g, '\\u003c') }} />

      <Hero
        img={{ src: '/images/site-v2/life/hero.webp', alt: '' }}
        eyebrow={c.hero.eyebrow}
        title={c.hero.title}
        lede={c.hero.lede}
        note={c.hero.note}
        facts={c.hero.facts}
        ctas={
          <>
            <GoogleCta look="site-btn site-btn--on-ink" testId="hero-cta">
              {c.hero.primary}
            </GoogleCta>
            <Link href={c.hero.secondary.href} className="site-btn site-btn--ghost-ink">
              {c.hero.secondary.label}
              <Icon icon={ArrowRight} size="sm" className="rtl:-scale-x-100" />
            </Link>
          </>
        }
      />

      <Sec id="problem" tone="white" label={c.problem.eyebrow} title={c.problem.title} lede={c.problem.lede}>
        <ProblemTable head={c.problem.head} rows={c.problem.rows} hint={c.problem.hint} />
      </Sec>

      <Sec id="family" label={c.family.eyebrow} title={c.family.title} lede={c.family.lede}>
        <FamilyGrid settings={settings} lines={c.family.lines} rowLabels={c.family.rowLabels} more={c.family.more} note={c.family.note} />
      </Sec>

      <PhotoBand id="band" img="/images/site-v2/life/inspect.webp" alt={c.band.alt} title={c.band.title} body={c.band.body} />

      <Sec id="learn" tone="white" label={c.learn.eyebrow} title={c.learn.title} lede={c.learn.lede}>
        <TeachBlocks blocks={c.learn.blocks} />
      </Sec>

      <Sec id="people" tone="ink" label={c.people.eyebrow} title={c.people.title} lede={c.people.lede}>
        <PeopleRow cards={c.people.cards} />
        <p className="mt-7">
          <Link href={c.people.cta.href} className="site-btn site-btn--on-ink">
            {c.people.cta.label}
            <Icon icon={ArrowRight} size="sm" className="rtl:-scale-x-100" />
          </Link>
        </p>
      </Sec>

      <Sec id="countries" tone="white" label={c.countries.eyebrow} title={c.countries.title} lede={c.countries.lede}>
        <CountryPills countries={settings.deliveryCountries} empty={c.countries.empty} elsewhere={c.countries.elsewhere} />
      </Sec>

      <Sec
        id="faq"
        label={c.faq.eyebrow}
        title={c.faq.title}
        lede={
          <>
            {c.faq.lede}{' '}
            <Link href="/help" className="font-bold text-coral-text underline underline-offset-4 hover:decoration-2">
              {c.faq.all}
            </Link>
          </>
        }
      >
        <SiteFaq items={c.faq.items} />
      </Sec>

      <CtaBand title={c.cta.title} body={c.cta.body}>
        <GoogleCta look="site-btn site-btn--on-ink">{c.cta.primary}</GoogleCta>
        <Link href={c.cta.secondary.href} className="site-btn site-btn--ghost-ink">
          {c.cta.secondary.label}
        </Link>
      </CtaBand>
    </div>
  );
}
