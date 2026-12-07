import Link from 'next/link';
import type { ReactNode } from 'react';
import { requireCustomer } from '@/lib/auth';
import { bankLines } from '@/lib/bank-accounts';
import { PageHeader, Card, Table, StatusBadge, EmptyState, Notice } from '@/components/ui';
import { fmtDate, money } from '@/lib/format';
import { loadCustomerWalletData } from '@/lib/core/wallet-customer';
import { buildStatementFilterQuery } from '@/lib/core/wallet-helpers';
import { TransferForm } from '@/components/account/transfer-form';
import { transferReasonLabel } from '@/lib/core/transfer-reason';
import { EmergencyStopBanner } from '@/components/wallet/emergency-stop-banner';
import { CustomerWalletControlsClient } from '@/components/account/wallet-controls-client';

const TRANSFER_STATUS: Record<string, [string, 'amber' | 'green' | 'red' | 'gray']> = {
  pending: ['Being checked', 'amber'],
  initiated: ['Being checked', 'amber'],
  credited: ['Credited', 'green'],
  failed: ['Not confirmed', 'red'],
};

/**
 * Shared customer Wallet view (/account/wallet & /account/dropship/wallet).
 * Multi-currency balances from my_wallet_balances, statement via my_wallet_statement(+summary),
 * explicit opt-in auto-debit mandates, low-balance alerts, failed-charge recovery, and separate wallet/protection holds.
 */
