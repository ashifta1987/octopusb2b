import Link from 'next/link';
import { Users } from 'lucide-react';
import { Card } from '@octopus/ui/components/card';
import { EmptyState } from '@octopus/ui/components/states';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { Money } from '@octopus/ui/components/money';
import { buttonClass } from '@octopus/ui/styles';
import { cx } from '@octopus/ui/cx';
import { fmtDate, humanize } from '@/lib/format';
import { CurrencyTotalsInline, sumByCurrency } from '@/components/account/pool-utils';
import { Countdown } from '@/components/store/pools/countdown';
import { Notice, PageHead, PageWrap } from '../../_services/ui';
import { filterPledges, type PledgeVM } from '../_lib/pool-logic';
import { OdsAccountWithdrawButton } from './withdraw-button';

export function OdsPoolsView({
  all,
  filter,
  error,
}: {
  all: PledgeVM[];
  filter?: string;
  error?: string | null;
}) {
  const rows = filterPledges(all, filter);
  const due = all.filter((r) => r.status === 'paid' && r.unpaidMinor > 0);
  const held = all.filter((r) => r.status === 'paid' && r.poolStatus === 'open');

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

      {error ? <Notice tone="danger">Could not load your pledges: {error}</Notice> : null}

      {due.length > 0 ? (
        <Notice tone="warning">
          {due.length === 1 ? 'A pool you joined has filled' : `${due.length} pools you joined have filled`} — pay the balance before the deadline or the deposit is forfeited.{' '}
          {due.slice(0, 3).map((r) => (
            <Link key={r.id} href={`/account/orders/${r.orderId}`} className="me-2 font-semibold text-ods-navy underline underline-offset-4">
              Pay {r.orderCode ?? r.poolCode}
            </Link>
          ))}
        </Notice>
      ) : null}

      <div className="grid grid-cols-2 gap-4 ods-desktop:grid-cols-4">
        <Card>
          <p className="m-0 text-ods-small font-semibold text-ods-slate">Active pledges</p>
          <p className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy tabular-nums">{all.filter((r) => r.active).length}</p>
        </Card>
        <Card>
          <p className="m-0 text-ods-small font-semibold text-ods-slate">Deposits held in escrow</p>
          <p className="m-0 mt-1 text-ods-h2 font-bold text-ods-navy tabular-nums">
            <CurrencyTotalsInline totals={sumByCurrency(held, (r) => r.depositMinor, (r) => r.currency)} />
          </p>
          <p className="m-0 mt-0.5 text-ods-small text-ods-slate">Refunded if the pool does not fill</p>
        </Card>
        <Card>
          <p className="m-0 text-ods-small font-semibold text-ods-slate">Balances due</p>
          <p className="m-0 mt-1 text-ods-h2 font-bold text-ods-navy tabular-nums">
            <CurrencyTotalsInline totals={sumByCurrency(due, (r) => r.unpaidMinor, (r) => r.currency)} />
          </p>
          {due.length ? <p className="m-0 mt-0.5 text-ods-small font-semibold text-ods-warning">{due.length} to pay</p> : null}
        </Card>
        <Card>
          <p className="m-0 text-ods-small font-semibold text-ods-slate">Pools joined</p>
          <p className="m-0 mt-1 text-ods-h1 font-bold text-ods-navy tabular-nums">{new Set(all.map((r) => r.poolId)).size}</p>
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
            <table className="w-full min-w-[920px] border-collapse text-ods-table">
              <thead>
                <tr className="bg-ods-canvas text-ods-small text-ods-slate">
                  {['Pool', 'Pledge & variant', 'Target price & delivery', 'Status', 'Deposit', 'Balance due', 'Pool status', ''].map((h, i) => (
                    <th key={i} scope="col" className="px-4 py-2.5 text-start font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const bal = r.unpaidMinor;
                  const cur = r.currency === 'USD' ? 'US$' : r.currency;
                  return (
                    <tr key={r.id} className="border-t border-ods-line" data-testid={`pledge-row-${r.id}`}>
                      <td className="px-4 py-3">
                        <Link href={`/account/pools/${r.id}`} className="font-semibold text-ods-blue underline underline-offset-4 tabular-nums">
                          {r.poolCode}
                        </Link>
                        <div className="mt-0.5 text-ods-small">
                          {r.productSlug ? (
                            <Link href={`/p/${r.productSlug}`} className="text-ods-navy underline-offset-4 hover:underline">
                              {r.productTitle}
                            </Link>
                          ) : (
                            <span className="text-ods-navy">{r.productTitle}</span>
                          )}
                        </div>
                        <div className="text-ods-small text-ods-slate">Joined {fmtDate(r.joinedAt)}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="tabular-nums font-semibold text-ods-navy">
                          {r.qty.toLocaleString('en-US')} {r.productUnit}
                        </div>
                        <div className="mt-0.5 text-ods-small text-ods-slate" data-testid={`pledge-variant-${r.id}`}>
                          {r.variantText}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-ods-small font-medium text-ods-navy tabular-nums" data-testid={`pledge-target-${r.id}`}>
                          {r.targetPriceText}
                        </div>
                        <div className="mt-0.5 text-ods-small text-ods-slate" data-testid={`pledge-address-${r.id}`}>
                          {r.addressShort}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <StatusPill status={r.status}>{r.statusLabel}</StatusPill>
                      </td>
                      <td className="px-4 py-3">
                        <Money amount={r.depositMinor / 100} currency={cur} />
                        <div className="text-ods-small text-ods-slate">
                          {r.paySourceText}
                          {r.status === 'pending' ? ' · awaiting payment' : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {r.orderId ? (
                          bal > 0 && r.status === 'paid' ? (
                            <>
                              <Money amount={bal / 100} currency={cur} />
                              {r.balanceDueAt ? (
                                <div className="text-ods-small font-semibold text-ods-warning">
                                  <Countdown to={r.balanceDueAt} withMinutes suffix=" left" />
                                </div>
                              ) : null}
                            </>
                          ) : (
                            <span className="text-ods-small font-semibold text-ods-success">{bal === 0 ? 'Paid' : '—'}</span>
                          )
                        ) : (
                          <span className="text-ods-small text-ods-slate">{r.poolStatus === 'open' ? 'When the pool fills' : '—'}</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <StatusPill status={r.poolStatus} />
                        <div className="mt-1 text-ods-small text-ods-slate">
                          {r.poolStatus === 'open' ? (
                            <>
                              {r.filledQty.toLocaleString('en-US')} / {r.targetQty.toLocaleString('en-US')} ·{' '}
                              <Countdown to={r.deadlineAt} prefix="closes in " />
                            </>
                          ) : r.orderStatus ? (
                            <>Order {humanize(r.orderStatus).toLowerCase()}</>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-end">
                        <div className="flex flex-col items-end gap-1.5">
                          {r.orderId && bal > 0 && r.status === 'paid' ? (
                            <Link href={`/account/orders/${r.orderId}`} className={buttonClass('primary', 'sm')}>
                              Pay balance
                            </Link>
                          ) : null}
                          <Link href={`/account/pools/${r.id}`} className={buttonClass('secondary', 'sm')} data-testid={`pledge-detail-link-${r.id}`}>
                            View details
                          </Link>
                          <Link href={`/pool/${r.poolCode}`} className={buttonClass('ghost', 'sm')}>
                            View pool
                          </Link>
                          {r.poolStatus === 'open' && ['pending', 'paid'].includes(r.status) ? (
                            <OdsAccountWithdrawButton pledgeId={r.id} code={r.poolCode} />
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
