import Link from 'next/link';
import { formatLegalCopyright, UAE_ENTITY } from '@/lib/company-entity';
import { SHOP_PATHS } from '../_lib/sections';

/**
 * ODS T4 · Shop footer (Part 5.1, Shop_Main board): one white band — the six service explainer links (introduction
 * pages, uniquely named so they never collide with shop shelf/nav labels), Shipping and duties, Help, Terms, Privacy —
 * and the legal entity copyright line from the company/legal-entity profile. Server-safe.
 */
const LINKS: { label: string; href: string }[] = [
  { label: 'How sourcing works', href: '/services/sourcing' },
  { label: 'How MOQ pools work', href: '/services/pools' },
  { label: 'How dropshipping works', href: '/services/dropship' },
  { label: 'How Warehouse (3PL) works', href: '/services/warehouse' },
  { label: 'How Turnkey works', href: '/turnkey' },
  { label: 'How Make My Brand works', href: '/services/brand' },
  { label: 'Shipping and duties', href: '/shipping' },
  { label: 'Help', href: SHOP_PATHS.help },
  { label: 'Terms', href: SHOP_PATHS.terms },
  { label: 'Privacy', href: SHOP_PATHS.privacy },
];

export function ShopFooter({
  legalName,
  tradingAs = UAE_ENTITY.trading_as,
  year = 2026,
}: {
  legalName?: string | null;
  tradingAs?: string | null;
  year?: number | null;
}) {
  return (
    <footer className="border-t border-ods-line bg-ods-surface" data-testid="shop-footer">
      <div className="mx-auto flex max-w-ods-content flex-col gap-3 px-ods-pad-page py-5 ods-desktop:flex-row ods-desktop:items-center ods-desktop:justify-between">
        <nav aria-label="Shop footer">
          <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0">
            {LINKS.map((l) => (
              <li key={l.href}>
                <Link
                  href={l.href}
                  className="inline-flex min-h-11 min-w-11 items-center px-1 text-ods-small font-medium text-ods-blue underline underline-offset-4 hover:text-ods-navy ods-tablet:min-h-[32px] ods-tablet:min-w-6"
                >
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        {legalName ? (
          <p className="m-0 text-ods-small text-ods-slate" data-testid="footer-legal">
            {formatLegalCopyright({ legalName, tradingAs, year })}
          </p>
        ) : null}
      </div>
    </footer>
  );
}
