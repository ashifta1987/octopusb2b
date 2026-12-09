'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowUpRight, PhoneCall, Search } from 'lucide-react';
import { Icon } from '@octopus/ui/icon';
import { Logo } from '@octopus/ui/logo';
import { NamedTabLink } from '@octopus/ui/components/named-tab-link';
import { PublicHeader } from '@octopus/ui/components/public-header';
import type { MegaMenuColumn, MegaMenuPromo } from '@octopus/ui/components/mega-menu';
import { SITE_SERVICES } from './services';
import { ReportSiteUser, type SiteUser } from './site-session';
import { CUSTOMER_PORTAL } from '@/lib/customer-portal';

const svc = (slug: string) => SITE_SERVICES.find((s) => s.slug === slug)!;
const link = (slug: string) => {
  const s = svc(slug);
  return { label: s.name, href: s.href, description: s.line, icon: s.icon };
};

const COLUMNS: MegaMenuColumn[] = [
  { title: 'Buy from factories', links: [link('sourcing'), link('pools')] },
  { title: 'Sell online', links: [link('dropship'), link('brand')] },
  { title: 'Store and ship', links: [link('warehouse')] },
  { title: 'Full projects', links: [link('turnkey')] },
];
const PROMO: MegaMenuPromo = {
  eyebrow: 'New here?',
  title: 'Which service is right for you?',
  body: 'Compare all six side by side, then start with one product.',
  href: '/how-it-works',
  linkLabel: 'See how it works',
};

const TOP = ['/how-it-works', '/services/pools', '/shipping', '/help'];

function ProductPublicHeader({ user, pathname }: { user?: SiteUser; pathname: string }) {
  const next = encodeURIComponent(pathname || '/');
  return (
    <div className="pp-v2-chrome">
      <div className="border-b border-white/15 bg-[#1A174A] text-[12px] text-white/90" data-testid="product-utility-bar">
        <div className="mx-auto flex max-w-[1240px] flex-wrap items-center justify-between gap-2 px-4 py-1.5 ods-tablet:px-10">
          <p className="m-0 hidden ods-tablet:block">
            One account for all six · Factory-direct sourcing · Verified suppliers only
          </p>
          <p className="m-0 ods-tablet:hidden">Verified suppliers only · China</p>
          <div className="flex items-center gap-4 text-white/90">
            <span>US$ · English</span>
            <Link
              href="/contact"
              className="inline-flex min-h-[44px] items-center gap-1.5 font-medium text-white underline decoration-[#7ED0C9] underline-offset-4 hover:text-[#7ED0C9] ods-tablet:min-h-0"
            >
              <Icon icon={PhoneCall} size="xs" />
              Talk to a sourcing manager
            </Link>
          </div>
        </div>
      </div>

      <header className="sticky top-0 z-(--z-sticky) bg-[#1A174A] text-white" data-testid="public-product-header">
        <div className="mx-auto flex min-h-[74px] max-w-[1240px] flex-wrap items-center gap-3 px-4 py-2.5 ods-tablet:flex-nowrap ods-tablet:gap-5 ods-tablet:px-10 ods-tablet:py-0">
          <Logo variant="mark-white" area="public" signedIn={!!user} />
          <form
            action="/search"
            method="get"
            role="search"
            aria-label="Search products"
            className="order-last flex w-full basis-full items-center overflow-hidden rounded-[10px] bg-white ods-tablet:order-none ods-tablet:flex-1 ods-tablet:basis-auto"
          >
            <label htmlFor="pp-pub-search" className="sr-only">
              Search all products, MOQ pools and turnkey projects
            </label>
            <input
              id="pp-pub-search"
              name="q"
              type="search"
              placeholder="Search all products, MOQ pools and turnkey projects"
              className="h-[44px] w-full border-0 bg-white px-3.5 text-[14px] text-[#231F20] placeholder:text-[#5A6475] focus:outline-none"
            />
            <button
              type="submit"
              aria-label="Search"
              className="inline-flex h-[44px] min-w-[44px] shrink-0 items-center justify-center bg-[#2A4D95] px-3 text-white hover:bg-[#1f3b75]"
            >
              <Icon icon={Search} size="sm" />
            </button>
          </form>
          <div className="ms-auto flex shrink-0 items-center gap-2">
            {user ? (
              <NamedTabLink
                tab="shop"
                href={CUSTOMER_PORTAL}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[10px] border border-white/40 px-3 text-[14px] font-semibold text-white hover:bg-white/10"
              >
                <span className="hidden ods-tablet:inline">{user.name} · </span>Go to my shop
                <Icon icon={ArrowUpRight} size="sm" />
              </NamedTabLink>
            ) : (
              <>
                <Link
                  href={CUSTOMER_PORTAL}
                  className="inline-flex min-h-[44px] items-center rounded-[10px] border border-white/40 px-3 text-[14px] font-semibold text-white hover:bg-white/10"
                >
                  Sign in
                </Link>
                <Link
                  href={CUSTOMER_PORTAL}
                  className="hidden min-h-[44px] items-center rounded-[10px] bg-[#2A4D95] px-3.5 text-[14px] font-semibold text-white hover:bg-[#1f3b75] ods-desktop:inline-flex"
                >
                  Continue with Google
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <nav aria-label="Service" className="bg-[#2C2870] text-white" data-testid="product-service-strip">
        <div className="mx-auto flex h-[46px] max-w-[1240px] items-stretch px-4 ods-tablet:px-10">
          <Link
            href="/products"
            aria-current="page"
            data-testid="rail-sourcing"
            className="relative inline-flex items-center gap-2 text-[14px] font-semibold text-white after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:bg-[#7ED0C9]"
          >
            Sourcing
          </Link>
        </div>
      </nav>
    </div>
  );
}

function SiteHeaderChrome({
  user,
  report = false,
  sticky = true,
  currentHref,
}: {
  user?: SiteUser;
  report?: boolean;
  sticky?: boolean;
  currentHref?: string;
}) {
  return (
    <>
      <PublicHeader
        services={{ columns: COLUMNS, promo: PROMO }}
        user={user ?? undefined}
        signInHref={CUSTOMER_PORTAL}
        googleHref={CUSTOMER_PORTAL}
        currentHref={currentHref}
        sticky={sticky}
        megaMenuTestIds={{ trigger: 'services-menu-trigger', panel: 'services-menu' }}
        variant="site"
      />
      {report ? <ReportSiteUser user={user ?? null} /> : null}
    </>
  );
}

export function SiteHeaderFallback() {
  return <SiteHeaderChrome />;
}

export function SiteHeader({ user, report = false, sticky = true }: { user?: SiteUser; report?: boolean; sticky?: boolean }) {
  const raw = usePathname() ?? '/';
  const path = raw.replace(/^\/ods(?=\/|$)/, '') || '/';
  if (/^\/p\/[^/]+\/?$/.test(path)) {
    return (
      <>
        <ProductPublicHeader user={user} pathname={path} />
        {report ? <ReportSiteUser user={user ?? null} /> : null}
      </>
    );
  }
  return <SiteHeaderChrome user={user} report={report} sticky={sticky} currentHref={TOP.includes(path) ? path : undefined} />;
}
