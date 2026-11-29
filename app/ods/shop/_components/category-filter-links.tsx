'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { cx } from '@octopus/ui/cx';
import { Icon } from '@octopus/ui/icon';

export type CategoryFilterItem = {
  slug: string;
  name: string;
};

export type CategoryFilterLinksProps = {
  categories: CategoryFilterItem[];
  selectedSlug: string | null;
};

/**
 * Server-filtered category filter links for /shop:
 * - Only stocked categories (product count > 0) are passed in.
 * - Real <Link> tags (/shop and /shop?category=<slug>) supporting middle-click, keyboard, and refresh.
 * - Desktop: wraps cleanly. Mobile: horizontal scroll with a visible right-edge fade mask.
 * - 44px height; no product counts displayed.
 */
export function CategoryFilterLinks({ categories, selectedSlug }: CategoryFilterLinksProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const [fadeRight, setFadeRight] = useState(categories.length > 1);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const update = () => {
      setFadeRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, [categories.length]);

  const items: { slug: string | null; name: string; href: string; testId: string }[] = [
    { slug: null, name: 'All categories', href: '/shop', testId: 'chip-all' },
    ...categories.map((c) => ({
      slug: c.slug,
      name: c.name,
      href: `/shop?category=${encodeURIComponent(c.slug)}`,
      testId: `chip-${c.slug}`,
    })),
  ];

  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="category-filter">
      <p id="shop-category-filter-label" className="shop-label m-0 text-[12px] font-medium tracking-[0.04em] text-ods-slate uppercase">
        Filter products by category
      </p>
      <nav aria-labelledby="shop-category-filter-label" data-testid="category-chips" className="relative min-w-0">
        <ul
          ref={listRef}
          role="list"
          className="-mx-1.5 flex list-none flex-nowrap items-center gap-2 overflow-x-auto overscroll-x-contain px-1.5 py-1.5 [scrollbar-width:none] ods-tablet:mx-0 ods-tablet:flex-wrap ods-tablet:overflow-visible ods-tablet:p-0 [&::-webkit-scrollbar]:hidden"
        >
          {items.map((item) => {
            const active = item.slug === selectedSlug;
            return (
              <li key={item.testId} className="shrink-0">
                <Link
                  href={item.href}
                  scroll={false}
                  aria-current={active ? 'page' : undefined}
                  data-testid={item.testId}
                  className={cx(
                    'inline-flex h-[44px] min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-ods-pill border px-4 text-ods-label font-semibold whitespace-nowrap no-underline transition-colors duration-(--ods-motion-fast) ease-ods',
                    active
                      ? 'border-ods-navy bg-ods-navy text-white hover:bg-ods-navy-hover'
                      : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:border-ods-navy hover:bg-ods-canvas',
                  )}
                >
                  {active ? <Icon icon={Check} size="xs" /> : null}
                  <span>{item.name}</span>
                  {item.slug ? <span className="sr-only"> category filter</span> : null}
                </Link>
              </li>
            );
          })}
        </ul>
        {fadeRight ? (
          <div
            aria-hidden="true"
            data-testid="category-scroll-fade"
            className="pointer-events-none absolute inset-y-0 end-0 w-10 bg-linear-to-l from-[#F4F6F9] via-[#F4F6F9]/85 to-transparent ods-tablet:hidden"
          />
        ) : null}
      </nav>
    </div>
  );
}
