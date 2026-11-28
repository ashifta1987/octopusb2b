import { Suspense } from 'react';
import Link from 'next/link';
import { Users } from 'lucide-react';
import { Card } from '@octopus/ui/components/card';
import { EmptyState, Skeleton } from '@octopus/ui/components/states';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { Money } from '@octopus/ui/components/money';
import { buttonClass } from '@octopus/ui/styles';
import { cx } from '@octopus/ui/cx';
import { createClient } from '@/lib/supabase/server';
import { fmtDate, humanize } from '@/lib/format';
import { CurrencyTotalsInline, sumByCurrency } from '@/components/account/pool-utils';
import { Countdown } from '@/components/store/pools/countdown';
import { requireAccount } from '../_lib/loaders';
import { Notice, PageHead, PageWrap } from '../_services/ui';
import { OdsAccountWithdrawButton } from './_components/withdraw-button';

export const metadata = { title: 'Group buys' };

type Row = {
  id: string;
  pool_id: string;
  pool_code: string;
  pool_status: string;
  product_title: string;
  product_slug: string;
  qty: number;
  status: string;
  deposit_minor: number;
  balance_minor: number | null;
  currency: string;
  pay_source: string;
  joined_at: string;
  deadline_at: string;
  target_qty: number;
  filled_qty: number;
  balance_due_at: string | null;
  order_id: string | null;
  order_code: string | null;
  order_total_minor: number | null;
  order_paid_minor: number | null;
  order_status: string | null;
};

const PLEDGE_LABEL: Record<string, string> = {
  pending: 'Deposit pending',
  paid: 'Deposit paid',
  confirmed: 'Balance paid',
  withdrawn: 'Withdrawn / refunded',
  defaulted: 'Defaulted',
};

