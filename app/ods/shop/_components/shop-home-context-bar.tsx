import { BadgeCheck } from 'lucide-react';
import { Icon } from '@octopus/ui/icon';

export type ShopHomeContextBarProps = {
  orgName: string;
  verified: boolean;
};

/**
 * Quiet one-line context bar on /shop: company name and quiet account status only.
 * Replaces the greeting hero and unverified banner without reinstatement or verification prompts.
 */
export function ShopHomeContextBar({ orgName, verified }: ShopHomeContextBarProps) {
  return (
    <div
      data-testid="shop-context-bar"
      className="border-b border-ods-line bg-ods-surface"
    >
      <div className="mx-auto flex min-h-[38px] max-w-ods-content items-center justify-between gap-3 px-ods-pad-page py-1.5 ods-tablet:h-[56px] ods-tablet:py-0">
        <span className="truncate text-ods-table font-semibold text-ods-navy ods-tablet:text-ods-body">
          {orgName}
        </span>
        <span
          data-testid="context-account-status"
          className="shop-label inline-flex shrink-0 items-center gap-1.5 rounded-ods-pill bg-ods-success-tint px-2.5 py-0.5 text-[12px] font-medium whitespace-nowrap text-ods-success"
        >
          <Icon icon={BadgeCheck} size="xs" />
          <span>{verified ? 'Verified account' : 'Active account'}</span>
        </span>
      </div>
    </div>
  );
}
