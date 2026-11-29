import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { formatDate } from '@octopus/ui/format';
import { getPage, getPublishedTerms } from '@/components/store/data';
import { getSiteData } from '@/lib/ods-site';
import { formatCompanyEmailFooter, UAE_ENTITY } from '@/lib/company-entity';
import { Container } from '../../_components/blocks';
import { PageHeader } from '../../_components/page-header';

/**
 * /legal/<slug> — plain ODS document layout. Supports standard slugs (terms, privacy, cookies, refunds)
 * and any CMS legal page (is_legal = true). Unknown non-standard slugs return 404.
 */
const SLUGS = ['terms', 'privacy', 'cookies', 'refunds'] as const;
type Slug = (typeof SLUGS)[number];
const TITLES: Record<Slug, string> = {
  terms: 'Terms of service',
  privacy: 'Privacy policy',
  cookies: 'Cookie policy',
  refunds: 'Refunds and returns',
};

type Params = Promise<{ slug: string }>;
const isSlug = (s: string): s is Slug => (SLUGS as readonly string[]).includes(s);

export function generateStaticParams() {
  return SLUGS.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  if (isSlug(slug)) return { title: TITLES[slug], alternates: { canonical: `/legal/${slug}` } };
  const page = await getPage(slug, true);
  return page ? { title: page.title, alternates: { canonical: `/legal/${slug}` } } : { title: 'Not found', robots: { index: false } };
}

function Prose({ text }: { text: string }) {
  return (
    <div className="grid gap-4 text-ods-body text-ods-text">
      {text.split(/\n{2,}/).map((p, i) => (
        <p key={i} className="whitespace-pre-line">
          {p}
        </p>
      ))}
    </div>
  );
}

function OperatorNotice({ company }: { company: Parameters<typeof formatCompanyEmailFooter>[0] }) {
  const line = formatCompanyEmailFooter(company ?? UAE_ENTITY);
  return (
    <p className="mt-6 rounded-ods-control border border-ods-line bg-ods-surface px-4 py-3 text-ods-small text-ods-slate" data-testid="legal-operator-notice">
      Operated by <strong className="text-ods-navy">{company?.legal_name || UAE_ENTITY.legal_name}</strong> · {line}
    </p>
  );
}

/** params are URL data: read inside <Suspense> so navigations stay instant (Cache Components). */
export default function LegalPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<div aria-busy="true" className="min-h-screen bg-ods-canvas" />}>
      <LegalContent params={params} />
    </Suspense>
  );
}

async function LegalContent({ params }: { params: Params }) {
  const { slug } = await params;
  const standard = isSlug(slug);
  const [{ company }, terms, page] = await Promise.all([
    getSiteData(),
    slug === 'terms' ? getPublishedTerms() : Promise.resolve(null),
    slug === 'terms' ? Promise.resolve(null) : getPage(slug, true),
  ]);

  if (!standard && !page) notFound();

  const title = standard ? TITLES[slug] : page!.title;
  const crumbs = [{ label: 'Home', href: '/' }, { label: 'Legal' }, { label: title }];
  const docCls = 'mx-auto max-w-[860px] rounded-ods-card border border-ods-line bg-ods-surface p-ods-pad-card shadow-ods-card ods-tablet:p-8';

  if (terms && terms.sections.length) {
    return (
      <article>
        <PageHeader title={title} crumbs={crumbs}>
          <p className="mt-2 text-ods-label text-ods-slate">
            Version <span className="font-semibold text-ods-navy tabular-nums">{terms.version}</span>
            {terms.published_at ? ` · Effective ${formatDate(terms.published_at)}` : ''}
          </p>
        </PageHeader>
        <Container className="py-8">
          <div className="mx-auto max-w-[860px]">
            <OperatorNotice company={company} />
          </div>
          <nav aria-label="Sections" className={`${docCls} mt-4`}>
            <h2 className="text-ods-h2 font-bold text-ods-navy">Contents</h2>
            <ol className="mt-3 grid gap-x-6 gap-y-1 ods-tablet:grid-cols-2">
              {terms.sections.map((s) => (
                <li key={s.no}>
                  <a
                    href={`#s-${s.no}`}
                    className="inline-flex min-h-11 items-center text-ods-table text-ods-blue underline underline-offset-4 ods-tablet:min-h-[calc(var(--ods-control-h)-12px)]"
                  >
                    {s.no}. {s.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
          <div className={`${docCls} mt-6 grid gap-8`}>
            {terms.sections.map((s) => (
              <section key={s.no} id={`s-${s.no}`} aria-labelledby={`s-${s.no}-h`} className="scroll-mt-20">
                <h2 id={`s-${s.no}-h`} className="mb-2 text-ods-h2 font-bold text-ods-navy">
                  {s.no}. {s.title}
                </h2>
                <Prose text={s.body ?? ''} />
              </section>
            ))}
          </div>
        </Container>
      </article>
    );
  }

  if (page && page.body?.trim()) {
    return (
      <article>
        <PageHeader title={page.title || title} crumbs={crumbs}>
          <p className="mt-2 text-ods-label text-ods-slate">Last updated {formatDate(page.published_at ?? page.updated_at)}</p>
        </PageHeader>
        <Container className="py-8">
          <div className={docCls}>
            <Prose text={page.body} />
            <OperatorNotice company={company} />
          </div>
        </Container>
      </article>
    );
  }

  return (
    <article>
      <PageHeader title={title} crumbs={crumbs} />
      <Container className="py-8">
        <div className={docCls}>
          <p className="text-ods-body text-ods-text">
            The owner is preparing this text for {company?.legal_name || UAE_ENTITY.legal_name} (trading as {company?.brand || UAE_ENTITY.trading_as}).{' '}
            {company?.email ? (
              <>
                Contact us at{' '}
                <a href={`mailto:${company.email}`} className="font-semibold text-ods-blue underline underline-offset-4">
                  {company.email}
                </a>{' '}
                with any question.
              </>
            ) : (
              <>
                Contact us through the{' '}
                <a href="/help#contact" className="font-semibold text-ods-blue underline underline-offset-4">
                  Help page
                </a>{' '}
                with any question.
              </>
            )}
          </p>
          <OperatorNotice company={company} />
        </div>
      </Container>
    </article>
  );
}
