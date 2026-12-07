import { Suspense } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Card } from '@octopus/ui/components/card';
import { Skeleton } from '@octopus/ui/components/states';
import { buttonClass } from '@octopus/ui/styles';
import { getSiteContent } from '@/lib/content';
import { getTkServices } from '@/lib/turnkey/catalogue';
import { TK_SERVICE_PHOTOS, servicePrice, type TkService } from '@/lib/turnkey/format';
import { Container, FinalCta } from '../../_components/blocks';
import { PageHeader } from '../../_components/page-header';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';

export const metadata: Metadata = {
  title: { absolute: 'Turnkey services and starting fees | Octopus B2B' },
  description: 'Consultation, layout drawing, sourcing, factory audit, inspection, Visit China trips and a dedicated account manager. Every fee is a starting price, paid before work starts.',
  alternates: { canonical: '/turnkey/services' },
};

const GROUPS: { code: TkService['group_code']; title: string; intro: string }[] = [
  { code: 'core', title: 'Plan and source', intro: 'Every project starts with a consultation.' },
  { code: 'qc', title: 'Quality control', intro: 'Each check is paid before it starts.' },
  { code: 'visit', title: 'Visit China with us', intro: 'Guided factory and sourcing trips.' },
  { code: 'trip_extra', title: 'Trip extras', intro: 'Add them to your China visit.' },
  { code: 'manager', title: 'Your account manager', intro: 'One named contact for your project, with cover when away.' },
];

/** `/turnkey/services` — ODS Turnkey services and starting fees page. */
export default function OdsTurnkeyServicesPage() {
  return (
    <Suspense
      fallback={
        <div aria-busy="true" className="bg-ods-canvas py-10">
          <Container>
            <Skeleton className="h-96 rounded-ods-card" />
          </Container>
        </div>
      }
    >
      <Services />
    </Suspense>
  );
}

async function Services() {
  const [services, { settings }] = await Promise.all([getTkServices(), getSiteContent()]);
  if (settings['turnkey.enabled'] === false) notFound();

  return (
    <div data-testid="tk-services">
      <PageHeader
        title="Services and starting fees"
        intro="Every price is a starting price, because some projects need more. We set the exact fee with you, and you pay before the work starts."
        crumbs={[{ label: 'Home', href: '/' }, { label: 'Turnkey projects', href: '/turnkey' }, { label: 'Services and starting fees' }]}
      />

      <section aria-label="Service fees" className="bg-ods-canvas py-10 ods-tablet:py-12">
        <Container className="flex flex-col gap-10">
          {GROUPS.map((g) => {
            const items = services.filter((s) => s.group_code === g.code);
            if (!items.length) return null;
            return (
              <section key={g.code} aria-labelledby={`tk-g-${g.code}`}>
                <h2 id={`tk-g-${g.code}`} className="m-0 text-ods-h1 font-bold text-ods-navy">
                  {g.title}
                </h2>
                <p className="m-0 mt-1 text-ods-body text-ods-slate">{g.intro}</p>
                <ul className="m-0 mt-4 grid list-none grid-cols-1 gap-4 p-0 ods-tablet:grid-cols-2">
                  {items.map((s) => (
                    <li key={s.code} id={s.code} className="flex min-w-0 scroll-mt-24" data-testid={`tk-service-${s.code}`}>
                      <Card className="flex w-full flex-col overflow-hidden" bodyClassName="flex flex-1 flex-col p-0">
                        {TK_SERVICE_PHOTOS[s.code] ? (
                          <div className="relative aspect-[3/2] w-full bg-ods-canvas">
                            <Image
                              src={TK_SERVICE_PHOTOS[s.code].src}
                              alt={TK_SERVICE_PHOTOS[s.code].alt}
                              fill
                              sizes="(min-width:1200px) 520px, (min-width:768px) 50vw, 100vw"
                              className="object-cover"
                              style={TK_SERVICE_PHOTOS[s.code].pos ? { objectPosition: TK_SERVICE_PHOTOS[s.code].pos } : undefined}
                            />
                          </div>
                        ) : null}
                        <div className="p-ods-pad-card">
                          <div className="flex items-start justify-between gap-3">
                            <h3 className="m-0 text-ods-body font-bold text-ods-navy">{s.name}</h3>
                            <span className="font-bold text-ods-navy tabular-nums whitespace-nowrap">{servicePrice(s)}</span>
                          </div>
                          {s.rule_text ? <p className="m-0 mt-2 text-ods-small text-ods-slate">{s.rule_text}</p> : null}
                        </div>
                      </Card>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <p className="m-0 text-ods-body text-ods-navy">Ready to start? The first step is a consultation.</p>
              <Link href="/account/turnkey/new" className={buttonClass('primary')}>
                Book a consultation
              </Link>
            </div>
          </Card>

          <Suspense fallback={null}>
            <CalculatorEmbedLoader code="E" title="Estimate" loginHref="/login?next=%2Fturnkey%2Fservices" initialInputs={{ mode: 'both' }} />
          </Suspense>

          <p className="m-0 text-ods-table text-ods-slate">
            Visiting China with us? Read the{' '}
            <Link href="/turnkey/terms" className="font-semibold text-ods-blue underline underline-offset-4" data-testid="tk-terms-link">
              terms and legal
            </Link>{' '}
            (China visit terms, privacy and passport uploads).
          </p>
        </Container>
      </section>
      <FinalCta />
    </div>
  );
}
