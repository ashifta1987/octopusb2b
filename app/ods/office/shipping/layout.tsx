import type { ReactNode } from 'react';

/**
 * Shipping department (/office/shipping/**): the same `.ds-v2 app-shell` root and 1240 px column the Warehouse OS and
 * Dropshipping layouts give their pages (app/ods/office/warehouse/layout.tsx, app/ods/office/dropship/layout.tsx), so the
 * screens moved here from those departments lay out exactly as before. The section items are in the frame's section menu
 * (app/ods/office/_lib/section-nav.ts). No data, no session read.
 */
export default function OdsShippingLayout({ children }: { children: ReactNode }) {
  return (
    <div data-testid="shipping-staff-shell" className="ds-v2 app-shell">
      <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-5">{children}</div>
    </div>
  );
}
