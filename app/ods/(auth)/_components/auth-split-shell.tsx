import type { ReactNode } from 'react';
import { Icon, ODS_SERVICE_ICONS } from '@octopus/ui/icon';
import { Logo } from '@octopus/ui/logo';
import { odsServices, type OdsServiceKey } from '@octopus/ui/tokens';
import { cx } from '@octopus/ui/cx';

const SVC_BG: Record<OdsServiceKey, string> = {
  sourcing: 'bg-ods-svc-sourcing',
  pools: 'bg-ods-svc-pools',
  dropship: 'bg-ods-svc-dropship',
  '3pl': 'bg-ods-svc-3pl',
  turnkey: 'bg-ods-svc-turnkey',
  brand: 'bg-ods-svc-brand',
};

/**
 * Shared split ODS Auth frame (desktop dark-navy service rail + mobile logo bar + centred main),
 * used by `/forgot` and `/reset-password` so they match `/login` visually.
 */
export function OdsAuthSplitShell({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className="flex min-h-screen flex-1 flex-col ods-tablet:flex-row" data-testid={testId}>
      <header className="border-b border-ods-line bg-ods-surface px-ods-pad-page py-3 ods-tablet:hidden">
        <Logo variant="mark" area="public" height={28} priority />
      </header>

      <aside
        aria-label="One account for all six services"
        className="relative hidden shrink-0 flex-col justify-between overflow-hidden bg-ods-navy-dark px-12 py-12 text-white ods-tablet:flex ods-tablet:w-[clamp(300px,40vw,520px)]"
      >
        <div>
          <Logo variant="white-tagline" area="public" height={66} priority />
          <p className="mt-12 text-[28px] leading-tight font-bold text-white">One account for all six.</p>
          <p className="mt-2 text-ods-body text-white/85">Sign in once and use everything:</p>
          <ul className="mt-8 flex flex-col gap-3">
            {odsServices.map((svc) => (
              <li key={svc.key} className="flex items-center gap-3 text-ods-body font-medium text-white">
                <span className={cx('grid size-8 shrink-0 place-items-center rounded-ods-control text-white', SVC_BG[svc.key])}>
                  <Icon icon={ODS_SERVICE_ICONS[svc.key]} size="sm" />
                </span>
                {svc.name}
              </li>
            ))}
          </ul>
        </div>
        <p className="mt-12 text-ods-small text-white/85">Free to join · Open to verified companies</p>
      </aside>

      <main id="main" className="flex flex-1 justify-center bg-ods-surface px-ods-pad-page py-8 ods-tablet:items-center ods-tablet:py-12">
        <div className="flex w-full max-w-[420px] flex-col gap-5">{children}</div>
      </main>
    </div>
  );
}
