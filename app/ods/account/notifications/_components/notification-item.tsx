'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { cx } from '@octopus/ui/cx';
import { openNotification } from '@/app/account/notifications/actions';
import { bumpUnread } from '@/components/account/unread-count';

/**
 * ODS Notification item row. Preserves `openNotification`, `bumpUnread(-1)`,
 * `data-testid="notification"`, `data-read`, and `data-testid="unread-dot"`.
 */
export function OdsNotificationItem({
  id,
  title,
  body,
  link,
  read,
  when,
}: {
  id: string;
  title: string;
  body: string | null;
  link: string | null;
  read: boolean;
  when: string;
}) {
  const router = useRouter();
  const [isRead, setRead] = useState(read);
  const [, start] = useTransition();

  const open = (e?: React.MouseEvent) => {
    e?.preventDefault();
    if (!isRead) {
      setRead(true);
      bumpUnread(-1);
    }
    start(async () => {
      const r = await openNotification(id);
      if (r.link) router.push(r.link);
      else router.refresh();
    });
  };

  return (
    <li
      data-testid="notification"
      data-read={isRead ? '1' : '0'}
      onClick={() => open()}
      className={cx(
        'cursor-pointer border-t border-ods-line px-ods-pad-card py-4 first:border-t-0 transition-colors hover:bg-ods-canvas',
        !isRead && 'bg-ods-blue-tint/50',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="text-ods-body font-semibold text-ods-navy">
          {!isRead ? (
            <span
              className="me-2 inline-block size-2 rounded-full bg-ods-blue align-middle"
              role="img"
              aria-label="Unread"
              data-testid="unread-dot"
            />
          ) : null}
          {title}
        </div>
        <div className="text-ods-small whitespace-nowrap text-ods-slate">{when}</div>
      </div>
      {body ? <p className="m-0 mt-1 text-ods-table text-ods-slate">{body}</p> : null}
      {link ? (
        <a
          href={link}
          onClick={(e) => {
            e.stopPropagation();
            open(e);
          }}
          className="mt-1 inline-flex min-h-11 items-center text-ods-small font-semibold text-ods-info underline underline-offset-4 ods-tablet:min-h-0"
        >
          Open →
        </a>
      ) : null}
    </li>
  );
}
