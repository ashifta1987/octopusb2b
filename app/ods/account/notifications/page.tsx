import { Suspense } from 'react';
import { Bell } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { fmtDate } from '@/lib/format';
import { markNotificationsRead } from '@/app/account/notifications/actions';
import { requireAccount } from '../_lib/loaders';
import { PageHead, PageWrap } from '../_services/ui';
import { OdsNotificationItem } from './_components/notification-item';

export const metadata = { title: 'Notifications' };

async function NotificationsContent() {
  await requireAccount('/account/notifications');
  const sb = await createClient();
  const { data: rows } = await sb
    .rpc('my_notifications')
    .select('id, title, body, link, read_at, created_at, service')
    .order('created_at', { ascending: false })
    .limit(100);

  type N = { id: string; title: string; body: string | null; link: string | null; read_at: string | null; created_at: string; service: string | null };
  const data = (rows ?? []) as unknown as N[];
  const unread = data.filter((n) => !n.read_at).length;

  return (
    <PageWrap testId="notifications-page">
      <div className="max-w-[860px] flex flex-col gap-6">
        <PageHead
          title="Notifications"
          description="Quotes, payments, shipments and messages from your account manager."
          actions={
            unread > 0 ? (
              <form action={markNotificationsRead}>
                <input type="hidden" name="seen" value={String(data[0].created_at)} />
                <Button type="submit" variant="secondary">
                  Mark all as read
                </Button>
              </form>
            ) : undefined
          }
        />
        <Card bodyClassName="p-0">
          {data.length === 0 ? (
            <EmptyState icon={Bell} title="No notifications yet" description="We let you know here when something needs you." headingLevel={2} />
          ) : (
            <ul className="m-0 list-none p-0">
              {data.map((n) => (
                <OdsNotificationItem
                  key={`${n.id}:${n.read_at ? 'r' : 'u'}`}
                  id={n.id}
                  title={n.title}
                  body={n.body}
                  link={n.link}
                  read={!!n.read_at}
                  when={fmtDate(n.created_at, true)}
                />
              ))}
            </ul>
          )}
        </Card>
      </div>
    </PageWrap>
  );
}

/** ODS `/account/notifications` — same `my_notifications()` source + `markNotificationsRead` / `openNotification` actions. */
export default function OdsNotificationsPage() {
  return (
    <Suspense
      fallback={
        <PageWrap>
          <Skeleton className="h-8 w-56" label="Loading notifications" />
          <Skeleton silent className="h-64 rounded-ods-card" />
        </PageWrap>
      }
    >
      <NotificationsContent />
    </Suspense>
  );
}
