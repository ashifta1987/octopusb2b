import { Suspense } from 'react';
import Link from 'next/link';
import { Card } from '@octopus/ui/components/card';
import { Skeleton } from '@octopus/ui/components/states';
import { createClient } from '@/lib/supabase/server';
import { loadBootstrap } from '@/lib/assistant/bootstrap';
import { getAssistantSettings } from '@/lib/assistant/settings';
import { getTeamStats } from '@/lib/assistant/team';
import { AssistantPageClient } from '@/components/account/assistant/page-client';
import { AccountTeamCard } from '@/components/account/assistant/team-card';
import { HistoryOptIn } from '@/components/account/assistant/history-opt-in';
import { requireAccount } from '../_lib/loaders';
import { Notice, PageHead, PageWrap } from '../_services/ui';

export const metadata = { title: 'AI assistant' };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecent(iso: string) {
  return Date.now() - new Date(iso).getTime() < 3 * 86400000;
}

function cap(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

async function AssistantContent({ searchParams }: { searchParams: Promise<{ session?: string; all?: string }> }) {
  const s = await requireAccount('/account/assistant');
  if (!s.org) {
    return (
      <PageWrap>
        <Notice tone="warning">
          Your account has no buyer company.{' '}
          <Link href="/welcome/setup" className="font-semibold text-ods-info underline underline-offset-4">
            Create a company profile
          </Link>{' '}
          to use the assistant.
        </Notice>
      </PageWrap>
    );
  }
  const sp = await searchParams;
  const sb = await createClient();
  const settings = await getAssistantSettings();
  if (!settings.enabled) {
    return (
      <PageWrap>
        <PageHead title="AI assistant" />
        <Notice tone="warning">
          Octo is switched off right now. Your account manager is still available — use{' '}
          <Link href="/account/support" className="font-semibold text-ods-info underline underline-offset-4">
            Support
          </Link>
          .
        </Notice>
      </PageWrap>
    );
  }

  const showAll = sp.all === '1';
  const [{ data: recent, count }, { data: prof }] = await Promise.all([
    sb
      .from('assistant_session_mine_view')
      .select('id, title, status, escalation_id, last_message_at, started_at, last_message', { count: 'exact' })
      .eq('org_id', s.org.id)
      .order('last_message_at', { ascending: false })
      .limit(showAll ? 50 : 4),
    sb.from('profiles').select('assistant_history_opt_out').eq('id', s.userId).maybeSingle(),
  ]);
  const recentRows = (recent ?? []) as {
    id: string;
    title: string | null;
    status: string;
    escalation_id: string | null;
    last_message_at: string;
    started_at: string;
    last_message: string | null;
  }[];

  let sessionId = sp.session && UUID_RE.test(sp.session) ? sp.session : null;
  if (!sessionId && sp.session === undefined) {
    const latest = recentRows.find((r) => r.status !== 'closed' && isRecent(r.last_message_at));
    sessionId = latest?.id ?? null;
  }

  const boot = await loadBootstrap(sb, s.org, { sessionId });
  const stats = await getTeamStats(sb, s.org.id, settings.slaMinutes);
  const first = boot.team?.first_name ?? 'your account manager';
  const fmt = (d: string) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

  return (
    <PageWrap testId="assistant-page">
      <div className="flex flex-wrap items-start gap-6">
        <AssistantPageClient key={boot.session?.id ?? 'new'} boot={boot} />

        <aside className="flex min-w-[280px] flex-[0_1_320px] flex-col gap-4 ods-desktop:sticky ods-desktop:top-20">
          <AccountTeamCard team={boot.team} stats={stats} />

          <Card title="What Octo knows about you" headingLevel={2}>
            <ul className="m-0 list-disc space-y-1 ps-5 text-ods-small text-ods-text">
              <li>Company profile and KYC status</li>
              <li>Orders, RFQs, quotes, service requests</li>
              <li>Wallet balance and ledger (last 90 days)</li>
              <li>Saved products and group-buy pledges</li>
              <li>Shipment tracking</li>
              <li>Current site T&amp;C and policy versions</li>
            </ul>
            <p className="m-0 mt-3 text-ods-small text-ods-slate">Contacts, addresses and other customers&apos; data are never sent to the AI.</p>
            <div className="mt-3">
              <HistoryOptIn initialOptIn={!prof?.assistant_history_opt_out} />
            </div>
          </Card>

          <Card title="When Octo hands off" headingLevel={2} className="border-ods-warning/40 bg-ods-warning-tint">
            <ul className="m-0 list-disc space-y-1 ps-5 text-ods-small text-ods-text">
              <li>You ask for a human</li>
              {settings.topics.length > 0 ? <li>{cap(settings.topics.join(', '))}</li> : null}
              <li>Anything only staff can approve, or if you seem unhappy</li>
              <li>Octo&apos;s confidence drops below {Math.round(settings.threshold * 100)}% three times in a row</li>
              <li>Outside office hours{boot.hoursLabel ? ` (${boot.hoursLabel})` : ''}, if you choose to wait for {first}</li>
            </ul>
          </Card>

          <Card title="Recent conversations" headingLevel={2}>
            <div className="flex flex-col gap-2">
              {recentRows.length === 0 ? (
                <p className="m-0 text-ods-small text-ods-slate">No conversations yet — ask Octo anything about your account.</p>
              ) : (
                recentRows.map((r) => {
                  const who = r.escalation_id ? `with ${first}` : 'Octo';
                  const state = r.status === 'closed' ? 'closed' : r.status === 'bot' ? (r.escalation_id ? 'resolved' : 'open') : 'open';
                  const current = r.id === boot.session?.id;
                  return (
                    <Link
                      key={r.id}
                      href={`/account/assistant?session=${r.id}`}
                      aria-current={current ? 'page' : undefined}
                      className={`flex flex-col gap-0.5 rounded-ods-control border p-3 no-underline ${current ? 'border-ods-blue bg-ods-blue-tint' : 'border-ods-line bg-ods-surface hover:border-ods-navy'}`}
                    >
                      <strong className="truncate text-ods-small font-semibold text-ods-navy">{r.title ?? 'Conversation'}</strong>
                      <span className="text-ods-small text-ods-slate">
                        {fmt(r.last_message_at)} · {who} · {state}
                      </span>
                    </Link>
                  );
                })
              )}
              {!showAll && (count ?? 0) > recentRows.length ? (
                <Link href="/account/assistant?all=1" className="inline-flex min-h-11 items-center text-ods-small font-semibold text-ods-blue underline underline-offset-4 ods-tablet:min-h-0">
                  See all {count} conversations →
                </Link>
              ) : null}
            </div>
          </Card>
        </aside>
      </div>
    </PageWrap>
  );
}

/** ODS `/account/assistant` — Octo + dedicated account manager inside the ODS My account frame. */
export default function OdsAssistantPage({ searchParams }: { searchParams: Promise<{ session?: string; all?: string }> }) {
  return (
    <Suspense
      fallback={
        <PageWrap>
          <Skeleton className="h-[520px] rounded-ods-card" label="Loading assistant" />
        </PageWrap>
      }
    >
      <AssistantContent searchParams={searchParams} />
    </Suspense>
  );
}