export async function WalletView({
  next = '/account/wallet',
  subtitle,
  slot,
  dropship = false,
  kycVerified = true,
  searchParams,
}: {
  next?: string;
  subtitle?: string;
  slot?: ReactNode;
  dropship?: boolean;
  kycVerified?: boolean;
  searchParams?: { currency?: string; from?: string; to?: string; type?: string };
}) {
  const s = await requireCustomer(next);
  const org = s.org!;
  const kycBlocked = Boolean(dropship && !kycVerified);
  const data = await loadCustomerWalletData({
    orgId: org.id,
    userId: s.userId,
    currency: searchParams?.currency,
    from: searchParams?.from,
    to: searchParams?.to,
    type: searchParams?.type,
  });

  const activeBal =
    data.balances.find((b) => b.currency === data.activeCurrency) ?? data.balances[0];
  const cur = activeBal.currency;
  const csvQs = buildStatementFilterQuery({
    currency: data.filters.currency,
    from: data.filters.from,
    to: data.filters.to,
    type: data.filters.type,
  });

  return (
    <div className="max-w-[1160px]">
      <PageHeader
        title="Wallet"
        subtitle={
          subtitle ??
          `Your ${cur} wallet for Octopus services. Balances show available funds, separate wallet and protection holds, and statement history.`
        }
      />

      {!data.newDebitsEnabled && <EmergencyStopBanner theme="classic" />}

      {!data.walletEnabled && (
        <div className="mb-6" data-testid="wallet-disabled-notice">
          <Notice tone="amber">
            <strong>Wallet top-ups &amp; auto-debit · Available at launch.</strong> New wallet funding and auto-debits are currently paused. Your statement history, holds, failed charges, and{' '}
            <Link href="/account/invoices" className="underline font-semibold">invoices &amp; refunds</Link> remain available.
          </Notice>
        </div>
      )}

      <section
        className="rounded-[16px] bg-ink text-white p-6 sm:p-8 mb-6"
        aria-label="Wallet balance"
        data-testid="wallet-balance"
      >
        {data.balances.length > 1 && (
          <div className="flex flex-wrap gap-2 mb-4" role="navigation" aria-label="Wallet currencies">
            {data.balances.map((b) => (
              <Link
                key={b.currency}
                href={`${next}?currency=${b.currency}`}
                className={`rounded-full px-3 py-1 text-xs font-semibold border ${
                  b.currency === cur
                    ? 'bg-white text-ink border-white'
                    : 'border-white/30 text-white hover:bg-white/10'
                }`}
              >
                {b.currency} · {money(b.available_minor, b.currency)}
              </Link>
            ))}
          </div>
        )}

        <div className="flex flex-wrap justify-between gap-6">
          <div>
            <div className="text-sm text-white/70">Available ({cur})</div>
            <div className="font-display text-[44px] font-bold leading-tight mono" data-testid="wallet-available-amount">
              {money(activeBal.available_minor, cur)}
            </div>
            <div className="text-xs text-white/70">
              {cur} · wallet reference{' '}
              <span className="mono font-semibold text-white">{data.walletReference || '—'}</span>
            </div>
          </div>
          <dl className="grid grid-cols-2 sm:flex sm:flex-wrap gap-x-8 gap-y-4">
            <div>
              <dt className="text-xs text-white/70">Reserved (total)</dt>
              <dd className="text-xl font-bold mono" data-testid="wallet-reserved-amount">{money(activeBal.reserved_minor, cur)}</dd>
              <dd className="text-xs text-white/70">
                Wallet holds: <span className="mono" data-testid="wallet-holds-amount">{money(activeBal.wallet_holds_minor, cur)}</span>
              </dd>
              <dd className="text-xs text-white/70">
                Protection holds: <span className="mono" data-testid="escrow-holds-amount">{money(activeBal.escrow_holds_minor, cur)}</span>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-white/70">Total balance</dt>
              <dd className="text-xl font-bold mono" data-testid="wallet-total-amount">{money(activeBal.total_minor, cur)}</dd>
              <dd className="text-xs text-white/60">available + reserved</dd>
            </div>
            <div>
              <dt className="text-xs text-white/70">Transfers being checked</dt>
              <dd className="text-xl font-bold mono">{money(activeBal.pending_transfers_minor, cur)}</dd>
              <dd className="text-xs text-white/60">credited after finance confirms</dd>
            </div>
          </dl>
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          {data.walletEnabled && (
            <a href="#add-funds" className="btn btn-light min-h-11">
              Add funds
            </a>
          )}
          <a
            href={`/account/wallet/statement${csvQs ? `?${csvQs}` : ''}`}
            data-testid="hero-statement-download"
            className="btn border border-white/40 text-white hover:bg-white/10 min-h-11"
          >
            Download CSV statement
          </a>
          <a href="#auto-debit" className="btn border border-white/40 text-white hover:bg-white/10 min-h-11">
            Auto-debit controls
          </a>
          <Link href="/account/invoices" className="btn border border-white/40 text-white hover:bg-white/10 min-h-11">
            Invoices &amp; refunds
          </Link>
        </div>
      </section>

      {slot}

      <div className="grid gap-6 lg:grid-cols-2 items-start">
        <Card title="Bank details" className="scroll-mt-24">
          <div id="bank" className="px-6 pb-6 scroll-mt-24" data-testid="bank-details">
            {data.bank ? (
              <>
                <dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-4 gap-y-2 text-[15px]">
                  {bankLines(data.bank).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-muted">{k}</dt>
                      <dd className="font-medium mono min-w-0 [overflow-wrap:anywhere]">{v}</dd>
                    </div>
                  ))}
                  <dt className="text-muted">Your reference</dt>
                  <dd className="font-bold mono text-ink">{data.walletReference}</dd>
                </dl>
                {data.bank.notes && <p className="text-[13px] text-muted mt-3">{data.bank.notes}</p>}
                <p className="text-[13px] text-muted mt-3">
                  Send {cur} transfers and quote your reference. No card payments.
                </p>
              </>
            ) : (
              <Notice tone="amber">
                Bank details for {cur} are not published yet. Ask your account manager in{' '}
                <Link href="/account/support" className="underline">Messages</Link>.
              </Notice>
            )}
          </div>
        </Card>
        <Card title="I have sent a transfer">
          <div id="add-funds" className="px-6 pb-6 scroll-mt-24">
            <div id="slip" className="scroll-mt-24" />
            {kycBlocked && (
              <div className="mb-4" data-testid="dropship-wallet-kyc-gate">
                <Notice tone="amber">
                  Complete <Link href="/account/kyc" className="underline font-semibold">company verification (KYC)</Link> first to top up your wallet for Dropshipping.
                </Notice>
              </div>
            )}
            {data.walletEnabled && data.bank ? (
              <TransferForm
                orgId={org.id}
                reference={data.walletReference}
                currency={cur}
                service={dropship ? 'dropship' : 'general'}
                kycBlocked={kycBlocked}
              />
            ) : (
              <p className="text-[14px] text-muted" data-testid="topup-unavailable-note">
                {data.walletEnabled ? 'Top-ups are not available for this currency right now.' : 'Available at launch — top-ups are paused while the wallet feature is off.'}
              </p>
            )}
          </div>
        </Card>
      </div>

      <CustomerWalletControlsClient data={data} basePath={next} />

      <Card title="Transfers" className="mt-6">
        <Table
          head={['Sent', 'Amount claimed', 'Amount received', 'Bank reference', 'Status']}
          empty={<EmptyState title="No transfers yet" body={`Send a ${cur} transfer and upload the slip above.`} />}
        >
          {data.transfers.map((t) => {
            const [label, tone] = TRANSFER_STATUS[t.status] ?? [t.status, 'gray'];
            const tCur = t.currency || cur;
            return (
              <tr key={t.id}>
                <td className="td text-sm">{fmtDate(t.created_at, true)}</td>
                <td className="td mono whitespace-nowrap">{money(t.amount_cents, tCur)}</td>
                <td className="td">
                  <span className="mono whitespace-nowrap">
                    {t.amount_received_cents != null ? money(t.amount_received_cents, tCur) : '—'}
                  </span>
                  {t.amount_received_cents != null && t.amount_received_cents !== t.amount_cents && (
                    <div className="text-xs text-warn mt-0.5" data-testid="transfer-difference">
                      {money(Math.abs(t.amount_cents - t.amount_received_cents), tCur)}{' '}
                      {t.amount_received_cents < t.amount_cents ? 'less' : 'more'} than claimed
                      {transferReasonLabel(t.received_reason, t.received_reason_text)
                        ? `: ${transferReasonLabel(t.received_reason, t.received_reason_text)}`
                        : ''}
                    </div>
                  )}
                </td>
                <td className="td mono text-xs">{t.bank_ref ?? '—'}</td>
                <td className="td">
                  <StatusBadge status={t.status} tone={tone} label={label} />
                  {t.reject_reason && <div className="text-xs text-bad mt-1">{t.reject_reason}</div>}
                </td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </div>
  );
}
