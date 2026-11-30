import { Suspense } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireCustomer } from '@/lib/auth';
import { PageHeader, Card, StatusBadge, Money, Notice } from '@/components/ui';
import { PageSkeleton } from '@/components/shell/skeletons';
import { fmtDate, humanize } from '@/lib/format';
import { WithdrawButton } from '@/components/store/pools/pool-actions';
import { loadMyPledgeDetail } from '@/app/ods/account/pools/_lib/loaders';

export const metadata = { title: 'Group buy pledge' };

async function DetailContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await requireCustomer(`/account/pools/${encodeURIComponent(id)}`);
  if (!s.org) return <Notice tone="amber">Complete your company profile first.</Notice>;
  const p = await loadMyPledgeDetail(decodeURIComponent(id), s.org.id);
  if (!p) notFound();

  return (
    <div className="max-w-[980px]" data-testid="pledge-detail-page">
      <div className="mb-3">
        <Link href="/account/pools" className="text-sm text-muted hover:text-ink">← Group buys</Link>
      </div>
      <PageHeader
        title={`${p.poolCode} · ${p.productTitle}`}
        subtitle={`Joined ${fmtDate(p.joinedAt)} · ${p.qty.toLocaleString('en-US')} ${p.productUnit}`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={`/pool/${p.poolCode}`} className="btn btn-ghost btn-sm">View pool</Link>
            {p.orderId && <Link href={`/account/orders/${p.orderId}`} className="btn btn-primary btn-sm">{p.unpaidMinor > 0 && p.status === 'paid' ? `Pay balance · ${p.orderCode ?? ''}` : `View order · ${p.orderCode ?? ''}`}</Link>}
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr] items-start">
        <Card title="Pledge details">
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 text-[14px]">
            <div><dt className="k">Pool code</dt><dd className="mt-0.5"><Link href={`/pool/${p.poolCode}`} className="mono font-semibold text-coral-text">{p.poolCode}</Link></dd></div>
            <div><dt className="k">Product</dt><dd className="mt-0.5">{p.productSlug ? <Link href={`/p/${p.productSlug}`} className="font-semibold text-coral-text">{p.productTitle}</Link> : p.productTitle}</dd></div>
            <div><dt className="k">Quantity</dt><dd className="mt-0.5 mono font-semibold">{p.qty.toLocaleString('en-US')} {p.productUnit}</dd></div>
            <div><dt className="k">Variant</dt><dd className="mt-0.5" data-testid="detail-variant">{p.variantText}</dd></div>
            <div><dt className="k">Delivery address</dt><dd className="mt-0.5" data-testid="detail-address">{p.addressFull}</dd></div>
            <div><dt className="k">Target unit price (indicative)</dt><dd className="mt-0.5 mono" data-testid="detail-target-price">{p.targetPriceText}</dd></div>
            <div><dt className="k">Rollover preference</dt><dd className="mt-0.5" data-testid="detail-rollover">{p.rolloverText}</dd></div>
            <div><dt className="k">Pool progress</dt><dd className="mt-0.5 mono">{p.filledQty.toLocaleString('en-US')} / {p.targetQty.toLocaleString('en-US')} {p.productUnit}</dd></div>
          </dl>
        </Card>

        <div className="space-y-6">
          <Card title="Deposit & balance">
            <dl className="space-y-2.5 text-[14px]">
              <div className="flex justify-between gap-2"><dt className="text-muted">Deposit ({p.paySourceText})</dt><dd className="mono font-semibold"><Money cents={p.depositMinor} currency={p.currency} /></dd></div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted">Balance due</dt>
                <dd className="mono font-semibold">
                  {p.orderId ? (p.unpaidMinor > 0 && p.status === 'paid' ? <Money cents={p.unpaidMinor} currency={p.currency} /> : (p.unpaidMinor === 0 ? 'Paid' : '—')) : (p.poolStatus === 'open' ? 'When the pool fills' : '—')}
                </dd>
              </div>
              {p.poolPriceMinor != null && (
                <div className="flex justify-between gap-2"><dt className="text-muted">Current pool price</dt><dd className="mono"><Money cents={p.poolPriceMinor} currency={p.currency} /></dd></div>
              )}
              <div className="flex justify-between gap-2"><dt className="text-muted">Order</dt><dd>{p.orderId ? <Link href={`/account/orders/${p.orderId}`} className="mono text-coral-text font-semibold">{p.orderCode ?? p.orderId}</Link> : 'Not created yet'}</dd></div>
            </dl>
            {p.poolStatus === 'open' && ['pending', 'paid'].includes(p.status) && (
              <div className="mt-4 pt-3 border-t border-line flex items-center justify-between gap-2">
                <span className="text-xs text-muted">You can withdraw before the pool fills.</span>
                <WithdrawButton pledgeId={p.id} code={p.poolCode} className="btn btn-ghost btn-sm text-bad" />
              </div>
            )}
          </Card>

          <Card title="Status & dates">
            <dl className="space-y-2 text-[14px]">
              <div className="flex justify-between gap-2"><dt className="text-muted">Pledge status</dt><dd><StatusBadge status={p.status} label={p.statusLabel} /></dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Pool status</dt><dd><StatusBadge status={p.poolStatus} label={humanize(p.poolStatus)} /></dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Joined</dt><dd>{fmtDate(p.joinedAt, true)}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Deposit paid</dt><dd>{p.paidAt ? fmtDate(p.paidAt, true) : '—'}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Pool deadline</dt><dd>{fmtDate(p.deadlineAt, true)}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Balance due by</dt><dd>{p.balanceDueAt ? fmtDate(p.balanceDueAt, true) : '—'}</dd></div>
              {p.confirmedAt && <div className="flex justify-between gap-2"><dt className="text-muted">Confirmed</dt><dd>{fmtDate(p.confirmedAt, true)}</dd></div>}
              {p.withdrawnAt && <div className="flex justify-between gap-2"><dt className="text-muted">Withdrawn</dt><dd>{fmtDate(p.withdrawnAt, true)}</dd></div>}
              {p.defaultedAt && <div className="flex justify-between gap-2"><dt className="text-muted">Defaulted</dt><dd>{fmtDate(p.defaultedAt, true)}</dd></div>}
            </dl>
          </Card>
        </div>
      </div>
    </div>
  );
}

export default function PledgeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton cards={2} table={false} />}>
      <DetailContent params={params} />
    </Suspense>
  );
}
