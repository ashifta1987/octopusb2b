import { Suspense } from 'react';
import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Card } from '@octopus/ui/components/card';
import { Skeleton } from '@octopus/ui/components/states';
import { buttonClass } from '@octopus/ui/styles';
import { getSiteContent } from '@/lib/content';
import { getPage } from '@/components/store/data';
import { Prose } from '@/components/store/seo';
import { siteImage } from '@/lib/site-images';
import { Container, FinalCta } from '../_components/blocks';
import { PageHeader } from '../_components/page-header';

export const metadata: Metadata = {
  title: 'Contact us',
  alternates: { canonical: '/contact' },
};

/** `/contact` — ODS contact page using CMS `pages.contact`, `company_profile`, and `branches`. */
export default function ContactPage() {
  return (
    <Suspense
      fallback={
        <div aria-busy="true" aria-label="Loading" className="bg-ods-canvas py-12">
          <Container>
            <Skeleton className="h-10 w-1/2" />
            <div className="mt-6 grid gap-6 ods-desktop:grid-cols-[1.5fr_1fr]">
              <Skeleton silent className="h-[360px] rounded-ods-card" />
              <Skeleton silent className="h-[280px] rounded-ods-card" />
            </div>
          </Container>
        </div>
      }
    >
      <ContactContent />
    </Suspense>
  );
}

async function ContactContent() {
  const [page, { company, branches }] = await Promise.all([getPage('contact'), getSiteContent()]);
  if (!page && !company) notFound();

  const title = page?.title ?? 'Contact us';
  const contactImg = siteImage('contact-office');
  const wa = company?.whatsapp ? `https://wa.me/${company.whatsapp.replace(/\D/g, '')}` : null;

  return (
    <>
      <PageHeader title={title} intro={company?.tagline ?? undefined} crumbs={[{ label: 'Home', href: '/' }, { label: title }]} />
      <section aria-label="Contact options and office locations" className="bg-ods-canvas py-10 ods-tablet:py-12">
        <Container className="grid items-start gap-6 ods-desktop:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-6">
            {contactImg ? (
              <Image
                src={contactImg.src}
                alt={contactImg.alt}
                width={960}
                height={640}
                priority
                sizes="(min-width:1200px) 620px, 100vw"
                className="aspect-[16/10] w-full rounded-ods-card border border-ods-line object-cover"
              />
            ) : null}

            {page ? (
              <Card>
                <Prose text={page.body} />
              </Card>
            ) : null}

            <div className="flex flex-wrap gap-3">
              {company?.email ? (
                <a href={`mailto:${company.email}`} className={buttonClass('primary')}>
                  Email {company.email}
                </a>
              ) : null}
              {wa ? (
                <a href={wa} target="_blank" rel="noopener noreferrer" className={buttonClass('secondary')}>
                  Chat on WhatsApp
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              ) : null}
              <Link href="/request/sourcing" className={buttonClass('secondary')}>
                Send a request
              </Link>
            </div>

            {branches.length > 0 ? (
              <section aria-labelledby="br-h" className="flex flex-col gap-3">
                <h2 id="br-h" className="m-0 text-ods-h2 font-bold text-ods-navy">
                  {branches.length > 1 ? 'Our offices' : 'Our office'}
                </h2>
                <ul className="grid gap-4 ods-tablet:grid-cols-2">
                  {branches.map((b) => (
                    <li key={b.id} className="flex min-w-0">
                      <Card className="flex-1" title={b.name} headingLevel={3} description={[b.city, b.country].filter(Boolean).join(', ')}>
                        <address className="flex flex-col gap-1 text-ods-table not-italic text-ods-text">
                          {b.address ? <div>{b.address}</div> : null}
                          {b.phone ? (
                            <div>
                              <a href={`tel:${b.phone.replace(/\s/g, '')}`} className="inline-flex min-h-11 items-center font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
                                {b.phone}
                              </a>
                            </div>
                          ) : null}
                          {b.email ? (
                            <div>
                              <a href={`mailto:${b.email}`} className="inline-flex min-h-11 items-center break-all font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
                                {b.email}
                              </a>
                            </div>
                          ) : null}
                        </address>
                      </Card>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>

          {company ? (
            <aside aria-label="Company details" className="ods-desktop:sticky ods-desktop:top-20">
              <Card title="Company details" headingLevel={2}>
                <address className="flex flex-col gap-2 text-ods-table not-italic text-ods-text">
                  <div className="font-semibold text-ods-navy">{company.legal_name}</div>
                  {company.legal_name_ar ? (
                    <div className="text-ods-slate" lang="ar" dir="rtl">
                      {company.legal_name_ar}
                    </div>
                  ) : null}
                  {company.brand ? <div className="text-ods-slate">Trading as {company.brand}</div> : null}
                  {company.registration_no ? <div className="text-ods-slate">{company.registration_no}</div> : null}
                  {company.tax_id ? <div className="text-ods-slate">TRN {company.tax_id}</div> : null}
                  {company.address ? <div className="text-ods-slate">{company.address}</div> : null}
                  {company.address_cn ? (
                    <div className="text-ods-slate" lang="zh-CN">
                      {company.address_cn}
                    </div>
                  ) : null}
                  {company.contact_person ? <div>Contact: {company.contact_person}</div> : null}
                  {company.phone ? (
                    <div>
                      <a href={`tel:${company.phone.replace(/\s/g, '')}`} className="inline-flex min-h-11 items-center font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
                        {company.phone}
                      </a>
                      {wa ? ' · WhatsApp' : ''}
                    </div>
                  ) : null}
                  {company.email ? (
                    <div>
                      <a href={`mailto:${company.email}`} className="inline-flex min-h-11 items-center break-all font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
                        {company.email}
                      </a>
                    </div>
                  ) : null}
                  {company.website ? <div className="text-ods-slate">{company.website}</div> : null}
                </address>
              </Card>
            </aside>
          ) : null}
        </Container>
      </section>
      <FinalCta />
    </>
  );
}
