'use client';

import { usePathname, useRouter } from 'next/navigation';
import { LayoutDashboard, Search, SearchX } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { OPEN_PALETTE_EVENT } from '@/lib/office-palette-event';

/**
 * ADDON-49 PART 4 · 404 inside the Back Office. A mistyped /office/* or /admin/* URL used to fall through to the
 * storefront's 404 ("Browse products"), pushing staff out of the Back Office. This keeps the staff frame (it renders
 * in the area's layout) and offers the two ways back: the command palette and the dashboard.
 */
/** `legacy`: today's StaffLayoutShell (app/office, app/admin — shown only when the ODS switch is off): its card styles
 *  and its order search box instead of a command palette. */
export function BackOfficeNotFound({ legacy = false }: { legacy?: boolean } = {}) {
  const path = usePathname();
  const router = useRouter();
  const openSearch = () => {
    // The ODS frame opens its command palette and cancels the event. The legacy staff shell (dropship_v2_ui / ODS kill
    // switch off) has no palette, so fall back to its order search box, else to the orders list.
    const handled = !window.dispatchEvent(new CustomEvent(OPEN_PALETTE_EVENT, { cancelable: true }));
    if (handled) return;
    const box = document.getElementById('staff-q');
    if (box instanceof HTMLInputElement) box.focus();
    else router.push('/office/orders');
  };
  return (
    <div className={legacy ? 'flex min-h-[60vh] items-center justify-center py-12' : 'mx-auto flex min-h-[60vh] w-full max-w-ods-content items-center justify-center px-ods-pad-page py-12'} data-testid="back-office-not-found">
      <div className={legacy ? 'card w-full max-w-lg p-8 text-center' : 'w-full max-w-lg rounded-ods-card border border-ods-line bg-ods-surface p-ods-pad-card text-center shadow-ods-card'}>
        <span aria-hidden="true" className={legacy ? 'mx-auto inline-grid size-11 place-items-center rounded-full bg-tint text-ink' : 'mx-auto inline-grid size-ods-control place-items-center rounded-full bg-ods-blue-tint text-ods-blue'}>
          <SearchX className="size-5" />
        </span>
        <p className={legacy ? 'mt-3 mono text-sm text-muted' : 'mt-3 font-mono text-ods-small text-ods-slate'}>404</p>
        <h1 className={legacy ? 'm-0 mt-1 font-display text-2xl font-semibold text-ink' : 'm-0 mt-1 text-ods-h2 font-semibold text-ods-navy'}>We couldn’t find that page in the Back Office</h1>
        <p className={legacy ? 'mx-auto mt-2 max-w-[48ch] text-sm text-muted' : 'mx-auto mt-2 max-w-[48ch] text-ods-small text-ods-slate'}>
          {path ? <><span className="break-all font-mono">{path}</span> does not exist. </> : null}
          The link may be old or mistyped. Search for the record or page you need, or go back to the dashboard.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button href="/office" intent="create" iconStart={LayoutDashboard} data-testid="not-found-dashboard">
            Go to the dashboard
          </Button>
          <Button intent="secondary" appearance="outline" iconStart={Search} onClick={openSearch} data-testid="not-found-search">
            {legacy ? 'Search orders' : <>Search the Back Office <kbd className="ms-1 font-mono text-ods-small text-ods-slate">Ctrl K</kbd></>}
          </Button>
        </div>
      </div>
    </div>
  );
}
