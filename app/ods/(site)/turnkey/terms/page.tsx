import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Card } from '@octopus/ui/components/card';
import { Skeleton } from '@octopus/ui/components/states';
import { block, getSiteContent } from '@/lib/content';
import { formatCompanyEmailFooter, UAE_ENTITY } from '@/lib/company-entity';
import { getLegalSlugs } from '@/components/store/data';
import { Prose } from '@/components/store/seo';
import { Container } from '../../_components/blocks';
import { PageHeader } from '../../_components/page-header';

export const metadata: Metadata = {
  title: { absolute: 'Turnkey terms and legal | Octopus B2B' },
  description: 'China visit terms, KVKK and GDPR privacy, our independence statement and how passport copies are handled for Turnkey projects.',
  alternates: { canonical: '/turnkey/terms' },
};

const SECTIONS: { key: string; id: string; title: string }[] = [
  { key: 'turnkey.terms.china_visit', id: 'china-visit', title: 'China visit terms' },
  { key: 'turnkey.terms.privacy', id: 'privacy', title: 'KVKK and GDPR privacy' },
  { key: 'turnkey.terms.independence', id: 'independence', title: 'Independence statement' },
  { key: 'turnkey.terms.passport', id: 'passport', title: 'Secure passport upload' },
];

/** `/turnkey/terms` — ODS Turnkey terms and legal document. */
export default function OdsTurnkeyTermsPage() {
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
      <Terms />
    </Suspense>
  );
}

async function Terms() {
  const [{ settings, blocks, company }, legal] = await Promise.all([getSiteContent(), getLegalSlugs()]);
  if (settings['turnkey.enabled'] === false) notFound();
  const texts = SECTIONS.map((s) => ({ ...s, text: block(blocks, s.key, '').trim() }));

  return (
    <article data-testid="tk-terms">
      <PageHeader
        title="Terms and legal"
        intro="China visit terms, KVKK and GDPR privacy, our independence statement and secure passport upload."
        crumbs={[{ label: 'Home', href: '/' }, { label: 'Turnkey projects', href: '/turnkey' }, { label: 'Terms and legal' }]}
      />
      <Container className="py-8">
        <div className="mx-auto flex max-w-[860px] flex-col gap-6">
          <p className="m-0 rounded-ods-control border border-ods-line bg-ods-surface px-4 py-2.5 text-ods-small text-ods-slate" data-testid="legal-operator-notice">
            {formatCompanyEmailFooter(company ?? UAE_ENTITY)}
          </p>
          <nav aria-label="Sections">
            <Card title="Contents" headingLevel={2}>
              <ul className="m-0 grid list-none gap-x-6 gap-y-1 p-0 ods-tablet:grid-cols-2">
                {texts.map((s) => (
                  <li key={s.id}>
                    <a
                      href={`#${s.id}`}
                      className="inline-flex min-h-11 items-center text-ods-table text-ods-blue underline underline-offset-4 ods-tablet:min-h-[calc(var(--ods-control-h)-12px)]"
                    >
                      {s.title}
                    </a>
                  </li>
                ))}
              </ul>
            </Card>
          </nav>

          {texts.map((s) => (
            <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`} className="scroll-mt-24" data-testid={`tk-terms-${s.id}`}>
              <Card>
                <h2 id={`${s.id}-h`} className="m-0 mb-3 text-ods-h2 font-bold text-ods-navy">
                  {s.title}
                </h2>
                {s.text ? (
                  <Prose text={s.text} />
                ) : (
                  <p className="m-0 text-ods-body text-ods-slate" data-testid={`tk-terms-on-request-${s.id}`}>
                    We provide these terms on request.{' '}
                    <Link href="/contact?topic=turnkey-terms" className="font-semibold text-ods-blue underline underline-offset-4">
                      Ask us for a copy
                    </Link>
                    .
                  </p>
                )}
              </Card>
            </section>
          ))}

          {legal.includes('privacy') ? (
            <p className="m-0 text-ods-table text-ods-slate">
              Our general{' '}
              <Link href="/legal/privacy" className="font-semibold text-ods-blue underline underline-offset-4">
                privacy policy
              </Link>{' '}
              applies to every Octopus B2B service.
            </p>
          ) : null}
        </div>
      </Container>
    </article>
  );
}
