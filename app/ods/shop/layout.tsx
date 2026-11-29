import { Suspense, type ReactNode } from 'react';
import type { Metadata } from 'next';
import { AuthBroadcastListener } from '@octopus/ui/components/auth-broadcast';
import { getSiteContent } from '@/lib/content';
import { UAE_ENTITY } from '@/lib/company-entity';
import { getActiveLegalEntityName, getShopFrameData } from './_lib/loaders';
import { getFrameCart } from './_lib/cart-frame';
import { MiniCartProvider } from './_components/mini-cart';
import { SHOP_PATHS } from './_lib/sections';
import { ShopBottomNav, ShopTop, ShopTopSkeleton } from './_components/shop-frame';
import { ShopFooter } from './_components/shop-footer';

/**
 * ODS T4 · Shop frame (Part 5.1) for every /shop/* page (proxy rewrites /shop/* here when the Shop switch + ODS theme are
 * on). Skip link, ShopHeader + SectionBar (session data inside <Suspense> with a same-size skeleton), <main id="main">,
 * footer, the phone BottomNav, and AuthBroadcastListener mode="overlay" (Part 4.6: a sign-out in another tab shows
 * "You signed out" here). Hidden from search engines like today's shop layout.
 * `--shop-header-h` = the sticky header height (phones: logo row + search row; ≥ 768 px: 68 px).
 * T5a: `MiniCartProvider` wraps the frame (header Cart (n) = the cart's headerCount; the mini-cart opens after any add and
 * from the header on desktop). The cart is read once per request (getCart, React-cached) inside the header's Suspense.
 */
export const metadata: Metadata = {
  title: { default: 'Shop', template: '%s · Octopus B2B Shop' },
  robots: { index: false, follow: false, nocache: true },
};

export default function OdsShopLayout({ children }: { children: ReactNode }) {
  return (
    <MiniCartProvider>
      <div className="flex min-h-screen flex-col bg-ods-canvas [--shop-header-h:124px] ods-tablet:[--shop-header-h:68px] [--ods-shop-sticky-top:var(--shop-header-h)]">
        <a
          href="#main"
          data-surface="dark"
          className="pointer-events-none fixed top-2 start-2 z-(--z-toast) inline-flex min-h-11 min-w-11 items-center rounded-ods-control bg-ods-surface px-4 py-2 font-semibold text-ods-navy opacity-0 shadow-ods-pop focus:pointer-events-auto focus:opacity-100"
        >
          Skip to content
        </a>
        <Suspense fallback={<ShopTopSkeleton />}>
          <FrameTop />
        </Suspense>
        <main id="main" tabIndex={-1} className="flex-1 pb-[calc(60px+env(safe-area-inset-bottom))] focus:outline-none ods-tablet:pb-0">
          {children}
        </main>
        <Footer />
        <Suspense fallback={null}>
          <FrameBottomNav />
        </Suspense>
        <AuthBroadcastListener mode="overlay" />
      </div>
    </MiniCartProvider>
  );
}

async function FrameTop() {
  const [f, cart] = await Promise.all([getShopFrameData(), getFrameCart()]);
  return (
    <ShopTop
      cartCount={f.viewer.cartCount}
      cart={cart}
      unread={f.viewer.unread}
      walletAvailable={f.viewer.walletAvailable}
      categories={f.categories}
      poolsOn={f.poolsOn}
      turnkeyOn={f.turnkeyOn}
      suggestUrl={SHOP_PATHS.suggest}
    />
  );
}

async function FrameBottomNav() {
  const [f, cart] = await Promise.all([getShopFrameData(), getFrameCart()]);
  return <ShopBottomNav cartCount={cart?.summary.headerCount ?? f.viewer.cartCount} categories={f.categories} poolsOn={f.poolsOn} />;
}

/** Active selling legal entity (cached site content, no session), so the footer is part of the static shell. */
async function Footer() {
  const [{ company }, entityName] = await Promise.all([getSiteContent(), getActiveLegalEntityName()]);
  return (
    <ShopFooter
      legalName={entityName || company?.legal_name || UAE_ENTITY.legal_name}
      tradingAs={company?.brand || UAE_ENTITY.trading_as}
      year={2026}
    />
  );
}
