import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { Icon } from '@octopus/ui/icon';
import { ANNOUNCEMENT } from './copy';

/**
 * Public site v2: the Ink announcement bar above the header (design/site-v2, `.announce`). Server component.
 * Tagline left, "Talk to a sourcing manager" right. data-surface="ink" switches the focus ring to the on-Ink colour.
 */
export function AnnouncementBar() {
  return (
    <div data-surface="ink" data-testid="announcement-bar" className="bg-ods-navy text-[13px] text-on-ink">
      <div className="mx-auto flex max-w-ods-content flex-wrap items-center justify-between gap-x-[18px] gap-y-1.5 px-ods-pad-page py-1">
        <p className="m-0 py-1">{ANNOUNCEMENT.tagline}</p>
        <Link
          href={ANNOUNCEMENT.link.href}
          className="inline-flex min-h-11 items-center gap-1.5 font-semibold whitespace-nowrap text-on-ink-link hover:underline"
        >
          {ANNOUNCEMENT.link.label}
          <Icon icon={ArrowRight} size="xs" className="rtl:-scale-x-100" />
        </Link>
      </div>
    </div>
  );
}
