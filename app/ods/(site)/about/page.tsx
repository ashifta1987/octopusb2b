import { Suspense } from 'react';
import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { Clock, Globe, House, Mail, MapPin, MessageCircle, Phone, ShieldCheck, SquareCheck } from 'lucide-react';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { Card } from '@octopus/ui/components/card';
import { Skeleton } from '@octopus/ui/components/states';
import { Icon } from '@octopus/ui/icon';
import { buttonClass } from '@octopus/ui/styles';
import { block, getSiteContent, type Branch } from '@/lib/content';
import { getHomeLiveData } from '@/components/store/home/live-data';
import { copy, fill, hasToken, n } from '@/components/store/home/shared';
import { siteImage } from '@/lib/site-images';
import { Container, HeroPhoto, FinalCta } from '../_components/blocks';

export const metadata: Metadata = {
  title: 'About Octopus B2B',
  description: 'Sanford Middle East DWC LLC (trading as Octopus B2B) and our verified sourcing offices across China: factory verification, QC and worldwide shipping.',
  alternates: { canonical: '/about' },
};

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const word = (v: number) => WORDS[v] ?? n(v);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const listWords = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

const PILLARS = [ShieldCheck, House, Globe, SquareCheck];

function Bold({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(\*[^*]+\*)/g)
        .filter(Boolean)
        .map((s, i) => (s.startsWith('*') && s.endsWith('*') ? <strong key={i} className="text-ods-navy">{s.slice(1, -1)}</strong> : <span key={i}>{s}</span>))}
    </>
  );
}

/** `/about` — ODS About page using exact CMS content blocks, branches, company_profile, and live stats. */
export default function AboutPage() {
  return (
    <Suspense
      fallback={
        <div aria-busy="true" aria-label="Loading" className="bg-ods-canvas py-12">
          <Container>
            <Skeleton className="h-12 w-2/3" />
            <div className="mt-8 grid gap-4 ods-tablet:grid-cols-2 ods-desktop:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} silent className="h-64 rounded-ods-card" />
              ))}
            </div>
          </Container>
        </div>
      }
    >
      <AboutContent />
    </Suspense>
  );
}

