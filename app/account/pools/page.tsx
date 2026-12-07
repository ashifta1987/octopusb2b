import { Suspense } from 'react';
import Link from 'next/link';
import { requireCustomer } from '@/lib/auth';
import { CalculatorEmbedLoader } from '@/components/pricing/calculator-embed-loader';
import { PageHeader, Card, Table, StatusBadge, EmptyState, Notice, Money, Stat } from '@/components/ui';
import { fmtDate, humanize } from '@/lib/format';
import { sumByCurrency, CurrencyTotalsInline } from '@/components/account/pool-utils';
import { Countdown } from '@/components/store/pools/countdown';
import { WithdrawButton } from '@/components/store/pools/pool-actions';
import { loadMyPledges } from '@/app/ods/account/pools/_lib/loaders';
import { filterPledges } from '@/app/ods/account/pools/_lib/pool-logic';

export const metadata = { title: 'Group buys' };

/** Customer portal — My pledges (SPEC §18.4). Every amount in the pledge's own currency. */
export default async function MyPoolsPage({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  const s = await requireCustomer('/account/pools');
  if (!s.org) return <Notice tone="amber">Complete your company profile first.</Notice>;
  const [{ filter }, { rows: all, error }] = await Promise.all([searchParams, loadMyPledges(s.org.id)]);
  const rows = filterPledges(all, filter);
  const due = all.filter((r) => r.status === 'paid' && r.unpaidMinor > 0);
  const held = all.filter((r) => r.status === 'paid' && r.poolStatus === 'open');

  return (
    <>
      <PageHeader title="Group buys" subtitle="Your pledges in MOQ pools: deposits held in escrow, balances due and pool status."
        actions={<Link href="/pools" className="btn btn-primary btn-sm">Browse open pools</Link>} />
      {error && <div className="mb-4"><Notice tone="red">Could not load your pledges: {error}</Notice></div>}
      {due.length > 0 && (
        <div className="mb-6">
          <Notice tone="amber">
            {due.length === 1 ? 'A pool you joined has filled' : `${due.length} pools you joined have filled`} — pay the balance before the deadline or the deposit is forfeited.{' '}
            {due.slice(0, 3).map((r) => <Link key={r.id} href={`/account/orders/${r.orderId}`} className="underline font-semibold mr-2">Pay {r.orderCode ?? r.poolCode}</Link>)}
          </Notice>
        </div>
      )}
      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4 mb-6">
        <Stat label="Active pledges" value={all.filter((r) => r.active).length} />
        <Stat label="Deposits held in escrow" value={<CurrencyTotalsInline totals={sumByCurrency(held, (r) => r.depositMinor, (r) => r.currency)} />} hint="refunded if the pool does not fill" />
        <Stat label="Balances due" value={<CurrencyTotalsInline totals={sumByCurrency(due, (r) => r.unpaidMinor, (r) => r.currency)} />} hintTone={due.length ? 'warn' : undefined} hint={due.length ? `${due.length} to pay` : undefined} />
        <Stat label="Pools joined" value={new Set(all.map((r) => r.poolId)).size} />
      </div>
      <nav aria-label="Filter pledges" className="flex gap-2 mb-4">
        {[{ k: undefined, l: 'All' }, { k: 'active', l: 'Active' }, { k: 'closed', l: 'Closed & refunded' }].map((t) => (
          <Link key={t.l} href={t.k ? `/account/pools?filter=${t.k}` : '/account/pools'} aria-current={filter === t.k ? 'page' : undefined}
            className={`px-4 py-2 rounded-full border text-sm font-semibold ${filter === t.k ? 'bg-coral text-white border-coral' : 'bg-white border-line-strong'}`}>{t.l}</Link>
        ))}
      </nav>
      <Card>
        <Table head={['Pool', 'Pledge & variant', 'Target price & delivery', 'Status', 'Deposit', 'Balance due', 'Pool status', '']}
          empty={<EmptyState title="No group buys yet" body="Join an open pool to buy below the MOQ at the factory tier price." action={<Link href="/pools" className="btn btn-primary btn-sm">See open pools</Link>} />}>
          {rows.map((r) => {
            const bal = r.unpaidMinor;
            return (
              <tr key={r.id} data-testid={`pledge-row-${r.id}`}>
                <td className="td">
                  <Link href={`/account/pools/${r.id}`} className="mono text-sm font-semibold hover:text-coral-text">{r.poolCode}</Link>
                  <div className="text-sm">
                    {r.productSlug ? <Link href={`/p/${r.productSlug}`} className="hover:text-coral-text">{r.productTitle}</Link> : r.productTitle}
                  </div>
                  <div className="text-xs text-muted">Joined {fmtDate(r.joinedAt)}</div>
                </td>
                <td className="td text-sm">
                  <div className="mono font-semibold">{r.qty.toLocaleString('en-US')} {r.productUnit}</div>
                  <div className="text-xs text-muted" data-testid={`pledge-variant-${r.id}`}>{r.variantText}</div>
                </td>
                <td className="td text-sm">
                  <div className="mono text-xs font-medium" data-testid={`pledge-target-${r.id}`}>{r.targetPriceText}</div>
                  <div className="text-xs text-muted" data-testid={`pledge-address-${r.id}`}>{r.addressShort}</div>
                </td>
                <td className="td"><StatusBadge status={r.status} label={r.statusLabel} /></td>
                <td className="td">
                  <Money cents={r.depositMinor} currency={r.currency} className={r.status === 'paid' || r.status === 'confirmed' ? '' : 'text-muted'} />
                  <div className="text-xs text-muted">{r.paySource === 'wallet' ? 'Wallet' : 'Card / bank'}{r.status === 'pending' && ' · awaiting payment'}</div>
                </td>
                <td className="td">
                  {r.orderId ? (
                    bal > 0 && r.status === 'paid' ? (
                      <>
                        <Money cents={bal} currency={r.currency} />
                        {r.balanceDueAt && <div className="text-xs font-semibold text-needs"><Countdown to={r.balanceDueAt} withMinutes suffix=" left" /></div>}
                      </>
                    ) : <span className="text-sm text-ok font-semibold">{bal === 0 ? 'Paid' : '—'}</span>
                  ) : <span className="text-sm text-muted">{r.poolStatus === 'open' ? 'When the pool fills' : '—'}</span>}
                </td>
                <td className="td">
                  <StatusBadge status={r.poolStatus} />
                  <div className="text-xs text-muted mt-1">
                    {r.poolStatus === 'open'
                      ? <>{r.filledQty.toLocaleString('en-US')} / {r.targetQty.toLocaleString('en-US')} · <Countdown to={r.deadlineAt} prefix="closes in " /></>
                      : r.orderStatus ? <>Order {humanize(r.orderStatus).toLowerCase()}</> : null}
                  </div>
                </td>
                <td className="td text-right">
                  <div className="flex flex-col items-end gap-1.5">
                    {r.orderId && bal > 0 && r.status === 'paid' && <Link href={`/account/orders/${r.orderId}`} className="btn btn-primary btn-sm">Pay balance</Link>}
                    <Link href={`/account/pools/${r.id}`} className="btn btn-ghost btn-sm" data-testid={`pledge-detail-link-${r.id}`}>View details</Link>
                    <Link href={`/pool/${r.poolCode}`} className="btn btn-ghost btn-sm">View pool</Link>
                    {r.poolStatus === 'open' && ['pending', 'paid'].includes(r.status) && <WithdrawButton pledgeId={r.id} code={r.poolCode} className="btn btn-ghost btn-sm text-bad" />}
                  </div>
                </td>
              </tr>
            );
          })}
        </Table>
      </Card>
      <div className="mt-6">
        <Suspense fallback={null}>
          <CalculatorEmbedLoader code="F" title="Estimate" />
        </Suspense>
      </div>
    </>
  );
}
