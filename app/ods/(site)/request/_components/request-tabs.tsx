import Link from 'next/link';
import { cx } from '@octopus/ui/cx';
import { parts } from '@/components/store/seo';
import { REQUEST_TYPES } from '@/components/store/request-schema';
import { REQUEST_TAB_FALLBACK } from '@/components/store/request-tabs';

/**
 * ODS Request Center tabs: scrolls horizontally on phones (< 1200px), grid on desktop.
 * Keeps `request-tab-*` testids and `/3pl` target for 3pl tab.
 */
export function OdsRequestTabs({ blocks, active, qs = '' }: { blocks: Record<string, string>; active: string; qs?: string }) {
  const order = ['sourcing', 'brand', '3pl', ...REQUEST_TYPES.filter((t) => t !== 'sourcing')];
  return (
    <nav aria-label="Request type" className="-mx-ods-pad-page mt-6 ods-desktop:mx-0">
      <ul className="m-0 flex list-none gap-2 overflow-x-auto overscroll-x-contain px-ods-pad-page pb-2 ods-desktop:grid ods-desktop:grid-cols-4 ods-desktop:px-0">
        {order.map((t) => {
          const [title, sub] = parts(blocks, `request.type.${t}`, REQUEST_TAB_FALLBACK[t]);
          const on = t === active;
          return (
            <li key={t} className="w-[210px] shrink-0 ods-desktop:w-auto">
              <Link
                href={t === '3pl' ? '/3pl' : `/request/${t}${qs}`}
                aria-current={on ? 'page' : undefined}
                data-testid={`request-tab-${t}`}
                className={cx(
                  'flex h-full min-h-11 flex-col rounded-ods-card border px-4 py-3 no-underline transition-colors',
                  on
                    ? 'border-ods-navy bg-ods-navy text-white'
                    : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:border-ods-blue',
                )}
              >
                <span className="flex items-center gap-1.5 text-ods-table font-semibold">
                  <span>{title}</span>
                  {t === 'brand' ? (
                    <span
                      className={cx(
                        'rounded-ods-pill px-2 py-0.5 text-[11px] font-bold uppercase',
                        on ? 'bg-ods-teal text-ods-navy' : 'bg-ods-info-tint text-ods-info',
                      )}
                    >
                      New
                    </span>
                  ) : null}
                </span>
                <span className={cx('mt-1 text-ods-small', on ? 'text-white/85' : 'text-ods-slate')}>{sub}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
