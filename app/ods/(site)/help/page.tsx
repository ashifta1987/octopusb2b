import type { Metadata } from 'next';
import Link from 'next/link';
import { Mail, MapPin, MessageCircle, Phone } from 'lucide-react';
import { Icon } from '@octopus/ui/icon';
import { getSiteData } from '@/lib/ods-site';
import { FINAL_CTA, helpGroups, helpV2 } from '../_components/copy';
import { GoogleCta } from '../_components/google-cta';
import { HelpSearch } from '../_components/help-search';
import { CtaBand, InkPageHead, Sec } from '../_components/v2';

export const metadata: Metadata = {
  title: 'Help',
  description: 'Answers about joining, quotes and orders, MOQ pools, shipping and duties, branding and dropshipping — and how to reach our team.',
  alternates: { canonical: '/help' },
};

/** /help — public site v2 (design/site-v2/help.dc.html): server page; the search is a small client component. Contacts come from the company profile. */
export default async function HelpPage() {
  const { settings, company } = await getSiteData();
  const groups = helpGroups(settings, company?.legal_name ? `${company.legal_name}${company.brand ? `, trading as ${company.brand}` : ''}` : null);
  const answers = groups.reduce((n, g) => n + g.items.length, 0);
  const wa = company?.whatsapp?.replace(/[^\d]/g, '');
  const contacts = [
    company?.email ? { icon: Mail, label: 'Email', value: company.email, href: `mailto:${company.email}` } : null,
    company?.phone ? { icon: Phone, label: 'Phone', value: company.phone, href: `tel:${company.phone.replace(/\s+/g, '')}` } : null,
    company?.whatsapp && wa ? { icon: MessageCircle, label: 'WhatsApp', value: company.whatsapp, href: `https://wa.me/${wa}`, external: true } : null,
    company?.address ? { icon: MapPin, label: 'Office', value: company.address } : null,
  ].filter(Boolean) as { icon: typeof Mail; label: string; value: string; href?: string; external?: boolean }[];
  const c = helpV2(settings, answers, contacts.length);

  return (
    <>
      <InkPageHead crumbs={[{ label: 'Home', href: '/' }, { label: 'Help' }]} title={c.head.title} lede={c.head.lede} />

      <HelpSearch groups={groups} copy={c.search} />

      <Sec id="contact" tone="white" label={c.contact.eyebrow} title={c.contact.title} lede={c.contact.lede}>
        {contacts.length ? (
          <ul className="grid grid-cols-1 gap-5 min-[700px]:grid-cols-2 min-[1000px]:grid-cols-4">
            {contacts.map((ct) => (
              <li key={ct.label} className="rounded-[14px] border border-line bg-white p-[22px]">
                <span className="site-label flex items-center gap-1.5 text-muted">
                  <Icon icon={ct.icon} size="xs" />
                  {ct.label}
                </span>
                {ct.href ? (
                  <a
                    href={ct.href}
                    target={ct.external ? '_blank' : undefined}
                    rel={ct.external ? 'noopener noreferrer' : undefined}
                    className="mt-2 inline-flex min-h-11 items-center font-bold break-words text-coral-text underline underline-offset-4 hover:decoration-2"
                  >
                    {ct.value}
                    {ct.external ? <span className="sr-only"> (opens in a new tab)</span> : null}
                  </a>
                ) : (
                  <p className="mt-2 text-[14px] whitespace-pre-line text-muted">{ct.value}</p>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">
            Contact details are being updated. Use <Link href="/contact" className="font-bold text-coral-text underline underline-offset-4">the contact form</Link>.
          </p>
        )}
      </Sec>

      <CtaBand title={FINAL_CTA.title} body={FINAL_CTA.body}>
        <GoogleCta look="site-btn site-btn--on-ink">{FINAL_CTA.primary}</GoogleCta>
        <Link href={FINAL_CTA.secondary.href} className="site-btn site-btn--ghost-ink">
          {FINAL_CTA.secondary.label}
        </Link>
      </CtaBand>
    </>
  );
}
