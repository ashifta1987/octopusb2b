import Image from 'next/image';
import Link from 'next/link';
import { Breadcrumbs } from '@octopus/ui/components/breadcrumbs';
import { Card } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { buttonClass } from '@octopus/ui/styles';
import { siteImage } from '@/lib/site-images';
import { Container, Facts, Faq, Section, Steps } from '../../_components/blocks';
import { OdsLaunchNotifyForm } from './launch-notify-form';

/**
 * ODS Coming soon Dropshipping page (`/request/dropship` when `dropship_v2_ui` is OFF).
 * Preserves exact test IDs (`dropship-coming-soon`, `#notify`, `launch-notify-*`) and copy expectations.
 */
export function OdsDropshipComingSoon() {
  const hero = siteImage('dropship-hero');
  const learn = [
    { ...siteImage('dropship-pack'), caption: 'You take the order and set the price. We pick, pack and ship it.' },
    { ...siteImage('dropship-parcel'), caption: 'Your customer receives the parcel. Branded packaging is possible with Make My Brand.' },
    { src: '/images/design/25-dropshipping-education-image-3.webp', alt: 'A person comparing delivery times and costs on a screen.', caption: 'Shipping speed and cost affect your price, so plan for both.' },
  ];

  return (
    <div data-testid="dropship-coming-soon">
      <section aria-labelledby="ds-soon-h" className="bg-[linear-gradient(135deg,var(--ods-navy-dark)_0%,var(--ods-navy)_55%,var(--ods-navy-hover)_100%)] text-white">
        <Container className="grid items-center gap-10 py-12 ods-tablet:py-18 ods-desktop:grid-cols-[1.15fr_1fr]">
          <div className="min-w-0">
            <Breadcrumbs
              items={[{ label: 'Home', href: '/' }, { label: 'Services', href: '/#services' }, { label: 'Dropshipping' }]}
              className="[&_a]:text-white/85 [&_a:hover]:text-white [&_span]:text-white [&_svg]:text-white/80"
            />
            <div className="mt-4">
              <StatusPill tone="warning">Coming soon</StatusPill>
            </div>
            <h1 id="ds-soon-h" className="mt-3 text-ods-display leading-[var(--ods-leading-display)] font-bold tracking-tight text-white">
              You sell. We ship to your customer.
            </h1>
            <p className="mt-4 max-w-[620px] text-ods-body text-white/85">
              Connect your store and we fulfil each order from our China warehouse, so you never hold stock. This service is not live yet. Join the launch list and we will email you the day it opens.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <a href="#notify" className={buttonClass('accent')}>
                Join the launch list
              </a>
              <Link href="/products" className={buttonClass('on-navy')}>
                Browse sourcing products
              </Link>
            </div>
            <p className="mt-3 text-ods-small text-white/80">Not available yet. Launch email only.</p>
          </div>
          <div className="relative aspect-[3/2] overflow-hidden rounded-ods-card border border-white/15 bg-white/5">
            <Image src={hero.src} alt={hero.alt} fill priority sizes="(min-width:1200px) 540px, 100vw" className="object-cover" />
          </div>
        </Container>
      </section>

      <section aria-label="At a glance" className="border-b border-ods-line bg-ods-surface py-8">
        <Container>
          <Facts
            className="ods-tablet:grid-cols-2 ods-desktop:grid-cols-4"
            rows={[
              ['Status', 'Coming soon'],
              ['Stores', 'Shopify, WooCommerce (planned)'],
              ['Stock to buy', 'None'],
              ['Launch', 'Email list'],
            ]}
          />
        </Container>
      </section>

      <Section id="notify" tone="canvas" title="Notify me when it launches" intro="One email at launch. Nothing else.">
        <div className="max-w-[720px]">
          <Card>
            <OdsLaunchNotifyForm feature="dropship" source="request-page" />
          </Card>
        </div>
      </Section>

      <Section id="how" tone="surface" title="How it works" intro="Planned process. Details may change before launch.">
        <Steps
          steps={[
            { title: 'Connect your store', body: 'Shopify and WooCommerce connections are planned for launch.' },
            { title: 'Choose products', body: 'Pick products from the catalogue, or from your own branded range.' },
            { title: 'A customer orders', body: 'The order reaches us automatically from your store.' },
            { title: 'We pack and ship', body: 'We pack and send it directly to your customer, worldwide.' },
          ]}
        />
      </Section>

      <Section id="learn" tone="canvas" title="What dropshipping is, and what to plan for" intro="Learn the model before launch so you can start with confidence.">
        <ul className="m-0 grid list-none gap-4 p-0 ods-tablet:grid-cols-3">
          {learn.map((im) => (
            <li key={im.caption} className="overflow-hidden rounded-ods-card border border-ods-line bg-ods-surface shadow-ods-card">
              <div className="relative aspect-[3/2] w-full bg-ods-canvas">
                <Image src={im.src} alt={im.alt} fill sizes="(min-width:1200px) 380px, 100vw" className="object-cover" />
              </div>
              <p className="m-0 p-ods-pad-card text-ods-table text-ods-text">{im.caption}</p>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="faq" tone="surface" title="Questions">
        <Faq
          items={[
            { q: 'Is dropshipping available now?', a: 'Not yet. Join the launch list and we will email you the day it opens.' },
            { q: 'Which stores will connect?', a: 'Shopify and WooCommerce are planned.' },
            { q: 'Can I ship my own stock instead?', a: 'Yes, with our 3PL and logistics service.' },
          ]}
        />
      </Section>
    </div>
  );
}
