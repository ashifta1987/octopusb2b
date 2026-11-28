import { Suspense } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { Card } from '@octopus/ui/components/card';
import { Skeleton } from '@octopus/ui/components/states';
import { buttonClass } from '@octopus/ui/styles';
import { cx } from '@octopus/ui/cx';
import { block, getSiteContent } from '@/lib/content';
import { getTkServices, getTurnkeyCatalogue } from '@/lib/turnkey/catalogue';
import { servicePrice, tkImageUrl } from '@/lib/turnkey/format';
import { siteImage, shareImage } from '@/lib/site-images';
import { Container, Faq } from '../../_components/blocks';
import { OdsCatalogueClient } from './_components/catalogue-client';

const DESC =
  'Pick a project to see what it involves, or ask us for a new one: cafés, gyms, laundries, vending, clinics, small factories and more. You deal only with Octopus, from first enquiry to handover.';

export async function generateMetadata(): Promise<Metadata> {
  const { projects } = await getTurnkeyCatalogue();
  const title = `Turnkey catalogue: ${projects.length || 'ready-made'} projects set up from China`;
  const og = shareImage('share-turnkey');
  return {
    title: { absolute: `${title} | Octopus B2B` },
    description: DESC,
    alternates: { canonical: '/turnkey/catalogue' },
    openGraph: { title, description: DESC, url: '/turnkey/catalogue', type: 'website', images: [og] },
    twitter: { card: 'summary_large_image', title, description: DESC, images: [og.url] },
  };
}

const PHASES: [string, string, boolean][] = [
  ['Enquiry', 'Choose a project or request a new one.', false],
  ['Consultation', 'The fee is agreed with you.', true],
  ['Design', 'Layout drawings, with 3 versions free.', true],
  ['Sourcing', 'Factory quotes are collected, and you deal only with Octopus.', true],
  ['Quote and deposit', 'Approve the quote and pay the deposit.', true],
  ['Production and QC', 'Factory audits and inspections.', true],
  ['Shipment', 'Booking, tracking and shipping documents.', true],
  ['Handover', 'Final documents, sign-off and an optional China visit.', true],
];

/** `/turnkey/catalogue` — ODS turnkey catalogue page. */
export default function OdsTurnkeyCataloguePage() {
  return (
    <Suspense
      fallback={
        <div aria-busy="true" className="bg-ods-canvas py-10">
          <Container>
            <Skeleton className="h-[520px] rounded-ods-card" />
          </Container>
        </div>
      }
    >
      <Catalogue />
    </Suspense>
  );
}

