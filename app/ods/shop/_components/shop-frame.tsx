'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { LayoutGrid, ShoppingCart, Store, UserRound, Users, ChevronRight, PhoneCall } from 'lucide-react';
import { BottomNav, type BottomNavItem } from '@octopus/ui/components/bottom-nav';
import { Icon } from '@octopus/ui/icon';
import type { MegaMenuColumn } from '@octopus/ui/components/mega-menu';
import { SectionBar } from '@octopus/ui/components/section-bar';
import { ShopHeader } from '@octopus/ui/components/shop-header';

const Sheet = dynamic(() => import('@octopus/ui/components/sheet').then((m) => m.Sheet));
import { bottomNavForPath, categoryProductsHref, sectionBarItems, sectionForPath, SHOP_PATHS } from '../_lib/sections';
import type { CartView } from '../_lib/cart-types';
import { useMiniCart } from './mini-cart';

export type FrameCategory = { slug: string; name: string; children?: { slug: string; name: string }[] };

export type ShopTopProps = {
  cartCount: number;
  cart?: CartView | null;
  unread: number;
  walletAvailable?: number | null;
  categories: FrameCategory[];
  poolsOn: boolean;
  turnkeyOn: boolean;
  suggestUrl?: string;
  defaultQuery?: string;
  path?: string;
  sticky?: boolean;
};

export function megaMenuFrom(categories: FrameCategory[]): { columns: MegaMenuColumn[]; promo: { title: string; body: string; href: string; linkLabel: string } } {
  const withKids = categories.slice(0, categories.length > 4 ? 3 : 4);
  const rest = categories.slice(withKids.length);
  const columns: MegaMenuColumn[] = withKids.map((c) => ({
    title: c.name,
    href: categoryProductsHref(c.slug),
    links: [...(c.children ?? []).slice(0, 6).map((k) => ({ label: k.name, href: categoryProductsHref(k.slug) })), { label: `All ${c.name.toLowerCase()}`, href: categoryProductsHref(c.slug) }],
  }));
  if (rest.length) {
    columns.push({
      title: 'More categories',
      links: [...rest.slice(0, 8).map((c) => ({ label: c.name, href: categoryProductsHref(c.slug) })), { label: 'All products', href: '/shop/products' }],
    });
  }
  return {
    columns,
    promo: { title: 'Can’t find it?', body: 'Tell us the product, quantity and target price. Our sourcing team finds it and sends you quotes.', href: SHOP_PATHS.requestProduct, linkLabel: 'Request a product' },
  };
}

const isShopProductDetailPath = (p: string) => /^\/shop\/products\/[^/]+\/?$/.test(p);

