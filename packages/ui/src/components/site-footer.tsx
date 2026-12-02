import Link from 'next/link';
import { cx } from '../cx';
import { Logo } from '../logo';

export type SiteFooterLink = { label: string; href: string };
export type SiteFooterColumn = { title: string; links: SiteFooterLink[] };

export type SiteFooterProps = {
  /** Up to four link columns (introduction site: Services, Help, Company, Legal). Internal URLs only. */
  columns: SiteFooterColumn[];
  /** One line under the logo. */
  summary?: string;
  /** Legal name from the company profile, shown as "© <year> <legal name>". Hidden when missing. */
  legalName?: string | null;
  /** Trading brand shown after the legal entity, e.g. "Octopus B2B" -> "..., trading as Octopus B2B". */
  tradingAs?: string | null;
  year?: number;
  /** Language and currency, e.g. "English · US$". */
  localeLabel?: string;
  /** Landmark name of the link list (default "Footer"). */
  navLabel?: string;
  className?: string;
};

/**
 * SiteFooter (introduction site, Part 4.1 §12): navy-dark band with the logo with tagline (white, → `/`), a summary line,
 * up to four link columns, the legal name and "English · US$". Server-safe (no client code).
 * Phones (< 768 px): logo on top, columns in two columns, bottom row stacks.
 */
export function SiteFooter({ columns, summary, legalName, tradingAs, year, localeLabel = 'English · US$', navLabel = 'Footer', className }: SiteFooterProps) {
  return (
    // data-surface="ink": on the public site the focus ring switches to the on-Ink colour (brand-site.css)
    <footer data-surface="ink" className={cx('bg-ods-navy-dark text-white', className)}>
      <div className="mx-auto max-w-ods-content px-ods-pad-page pt-12 pb-8">
        <div className="grid gap-8 ods-desktop:grid-cols-[minmax(0,1.3fr)_minmax(0,3fr)]">
          <div className="max-w-[320px]">
            {/* white lockup with the tagline, 48px (the Logo keeps its 200px minimum width, so it renders at 52px) */}
            <Logo variant="white-tagline" area="public" height={48} />
            {summary ? <p className="mt-3 text-ods-label text-white/80">{summary}</p> : null}
          </div>
          <nav aria-label={navLabel}>
            <div className="grid grid-cols-2 gap-6 ods-tablet:grid-cols-4">
              {columns.slice(0, 4).map((col) => (
                <div key={col.title}>
                  <h2 className="text-ods-label font-bold text-white">{col.title}</h2>
                  <ul className="mt-2 grid">
                    {col.links.map((l) => (
                      <li key={l.href + l.label}>
                        <Link href={l.href} className="inline-flex min-h-11 min-w-11 items-center rounded-ods-control text-ods-table text-white/80 hover:text-white hover:underline ods-tablet:min-h-[calc(var(--ods-control-h)-8px)] ods-tablet:min-w-0">
                          {l.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </nav>
        </div>
        <div className="mt-12 flex flex-col gap-2 border-t border-white/15 pt-6 text-ods-small text-white/75 ods-tablet:flex-row ods-tablet:items-center ods-tablet:justify-between">
          {legalName ? (
            <p data-testid="footer-legal">
              © {year ? `${year} ` : ''}
              {legalName}
              {tradingAs ? `, trading as ${tradingAs}` : ''}
            </p>
          ) : (
            <span />
          )}
          <p>{localeLabel}</p>
        </div>
      </div>
    </footer>
  );
}
