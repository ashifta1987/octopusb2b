import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { Card } from '@octopus/ui/components/card';
import { Skeleton } from '@octopus/ui/components/states';
import { fmtDate } from '@/lib/format';
import { getSiteContent } from '@/lib/content';
import { formatCompanyEmailFooter, UAE_ENTITY } from '@/lib/company-entity';
import { getGroupBuyTerms } from '@/components/store/data';
import { breadcrumbLd, JsonLd, Prose } from '@/components/store/seo';
import { Container } from '../../_components/blocks';
import { PageHeader } from '../../_components/page-header';

export const metadata: Metadata = {
  title: 'Group Buy Terms',
  description: 'Terms for group-buying pools on Octopus B2B: pledges, deposits held in escrow, pool price, deadlines, withdrawal, balance payment and shipping.',
  alternates: { canonical: '/pools/terms' },
};

/** `/pools/terms` — ODS Group Buy Terms page. */
export default function OdsGroupBuyTermsPage() {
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
  const [t, { company }] = await Promise.all([getGroupBuyTerms(), getSiteContent()]);
  const crumbs = [
    { name: 'Home', href: '/' },
    { name: 'MOQ pools', href: '/services/pools' },
    { name: 'Group Buy Terms', href: '/pools/terms' },
  ];

  return (
    <article data-testid="pools-terms-page">
      <JsonLd data={breadcrumbLd(crumbs)} />
      <PageHeader
        title="Group Buy Terms"
        crumbs={crumbs.map((c, i, arr) => (i === arr.length - 1 ? { label: c.name } : { label: c.name, href: c.href }))}
      >
        {t ? (
          <p className="mt-2 text-ods-label text-ods-slate">
            Version <span className="font-semibold text-ods-navy tabular-nums">{t.version}</span>
            {t.published_at ? ` · published ${fmtDate(t.published_at)}` : ''}. Every pledge records the version you agreed to.
          </p>
        ) : null}
      </PageHeader>
      <Container className="py-8">
        <div className="mx-auto flex max-w-[860px] flex-col gap-6">
          <p className="m-0 rounded-ods-control border border-ods-line bg-ods-surface px-4 py-2.5 text-ods-small text-ods-slate" data-testid="legal-operator-notice">
            {formatCompanyEmailFooter(company ?? UAE_ENTITY)}
          </p>
          {t ? (
            <Card>
              <ol className="m-0 list-none space-y-8 p-0">
                {t.sections.map((s) => (
                  <li key={s.no} id={`s${s.no}`} className="scroll-mt-24">
                    <h2 className="m-0 mb-2 text-ods-h2 font-bold text-ods-navy">
                      {s.no}. {s.title}
                    </h2>
                    <Prose text={s.body} />
                  </li>
                ))}
              </ol>
            </Card>
          ) : (
            <Card>
              <p className="m-0 text-ods-body text-ods-slate">The Group Buy Terms are being prepared.</p>
            </Card>
          )}
          <p className="m-0 text-ods-small text-ods-slate">
            These terms apply in addition to our general{' '}
            <Link href="/legal/terms" className="font-semibold text-ods-blue underline underline-offset-4">
              Terms &amp; Conditions
            </Link>
            .{' '}
            <Link href="/services/pools" className="font-semibold text-ods-blue underline underline-offset-4">
              Browse MOQ pools
            </Link>
            .
          </p>
        </div>
      </Container>
    </article>
  );
}