async function Catalogue() {
  const [{ projects }, services, { settings, blocks }] = await Promise.all([getTurnkeyCatalogue(), getTkServices(), getSiteContent()]);
  if (settings['turnkey.enabled'] === false) notFound();

  const visit = services.find((s) => s.code === 'visit_china');
  const sb = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const cards = projects.map((p) => ({ ...p, image: tkImageUrl(p.hero_image_path, sb) }));
  const count = projects.length || 300;
  const visitImg = siteImage('turnkey-visit');
  const team = siteImage('home-team');
  const faq = block(blocks, 'turnkey.faq', '')
    .split(';')
    .map((x) => x.split('|'))
    .filter((x) => x[0]?.trim() && x[1]?.trim())
    .map(([q, a]) => ({ q: q!.trim(), a: a!.trim() }));
  const reports = block(blocks, 'turnkey.sample_reports', '')
    .split(';')
    .map((x) => x.split('|'))
    .filter((x) => x[0]?.trim() && /^(https:\/\/|\/)/.test(x[1]?.trim() ?? ''));

  return (
    <div data-testid="tk-catalogue">
      <section aria-labelledby="tk-h1" className="border-b border-ods-line bg-ods-surface">
        <Container className="py-10 ods-tablet:py-12">
          <Breadcrumbs items={[{ label: 'Home', href: '/' }, { label: 'Turnkey projects', href: '/turnkey' }, { label: 'Catalogue' }]} />
          <div className="mt-6 flex flex-wrap items-center justify-between gap-8">
            <div className="min-w-0 flex-[1_1_480px] max-w-[660px]">
              <p className="m-0 text-ods-small font-bold tracking-wide text-ods-svc-turnkey uppercase">Turnkey projects</p>
              <h1 id="tk-h1" className="m-0 mt-2 text-ods-display leading-[var(--ods-leading-display)] font-bold tracking-tight text-ods-navy">
                Your complete business, set up from China
              </h1>
              <p className="m-0 mt-3 text-ods-body text-ods-slate">
                Pick a project to see what it involves, or ask us for a new one. You deal only with Octopus, from first enquiry to handover.
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                <a href="#projects" className={buttonClass('primary')}>
                  Browse {count} projects
                </a>
                <a href="#phases" className={buttonClass('secondary')}>
                  How it works
                </a>
              </div>
            </div>

            <Link
              href="/turnkey/services#visit_china"
              data-testid="tk-visit-banner"
              className="flex min-w-0 flex-[1_1_360px] max-w-[520px] items-center gap-5 rounded-ods-card bg-ods-navy p-6 text-white shadow-ods-card transition-colors hover:bg-ods-navy-hover"
            >
              <span className="relative block size-24 shrink-0 overflow-hidden rounded-ods-control bg-white/10 ods-tablet:size-28">
                <Image src={visitImg.src} alt={visitImg.alt} fill sizes="120px" className="object-cover" />
              </span>
              <span className="min-w-0">
                <span className="block text-ods-small font-bold tracking-wide text-ods-teal uppercase">Visit China with us</span>
                <span className="mt-1 block text-ods-h1 font-bold text-white">{visit ? servicePrice(visit) : 'Price on request'}</span>
                <span className="mt-1 block text-ods-small text-white/85">
                  Guided factory and sourcing trips.{visit?.rule_text ? ` ${visit.rule_text}` : ''}
                </span>
                <span className="mt-2 inline-block text-ods-small font-semibold text-white underline underline-offset-4">See the trip and extras →</span>
              </span>
            </Link>
          </div>
        </Container>
      </section>

      <section id="projects" aria-labelledby="tk-projects-h" className="scroll-mt-20 bg-ods-canvas py-12">
        <Container>
          <OdsCatalogueClient projects={cards} />
        </Container>
      </section>

      <section id="phases" aria-labelledby="tk-how-h" className="scroll-mt-20 bg-ods-navy py-12 text-white ods-tablet:py-18">
        <Container>
          <h2 id="tk-how-h" className="m-0 text-ods-h1 font-bold text-white">
            How it works: eight phases
          </h2>
          <p className="m-0 mt-2 text-ods-body text-white/85">Each paid phase starts after your payment is confirmed. Only the enquiry is free.</p>
          <ol className="m-0 mt-8 grid list-none gap-4 p-0 ods-tablet:grid-cols-2 ods-desktop:grid-cols-4" data-testid="tk-phases">
            {PHASES.map(([t, b, paid], i) => (
              <li key={t} className="rounded-ods-card border border-white/15 bg-white/5 p-ods-pad-card">
                <div className="flex items-center justify-between gap-2">
                  <span aria-hidden="true" className="grid size-8 place-items-center rounded-full bg-ods-teal text-ods-label font-bold text-ods-navy">
                    {i + 1}
                  </span>
                  <span
                    className={cx(
                      'rounded-ods-pill px-2.5 py-0.5 text-ods-small font-semibold',
                      paid ? 'bg-ods-warning-tint text-ods-warning' : 'bg-ods-success-tint text-ods-success',
                    )}
                  >
                    {paid ? 'Paid first' : 'Free'}
                  </span>
                </div>
                <h3 className="m-0 mt-3 text-ods-body font-bold text-white">{t}</h3>
                <p className="m-0 mt-1 text-ods-small text-white/80">{b}</p>
              </li>
            ))}
          </ol>
          <p className="m-0 mt-6">
            <Link href="/turnkey/services" className="inline-flex min-h-11 items-center font-semibold text-white underline underline-offset-4">
              See every service and starting fee →
            </Link>
          </p>
        </Container>
      </section>

      <section aria-labelledby="tk-team-h" data-testid="tk-team" className="bg-ods-surface py-12 ods-tablet:py-18">
        <Container>
          <h2 id="tk-team-h" className="m-0 text-ods-h1 font-bold text-ods-navy">
            Your team in China
          </h2>
          <div className="mt-6 grid items-start gap-6 ods-desktop:grid-cols-[1.5fr_1fr]">
            <div className="relative aspect-[3/2] overflow-hidden rounded-ods-card border border-ods-line bg-ods-canvas">
              <Image src={team.src} alt={team.alt} fill sizes="(min-width:1200px) 760px, 100vw" className="object-cover" data-testid="tk-team-photo" />
            </div>
            <ul className="m-0 flex list-none flex-col gap-4 p-0">
              {[
                ['Factory visits with you', 'We walk the floor beside you.'],
                ['Audits and inspections', 'Checked before goods ship.'],
                ['Reports you can check', 'Clear records for every step.'],
              ].map(([t, b]) => (
                <li key={t}>
                  <Card title={t} headingLevel={3}>
                    <p className="m-0 text-ods-table text-ods-slate">{b}</p>
                  </Card>
                </li>
              ))}
            </ul>
          </div>
          <p className="m-0 mt-5 text-ods-table text-ods-slate">
            China visit terms, privacy and passport uploads: see{' '}
            <Link href="/turnkey/terms" className="font-semibold text-ods-blue underline underline-offset-4" data-testid="tk-terms-link">
              Terms
            </Link>
            .
          </p>
        </Container>
      </section>

      {reports.length > 0 ? (
        <section aria-labelledby="tk-reports-h" className="bg-ods-canvas py-10">
          <Container>
            <h2 id="tk-reports-h" className="m-0 text-ods-h2 font-bold text-ods-navy">
              Sample reports
            </h2>
            <ul className="m-0 mt-4 flex list-none flex-wrap gap-3 p-0">
              {reports.map(([label, href]) => (
                <li key={href}>
                  <a href={href!.trim()} className={buttonClass('secondary', 'sm')}>
                    {label!.trim()}
                  </a>
                </li>
              ))}
            </ul>
          </Container>
        </section>
      ) : null}

      {faq.length > 0 ? (
        <section aria-labelledby="tk-faq-h" className="bg-ods-surface py-12">
          <Container>
            <h2 id="tk-faq-h" className="m-0 mb-4 text-ods-h1 font-bold text-ods-navy">
              Questions
            </h2>
            <Faq items={faq} />
          </Container>
        </section>
      ) : null}

      <section aria-labelledby="tk-new-h" className="bg-ods-navy py-12 text-center text-white ods-tablet:py-18">
        <Container className="max-w-[720px]">
          <h2 id="tk-new-h" className="m-0 text-ods-h1 font-bold text-white">
            Don&apos;t see your project?
          </h2>
          <p className="m-0 mt-2 text-ods-body text-white/85">Send a free enquiry and we will scope it for you.</p>
          <div className="mt-6">
            <Link href="/account/turnkey/new" className={buttonClass('accent')} data-testid="tk-new-enquiry">
              Start a free enquiry
            </Link>
          </div>
        </Container>
      </section>
    </div>
  );
}
