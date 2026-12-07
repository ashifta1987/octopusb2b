import { Suspense, type ReactNode } from 'react';
import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Card } from '@octopus/ui/components/card';
import { Skeleton } from '@octopus/ui/components/states';
import { buttonClass } from '@octopus/ui/styles';
import { getBillingEntity, getSiteContent, type BillingEntity, type Branch } from '@/lib/content';
import { getPage } from '@/components/store/data';
import { Prose } from '@/components/store/seo';
import { siteImage } from '@/lib/site-images';
import { Container, FinalCta } from '../_components/blocks';
import { PageHeader } from '../_components/page-header';

export const metadata: Metadata = {
  title: 'Contact us',
  alternates: { canonical: '/contact' },
};

/**
 * `/contact` — ODS contact page using CMS `pages.contact`, `company_profile`, `legal_entities` and `branches`. "Our offices" is
 * three tiers, in order: parent company (company_profile), invoicing and billing entity (company_profile.billing_entity_id →
 * legal_entities), regional offices (active branches). A tier with nothing in it is not shown.
 */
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
  const billing = await getBillingEntity(company?.billing_entity_id);

  const title = page?.title ?? 'Contact us';
  const contactImg = siteImage('contact-office');
  const wa = company?.whatsapp ? `https://wa.me/${company.whatsapp.replace(/\D/g, '')}` : null;
  // the parent company's phone is also its WhatsApp when both are the same number
  const phoneIsWa = !!company?.phone && !!company?.whatsapp && company.phone.replace(/\D/g, '') === company.whatsapp.replace(/\D/g, '');
  const hasOffices = !!company || !!billing || branches.length > 0;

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
                width={contactImg.width}
                height={contactImg.height}
                priority
                sizes="(min-width:1200px) 620px, 100vw"
                className="h-auto w-full rounded-ods-card border border-ods-line object-cover"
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
          </div>

          {hasOffices ? (
            <section aria-labelledby="br-h" className="flex min-w-0 flex-col gap-6">
              <h2 id="br-h" className="m-0 text-ods-h2 font-bold text-ods-navy">
                Our offices
              </h2>

              {company ? (
                <Tier id="tier-parent" title="Parent company">
                  <Card className="flex-1" title={company.legal_name} headingLevel={4}>
                    <address className="flex flex-col gap-1 text-ods-table not-italic text-ods-text">
                      {company.legal_name_ar ? (
                        <div className="text-ods-slate" lang="ar" dir="rtl">
                          {company.legal_name_ar}
                        </div>
                      ) : null}
                      {company.brand ? <div className="text-ods-slate">Trading as {company.brand}</div> : null}
                      {company.registration_no ? <div className="text-ods-slate">{company.registration_no}</div> : null}
                      {company.tax_id ? <div className="text-ods-slate">TRN {company.tax_id}</div> : null}
                      {company.address ? <div>{company.address}</div> : null}
                      {company.contact_person ? <div>Contact: {company.contact_person}</div> : null}
                      {company.phone ? (
                        <div>
                          <TelLink value={company.phone} />
                          {phoneIsWa ? ' (also WhatsApp)' : ''}
                        </div>
                      ) : null}
                      {company.email ? (
                        <div>
                          <MailLink value={company.email} />
                        </div>
                      ) : null}
                    </address>
                  </Card>
                </Tier>
              ) : null}

              {billing && (billing.status === 'active' || billing.status === 'upcoming') ? (
                <Tier id="tier-billing" title={billingTierTitle(billing)}>
                  <Card className="flex-1" title={billing.legal_name} headingLevel={4} description={billing.registered_in ?? undefined}>
                    <address className="flex flex-col gap-1 text-ods-table not-italic text-ods-text">
                      {billing.address ? <div>{billing.address}</div> : null}
                      {billing.address_cn ? (
                        <div className="text-ods-slate" lang="zh-CN">
                          {billing.address_cn}
                        </div>
                      ) : null}
                      {company?.email ? (
                        <div>
                          <MailLink value={company.email} />
                        </div>
                      ) : null}
                    </address>
                  </Card>
                </Tier>
              ) : null}

              {branches.length > 0 ? (
                <Tier id="tier-regional" title={branches.length > 1 ? 'Regional offices' : 'Regional office'}>
                  {branches.map((b) => (
                    <OfficeCard key={b.id} b={b} />
                  ))}
                </Tier>
              ) : null}
            </section>
          ) : null}
        </Container>
      </section>
      <FinalCta />
    </>
  );
}

/** "Invoicing and billing entity", plus "— from <date>" while the legal entity is still upcoming (switches by itself on activation). */
function billingTierTitle(e: BillingEntity): string {
  const base = 'Invoicing and billing entity';
  if (e.status !== 'upcoming' || !e.active_from) return base;
  const d = new Date(e.active_from);
  if (Number.isNaN(d.getTime())) return base;
  return `${base} — from ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`;
}

/** One tier: a heading and its cards stacked in one column, so a single card never leaves an empty grid column. */
function Tier({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const items = Array.isArray(children) ? children : [children];
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h3 id={id} className="m-0 text-ods-body font-bold text-ods-navy">
        {title}
      </h3>
      <ul className="m-0 flex list-none flex-col gap-4 p-0">
        {items.map((c, i) => (
          <li key={i} className="flex min-w-0">
            {c}
          </li>
        ))}
      </ul>
    </section>
  );
}

function OfficeCard({ b }: { b: Branch }) {
  const where = [b.city, b.country].filter(Boolean).join(', ');
  return (
    <Card className="flex-1" title={where || b.name} headingLevel={4}>
      <address className="flex flex-col gap-1 text-ods-table not-italic text-ods-text">
        {b.address ? <div>{b.address}</div> : null}
        {b.address_cn ? (
          <div className="text-ods-slate" lang="zh-CN">
            {b.address_cn}
          </div>
        ) : null}
        {b.contact_person ? <div>Contact: {b.contact_person}</div> : null}
        {b.phone ? (
          <div>
            {b.landline ? 'Mob: ' : null}
            <TelLink value={b.phone} />
          </div>
        ) : null}
        {b.landline ? (
          <div>
            Tel: <TelLink value={b.landline} />
          </div>
        ) : null}
        {b.email ? (
          <div>
            <MailLink value={b.email} />
          </div>
        ) : null}
      </address>
    </Card>
  );
}

function TelLink({ value }: { value: string }) {
  return (
    <a href={`tel:${value.replace(/\s/g, '')}`} className="inline-flex min-h-11 items-center font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
      {value}
    </a>
  );
}

function MailLink({ value }: { value: string }) {
  return (
    <a href={`mailto:${value}`} className="inline-flex min-h-11 items-center break-all font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
      {value}
    </a>
  );
}
