import Link from 'next/link';
import { cn } from '@/lib/cn';

const SUB_ITEMS = [
  { key: 'hub', href: '/admin/pricing', label: 'Overview & screens' },
  { key: 'readiness', href: '/admin/pricing/readiness', label: 'Readiness dashboard' },
  { key: 'launch', href: '/admin/pricing/launch', label: 'Launch wizard' },
  { key: 'versions', href: '/admin/pricing/versions', label: 'Versions' },
  { key: 'calculators', href: '/admin/pricing/calculators', label: 'Calculators (A–L)' },
  { key: 'rates', href: '/admin/pricing/rates', label: 'Department rates' },
  { key: 'leakage', href: '/admin/pricing/leakage', label: 'Revenue leakage' },
  { key: 'profitability', href: '/admin/pricing/profitability', label: 'Profitability & OpEx' },
] as const;

export type PricingSectionKey = (typeof SUB_ITEMS)[number]['key'];

/** Persistent section strip shared across /admin/pricing/* in both Classic and ODS shells. */
export function PricingSubNav({ current }: { current: PricingSectionKey }) {
  return (
    <nav
      aria-label="Pricing & Calculators sections"
      data-testid="pricing-subnav"
      className="flex flex-wrap items-center gap-2 mb-6 pb-4 border-b border-line"
    >
      {SUB_ITEMS.map((item) => {
        const active = item.key === current;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn('chip', active && 'is-on')}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
