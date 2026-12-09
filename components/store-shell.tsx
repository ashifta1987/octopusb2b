import { Suspense } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { connection } from 'next/server';
import { getSiteContent } from '@/lib/content';
import { getSession } from '@/lib/auth';
import { getCurrencyContext } from '@/lib/currency';
import { activeSwitchBanner } from '@/components/store/currency';
import { CurrencySwitchBanner } from '@/components/store/currency-banner';
import { ServiceLinks } from '@/components/store/service-links';
import { SERVICES, SUPPORT_EMAIL, LEGAL_NAME, TRADING_AS, OFFICE_HOURS } from '@/components/site/ui';
import { formatLegalCopyright } from '@/lib/company-entity';

/**
 * Where a customer goes to sign in and manage their account: the standalone
 * customer portal (repo ashifta1987/octopusb2b-customer). The old /account
 * area stays in this app and keeps working, but nothing links to it any more,
 * so customers land in the new portal instead.
 *
 * Set NEXT_PUBLIC_CUSTOMER_PORTAL_URL to https://app.hostoctopus.com once that
 * domain has its DNS records; the vercel.app address is the fallback until then.
 * Staff links (/office, /distributor, /staff/login) are unchanged.
 */
const CUSTOMER_PORTAL =
  process.env.NEXT_PUBLIC_CUSTOMER_PORTAL_URL ?? 'https://octopusb2b-customer.vercel.app';

/**
 * Website shell (octopus-design-handoff §3, pages 01–09): white header with the full-colour logo, "Log in" and a blue
 * "Create free account" (owner, 26 Nov: no "Turnkey catalogue" in the header; it is reached from Turnkey); navy service bar with the six services (current one underlined);
 * navy 4-column footer. The announcement bar is rendered by the homepage only (app/(store)/page.tsx).
 * The header reads cached settings only; the session-dependent buttons and the currency banner stream in.
 */
export async function StoreHeader() {
  const { settings } = await getSiteContent();
  return (
    <>
      <header className="bg-white text-ink border-b border-line">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <SiteLogo />
          <Suspense fallback={<SignedOutLinks />}>
            <AccountLinks />
          </Suspense>
        </div>
        <nav aria-label="Services" className="bg-ink text-white">
          <ul className="max-w-[1200px] mx-auto px-4 sm:px-6 py-1.5 flex flex-wrap gap-x-7 gap-y-0 list-none m-0 text-[15px] font-medium">
            <ServiceLinks poolsOn={settings.pool_enabled !== false} turnkeyOn={settings['turnkey.enabled'] !== false} />
          </ul>
        </nav>
      </header>
      <Suspense fallback={null}>
        <SwitchBanner />
      </Suspense>
    </>
  );
}

export function SiteLogo() {
  return (
    <Link href="/" aria-label="Octopus B2B home" className="block shrink-0">
      <Image src="/images/design/logos/octopus-b2b-original.jpg" alt="Octopus B2B, Global Sourcing, Simplified" width={1024} height={270}
        sizes="260px" loading="eager" className="block h-14 sm:h-[66px] w-auto" />
    </Link>
  );
}

const headLink = 'inline-flex items-center min-h-11 font-semibold text-ink hover:text-coral-text';
const headCta = 'inline-flex items-center min-h-11 px-5 rounded-[10px] bg-coral text-white font-semibold hover:bg-coral-text hover:text-white';

function SignedOutLinks() {
  return (
    <div className="flex flex-wrap items-center gap-x-[18px] gap-y-1">
      <a href={CUSTOMER_PORTAL} className={headLink}>Log in</a>
      <a href={CUSTOMER_PORTAL} className={headCta}>Create free account</a>
    </div>
  );
}

/** Signed out → Log in + Create free account; signed in → My account (customer) or the staff / distributor portal. */
async function AccountLinks() {
  const session = await getSession();
  if (!session) return <SignedOutLinks />;
  const staffHref = session.roles.includes('distributor') && !session.isAdmin ? '/distributor' : '/office';
  const staff = session.isStaff && !session.org;
  return (
    <div className="flex flex-wrap items-center gap-x-[18px] gap-y-1">
      {staff ? (
        <Link href={staffHref} className={headCta}>My account</Link>
      ) : (
        <a href={CUSTOMER_PORTAL} className={headCta}>My account</a>
      )}
    </div>
  );
}

/** Banner for 14 days after a currency switch (time-based, so rendered at request time). */
async function SwitchBanner() {
  await connection();
  const banner = activeSwitchBanner(await getCurrencyContext());
  return banner ? <CurrencySwitchBanner to={banner.to} appliedAt={banner.applied_at} /> : null;
}

