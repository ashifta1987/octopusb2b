import Link from 'next/link';
import { Card } from '@octopus/ui/components/card';
import { Money } from '@octopus/ui/components/money';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { Stepper } from '@octopus/ui/components/stepper';
import { buttonClass } from '@octopus/ui/styles';
import { fmtDate, humanize } from '@/lib/format';
import { Facts, PageHead, PageWrap, TextLink } from '../../_services/ui';
import { pledgeSteps, type PledgeVM } from '../_lib/pool-logic';
import { OdsAccountWithdrawButton } from './withdraw-button';

export function OdsPledgeDetailView({ pledge: p }: { pledge: PledgeVM }) {
  const cur = p.currency === 'USD' ? 'US$' : p.currency;
  const steps = pledgeSteps(p);
  const current = steps.findIndex((s) => s.status === 'current');

  return (
    <PageWrap testId="pledge-detail-page">
      <PageHead
        back={{ href: '/account/pools', label: 'Group buys' }}
        eyebrow={p.poolCode}
        title={p.productTitle}
        description={`Joined ${fmtDate(p.joinedAt)} · ${p.qty.toLocaleString('en-US')} ${p.productUnit}`}
        meta={<StatusPill status={p.status}>{p.statusLabel}</StatusPill>}
        actions={
          <>
            <Link href={`/pool/${p.poolCode}`} className={buttonClass('secondary', 'sm')}>
              View pool
            </Link>
            {p.orderId ? (
              <Link href={`/account/orders/${p.orderId}`} className={buttonClass(p.unpaidMinor > 0 && p.status === 'paid' ? 'primary' : 'secondary', 'sm')}>
                {p.unpaidMinor > 0 && p.status === 'paid' ? `Pay balance · ${p.orderCode ?? ''}` : `View order · ${p.orderCode ?? ''}`}
              </Link>
            ) : null}
          </>
        }
      />

      <Stepper label={`Progress of ${p.poolCode} pledge`} current={current >= 0 ? current : steps.length - 1} steps={steps} />

      <div className="grid gap-6 ods-desktop:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] items-start">
        <Card title="Pledge details" headingLevel={2}>
          <Facts
            items={[
              ['Pool code', <TextLink key="pool" href={`/pool/${p.poolCode}`}>{p.poolCode}</TextLink>],
              [
                'Product',
                p.productSlug ? <TextLink key="prod" href={`/p/${p.productSlug}`}>{p.productTitle}</TextLink> : p.productTitle,
              ],
              ['Quantity', `${p.qty.toLocaleString('en-US')} ${p.productUnit}`],
              ['Variant', <span key="var" data-testid="detail-variant">{p.variantText}</span>],
              ['Delivery address', <span key="addr" data-testid="detail-address">{p.addressFull}</span>],
              ['Target unit price (indicative)', <span key="tp" data-testid="detail-target-price">{p.targetPriceText}</span>],
              ['Rollover preference', <span key="ro" data-testid="detail-rollover">{p.rolloverText}</span>],
              ['Pool progress', `${p.filledQty.toLocaleString('en-US')} / ${p.targetQty.toLocaleString('en-US')} ${p.productUnit} (${humanize(p.poolStatus)})`],
            ]}
          />
        </Card>

        <div className="flex flex-col gap-6">
          <Card title="Deposit & balance" headingLevel={2}>
            <Facts
              items={[
                ['Deposit', <span key="dep"><Money amount={p.depositMinor / 100} currency={cur} /> ({p.paySourceText})</span>],
                [
                  'Balance due',
                  p.orderId ? (
                    p.unpaidMinor > 0 && p.status === 'paid' ? (
                      <Money key="bal" amount={p.unpaidMinor / 100} currency={cur} />
                    ) : (
                      <span key="bal">{p.unpaidMinor === 0 ? 'Paid' : '—'}</span>
                    )
                  ) : (
                    <span key="bal">{p.poolStatus === 'open' ? 'When the pool fills' : '—'}</span>
                  ),
                ],
                ['Current pool price', p.poolPriceMinor != null ? <Money key="pp" amount={p.poolPriceMinor / 100} currency={cur} /> : '—'],
                ['Order', p.orderId ? <TextLink key="ord" href={`/account/orders/${p.orderId}`}>{p.orderCode ?? p.orderId}</TextLink> : 'Not created yet'],
              ]}
            />
            {p.poolStatus === 'open' && ['pending', 'paid'].includes(p.status) ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-ods-line pt-4">
                <span className="text-ods-small text-ods-slate">You can withdraw before the pool fills.</span>
                <OdsAccountWithdrawButton pledgeId={p.id} code={p.poolCode} />
              </div>
            ) : null}
          </Card>

          <Card title="Status & dates" headingLevel={2}>
            <Facts
              items={[
                ['Pledge status', p.statusLabel],
                ['Pool status', humanize(p.poolStatus)],
                ['Joined', fmtDate(p.joinedAt, true)],
                ['Deposit paid', p.paidAt ? fmtDate(p.paidAt, true) : '—'],
                ['Pool deadline', fmtDate(p.deadlineAt, true)],
                ['Balance due by', p.balanceDueAt ? fmtDate(p.balanceDueAt, true) : '—'],
                ...(p.confirmedAt ? ([['Confirmed', fmtDate(p.confirmedAt, true)]] as [string, string][]) : []),
                ...(p.withdrawnAt ? ([['Withdrawn', fmtDate(p.withdrawnAt, true)]] as [string, string][]) : []),
                ...(p.defaultedAt ? ([['Defaulted', fmtDate(p.defaultedAt, true)]] as [string, string][]) : []),
              ]}
            />
          </Card>
        </div>
      </div>
    </PageWrap>
  );
}
