import { Suspense } from 'react';
import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { Card } from '@octopus/ui/components/card';
import { Skeleton } from '@octopus/ui/components/states';
import { Icon } from '@octopus/ui/icon';
import { buttonClass } from '@octopus/ui/styles';
import { block, getSiteContent } from '@/lib/content';
import { parts } from '@/components/store/seo';
import { Container, FinalCta, HeroPhoto, Steps } from '../_components/blocks';
import { OdsSupplierApplyForm } from './_components/apply-form';

export const metadata: Metadata = {
  title: 'Sell on Octopus B2B — become a verified supplier',
  description: 'List your factory on Octopus B2B and reach wholesale buyers in the Gulf, Africa and worldwide. Free to apply; we handle buyers, payment and export paperwork.',
  alternates: { canonical: '/suppliers' },
};

const OFFER =
  'Buyers you would not reach alone|Wholesale importers, retailers and dropshippers in the Gulf, Africa, Europe and Asia send RFQs every day.;' +
  'Paid through escrow|Buyers pay a deposit into escrow before you produce; the balance is released after QC and shipping.;' +
  'We handle the export work|Our China offices do QC, consolidation, export documents and shipping for every order.;' +
  'No listing fee|Applying and listing are free. We earn a margin on orders we bring you.';
const REQUIRE =
  'A registered Chinese company with a valid business licence (USCC);Your own factory or a long-term factory partner;MOQ, price tiers and lead times you can keep;Product photos, specifications and, where needed, certificates (CE, RoHS, FCC…);Willingness to accept a factory audit and pre-shipment QC';
const STEPS =
  'Apply|Send the form below with your licence number and a product sheet.;' +
  'Review|We check your licence and product range, usually within 3 working days.;' +
  'Audit|A sourcing lead visits or video-audits the factory.;' +
  'Go live|We list your products as a verified factory (buyers see only your country and region, never your company name or code) and start sending RFQs.';

/** "What you get" photos, keyed by the card heading (762 × 536). A heading not listed here keeps the plain card. */
const OFFER_PHOTOS: Record<string, { src: string; alt: string }> = {
  'Buyers you would not reach alone': { src: '/images/marketing/suppliers-buyer-reach.webp', alt: 'Buyers you would not reach alone' },
  'Paid through escrow': { src: '/images/marketing/suppliers-escrow.webp', alt: 'Paid through escrow' },
  'We handle the export work': { src: '/images/marketing/suppliers-export.webp', alt: 'We handle the export work' },
  'No listing fee': { src: '/images/marketing/suppliers-no-listing-fee.webp', alt: 'Applying to sell on Octopus B2B' },
};

/** `/suppliers` — ODS public supplier recruitment page with exact CMS copy blocks and ApplyForm. */
export default function SuppliersPage() {
  return (
    <Suspense
      fallback={
        <div aria-busy="true" className="bg-ods-canvas py-12">
          <Container>
            <Skeleton className="h-64 rounded-ods-card" />
          </Container>
        </div>
      }
    >
      <Content />
    </Suspense>
  );
}