async function AboutContent() {
  const [{ blocks, company, branches, settings }, live] = await Promise.all([getSiteContent(), getHomeLiveData()]);
  const offices = branches.filter((b) => (b.country ?? 'China') === 'China');
  const verified = (settings.logistics_stats ?? {}) as { countries?: string };
  const num = (k: string) => (typeof settings[k] === 'number' ? (settings[k] as number) : Number(settings[k] ?? NaN));
  const wa = company?.whatsapp ? `https://wa.me/${company.whatsapp.replace(/\D/g, '')}` : null;

  const vars = {
    legal_name: company?.legal_name,
    offices_word: offices.length ? word(offices.length) : null,
    Offices_word: offices.length ? cap(word(offices.length)) : null,
    countries: verified.countries || null,
    cities: offices.length ? listWords(offices.map((o) => o.city ?? o.name)) : null,
    deposit_pct: Number.isFinite(num('deposit_pct')) ? num('deposit_pct') : null,
    claim_visible_days: Number.isFinite(num('claim_visible_days')) ? num('claim_visible_days') : null,
    claim_hidden_days: Number.isFinite(num('claim_hidden_days')) ? num('claim_hidden_days') : null,
  };
  const t = (key: string, fb = '') => fill(block(blocks, key, fb), vars);

  let title = t('about.hero.title', 'Sourcing from {offices_word} China hubs. Shipping to {countries} countries.');
  if (hasToken(title)) title = t('about.hero.title_plain', 'Sourcing from {offices_word} China hubs. Shipping worldwide.');
  if (hasToken(title)) title = block(blocks, 'about.title', 'About Octopus B2B');
  const eyebrowText = t('about.hero.eyebrow', 'About · {legal_name}');
  const [bRfq, bOffices, bWa] = copy(blocks, 'about.hero.buttons', 'Send us an RFQ|See our offices|WhatsApp sales');

  const labels = copy(blocks, 'about.stats.labels', 'Sourcing offices in China|Verified suppliers|Products listed|Markets we ship to|Markets with orders');
  const stats = [
    { v: offices.length ? n(offices.length) : '', l: labels[0] },
    { v: live.verifiedSuppliers ? n(live.verifiedSuppliers) : '', l: labels[1] },
    { v: live.products ? n(live.products) : '', l: labels[2] },
    verified.countries ? { v: verified.countries, l: labels[3] } : { v: live.markets ? n(live.markets) : '', l: labels[4] },
  ].filter((s) => s.v && s.l);

  const who = copy(blocks, 'about.who.body', '', vars).filter((p) => p && !hasToken(p));
  const pillars = copy(blocks, 'about.pillars', '', vars)
    .map((p, i) => {
      const [h, d] = p.split('~');
      const body = d && hasToken(d) && i === 2 ? block(blocks, 'about.pillars.reach_plain', '') : d;
      return { h: h?.trim(), d: body?.trim(), IconComp: PILLARS[i % PILLARS.length] };
    })
    .filter((p) => p.h && p.d && !hasToken(p.d));

  const offTitle = t('about.offices.title', '{Offices_word} cities. {Offices_word} specialities.');
  const promises = copy(blocks, 'about.promises', '', vars)
    .map((p) => {
      const [h, d] = p.split('~');
      return { h: h?.trim(), d: d?.trim() };
    })
    .filter((p) => p.h && p.d && !hasToken(p.h) && !hasToken(p.d));
  const partners = copy(blocks, 'about.partners', '').filter(Boolean);
  const [cRfq, cSupplier] = copy(blocks, 'about.company.buttons', 'Send us an RFQ|Become a supplier');
  const teamImg = siteImage('about-team');
  const officeImg = siteImage('about-office');

  return (
    <div data-testid="about-page">
      <HeroPhoto src="/images/marketing/hero-about.webp" alt="Octopus B2B sourcing office in China" />
      <section aria-labelledby="about-h" className="bg-[linear-gradient(135deg,var(--ods-navy-dark)_0%,var(--ods-navy)_55%,var(--ods-navy-hover)_100%)] text-white">
        <Container className="grid items-center gap-10 py-12 ods-tablet:py-18 ods-desktop:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <div className="min-w-0">
            <Breadcrumbs
              items={[{ label: 'Home', href: '/' }, { label: 'About us' }]}
              className="[&_a]:text-white/85 [&_a:hover]:text-white [&_span]:text-white [&_svg]:text-white/80"
            />
            {!hasToken(eyebrowText) ? (
              <p className="mt-4 inline-flex rounded-ods-pill bg-white/10 px-3 py-1 text-ods-small font-semibold text-white">{eyebrowText}</p>
            ) : null}
            <h1 id="about-h" className="mt-3 text-ods-display leading-[var(--ods-leading-display)] font-bold tracking-tight text-white">
              {title}
            </h1>
            {t('about.hero.subtitle') ? <p className="mt-4 max-w-[640px] text-ods-body text-white/85">{t('about.hero.subtitle')}</p> : null}
            <div className="mt-6 flex flex-wrap gap-3">
              <Link href="/request/sourcing" className={buttonClass('accent')}>
                {bRfq}
              </Link>
              <a href="#offices" className={buttonClass('on-navy')}>
                {bOffices}
              </a>
              {wa && bWa ? (
                <a href={wa} target="_blank" rel="noopener noreferrer" className={buttonClass('on-navy')}>
                  <Icon icon={MessageCircle} size="sm" />
                  {bWa}
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              ) : null}
            </div>
          </div>

          {stats.length > 0 ? (
            <dl className="grid grid-cols-2 gap-3" aria-label="Octopus B2B in numbers">
              {stats.map((s) => (
                <div key={s.l} className="flex flex-col-reverse rounded-ods-card border border-white/15 bg-white/5 p-ods-pad-card">
                  <dt className="mt-1.5 text-ods-small text-white/80">{s.l}</dt>
                  <dd className="m-0 text-[28px] leading-none font-bold text-white tabular-nums">{s.v}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </Container>
      </section>

      <section aria-labelledby="who-h" className="bg-ods-surface py-12 ods-tablet:py-18">
        <Container className="grid items-start gap-8 ods-desktop:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <div>
            <p className="text-ods-small font-bold tracking-wide text-ods-blue uppercase">{t('about.who.eyebrow', 'Who we are')}</p>
            <h2 id="who-h" className="mt-1 text-ods-h1 font-bold text-ods-navy">
              {t('about.who.title', 'One team on the ground in China')}
            </h2>
          </div>
          <div className="flex min-w-0 flex-col gap-5">
            {who.map((p, i) => (
              <p key={i} className="m-0 text-ods-body leading-relaxed text-ods-text">
                <Bold text={p} />
              </p>
            ))}
            {pillars.length > 0 ? (
              <ul className="grid gap-4 ods-tablet:grid-cols-2">
                {pillars.map((p) => (
                  <li key={p.h} className="flex min-w-0">
                    <Card className="flex-1">
                      <span aria-hidden="true" className="grid size-9 place-items-center rounded-ods-control bg-ods-blue-tint text-ods-blue">
                        <Icon icon={p.IconComp} />
                      </span>
                      <h3 className="mt-3 text-ods-body font-bold text-ods-navy">{p.h}</h3>
                      <p className="m-0 mt-1 text-ods-table text-ods-slate">{p.d}</p>
                    </Card>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </Container>
      </section>

      <section aria-label="Our team and warehouse" className="bg-ods-canvas py-12">
        <Container>
          <div className={`grid items-start gap-5 ${teamImg.supplied ? 'ods-desktop:grid-cols-[1.4fr_1fr]' : ''}`}>
            {teamImg.supplied ? (
              <figure className="m-0">
                <Image src={teamImg.src} alt={teamImg.alt} width={960} height={640} sizes="(min-width:1200px) 760px, 100vw" className="aspect-[3/2] w-full rounded-ods-card border border-ods-line object-cover" />
                <figcaption className="mt-2 text-ods-small text-ods-slate">The Octopus team in China.</figcaption>
              </figure>
            ) : null}
            <figure className="m-0">
              <Image src={officeImg.src} alt={officeImg.alt} width={960} height={640} sizes="(min-width:1200px) 540px, 100vw" className="aspect-[3/2] w-full rounded-ods-card border border-ods-line object-cover" />
              <figcaption className="mt-2 text-ods-small text-ods-slate">Our warehouse in Foshan, China.</figcaption>
            </figure>
          </div>
        </Container>
      </section>

      <section id="offices" aria-labelledby="off-h" className="scroll-mt-20 bg-ods-surface py-12 ods-tablet:py-18">
        <Container>
          <p className="text-ods-small font-bold tracking-wide text-ods-blue uppercase">{t('about.offices.eyebrow', 'Our offices in China')}</p>
          <h2 id="off-h" className="mt-1 text-ods-h1 font-bold text-ods-navy">
            {hasToken(offTitle) ? t('about.offices.eyebrow', 'Our offices in China') : offTitle}
          </h2>
          {t('about.offices.intro') ? <p className="mt-2 max-w-[680px] text-ods-body text-ods-slate">{t('about.offices.intro')}</p> : null}
          {offices.length ? (
            <div className="mt-8 grid gap-4 ods-tablet:grid-cols-2 ods-desktop:grid-cols-4">
              {offices.map((o) => (
                <OfficeCard key={o.id} o={o} />
              ))}
            </div>
          ) : (
            <Card className="mt-6">
              <p className="m-0 text-center text-ods-body text-ods-slate">{t('about.offices.empty', 'Office details are being updated.')}</p>
            </Card>
          )}
        </Container>
      </section>

      {/* Illustrative office concepts (not photographs of the premises) — originally specced for the home page. */}
      <section aria-labelledby="teams-h" className="bg-ods-canvas py-12" data-testid="about-office-concepts">
        <Container>
          <h2 id="teams-h" className="m-0 text-ods-h1 font-bold text-ods-navy">
            Three offices, one team
          </h2>
          <ul className="m-0 mt-6 grid list-none gap-4 p-0 ods-tablet:grid-cols-3">
            {OFFICE_CONCEPTS.map((c) => (
              <li key={c.heading} className="min-w-0 overflow-hidden rounded-ods-card border border-ods-line bg-ods-surface shadow-ods-card">
                <Image
                  src={c.src}
                  alt={`Illustration of the Octopus B2B ${c.city} office`}
                  width={762}
                  height={536}
                  quality={82}
                  loading="lazy"
                  sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 381px"
                  className="block aspect-[762/536] h-auto w-full object-cover"
                />
                <h3 className="m-0 p-ods-pad-card text-ods-h2 font-bold text-ods-navy">{c.heading}</h3>
              </li>
            ))}
          </ul>
          <p className="m-0 mt-4 text-ods-small text-ods-slate">Illustrative — our teams in Shenzhen, Dubai and Hong Kong.</p>
        </Container>
      </section>

      {promises.length > 0 ? (
        <section aria-labelledby="pr-h" className="bg-ods-canvas py-12 ods-tablet:py-18">
          <Container className="grid items-start gap-8 ods-desktop:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
            <div>
              <p className="text-ods-small font-bold tracking-wide text-ods-info uppercase">{t('about.promises.eyebrow', 'The way we work')}</p>
              <h2 id="pr-h" className="mt-1 text-ods-h1 font-bold text-ods-navy">
                {t('about.promises.title', 'What we promise every buyer')}
              </h2>
            </div>
            <ul className="grid gap-4 ods-tablet:grid-cols-2">
              {promises.map((p) => (
                <li key={p.h} className="flex min-w-0">
                  <Card className="flex-1" title={p.h} headingLevel={3}>
                    <p className="m-0 text-ods-table text-ods-slate">{p.d}</p>
                  </Card>
                </li>
              ))}
            </ul>
          </Container>
        </section>
      ) : null}

      {company ? (
        <section aria-labelledby="co-h" className="bg-ods-surface py-12">
          <Container>
            <Card className="p-ods-pad-card ods-tablet:p-8">
              <div className="flex flex-wrap items-start justify-between gap-8">
                <div className="min-w-0 flex-[1_1_440px]">
                  <p className="text-ods-small font-bold tracking-wide text-ods-blue uppercase">{t('about.company.eyebrow', 'Company details')}</p>
                  <h2 id="co-h" className="mt-1 text-ods-h1 font-bold text-ods-navy">
                    {company.legal_name}
                  </h2>
                  {company.legal_name_ar ? (
                    <p className="mt-1 text-ods-table text-ods-slate" lang="ar" dir="rtl">
                      {company.legal_name_ar}
                    </p>
                  ) : null}
                  {company.legal_name_cn ? (
                    <p className="mt-1 text-ods-table text-ods-slate" lang="zh-CN">
                      {company.legal_name_cn}
                    </p>
                  ) : null}
                  <dl className="mt-4 flex flex-col gap-2 text-ods-table text-ods-text">
                    {(
                      [
                        ['Trading as', company.brand],
                        ['Licence / Reg.', company.registration_no],
                        ['TRN / Tax ID', company.tax_id],
                        ['Registered', company.registered_in],
                        ['Address', company.address],
                        ['Governing law', company.governing_law],
                        ['Director', company.contact_person],
                        [
                          'General email',
                          company.email ? (
                            <a href={`mailto:${company.email}`} className="inline-flex min-h-11 items-center font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
                              {company.email}
                            </a>
                          ) : null,
                        ],
                        [
                          'Phone / WhatsApp',
                          company.phone ? (
                            wa ? (
                              <a href={wa} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
                                {company.phone}
                                <span className="sr-only"> (opens in a new tab)</span>
                              </a>
                            ) : (
                              <span className="tabular-nums">{company.phone}</span>
                            )
                          ) : null,
                        ],
                      ] as const
                    )
                      .filter(([, v]) => v)
                      .map(([k, v]) => (
                        <div key={k} className="flex flex-wrap gap-x-3">
                          <dt className="font-semibold text-ods-navy ods-tablet:min-w-[130px]">{k}</dt>
                          <dd className="m-0 min-w-0 break-words">{v}</dd>
                        </div>
                      ))}
                  </dl>
                </div>

                <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-4">
                  {partners.length > 0 ? (
                    <div>
                      <p className="text-ods-label font-bold text-ods-navy">{t('about.partners.title', 'Partner network')}</p>
                      <ul className="mt-2 flex flex-wrap gap-2">
                        {partners.map((p) => (
                          <li key={p} className="rounded-ods-pill border border-ods-line bg-ods-canvas px-3 py-1 text-ods-small font-semibold text-ods-navy">
                            {p}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-3">
                    <Link href="/request/sourcing" className={buttonClass('primary')}>
                      {cRfq}
                    </Link>
                    <Link href="/suppliers" className={buttonClass('secondary')}>
                      {cSupplier}
                    </Link>
                  </div>
                </div>
              </div>
            </Card>
          </Container>
        </section>
      ) : null}

      {/* One real portrait for now; a team grid comes when there are four or more (owner, 1 Dec 2026). */}
      <section aria-labelledby="deal-h" className="bg-ods-canvas py-12" data-testid="about-person">
        <Container>
          <h2 id="deal-h" className="m-0 text-ods-h1 font-bold text-ods-navy">
            Who you deal with
          </h2>
          <figure className="m-0 mt-6 flex flex-wrap items-center gap-6">
            <Image
              src="/images/team/team-01.webp"
              alt="Shameer Abdul Vahab, CEO of Octopus Shenzhen at Octopus B2B"
              width={800}
              height={800}
              quality={85}
              loading="lazy"
              sizes="(max-width:640px) 160px, 200px"
              className="size-40 shrink-0 rounded-full object-cover min-[641px]:size-50"
            />
            <figcaption className="min-w-0">
              <span className="block text-ods-h2 font-bold text-ods-navy">Shameer Abdul Vahab</span>
              <span className="mt-1 block text-ods-body text-ods-slate">CEO, Octopus Shenzhen</span>
            </figcaption>
          </figure>
        </Container>
      </section>

      <FinalCta />
    </div>
  );
}

/** One photo per city card, matched by city name (762 × 536); the card order stays as stored. */
const CITY_PHOTOS: Record<string, { src: string; alt: string }> = {
  shenzhen: { src: '/images/marketing/about-shenzhen.webp', alt: 'Electronics sourcing in Shenzhen' },
  foshan: { src: '/images/marketing/about-foshan.webp', alt: 'Furniture and ceramics sourcing in Foshan' },
  ningbo: { src: '/images/marketing/about-ningbo.webp', alt: 'Hardware sourcing and export through Ningbo' },
  yiwu: { src: '/images/marketing/about-yiwu.webp', alt: 'Small-commodities sourcing in Yiwu' },
};

const OFFICE_CONCEPTS = [
  { src: '/images/marketing/19-shenzhen-office-concept.webp', heading: 'China', city: 'Shenzhen' },
  { src: '/images/marketing/20-dubai-office-concept.webp', heading: 'Dubai', city: 'Dubai' },
  { src: '/images/marketing/21-hong-kong-office-concept.webp', heading: 'Hong Kong', city: 'Hong Kong' },
];

function OfficeCard({ o }: { o: Branch }) {
  const specs = (o.specialities ?? []).filter(Boolean);
  const photo = CITY_PHOTOS[(o.city ?? o.name ?? '').trim().toLowerCase()];
  return (
    <Card as="article" className={`flex flex-col overflow-hidden ${o.is_hq ? 'border-2 border-ods-navy' : ''}`}>
      {photo ? (
        <Image
          src={photo.src}
          alt={photo.alt}
          width={762}
          height={536}
          quality={82}
          loading="lazy"
          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 381px"
          className="-mx-[var(--ods-pad-card)] -mt-[var(--ods-pad-card)] mb-4 block aspect-[762/536] h-auto w-[calc(100%+2*var(--ods-pad-card))] max-w-none object-cover"
          data-testid="city-photo"
        />
      ) : null}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          {o.province ? <span className="text-ods-small font-semibold tracking-wide text-ods-slate uppercase">{o.province}</span> : <span />}
          {o.badge ? (
            <span className={`rounded-ods-pill px-2.5 py-0.5 text-ods-small font-semibold ${o.is_hq ? 'bg-ods-navy text-white' : 'bg-ods-warning-tint text-ods-warning'}`}>
              {o.badge}
            </span>
          ) : null}
        </div>
        <h3 className="m-0 text-ods-h2 font-bold text-ods-navy">
          {o.city ?? o.name}{' '}
          {o.city_local ? (
            <span className="font-semibold text-ods-slate whitespace-nowrap" lang="zh-CN">
              {o.city_local}
            </span>
          ) : null}
        </h3>
        {o.tagline ? <p className="m-0 text-ods-small text-ods-slate">{o.tagline}</p> : null}
        {specs.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5 pt-1" aria-label="Specialities">
            {specs.map((s) => (
              <li key={s} className="rounded-ods-pill bg-ods-blue-tint px-2.5 py-0.5 text-ods-small font-semibold text-ods-navy">
                {s}
              </li>
            ))}
          </ul>
        ) : null}
        {o.description ? <p className="m-0 text-ods-table text-ods-text">{o.description}</p> : null}
      </div>
      <address className="mt-4 flex flex-col gap-1.5 border-t border-ods-line pt-3 text-ods-small not-italic text-ods-text">
        {o.address ? (
          <div className="flex items-start gap-2">
            <Icon icon={MapPin} size="xs" className="mt-0.5 shrink-0 text-ods-blue" />
            <span>{o.address}</span>
          </div>
        ) : null}
        {o.phone ? (
          <div className="flex items-center gap-2">
            <Icon icon={Phone} size="xs" className="shrink-0 text-ods-slate" />
            <a href={`tel:${o.phone.replace(/[^\d+]/g, '')}`} className="inline-flex min-h-11 items-center font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
              {o.phone}
            </a>
          </div>
        ) : null}
        {o.email ? (
          <div className="flex min-w-0 items-center gap-2">
            <Icon icon={Mail} size="xs" className="shrink-0 text-ods-slate" />
            <a href={`mailto:${o.email}`} className="inline-flex min-h-11 items-center break-all font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
              {o.email}
            </a>
          </div>
        ) : null}
        {o.hours ? (
          <div className="flex items-center gap-2 text-ods-slate">
            <Icon icon={Clock} size="xs" className="shrink-0" />
            <span>{o.hours}</span>
          </div>
        ) : null}
      </address>
    </Card>
  );
}
