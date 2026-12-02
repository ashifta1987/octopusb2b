import { Suspense, type ReactNode } from 'react';
import { SiteFooter } from '@octopus/ui/components/site-footer';
import { siteLabel, siteText } from '@octopus/ui/fonts';
import { AuthBroadcastListener } from '@octopus/ui/components/auth-broadcast';
import { getSession } from '@/lib/auth';
import { UAE_ENTITY } from '@/lib/company-entity';
import { currentYear, getSiteData } from '@/lib/ods-site';
import { AnnouncementBar } from './_components/announcement-bar';
import { FOOTER_SUMMARY } from './_components/copy';
import { FOOTER_COLUMNS } from './_components/services';
import { SiteHeader, SiteHeaderFallback } from './_components/site-header';

/**
 * Introduction site (Part 3.1 / 4.1): skip link, sticky PublicHeader, <main id="main">, footer — inside the
 * [data-brand="site"] wrapper that scopes the brand system v1 tokens and typefaces to this subtree (site v2).
 * The session is request data, so the header resolves it inside <Suspense> (Cache Components) with the signed-out
 * static header as the fallback; every page body stays fast.
 */
export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    // public site v2: brand system v1 for this subtree only (packages/ui/src/brand-site.css) + Figtree / Jost
    <div data-brand="site" className={`${siteText.variable} ${siteLabel.variable} flex flex-1 flex-col`}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:start-2 focus:z-(--z-toast) focus:rounded-ods-control focus:bg-ods-surface focus:px-4 focus:py-2 focus:font-semibold focus:text-ods-navy focus:shadow-ods-pop"
      >
        Skip to content
      </a>
      <AnnouncementBar />
      <Suspense fallback={<SiteHeaderFallback />}>
        <SessionHeader />
      </Suspense>
      <main id="main" tabIndex={-1} className="flex-1 bg-ods-canvas focus:outline-none">
        {children}
      </main>
      <Footer />
      {/* Part 4.6: a sign-out in another tab swaps this tab back to "Sign in" */}
      <AuthBroadcastListener mode="refresh" />
    </div>
  );
}

async function SessionHeader() {
  const s = await getSession().catch(() => null);
  const full = s?.profile?.full_name?.trim() || s?.email?.split('@')[0] || '';
  const user = s ? { name: full.split(/\s+/)[0] || 'there' } : null;
  return <SiteHeader user={user} report />;
}

async function Footer() {
  const [{ company }, year] = await Promise.all([getSiteData(), currentYear()]);
  return (
    <SiteFooter
      columns={FOOTER_COLUMNS}
      summary={FOOTER_SUMMARY}
      legalName={company?.legal_name || UAE_ENTITY.legal_name}
      tradingAs={company?.brand || UAE_ENTITY.trading_as}
      year={year}
      localeLabel="English · US$"
    />
  );
}