async function Content() {
  const { blocks, categories } = await getSiteContent();
  const [h1, intro] = parts(
    blocks,
    'suppliers.hero',
    'Sell on Octopus B2B|Reach wholesale buyers worldwide. We bring the orders, collect payment through escrow and handle QC, export and shipping from our offices in China.',
  );
  const offer = block(blocks, 'suppliers.offer', OFFER)
    .split(';')
    .map((x) => x.split('|'));
  const req = block(blocks, 'suppliers.requirements', REQUIRE).split(';');
  const steps = block(blocks, 'suppliers.steps', STEPS)
    .split(';')
    .map((x) => x.split('|'))
    .filter(([t, b]) => t?.trim() && b?.trim())
    .map(([title, body]) => ({ title: title.trim(), body: body.trim() }));
  const cats = categories
    .filter((c) => c.level === 1)
    .sort((a, b) => a.sort - b.sort)
    .map((c) => c.name);

  return (
    <div data-testid="suppliers-page">
      <HeroPhoto src="/images/marketing/hero-suppliers.webp" alt="A factory partner meeting an Octopus B2B sourcing agent" />
      <section aria-labelledby="sup-h" className="bg-[linear-gradient(135deg,var(--ods-navy-dark)_0%,var(--ods-navy)_55%,var(--ods-navy-hover)_100%)] text-white">
        <Container className="py-12 ods-tablet:py-18">
          <Breadcrumbs
            items={[{ label: 'Home', href: '/' }, { label: 'Sell on Octopus B2B' }]}
            className="[&_a]:text-white/85 [&_a:hover]:text-white [&_span]:text-white [&_svg]:text-white/80"
          />
          <h1 id="sup-h" className="mt-4 max-w-[740px] text-ods-display leading-[var(--ods-leading-display)] font-bold tracking-tight text-white">
            {h1}
          </h1>
          <p className="mt-3 max-w-[680px] text-ods-body text-white/85">{intro}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <a href="#apply" className={buttonClass('accent')}>
              Apply to sell
            </a>
            <Link href="/staff/login" className={buttonClass('on-navy')}>
              Supplier and staff sign-in
            </Link>
          </div>
        </Container>
      </section>

      <section aria-labelledby="offer-h" className="bg-ods-surface py-12">
        <Container>
          <h2 id="offer-h" className="m-0 text-ods-h1 font-bold text-ods-navy">
            What you get
          </h2>
          <div className="mt-6 grid gap-4 ods-tablet:grid-cols-2 ods-desktop:grid-cols-4">
            {offer.map(([t, b]) => {
              const photo = OFFER_PHOTOS[t?.trim() ?? ''];
              return photo ? (
                <article key={t} className="min-w-0 overflow-hidden rounded-ods-card border border-ods-line bg-ods-surface shadow-ods-card" data-testid="offer-card">
                  <Image
                    src={photo.src}
                    alt={photo.alt}
                    width={762}
                    height={536}
                    quality={82}
                    loading="lazy"
                    sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 381px"
                    className="block aspect-[762/536] h-auto w-full object-cover"
                  />
                  <div className="p-ods-pad-card">
                    <h3 className="m-0 mb-3 text-ods-h2">{t}</h3>
                    <p className="m-0 text-ods-table text-ods-slate">{b}</p>
                  </div>
                </article>
              ) : (
                <Card key={t} title={t} headingLevel={3}>
                  <p className="m-0 text-ods-table text-ods-slate">{b}</p>
                </Card>
              );
            })}
          </div>
        </Container>
      </section>

      <section aria-label="Requirements and process" className="bg-ods-canvas py-12">
        <Container className="flex flex-col gap-10">
          <section aria-labelledby="steps-h">
            <h2 id="steps-h" className="m-0 mb-5 text-ods-h1 font-bold text-ods-navy">
              How it works
            </h2>
            <Steps steps={steps} />
          </section>

          <section aria-labelledby="req-h">
            <Card title="Requirements" headingLevel={2}>
              <ul className="m-0 grid list-none gap-3 p-0 ods-tablet:grid-cols-2">
                {req.map((r) => (
                  <li key={r} className="flex items-start gap-2.5 text-ods-body text-ods-text">
                    <Icon icon={Check} size="sm" className="mt-1 shrink-0 text-ods-success" />
                    <span>{r}</span>
                  </li>
                ))}
              </ul>
            </Card>
          </section>

          <section id="apply" aria-labelledby="apply-h" className="scroll-mt-24">
            <Card title="Apply to sell" headingLevel={2} description="Takes about 3 minutes. Fields marked * are required.">
              <OdsSupplierApplyForm categories={cats} />
            </Card>
          </section>
        </Container>
      </section>

      <FinalCta />
    </div>
  );
}