async function PoolsContent({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  const s = await requireAccount('/account/pools');
  const { filter } = await searchParams;
  const sb = await createClient();
  const { data, error } = await sb
    .from('pool_pledge_mine_view')
    .select(
      'id, pool_id, pool_code, pool_status, product_title, product_slug, qty, status, deposit_minor, balance_minor, currency, pay_source, joined_at, deadline_at, target_qty, filled_qty, balance_due_at, order_id, order_code, order_total_minor, order_paid_minor, order_status',
    )
    .eq('org_id', s.org!.id)
    .order('joined_at', { ascending: false })
    .limit(500);

  const all = (data ?? []) as Row[];
  const unpaid = (r: Row) => (r.order_id && r.order_total_minor != null && r.order_paid_minor != null ? Math.max(0, Number(r.order_total_minor) - Number(r.order_paid_minor)) : 0);
  const isActive = (r: Row) => ['pending', 'paid', 'confirmed', 'shipped'].includes(r.status);
  const rows = filter === 'active' ? all.filter(isActive) : filter === 'closed' ? all.filter((r) => !isActive(r)) : all;
  const due = all.filter((r) => r.status === 'paid' && unpaid(r) > 0);
  const held = all.filter((r) => r.status === 'paid' && r.pool_status === 'open');

  return (
    <PageWrap testId="account-pools-page">
      <PageHead
        title="Group buys"
        description="Your pledges in MOQ pools: deposits held in escrow, balances due and pool status."
        actions={
          <Link href="/shop/pools" className={buttonClass('primary')}>
            Browse open pools
          </Link>
        }
      />

      {error ? <Notice tone="danger">Could not load your pledges: {error.message}</Notice> : null}

      {due.length > 0 ? (
        <Notice tone="warning">
          {due.length === 1 ? 'A pool you joined has filled' : `${due.length} pools you joined have filled`} — pay the balance before the deadline or the deposit is forfeited.{' '}
          {due.slice(0, 3).map((r) => (
            <Link key={r.id} href={`/account/orders/${r.order_id}`} className="me-2 font-semibold text-ods-navy underline underline-offset-4">
              Pay {r.order_code ?? r.pool_code}
            </Link>
          ))}
        </Notice>
      ) : null}

      <div className="grid grid-cols-2 gap-4 ods-desktop:grid-cols-4">
        <Card>
          <p className="m-0 text-ods-small font-semibold text-ods-slate">Active pledges</p>
          <p className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy tabular-nums">{all.filter(isActive).length}</p>
        </Card>
        <Card>
          <p className="m-0 text-ods-small font-semibold text-ods-slate">Deposits held in escrow</p>
          <p className="m-0 mt-1 text-ods-h2 font-bold text-ods-navy tabular-nums">
            <CurrencyTotalsInline totals={sumByCurrency(held, (r) => r.deposit_minor, (r) => r.currency)} />
          </p>
          <p className="m-0 mt-0.5 text-ods-small text-ods-slate">Refunded if the pool does not fill</p>
        </Card>
        <Card>
          <p className="m-0 text-ods-small font-semibold text-ods-slate">Balances due</p>
          <p className="m-0 mt-1 text-ods-h2 font-bold text-ods-navy tabular-nums">
            <CurrencyTotalsInline totals={sumByCurrency(due, (r) => unpaid(r), (r) => r.currency)} />
          </p>
          {due.length ? <p className="m-0 mt-0.5 text-ods-small font-semibold text-ods-warning">{due.length} to pay</p> : null}
        </Card>
        <Card>
          <p className="m-0 text-ods-small font-semibold text-ods-slate">Pools joined</p>
          <p className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy tabular-nums">{new Set(all.map((r) => r.pool_id)).size}</p>
        </Card>
      </div>

      <nav aria-label="Filter pledges" className="flex flex-wrap gap-2">
        {[
          { k: undefined, l: 'All' },
          { k: 'active', l: 'Active' },
          { k: 'closed', l: 'Closed & refunded' },
        ].map((t) => {
          const on = filter === t.k;
          return (
            <Link
              key={t.l}
              href={t.k ? `/account/pools?filter=${t.k}` : '/account/pools'}
              aria-current={on ? 'page' : undefined}
              className={cx(
                'inline-flex min-h-11 items-center rounded-ods-pill border px-4 text-ods-small font-semibold no-underline ods-tablet:min-h-[calc(var(--ods-control-h)-6px)]',
                on ? 'border-ods-navy bg-ods-navy text-white' : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:border-ods-navy',
              )}
            >
              {t.l}
            </Link>
          );
        })}
      </nav>

      <Card bodyClassName="p-0">
        {rows.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No group buys yet"
            description="Join an open pool to buy below the MOQ at the factory tier price."
            action={
              <Link href="/shop/pools" className={buttonClass('primary')}>
                See open pools
              </Link>
            }
          />
        ) : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Group buy pledges">
            <table className="w-full min-w-[780px] border-collapse text-ods-table">
              <thead>
                <tr className="bg-ods-canvas text-ods-small text-ods-slate">
                  {['Pool', 'Pledge', 'Status', 'Deposit', 'Balance due', 'Pool', ''].map((h, i) => (
                    <th key={i} scope="col" className="px-4 py-2.5 text-start font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const bal = unpaid(r);
                  const cur = r.currency === 'USD' ? 'US$' : r.currency;
                  return (
                    <tr key={r.id} className="border-t border-ods-line">
                      <td className="px-4 py-3">
                        <Link href={`/pool/${r.pool_code}`} className="font-semibold text-ods-blue underline underline-offset-4 tabular-nums">
                          {r.pool_code}
                        </Link>
                        <div className="mt-0.5 text-ods-small">
                          <Link href={`/p/${r.product_slug}`} className="text-ods-navy underline-offset-4 hover:underline">
                            {r.product_title}
                          </Link>
                        </div>
                        <div className="text-ods-small text-ods-slate">Joined {fmtDate(r.joined_at)}</div>
                      </td>
                      <td className="px-4 py-3 tabular-nums text-ods-navy">{Number(r.qty).toLocaleString('en-US')}</td>
                      <td className="px-4 py-3">
                        <StatusPill status={r.status}>{PLEDGE_LABEL[r.status] ?? humanize(r.status)}</StatusPill>
                      </td>
                      <td className="px-4 py-3">
                        <Money amount={Number(r.deposit_minor) / 100} currency={cur} />
                        <div className="text-ods-small text-ods-slate">
                          {r.pay_source === 'wallet' ? 'Wallet' : 'Bank transfer'}
                          {r.status === 'pending' ? ' · awaiting payment' : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {r.order_id ? (
                          bal > 0 && r.status === 'paid' ? (
                            <>
                              <Money amount={bal / 100} currency={cur} />
                              {r.balance_due_at ? (
                                <div className="text-ods-small font-semibold text-ods-warning">
                                  <Countdown to={r.balance_due_at} withMinutes suffix=" left" />
                                </div>
                              ) : null}
                            </>
                          ) : (
                            <span className="text-ods-small font-semibold text-ods-success">{bal === 0 ? 'Paid' : '—'}</span>
                          )
                        ) : (
                          <span className="text-ods-small text-ods-slate">{r.pool_status === 'open' ? 'When the pool fills' : '—'}</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <StatusPill status={r.pool_status} />
                        <div className="mt-1 text-ods-small text-ods-slate">
                          {r.pool_status === 'open' ? (
                            <>
                              {Number(r.filled_qty).toLocaleString('en-US')} / {Number(r.target_qty).toLocaleString('en-US')} ·{' '}
                              <Countdown to={r.deadline_at} prefix="closes in " />
                            </>
                          ) : r.order_status ? (
                            <>Order {humanize(r.order_status).toLowerCase()}</>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-end">
                        <div className="flex flex-col items-end gap-1.5">
                          {r.order_id && bal > 0 && r.status === 'paid' ? (
                            <Link href={`/account/orders/${r.order_id}`} className={buttonClass('primary', 'sm')}>
                              Pay balance
                            </Link>
                          ) : null}
                          {r.order_id && !(bal > 0 && r.status === 'paid') ? (
                            <Link href={`/account/orders/${r.order_id}`} className={buttonClass('secondary', 'sm')}>
                              View order
                            </Link>
                          ) : null}
                          <Link href={`/pool/${r.pool_code}`} className={buttonClass('secondary', 'sm')}>
                            View pool
                          </Link>
                          {r.pool_status === 'open' && ['pending', 'paid'].includes(r.status) ? (
                            <OdsAccountWithdrawButton pledgeId={r.id} code={r.pool_code} />
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </PageWrap>
  );
}

/** ODS `/account/pools` — company group-buy pledges inside the ODS My account frame. */
export default function OdsMyPoolsPage({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  return (
    <Suspense
      fallback={
        <PageWrap>
          <Skeleton className="h-8 w-56" label="Loading group buys" />
          <Skeleton silent className="h-64 rounded-ods-card" />
        </PageWrap>
      }
    >
      <PoolsContent searchParams={searchParams} />
    </Suspense>
  );
}