/** Homepage announcement (design page 01). Switch: site_settings home.announcement_enabled. */
export async function StoreAnnouncement() {
  const { settings } = await getSiteContent();
  if (settings['home.announcement_enabled'] === false) return null;
  return (
    <div className="bg-tint text-ink text-[14px] font-semibold text-center px-4 py-2.5" data-testid="announcement">
      Make My Brand: put your label on proven factory products.{' '}
      <Link href="/make-my-brand" className="inline-flex items-center min-h-6 text-ink underline hover:text-coral-text">See how it works →</Link>
    </div>
  );
}

export async function StoreFooter() {
  const { settings, company } = await getSiteContent();
  const hide = new Set([settings.pool_enabled === false ? 'pools' : '', settings['turnkey.enabled'] === false ? 'turnkey' : '']);
  const link = 'inline-flex items-center min-h-11 text-on-ink hover:text-white';
  const colTitle = 'm-0 mb-3 font-mono text-[12px] font-semibold tracking-[.12em] uppercase !text-on-ink-link';
  const copyright = formatLegalCopyright({
    legalName: company?.legal_name || LEGAL_NAME,
    tradingAs: company?.brand || TRADING_AS,
    year: 2026,
  });
  return (
    <footer className="bg-ink text-on-ink px-4 sm:px-6 pt-14 pb-8 text-[15px]">
      <div className="max-w-[1200px] mx-auto">
        <div className="grid gap-8 grid-cols-[repeat(auto-fit,minmax(220px,1fr))]">
          <div>
            <Image src="/images/design/logos/octopus-b2b-logo-white.png" alt="Octopus B2B" width={800} height={208} sizes="185px" className="block h-12 w-auto" />
            <p className="mt-4 mb-0 leading-[1.55]">Sourcing, branding, shared orders, turnkey projects and logistics from China, with one account and one wallet.</p>
          </div>
          <nav aria-labelledby="ft-services">
            <h2 id="ft-services" className={colTitle}>Services</h2>
            <ul className="list-none m-0 p-0 grid">
              {SERVICES.filter((s) => !hide.has(s.key)).map((s) => <li key={s.key}><Link href={s.href} className={link}>{s.label}</Link></li>)}
            </ul>
          </nav>
          <nav aria-labelledby="ft-account">
            <h2 id="ft-account" className={colTitle}>Account</h2>
            <ul className="list-none m-0 p-0 grid">
              <li><a href={CUSTOMER_PORTAL} className={link}>Customer log in</a></li>
              <li><a href={CUSTOMER_PORTAL} className={link}>Create free account</a></li>
              <li><Link href="/turnkey/catalogue" className={link}>Turnkey catalogue</Link></li>
              <li><Link href="/staff/login" className={link}>Staff sign-in</Link></li>
            </ul>
          </nav>
          <div>
            <h2 className={colTitle}>Contact</h2>
            <p className="m-0 leading-[1.6]">
              Warehouse: Foshan, China<br />
              Office hours: {OFFICE_HOURS}<br />
              Support: <a href={`mailto:${SUPPORT_EMAIL}`} className="text-on-ink underline hover:text-white">{SUPPORT_EMAIL}</a>
            </p>
          </div>
        </div>
        <div className="mt-10 pt-5 border-t border-white/15 flex flex-wrap justify-between items-center gap-3 text-[14px]">
          <span data-testid="footer-legal">{copyright}</span>
          <span className="flex flex-wrap gap-x-5">
            <Link href="/legal/terms" className={link}>Terms</Link>
            <Link href="/legal/privacy" className={link}>Privacy</Link>
            <Link href="/suppliers" className={link}>Supplier sign-up</Link>
          </span>
        </div>
      </div>
    </footer>
  );
}

/** Skip link + header + footer around a page (store layout and the auth pages). */
export function SiteFrame({ children, before }: { children: React.ReactNode; before?: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col bg-pearl">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:top-2 focus:left-2 bg-white text-ink font-bold px-4 py-2.5 rounded-[8px]">Skip to content</a>
      {before}
      <Suspense fallback={<div className="h-[186px] sm:h-[140px] bg-white border-b border-line" aria-hidden />}>
        <StoreHeader />
      </Suspense>
      <main id="main" tabIndex={-1} className="flex-1 focus:outline-none">{children}</main>
      <Suspense fallback={<div className="h-[420px] bg-ink" aria-hidden />}>
        <StoreFooter />
      </Suspense>
    </div>
  );
}
