'use client';

import { useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Select } from '@octopus/ui/components/input';
import { SourcingCard, type SourcingCardProps } from '@octopus/ui/components/product-card';

const Sheet = dynamic(() => import('@octopus/ui/components/sheet').then((m) => m.Sheet));

/**
 * Client wrapper for `@octopus/ui/components/product-card` `SourcingCard` so Server Components
 * (`/products`, `/c/[...slug]`, `/search`, `/p/[slug]`) never pass `LucideIcon` functions across the RSC boundary.
 */
export function CatalogSourcingCard(props: SourcingCardProps) {
  return <SourcingCard {...props} />;
}

/**
 * URL-backed sort control for public `/products`, `/c/[...slug]`, `/search`.
 * Reads current query params from `sortUrls` map so it needs zero JS state mismatch and works cleanly under RSC.
 */
export function CatalogSortSelect({
  value,
  options,
  hrefs,
}: {
  value: string;
  options: [string, string][];
  hrefs: Record<string, string>;
}) {
  const router = useRouter();
  return (
    <div className="flex items-center gap-2">
      <label htmlFor="catalog-sort" className="text-ods-small font-semibold whitespace-nowrap text-ods-text">
        Sort by
      </label>
      <Select
        id="catalog-sort"
        value={value}
        onChange={(e) => {
          const target = hrefs[e.target.value];
          if (target) router.push(target, { scroll: false });
        }}
        className="min-w-44"
        data-testid="catalog-sort"
      >
        {options.map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </Select>
    </div>
  );
}

/**
 * Auto-submits GET filter form on select/checkbox changes without hiding the explicit submit button.
 */
export function CatalogFilterAutoForm({
  id,
  action,
  className,
  children,
}: {
  id: string;
  action: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <form
      id={id}
      method="get"
      action={action}
      className={className}
      onChange={(e) => {
        const el = e.target as HTMLElement;
        if (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'checkbox') {
          (e.currentTarget as HTMLFormElement).requestSubmit();
        } else if (el.tagName === 'SELECT') {
          (e.currentTarget as HTMLFormElement).requestSubmit();
        }
      }}
    >
      {children}
    </form>
  );
}

/**
 * Mobile / tablet (< 1200px) Filters button that opens a full-screen ODS Sheet containing the filter controls.
 */
export function CatalogFiltersSheetButton({
  activeCount,
  children,
}: {
  activeCount: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="secondary"
        iconStart={SlidersHorizontal}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        data-testid="filters-button"
      >
        Filters{activeCount ? ` (${activeCount})` : ''}
      </Button>
      {open ? (
        <Sheet
          open={open}
          onClose={() => setOpen(false)}
          title="Filters"
          variant="full"
          testId="filters-sheet"
          footer={
            <Button type="button" variant="secondary" fullWidth onClick={() => setOpen(false)}>
              Close
            </Button>
          }
        >
          {children}
        </Sheet>
      ) : null}
    </>
  );
}
