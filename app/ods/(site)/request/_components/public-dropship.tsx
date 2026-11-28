import Link from 'next/link';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { Card } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { buttonClass } from '@octopus/ui/styles';
import { COUNTRY_NAMES, money } from '@/lib/format';
import { createClient } from '@/lib/supabase/server';
import { getDropshipLaunchCountries } from '@/lib/dropship-features';
import { Container, FinalCta, Section, Steps } from '../../_components/blocks';

/**
 * Release 1 · EA-2 ODS Public Dropship page (`/request/dropship` when `dropship_v2_ui` is ON).
 * Preserves exact DB reads (`public_dropship_processing_fee`, `getDropshipLaunchCountries`),
 * `data-testid`s (`public-dropship`, `public-dropship-signup`, `public-dropship-login`, `public-dropship-faq`),
 * and exact signup/login `?next=/account/dropship` links.
 */
export async function OdsPublicDropshipPage() {
  const sb = await createClient();
  const [feeRes, countries] = await Promise.all([sb.rpc('public_dropship_processing_fee'), getDropshipLaunchCountries()]);
  const fee = (feeRes.data ?? null) as { first_item_cents?: number; extra_item_cents?: number } | null;
  const feeText =
    fee?.first_item_cents != null
      ? `${money(Number(fee.first_item_cents), 'USD')} first item${fee.extra_item_cents != null ? `, ${money(Number(fee.extra_item_cents), 'USD')} each extra item` : ''}`
      : null;
  const countryText = countries.length ? countries.map((c) => COUNTRY_NAMES[c] ?? c).join(', ') : null;
  const signup = '/signup?next=%2Faccount%2Fdropship';
  const login = '/login?next=%2Faccount%2Fdropship';
  const faqs: [string, string][] = [
    ...(feeText ? [['What does it cost?', `Plan fees: free while they’re off. Each order: product + processing (${feeText}) + shipping + duties.`] as [string, string]] : []),
    ...(countryText ? [['Which countries?', `${countryText} at launch.`] as [string, string]] : []),
    ['When can I connect Shopify?', 'In the next release. You can browse and request products now.'],
    ['Who can join?', 'Companies that pass our verification (KYC).'],
  ];

  return (
    <div data-testid="public-dropship">
      <section aria-labelledby="ea-ds-h" className="border-b border-ods-line bg-ods-surface">
        <Container className="py-12 ods-tablet:py-16">
          <Breadcrumbs items={[{ label: 'Home', href: '/' }, { label: 'Services', href: '/#services' }, { label: 'Dropshipping' }]} />
          <div className="mt-5 max-w-[780px]">
            <StatusPill tone="info">Early access</StatusPill>
            <h1 id="ea-ds-h" className="mt-3 text-ods-display leading-[var(--ods-leading-display)] font-bold tracking-tight text-ods-navy">
              Sell Octopus products in your store. We pack and ship every order under your brand.
            </h1>
            <p className="mt-4 text-ods-body text-ods-slate">
              See the full landed cost to each country before you list a product: product, processing, shipping and duties. Pay from one wallet. Your buyers only ever see your brand.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link href={signup} className={buttonClass('primary')} data-testid="public-dropship-signup">
                Create an account
              </Link>
              <Link href={login} className={buttonClass('secondary')} data-testid="public-dropship-login">
                Log in to request access
              </Link>
            </div>
            <p className="mt-3 text-ods-small text-ods-slate">Open to verified companies. Our team approves each request.</p>
          </div>
        </Container>
      </section>

      <Section id="how" title="How it works">
        <Steps
          steps={[
            { title: 'Verify your company', body: 'Complete quick business verification once.' },
            { title: 'Request access', body: 'Activate Dropshipping from your Octopus account.' },
            { title: 'Browse with landed costs', body: 'Check product, processing, shipping and duties per country.' },
            { title: 'Connect your store (next release)', body: 'Browse and request products now; store sync opens next.' },
          ]}
        />
      </Section>

      <Section id="benefits" tone="surface" title="What you get">
        <div className="grid gap-4 ods-tablet:grid-cols-2">
          {[
            ['Landed cost per country', 'Product, processing, shipping and duties in one number, before you list.'],
            ['Your brand on every parcel', 'Your brand and return address on labels and the tracking page. No supplier names, ever.'],
            ['One wallet', 'Add funds by bank transfer and pay for products from one balance.'],
            ['Request any product', 'Ask our sourcing team for products we don’t stock yet. Free.'],
          ].map(([t, d]) => (
            <Card key={t} title={t} headingLevel={3}>
              <p className="m-0 text-ods-table text-ods-slate">{d}</p>
            </Card>
          ))}
        </div>
      </Section>

      <Section id="faq" title="Questions">
        <ul className="m-0 flex max-w-[760px] list-none flex-col gap-3 p-0" data-testid="public-dropship-faq">
          {faqs.map(([q, a]) => (
            <li key={q}>
              <Card>
                <h3 className="m-0 text-ods-body font-semibold text-ods-navy">{q}</h3>
                <p className="m-0 mt-1 text-ods-table text-ods-text">{a}</p>
              </Card>
            </li>
          ))}
        </ul>
      </Section>

      <FinalCta />
    </div>
  );
}