export function ShopTop({ cartCount, cart, unread, walletAvailable, categories, poolsOn, turnkeyOn, suggestUrl, defaultQuery, path, sticky = true }: ShopTopProps) {
  const pathname = usePathname();
  const router = useRouter();
  const mini = useMiniCart();
  const view = mini?.cart ?? cart ?? null;
  const activePath = path ?? pathname ?? '';
  const current = sectionForPath(activePath);
  const isProductDetail = isShopProductDetailPath(activePath);

  const onCartClick =
    mini && view
      ? () => {
          if (window.matchMedia('(max-width: 767px)').matches || activePath === SHOP_PATHS.cart) router.push(SHOP_PATHS.cart);
          else mini.show(view);
        }
      : undefined;

  if (isProductDetail) {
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
                href="/account/support"
                className="inline-flex min-h-[44px] items-center gap-1.5 font-medium text-white underline decoration-[#7ED0C9] underline-offset-4 hover:text-[#7ED0C9] ods-tablet:min-h-0"
              >
                <Icon icon={PhoneCall} size="xs" />
                Talk to a sourcing manager
              </Link>
            </div>
          </div>
        </div>
        <ShopHeader
          sticky={sticky}
          cartCount={view?.summary.headerCount ?? cartCount}
          cartHref={SHOP_PATHS.cart}
          onCartClick={onCartClick}
          notificationsCount={unread}
          notificationsHref={SHOP_PATHS.notifications}
          accountHref={SHOP_PATHS.account}
          searchAction={SHOP_PATHS.search}
          suggestUrl={suggestUrl}
          defaultQuery={defaultQuery}
          className="bg-[#1A174A] [&>div]:min-h-[74px] [&>div]:max-w-[1240px] [&>div]:ods-tablet:px-10"
        />
        <nav aria-label="Service" className="bg-[#2C2870] text-white" data-testid="product-service-strip">
          <div className="mx-auto flex h-[46px] max-w-[1240px] items-stretch px-4 ods-tablet:px-10">
            <Link
              href="/shop/products"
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

  return (
    <>
      <ShopHeader
        sticky={sticky}
        cartCount={view?.summary.headerCount ?? cartCount}
        cartHref={SHOP_PATHS.cart}
        onCartClick={onCartClick}
        notificationsCount={unread}
        notificationsHref={SHOP_PATHS.notifications}
        accountHref={SHOP_PATHS.account}
        searchAction={SHOP_PATHS.search}
        suggestUrl={suggestUrl}
        defaultQuery={defaultQuery}
      />
      <SectionBar
        className="hidden ods-tablet:block"
        items={sectionBarItems({ poolsOn, turnkeyOn })}
        current={current}
        categories={categories.length ? megaMenuFrom(categories) : undefined}
        walletBalance={walletAvailable ?? undefined}
        walletHref={SHOP_PATHS.wallet}
        testId="section-bar"
        megaMenuTestIds={{ trigger: 'all-categories', panel: 'all-categories-panel' }}
      />
    </>
  );
}

/** Header placeholder while the session loads (same height; no counts, search still works without suggestions). */
export function ShopTopSkeleton() {
  return (
    <>
      <ShopHeader cartHref={SHOP_PATHS.cart} notificationsHref={SHOP_PATHS.notifications} searchAction={SHOP_PATHS.search} testId="shop-header-loading" />
      <div aria-hidden className="hidden h-ods-control border-b border-ods-line bg-ods-surface ods-tablet:block" />
    </>
  );
}

export type ShopBottomNavProps = { cartCount: number; categories: FrameCategory[]; poolsOn: boolean; path?: string; fixed?: boolean };

export function ShopBottomNav({ cartCount: countProp, categories, poolsOn, path, fixed = true }: ShopBottomNavProps) {
  const pathname = usePathname();
  const mini = useMiniCart();
  const cartCount = mini?.cart?.summary.headerCount ?? countProp;
  const [open, setOpen] = useState(false);
  const items: BottomNavItem[] = [
    { id: 'shop', label: 'Shop', icon: Store, href: SHOP_PATHS.home },
    { id: 'categories', label: 'Categories', icon: LayoutGrid },
    ...(poolsOn ? [{ id: 'pools', label: 'Pools', icon: Users, href: '/shop/pools' }] : []),
    { id: 'cart', label: 'Cart', icon: ShoppingCart, href: SHOP_PATHS.cart },
    { id: 'account', label: 'My account', icon: UserRound, href: SHOP_PATHS.account },
  ];
  return (
    <div className="ods-tablet:hidden">
      <BottomNav
        items={items}
        counts={{ cart: cartCount }}
        value={open ? 'categories' : bottomNavForPath(path ?? pathname)}
        expandedId={open ? 'categories' : undefined}
        onAction={(id) => id === 'categories' && setOpen(true)}
        fixed={fixed}
        label="Shop"
        testId="shop-bottom-nav"
      />
      <Sheet open={open} onClose={() => setOpen(false)} title="Categories" testId="categories-sheet">
        <ul className="m-0 grid list-none p-0">
          <li>
            <Link href="/shop/products" onClick={() => setOpen(false)} className="flex min-h-ods-control items-center justify-between border-b border-ods-line px-1 text-ods-body font-semibold text-ods-navy">
              All products
              <Icon icon={ChevronRight} size="sm" className="rtl:-scale-x-100" />
            </Link>
          </li>
          {categories.map((c) => (
            <li key={c.slug}>
              <Link href={categoryProductsHref(c.slug)} onClick={() => setOpen(false)} className="flex min-h-ods-control items-center justify-between border-b border-ods-line px-1 text-ods-body text-ods-text">
                {c.name}
                <Icon icon={ChevronRight} size="sm" className="rtl:-scale-x-100" />
              </Link>
            </li>
          ))}
        </ul>
      </Sheet>
    </div>
  );
}
