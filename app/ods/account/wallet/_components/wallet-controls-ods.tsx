'use client';

import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { Modal } from '@octopus/ui/components/modal';
import { Money } from '@octopus/ui/components/money';
import { EmptyState } from '@octopus/ui/components/states';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { mapDbError } from '@/lib/format';
import {
  FAILED_CHARGE_REASON_LABELS,
  STATEMENT_ENTRY_LABELS,
  STATEMENT_ENTRY_TYPES,
  buildStatementFilterQuery,
  verifyStatementIntegrity,
  type StatementEntryType,
  type WalletStatementRow,
} from '@/lib/core/wallet-helpers';
import type {
  CustomerWalletData,
  CustomerWalletHoldRow,
  FailedChargeRow,
  WalletBillableEventRow,
} from '@/lib/core/wallet-customer';
import {
  createMandateAction,
  disputeEscrowHoldAction,
  retryFailedChargeAction,
  revokeMandateAction,
  setLowBalanceAlertAction,
  withdrawPledgeHoldAction,
} from '@/app/account/wallet/actions';
import { curLabel, dateText, moneyText, units } from '../../orders/_lib/commerce-format';
import { KV } from '../../orders/_components/commerce-ui';

const SVC_NAMES: Record<string, string> = {
  sourcing: 'Sourcing',
  dropship: 'Dropshipping',
  warehouse: 'Warehouse (3PL)',
  '3pl': 'Warehouse (3PL)',
  brand: 'Make My Brand',
  ads: 'Advertising CPC',
  rfq: 'RFQ / sourcing',
  sample: 'Sample handling',
  qc: 'QC inspection',
  factory_audit: 'Factory audit',
  certification: 'Certification check',
  dropship_request: 'Dropship product request',
  saas: 'Platform subscription',
  pools: 'MOQ Pools',
};

const svcLabel = (code: string) => SVC_NAMES[code] ?? code.replace(/_/g, ' ');

export function OdsWalletStatementPanel({
  data,
  base = '/account/wallet',
  demo = false,
}: {
  data: CustomerWalletData;
  base?: string;
  demo?: boolean;
}) {
  const [selectedTx, setSelectedTx] = useState<WalletStatementRow | null>(null);
  const billableByJournal = useMemo(() => {
    const m = new Map<string, WalletBillableEventRow>();
    for (const ev of data.billableEvents) {
      if (ev.journal_id) m.set(ev.journal_id, ev);
    }
    return m;
  }, [data.billableEvents]);

  const csvQs = buildStatementFilterQuery({
    currency: data.filters.currency,
    from: data.filters.from,
    to: data.filters.to,
    type: data.filters.type,
  });
  const matchedEvent = selectedTx?.journal_id ? billableByJournal.get(selectedTx.journal_id) : undefined;

  return (
    <Card
      title="Transactions &amp; statement"
      headingLevel={2}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            href={`/account/wallet/statement${csvQs ? `?${csvQs}` : ''}`}
            variant="secondary"
            size="sm"
            data-testid="statement-download"
          >
            Download CSV
          </Button>
          <Link href="/account/ledger?account=wallet" className="text-ods-small font-semibold text-ods-blue underline">
            Full ledger
          </Link>
        </div>
      }
      data-testid="transactions"
    >
      <form method="get" action={base} className="mb-4 flex flex-wrap items-end gap-3" aria-label="Filter wallet statement">
        <Field label="From" className="w-36">
          {(c) => <Input {...c} name="from" type="date" defaultValue={data.filters.from} />}
        </Field>
        <Field label="To" className="w-36">
          {(c) => <Input {...c} name="to" type="date" defaultValue={data.filters.to} />}
        </Field>
        <Field label="Type" className="w-36">
          {(c) => (
            <Select {...c} name="type" defaultValue={data.filters.type}>
              {STATEMENT_ENTRY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {STATEMENT_ENTRY_LABELS[t]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Currency" className="w-32">
          {(c) => (
            <Select {...c} name="currency" defaultValue={data.filters.currency}>
              {data.balances.map((b) => (
                <option key={b.currency} value={b.currency}>
                  {b.currency}
                </option>
              ))}
              <option value="all">All</option>
            </Select>
          )}
        </Field>
        <Button type="submit" size="sm" data-testid="statement-filter-apply">
          Apply
        </Button>
      </form>

      {data.statementSummary.length > 0 ? (
        <div className="mb-4 grid gap-3 ods-tablet:grid-cols-2" data-testid="statement-summary">
          {data.statementSummary.map((sum) => {
            const ok = verifyStatementIntegrity({
              openingMinor: sum.opening_balance_minor,
              debitsMinor: sum.debits_minor,
              creditsMinor: sum.credits_minor,
              closingMinor: sum.closing_balance_minor,
            });
            return (
              <div key={sum.currency} className="rounded-ods-control border border-ods-line bg-ods-canvas p-3 text-ods-small">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <strong className="text-ods-navy">{sum.currency} summary</strong>
                  <span className="text-ods-slate">
                    {sum.entry_count} entries · {ok ? 'Balanced' : 'Check'}
                  </span>
                </div>
                <dl className="m-0 grid grid-cols-2 gap-2 ods-tablet:grid-cols-4">
                  <div>
                    <dt className="text-ods-slate">Opening</dt>
                    <dd className="m-0 font-mono font-semibold">{moneyText(sum.opening_balance_minor, sum.currency)}</dd>
                  </div>
                  <div>
                    <dt className="text-ods-slate">Debits</dt>
                    <dd className="m-0 font-mono font-semibold">{moneyText(sum.debits_minor, sum.currency)}</dd>
                  </div>
                  <div>
                    <dt className="text-ods-slate">Credits</dt>
                    <dd className="m-0 font-mono font-semibold text-ods-success">{moneyText(sum.credits_minor, sum.currency)}</dd>
                  </div>
                  <div>
                    <dt className="text-ods-slate">Closing</dt>
                    <dd className="m-0 font-mono font-bold text-ods-navy">{moneyText(sum.closing_balance_minor, sum.currency)}</dd>
                  </div>
                </dl>
              </div>
            );
          })}
        </div>
      ) : null}

      {data.statement.length === 0 ? (
        <EmptyState
          title="No wallet transactions in this period"
          description="Credited transfers, charges, holds, releases, and refunds appear here."
        />
      ) : (
        <>
          <div className="hidden overflow-x-auto ods-tablet:block">
            <table className="w-full border-collapse text-ods-table">
              <caption className="sr-only">Wallet statement</caption>
              <thead>
                <tr className="h-ods-head border-y border-ods-line bg-ods-canvas text-ods-label text-ods-slate">
                  <th scope="col" className="px-3 text-start font-semibold">Date</th>
                  <th scope="col" className="px-3 text-start font-semibold">Type</th>
                  <th scope="col" className="px-3 text-start font-semibold">Reason / Reference</th>
                  <th scope="col" className="px-3 text-start font-semibold">Document</th>
                  <th scope="col" className="px-3 text-start font-semibold">Status</th>
                  <th scope="col" className="px-3 text-end font-semibold">Amount</th>
                  <th scope="col" className="px-3 text-end font-semibold">Balance</th>
                  <th scope="col" className="px-3 text-end font-semibold"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody>
                {data.statement.map((r) => (
                  <tr key={r.entry_id} className="h-ods-row border-b border-ods-line last:border-b-0" data-testid="transaction-row">
                    <td className="px-3 whitespace-nowrap">{dateText(r.occurred_at)}</td>
                    <td className="px-3">
                      <StatusPill tone="neutral">
                        {STATEMENT_ENTRY_LABELS[(r.entry_type as StatementEntryType) ?? 'charge'] ?? r.entry_type}
                      </StatusPill>
                    </td>
                    <th scope="row" className="min-w-44 px-3 py-2 text-start font-normal text-ods-navy">
                      {r.reason ?? '—'}
                      <span className="block font-mono text-ods-small text-ods-slate">
                        {r.journal_number}
                        {r.reference ? ` · ${r.reference}` : ''}
                      </span>
                    </th>
                    <td className="px-3 font-mono text-ods-small text-ods-slate">
                      {r.linked_document_number ?? '—'}
                    </td>
                    <td className="px-3">
                      <StatusPill tone={r.status === 'captured' || r.status === 'credited' || r.status === 'posted' ? 'success' : 'neutral'}>
                        {r.status}
                      </StatusPill>
                    </td>
                    <td className="px-3 text-end">
                      <Money
                        amount={units(r.credit_minor > 0 ? r.credit_minor : -r.debit_minor)}
                        currency={curLabel(r.currency)}
                        signDisplay="always"
                      />
                    </td>
                    <td className="px-3 text-end">
                      <Money amount={units(r.running_balance_minor)} currency={curLabel(r.currency)} />
                    </td>
                    <td className="px-3 text-end">
                      <Button variant="ghost" size="sm" onClick={() => setSelectedTx(r)} data-testid="tx-detail-btn">
                        Details
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul role="list" aria-label="Wallet transactions" className="m-0 list-none p-0 ods-tablet:hidden">
            {data.statement.map((r) => (
              <li
                key={r.entry_id}
                className="flex flex-col gap-2 border-t border-ods-line py-3 first:border-t-0"
                data-testid="transaction-row-mobile"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="m-0 font-semibold text-ods-navy">{r.reason ?? '—'}</p>
                    <p className="m-0 text-ods-small text-ods-slate">
                      {dateText(r.occurred_at)} ·{' '}
                      {STATEMENT_ENTRY_LABELS[(r.entry_type as StatementEntryType) ?? 'charge'] ?? r.entry_type} ·{' '}
                      <span className="font-mono">{r.journal_number}</span>
                    </p>
                  </div>
                  <Money
                    amount={units(r.credit_minor > 0 ? r.credit_minor : -r.debit_minor)}
                    currency={curLabel(r.currency)}
                    signDisplay="always"
                    className="font-semibold"
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-ods-small text-ods-slate">
                  <span>
                    Balance: <span className="font-mono font-semibold text-ods-navy">{moneyText(r.running_balance_minor, r.currency)}</span>
                  </span>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedTx(r)} data-testid="tx-detail-btn-mobile">
                    Details
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      <Modal
        open={!!selectedTx}
        onClose={() => setSelectedTx(null)}
        title="Transaction details"
        description={selectedTx?.journal_number ?? undefined}
        size="md"
        data-testid="transaction-detail-modal"
        footer={
          <>
            <Button href="/account/invoices" variant="secondary">
              Invoices &amp; refunds
            </Button>
            <Button onClick={() => setSelectedTx(null)}>Done</Button>
          </>
        }
      >
        {selectedTx ? (
          <dl className="m-0 text-ods-small">
            <KV k="Occurred">{dateText(selectedTx.occurred_at)}</KV>
            <KV k="Type">
              {STATEMENT_ENTRY_LABELS[(selectedTx.entry_type as StatementEntryType) ?? 'charge'] ?? selectedTx.entry_type}
            </KV>
            <KV k="Status">{selectedTx.status}</KV>
            <KV k="Amount" strong>
              <span className="font-mono">
                {selectedTx.credit_minor > 0
                  ? `+${moneyText(selectedTx.credit_minor, selectedTx.currency)}`
                  : `-${moneyText(selectedTx.debit_minor, selectedTx.currency)}`}
              </span>
            </KV>
            <KV k="Running balance">
              <span className="font-mono">{moneyText(selectedTx.running_balance_minor, selectedTx.currency)}</span>
            </KV>
            <KV k="Reason">{selectedTx.reason ?? '—'}</KV>
            <KV k="Reference">
              <span className="font-mono">{selectedTx.reference ?? '—'}</span>
            </KV>
            <KV k="Linked document">
              {selectedTx.linked_document_number ? (
                <Link href="/account/invoices" className="font-mono font-semibold text-ods-blue underline">
                  {selectedTx.linked_document_type ? `${selectedTx.linked_document_type.replace(/_/g, ' ')} · ` : ''}
                  {selectedTx.linked_document_number}
                </Link>
              ) : (
                '—'
              )}
            </KV>
            {matchedEvent ? (
              <>
                <KV k="Service &amp; mode">
                  {svcLabel(matchedEvent.service_code)} · {matchedEvent.mode}
                </KV>
                {matchedEvent.refunded_minor > 0 ? (
                  <KV k="Refunded">
                    <span className="font-mono">{moneyText(matchedEvent.refunded_minor, matchedEvent.currency)}</span>
                  </KV>
                ) : null}
              </>
            ) : null}
          </dl>
        ) : null}
      </Modal>
      {demo ? null : null}
    </Card>
  );
}

export function OdsWalletHoldsPanel({
  walletHolds,
  escrowHolds,
  demo = false,
}: {
  walletHolds: CustomerWalletHoldRow[];
  escrowHolds: CustomerWalletHoldRow[];
  demo?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [disputeId, setDisputeId] = useState<string | null>(null);
  const [disputeReason, setDisputeReason] = useState('');

  const withdraw = (pledgeId: string) => {
    if (demo) return;
    setMsg(null);
    start(async () => {
      const r = await withdrawPledgeHoldAction(pledgeId);
      setMsg(r.ok ? { ok: true, text: 'Pledge withdrawn and hold released back to your wallet.' } : { ok: false, text: r.error });
      if (r.ok) router.refresh();
    });
  };

  const dispute = (holdId: string) => {
    if (demo) return;
    setMsg(null);
    start(async () => {
      const r = await disputeEscrowHoldAction(holdId, disputeReason);
      if (!r.ok) {
        setMsg({ ok: false, text: r.error });
        return;
      }
      setDisputeId(null);
      setDisputeReason('');
      setMsg({ ok: true, text: 'Dispute opened — held funds are frozen while Finance reviews your case.' });
      router.refresh();
    });
  };

  return (
    <Card title="Holds &amp; reserved funds" headingLevel={2} data-testid="holds">
      {msg ? (
        <p
          role={msg.ok ? 'status' : 'alert'}
          className={`m-0 mb-3 rounded-ods-control p-3 text-ods-small ${
            msg.ok ? 'bg-ods-success-tint text-ods-success' : 'bg-ods-danger-tint text-ods-danger'
          }`}
        >
          {msg.text}
        </p>
      ) : null}

      <div className="space-y-4">
        <div>
          <h3 className="m-0 mb-2 text-ods-body font-semibold text-ods-navy">Wallet holds (service holds)</h3>
          {walletHolds.length === 0 ? (
            <EmptyState title="No wallet holds" description="Service holds appear here separately from Payment protection holds." />
          ) : (
            <ul role="list" className="m-0 list-none divide-y divide-ods-line rounded-ods-control border border-ods-line p-0">
              {walletHolds.map((h) => (
                <li key={h.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="m-0 font-semibold text-ods-navy">{svcLabel(h.service)}</p>
                    <p className="m-0 text-ods-small text-ods-slate">
                      <span className="font-mono">{h.ref_type}: {h.ref_id}</span> · {dateText(h.created_at)}
                      {h.expires_at ? ` · expires ${dateText(h.expires_at)}` : ''}
                      {h.release_reason ? ` · ${h.release_reason}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <StatusPill tone={h.status === 'open' ? 'warning' : h.status === 'captured' ? 'success' : 'neutral'}>
                      {h.status === 'open' ? 'Held' : h.status === 'captured' ? 'Charged' : 'Released'}
                    </StatusPill>
                    <Money amount={units(h.amount_minor)} currency={curLabel(h.currency)} />
                    {h.can_withdraw_pledge ? (
                      <Button variant="danger" size="sm" loading={pending} onClick={() => withdraw(h.ref_id)} data-testid="release-hold-btn">
                        Withdraw &amp; release
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <h3 className="m-0 mb-2 text-ods-body font-semibold text-ods-navy">Protection holds (Payment protection escrow)</h3>
          {escrowHolds.length === 0 ? (
            <EmptyState title="No protection holds" description="Payment protection holds appear here until milestone release." />
          ) : (
            <ul role="list" className="m-0 list-none divide-y divide-ods-line rounded-ods-control border border-ods-line p-0">
              {escrowHolds.map((h) => (
                <li key={h.id} className="flex flex-col gap-2 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="m-0 font-semibold text-ods-navy">{svcLabel(h.service)}</p>
                      <p className="m-0 text-ods-small text-ods-slate">
                        {h.milestone_label ?? 'Milestone hold'} · {dateText(h.created_at)}
                        {h.dispute_reason ? ` · Dispute: ${h.dispute_reason}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <StatusPill tone={h.status === 'disputed' ? 'danger' : h.status === 'released' ? 'success' : 'warning'}>
                        {h.status}
                      </StatusPill>
                      <Money amount={units(h.remaining_minor || h.amount_minor)} currency={curLabel(h.currency)} />
                      {h.can_withdraw_pledge ? (
                        <Button variant="danger" size="sm" loading={pending} onClick={() => withdraw(h.ref_id)}>
                          Withdraw pledge
                        </Button>
                      ) : null}
                      {h.can_dispute && disputeId !== h.id ? (
                        <Button variant="secondary" size="sm" onClick={() => setDisputeId(h.id)} data-testid="dispute-hold-btn">
                          Open dispute
                        </Button>
                      ) : null}
                      {h.order_id ? (
                        <Link href={`/account/orders/${h.order_id}`} className="text-ods-small font-semibold text-ods-blue underline">
                          Open order
                        </Link>
                      ) : null}
                    </div>
                  </div>
                  {disputeId === h.id ? (
                    <div className="flex flex-wrap items-end gap-2 rounded-ods-control bg-ods-canvas p-3">
                      <Field label="Reason" className="min-w-52 flex-1">
                        {(c) => (
                          <Input
                            {...c}
                            value={disputeReason}
                            onChange={(e) => setDisputeReason(e.target.value)}
                            placeholder="Describe the issue to freeze held funds…"
                          />
                        )}
                      </Field>
                      <Button size="sm" loading={pending} onClick={() => dispute(h.id)}>
                        Freeze &amp; dispute
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setDisputeId(null);
                          setDisputeReason('');
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Card>
  );
}

export function OdsWalletControlsPanels({
  data,
  demo = false,
}: {
  data: CustomerWalletData;
  demo?: boolean;
}) {
  const router = useRouter();
  const [mandatePending, startMandate] = useTransition();
  const [alertPending, startAlert] = useTransition();
  const [fcPending, startFc] = useTransition();

  const enabledServices = data.services.filter((s) => s.enabled);
  const disabledServices = data.services.filter((s) => !s.enabled);

  const [svcCode, setSvcCode] = useState(enabledServices[0]?.code ?? '');
  const [mandateCur, setMandateCur] = useState(data.activeCurrency);
  const [perTxLimit, setPerTxLimit] = useState('');
  const [periodLimit, setPeriodLimit] = useState('');
  const [period, setPeriod] = useState('monthly');
  const [expiresAt, setExpiresAt] = useState('');
  const [storeConnId, setStoreConnId] = useState('');
  const [priceVer, setPriceVer] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [mandateMsg, setMandateMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [revokeReasons, setRevokeReasons] = useState<Record<string, string>>({});

  const [alertCur, setAlertCur] = useState(data.activeCurrency);
  const currentAlert = data.alertSettings.find((a) => a.currency === alertCur) ?? null;
  const [alertDrafts, setAlertDrafts] = useState<Record<string, string>>({});
  const alertMajor =
    alertDrafts[alertCur] ??
    (currentAlert?.low_balance_threshold_minor != null
      ? (currentAlert.low_balance_threshold_minor / 100).toFixed(2)
      : '');
  const setAlertMajor = (val: string) => setAlertDrafts((prev) => ({ ...prev, [alertCur]: val }));
  const [alertMsg, setAlertMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [fcMsg, setFcMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [expandedRecoveryId, setExpandedRecoveryId] = useState<string | null>(null);
  const [showResolvedFc, setShowResolvedFc] = useState(false);

  const visibleFailed = showResolvedFc
    ? data.failedCharges
    : data.failedCharges.filter((fc) => fc.status === 'open');
  const openFailedCount = data.failedCharges.filter((fc) => fc.status === 'open').length;

  const submitMandate = (e: React.FormEvent) => {
    e.preventDefault();
    if (demo) return;
    setMandateMsg(null);
    if (!acceptedTerms) {
      setMandateMsg({ ok: false, text: 'Tick the explicit acceptance checkbox to authorise auto-debit.' });
      return;
    }
    startMandate(async () => {
      const r = await createMandateAction({
        serviceCode: svcCode,
        currency: mandateCur,
        termsVersion: data.termsVersion ?? 'v1.0',
        acceptedTerms,
        perTransactionLimit: perTxLimit,
        periodLimit,
        period: periodLimit.trim() ? period : undefined,
        expiresAt,
        storeConnectionId: storeConnId || undefined,
        approvedPriceVersion: priceVer || undefined,
      });
      if (!r.ok) {
        setMandateMsg({ ok: false, text: r.error });
        return;
      }
      setMandateMsg({ ok: true, text: 'Auto-debit mandate enabled.' });
      setAcceptedTerms(false);
      setPerTxLimit('');
      setPeriodLimit('');
      setExpiresAt('');
      setPriceVer('');
      router.refresh();
    });
  };

  const revokeMandate = (id: string) => {
    if (demo) return;
    setMandateMsg(null);
    startMandate(async () => {
      const r = await revokeMandateAction(id, revokeReasons[id]);
      setMandateMsg(
        r.ok ? { ok: true, text: 'Mandate revoked. Autopay stopped immediately.' } : { ok: false, text: r.error },
      );
      if (r.ok) router.refresh();
    });
  };

  const convertLegacyDropshipAutopay = () => {
    if (demo) return;
    setMandateMsg(null);
    startMandate(async () => {
      const r = await createMandateAction({
        serviceCode: 'dropship',
        currency: data.platformCurrency,
        termsVersion: data.termsVersion ?? 'v1.0',
        acceptedTerms: true,
      });
      setMandateMsg(
        r.ok ? { ok: true, text: 'Dropship auto-debit mandate authorised.' } : { ok: false, text: r.error },
      );
      if (r.ok) router.refresh();
    });
  };

  const saveAlert = (disable = false) => {
    if (demo) return;
    setAlertMsg(null);
    startAlert(async () => {
      const r = await setLowBalanceAlertAction({
        currency: alertCur,
        thresholdMajor: alertMajor,
        disable,
      });
      if (!r.ok) {
        setAlertMsg({ ok: false, text: r.error });
        return;
      }
      setAlertDrafts((prev) => {
        const next = { ...prev };
        delete next[alertCur];
        return next;
      });
      setAlertMsg({
        ok: true,
        text: disable || !alertMajor.trim()
          ? `Low-balance alerts turned off for ${alertCur}.`
          : `Low-balance alert threshold saved for ${alertCur}.`,
      });
      router.refresh();
    });
  };

  const retryFailedCharge = (fc: FailedChargeRow) => {
    if (demo) return;
    setFcMsg(null);
    startFc(async () => {
      const r = await retryFailedChargeAction(fc.id, true);
      setFcMsg(
        r.ok
          ? { ok: true, text: `Charge for ${svcLabel(fc.service_code)} paid from wallet.` }
          : { ok: false, text: r.error },
      );
      if (r.ok) router.refresh();
    });
  };

  return (
    <div className="mt-4 flex flex-col gap-4">
      {/* Failed charges recovery */}
      <Card
        id="failed-charges"
        title="Failed charges &amp; payment recovery"
        headingLevel={2}
        description="Failed charges are never retried automatically. Choose an explicit recovery action below."
        actions={
          data.failedCharges.length > openFailedCount ? (
            <Button variant="secondary" size="sm" onClick={() => setShowResolvedFc((v) => !v)}>
              {showResolvedFc ? 'Show open only' : `Show all (${data.failedCharges.length})`}
            </Button>
          ) : null
        }
        data-testid="failed-charges-section"
      >
        {fcMsg ? (
          <p
            role={fcMsg.ok ? 'status' : 'alert'}
            className={`m-0 mb-3 rounded-ods-control p-3 text-ods-small ${
              fcMsg.ok ? 'bg-ods-success-tint text-ods-success' : 'bg-ods-danger-tint text-ods-danger'
            }`}
          >
            {fcMsg.text}
          </p>
        ) : null}

        {visibleFailed.length === 0 ? (
          <EmptyState
            title="No open failed charges"
            description="Any charge requiring explicit payment or recovery appears here."
          />
        ) : (
          <ul role="list" className="m-0 list-none divide-y divide-ods-line rounded-ods-control border border-ods-line p-0">
            {visibleFailed.map((fc) => {
              const avail = fc.recovery?.available_minor ?? 0;
              const shortfall = fc.recovery?.shortfall_minor ?? Math.max(0, fc.amount_minor - avail);
              const canPayNow =
                fc.status === 'open' &&
                data.walletEnabled &&
                data.newDebitsEnabled &&
                avail >= fc.amount_minor;
              const isExpanded = expandedRecoveryId === fc.id;
              const reasonText = FAILED_CHARGE_REASON_LABELS[fc.reason_code] ?? mapDbError({ message: fc.reason_code });

              return (
                <li key={fc.id} className="space-y-3 p-4" data-testid={`failed-charge-${fc.id}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-ods-navy">{svcLabel(fc.service_code)}</strong>
                        <StatusPill tone={fc.status === 'open' ? 'danger' : 'success'}>
                          {fc.status === 'open' ? 'Needs action' : fc.status}
                        </StatusPill>
                        <StatusPill tone="neutral">{fc.mode}</StatusPill>
                      </div>
                      <p className="m-0 mt-1 text-ods-small text-ods-danger">{reasonText}</p>
                      <p className="m-0 mt-0.5 font-mono text-ods-small text-ods-slate">
                        {fc.event_key} · {dateText(fc.created_at)}
                      </p>
                    </div>
                    <div className="text-end">
                      <div className="font-mono text-ods-h2 font-bold text-ods-navy">
                        {moneyText(fc.amount_minor, fc.currency)}
                      </div>
                      {fc.status === 'open' && shortfall > 0 ? (
                        <div className="text-ods-small text-ods-warning">
                          Shortfall: {moneyText(shortfall, fc.currency)}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {fc.status === 'open' ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        loading={fcPending}
                        disabled={demo || !canPayNow}
                        disabledReason={
                          !data.newDebitsEnabled
                            ? 'New debits are paused.'
                            : !data.walletEnabled
                              ? 'Wallet payments are switched off.'
                              : avail < fc.amount_minor
                                ? `Available ${moneyText(avail, fc.currency)}`
                                : undefined
                        }
                        onClick={() => retryFailedCharge(fc)}
                        data-testid="retry-failed-charge-btn"
                      >
                        Pay now ({moneyText(fc.amount_minor, fc.currency)})
                      </Button>
                      <Button href="#add-funds" variant="secondary" size="sm">
                        Top up wallet
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setExpandedRecoveryId(isExpanded ? null : fc.id)}
                        data-testid="pay-another-way-btn"
                      >
                        {isExpanded ? 'Hide options' : 'Pay another way'}
                      </Button>
                    </div>
                  ) : null}

                  {isExpanded && fc.recovery ? (
                    <div className="rounded-ods-control border border-ods-line bg-ods-canvas p-3 text-ods-small" data-testid="recovery-options-panel">
                      <p className="m-0 mb-2 font-semibold text-ods-navy">Recovery options (explicit action required)</p>
                      <ul className="m-0 list-none space-y-1 p-0">
                        {fc.recovery.options.map((opt, idx) => (
                          <li key={`${opt.method}-${idx}`} className="flex flex-wrap items-center justify-between gap-2">
                            <span>{opt.label}</span>
                            {opt.enabled ? (
                              <Link href={opt.url ?? '/account/invoices'} className="font-semibold text-ods-blue underline">
                                Open
                              </Link>
                            ) : (
                              <span className="text-ods-slate">Unavailable</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {/* Auto-debit controls */}
      <Card
        id="auto-debit"
        title="Auto-debit controls"
        headingLevel={2}
        actions={
          <StatusPill tone={data.mandates.some((m) => m.effective_status === 'active') ? 'success' : 'neutral'}>
            {data.mandates.some((m) => m.effective_status === 'active')
              ? `${data.mandates.filter((m) => m.effective_status === 'active').length} active`
              : 'All off by default'}
          </StatusPill>
        }
        data-testid="auto-debit-controls"
      >
        <div className="space-y-4">
          <div className="rounded-ods-control border border-ods-line bg-ods-canvas p-3 text-ods-small" data-testid="autopay-disclosures">
            <p className="m-0 font-semibold text-ods-navy">Explicit opt-in only (all OFF by default)</p>
            <ul className="m-0 mt-1 list-disc space-y-0.5 ps-5 text-ods-slate">
              <li>A mandate never debits from browsing, calculators, or quotes.</li>
              <li>Price or terms changes require renewed consent before any automated debit can proceed.</li>
              <li>Revoking a mandate stops autopay immediately.</li>
            </ul>
          </div>

          {mandateMsg ? (
            <p
              role={mandateMsg.ok ? 'status' : 'alert'}
              className={`m-0 rounded-ods-control p-3 text-ods-small ${
                mandateMsg.ok ? 'bg-ods-success-tint text-ods-success' : 'bg-ods-danger-tint text-ods-danger'
              }`}
            >
              {mandateMsg.text}
            </p>
          ) : null}

          {data.walletEnabled && data.legacyDropshipAutoPay ? (
            <div
              className="space-y-3 rounded-ods-control border border-ods-line bg-ods-warning-tint p-4 text-ods-small"
              data-testid="legacy-dropship-autopay-migrate"
            >
              <div>
                <p className="m-0 font-semibold text-ods-navy">Existing Dropship auto-pay setting requires explicit mandate consent</p>
                <p className="m-0 mt-1 text-ods-slate">
                  Automated Dropship wallet charges now stay awaiting payment until an explicit auto-debit mandate is authorised under terms{' '}
                  <span className="font-mono font-semibold">{data.termsVersion ?? 'v1.0'}</span>.
                </p>
              </div>
              {data.canManageControls ? (
                <Button
                  size="sm"
                  loading={mandatePending}
                  disabled={demo}
                  onClick={convertLegacyDropshipAutopay}
                  data-testid="convert-legacy-dropship-mandate-btn"
                >
                  {`Enable Dropship auto-debit mandate (terms ${data.termsVersion ?? 'v1.0'})`}
                </Button>
              ) : (
                <p className="m-0 text-ods-warning">Ask an organization owner or admin to authorise the Dropship auto-debit mandate.</p>
              )}
            </div>
          ) : null}

          {!data.walletEnabled ? (
            <p
              role="status"
              data-testid="auto-debit-launch-state"
              className="m-0 rounded-ods-control bg-ods-warning-tint p-3 text-ods-small text-ods-warning"
            >
              <strong>Auto-debit controls · Available at launch.</strong> New mandates cannot be created while the wallet feature is switched off. Existing mandates remain visible and can be revoked at any time.
            </p>
          ) : (
            <>
              {disabledServices.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2 text-ods-small" data-testid="unavailable-services-launch">
                  <span className="font-semibold text-ods-navy">Available at launch:</span>
                  {disabledServices.map((svc) => (
                    <span
                      key={svc.code}
                      className="rounded-ods-pill border border-ods-line bg-ods-canvas px-2.5 py-0.5 text-ods-slate"
                    >
                      {svc.label} · Available at launch
                    </span>
                  ))}
                </div>
              ) : null}

              {enabledServices.length === 0 ? (
                <p
                  role="status"
                  data-testid="auto-debit-launch-state"
                  className="m-0 rounded-ods-control bg-ods-warning-tint p-3 text-ods-small text-ods-warning"
                >
                  <strong>Available at launch.</strong> No auto-debit services are enabled yet.
                </p>
              ) : !data.canManageControls ? (
                <p className="m-0 rounded-ods-control bg-ods-info-tint p-3 text-ods-small text-ods-info">
                  Only an organization owner or admin can create or revoke auto-debit mandates (your role: {data.memberRole}).
                </p>
              ) : (
                <form
                  onSubmit={submitMandate}
                  className="space-y-4 rounded-ods-control border border-ods-line p-4"
                  data-testid="create-mandate-form"
                >
                  <h3 className="m-0 text-ods-body font-semibold text-ods-navy">Create auto-debit mandate</h3>
                  <div className="grid gap-3 ods-tablet:grid-cols-2 ods-desktop:grid-cols-3">
                    <Field label="Service" required>
                      {(c) => (
                        <Select {...c} value={svcCode} onChange={(e) => setSvcCode(e.target.value)}>
                          {enabledServices.map((svc) => (
                            <option key={svc.code} value={svc.code}>
                              {svc.label}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                    <Field label="Currency" required>
                      {(c) => (
                        <Select {...c} value={mandateCur} onChange={(e) => setMandateCur(e.target.value)}>
                          <option value="USD">USD</option>
                          <option value="CNY">CNY</option>
                        </Select>
                      )}
                    </Field>
                    <Field label={`Per-transaction limit (${mandateCur})`} optional hint="Leave blank for no limit.">
                      {(c) => (
                        <Input
                          {...c}
                          inputMode="decimal"
                          value={perTxLimit}
                          onChange={(e) => setPerTxLimit(e.target.value)}
                          placeholder="No limit"
                        />
                      )}
                    </Field>
                    <Field label={`Period limit (${mandateCur})`} optional hint="Leave blank for no limit.">
                      {(c) => (
                        <Input
                          {...c}
                          inputMode="decimal"
                          value={periodLimit}
                          onChange={(e) => setPeriodLimit(e.target.value)}
                          placeholder="No limit"
                        />
                      )}
                    </Field>
                    <Field label="Period window">
                      {(c) => (
                        <Select
                          {...c}
                          value={period}
                          onChange={(e) => setPeriod(e.target.value)}
                          disabled={!periodLimit.trim()}
                        >
                          <option value="daily">Daily (UTC)</option>
                          <option value="weekly">Weekly (UTC)</option>
                          <option value="monthly">Monthly (UTC)</option>
                        </Select>
                      )}
                    </Field>
                    <Field label="Expiry" optional>
                      {(c) => (
                        <Input
                          {...c}
                          type="datetime-local"
                          value={expiresAt}
                          onChange={(e) => setExpiresAt(e.target.value)}
                        />
                      )}
                    </Field>
                    {data.storeConnections.length > 0 ? (
                      <Field label="Store connection" optional>
                        {(c) => (
                          <Select {...c} value={storeConnId} onChange={(e) => setStoreConnId(e.target.value)}>
                            <option value="">All stores / general</option>
                            {data.storeConnections.map((st) => (
                              <option key={st.id} value={st.id}>
                                {st.store_domain ?? st.platform}
                              </option>
                            ))}
                          </Select>
                        )}
                      </Field>
                    ) : null}
                    <Field label="Approved price version" optional>
                      {(c) => (
                        <Input
                          {...c}
                          value={priceVer}
                          onChange={(e) => setPriceVer(e.target.value)}
                          placeholder="Optional"
                        />
                      )}
                    </Field>
                  </div>

                  <p className="m-0 text-ods-small text-ods-slate">
                    Terms version: <strong className="font-mono text-ods-navy">{data.termsVersion ?? 'v1.0'}</strong> ·{' '}
                    <Link href="/legal/terms" className="font-semibold text-ods-blue underline">
                      View terms
                    </Link>
                  </p>

                  <Checkbox
                    checked={acceptedTerms}
                    onCheckedChange={setAcceptedTerms}
                    data-testid="mandate-accept-terms"
                    label={`I explicitly authorise auto-debit mandates for this service under terms version ${data.termsVersion ?? 'v1.0'}.`}
                    description="Browsing, calculators, and quotes never trigger charges; price changes require renewed consent; revoking stops autopay immediately."
                  />

                  <Button type="submit" loading={mandatePending} disabled={demo} data-testid="create-mandate-btn">
                    Enable auto-debit mandate
                  </Button>
                </form>
              )}
            </>
          )}

          <div data-testid="mandates-list">
            <h3 className="m-0 mb-2 text-ods-body font-semibold text-ods-navy">Your mandates</h3>
            {data.mandates.length === 0 ? (
              <EmptyState
                title="No auto-debit mandates"
                description="All auto-debits are off by default. Enable a service above only when you want automatic billing."
              />
            ) : (
              <ul role="list" className="m-0 list-none divide-y divide-ods-line rounded-ods-control border border-ods-line p-0">
                {data.mandates.map((m) => (
                  <li
                    key={m.id}
                    className="flex flex-wrap items-start justify-between gap-4 p-4"
                    data-testid={`mandate-row-${m.service_code}`}
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-ods-navy">{svcLabel(m.service_code)}</strong>
                        <span className="font-mono text-ods-small text-ods-slate">
                          {m.currency} · v{m.mandate_version}
                        </span>
                        <StatusPill
                          tone={
                            m.effective_status === 'active'
                              ? 'success'
                              : m.effective_status === 'revoked'
                                ? 'danger'
                                : 'neutral'
                          }
                        >
                          {m.effective_status === 'active'
                            ? 'Active'
                            : m.effective_status === 'revoked'
                              ? 'Revoked'
                              : 'Expired'}
                        </StatusPill>
                        {m.needs_reconsent && m.effective_status === 'active' ? (
                          <StatusPill tone="warning">Renewed consent required</StatusPill>
                        ) : null}
                      </div>
                      <p className="m-0 text-ods-small text-ods-slate">
                        Per-tx:{' '}
                        <strong className="text-ods-navy">
                          {m.per_transaction_limit_minor != null
                            ? moneyText(m.per_transaction_limit_minor, m.currency)
                            : 'No limit'}
                        </strong>
                        {' · '}Period:{' '}
                        <strong className="text-ods-navy">
                          {m.period_limit_minor != null
                            ? `${moneyText(m.period_limit_minor, m.currency)} / ${m.period}`
                            : 'No limit'}
                        </strong>
                        {' · '}Expiry:{' '}
                        <strong className="text-ods-navy">
                          {m.expires_at ? dateText(m.expires_at) : 'No expiry'}
                        </strong>
                      </p>
                      <p className="m-0 text-ods-small text-ods-slate">
                        Terms <span className="font-mono">{m.terms_version}</span>
                        {m.approved_price_version ? (
                          <> · Price <span className="font-mono">{m.approved_price_version}</span></>
                        ) : null}
                        {' · '}Accepted {dateText(m.accepted_at)}
                        {m.revoked_at
                          ? ` · Revoked ${dateText(m.revoked_at)}${m.revoke_reason ? ` (${m.revoke_reason})` : ''}`
                          : ''}
                      </p>
                    </div>
                    {m.effective_status === 'active' && data.canManageControls ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          aria-label="Revoke reason"
                          placeholder="Reason (optional)"
                          value={revokeReasons[m.id] ?? ''}
                          onChange={(e) => setRevokeReasons((prev) => ({ ...prev, [m.id]: e.target.value }))}
                          className="w-40"
                        />
                        <Button
                          variant="danger"
                          size="sm"
                          loading={mandatePending}
                          disabled={demo}
                          onClick={() => revokeMandate(m.id)}
                          data-testid="revoke-mandate-btn"
                        >
                          Revoke immediately
                        </Button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Card>

      {/* Low-balance alert threshold */}
      <Card
        id="low-balance-alerts"
        title="Low-balance alerts"
        headingLevel={2}
        description="Optional. Off by default. Sends one simulated in-app notification when your available balance drops below the threshold."
        actions={
          <StatusPill tone={currentAlert?.low_balance_threshold_minor != null ? 'success' : 'neutral'}>
            {currentAlert?.low_balance_threshold_minor != null
              ? `On (${moneyText(currentAlert.low_balance_threshold_minor, alertCur)})`
              : 'Off by default'}
          </StatusPill>
        }
        data-testid="low-balance-alerts"
      >
        {alertMsg ? (
          <p
            role={alertMsg.ok ? 'status' : 'alert'}
            className={`m-0 mb-3 rounded-ods-control p-3 text-ods-small ${
              alertMsg.ok ? 'bg-ods-success-tint text-ods-success' : 'bg-ods-danger-tint text-ods-danger'
            }`}
          >
            {alertMsg.text}
          </p>
        ) : null}
        <p className="m-0 mb-3 text-ods-small font-medium text-ods-navy" data-testid="low-balance-status-text">
          Current setting ({alertCur}):{' '}
          {currentAlert?.low_balance_threshold_minor != null
            ? `On (${moneyText(currentAlert.low_balance_threshold_minor, alertCur)})`
            : 'Off by default'}
        </p>
        {currentAlert?.is_below_threshold && currentAlert.low_balance_threshold_minor != null ? (
          <p className="m-0 mb-3 rounded-ods-control bg-ods-warning-tint p-3 text-ods-small text-ods-warning">
            Your {alertCur} available balance is below {moneyText(currentAlert.low_balance_threshold_minor, alertCur)}.
          </p>
        ) : null}
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Currency" className="w-28">
            {(c) => (
              <Select {...c} value={alertCur} onChange={(e) => setAlertCur(e.target.value)}>
                <option value="USD">USD</option>
                <option value="CNY">CNY</option>
              </Select>
            )}
          </Field>
          <Field label={`Alert threshold (${alertCur})`} optional hint="Leave blank to turn off." className="w-56">
            {(c) => (
              <Input
                {...c}
                inputMode="decimal"
                value={alertMajor}
                onChange={(e) => setAlertMajor(e.target.value)}
                disabled={demo || !data.canManageControls}
                placeholder="Off"
              />
            )}
          </Field>
          <Button
            size="sm"
            loading={alertPending}
            disabled={demo || !data.canManageControls}
            onClick={() => saveAlert(false)}
            data-testid="save-alert-threshold-btn"
          >
            Save alert setting
          </Button>
          {currentAlert?.low_balance_threshold_minor != null ? (
            <Button
              variant="secondary"
              size="sm"
              loading={alertPending}
              disabled={demo || !data.canManageControls}
              onClick={() => saveAlert(true)}
              data-testid="clear-alert-threshold-btn"
            >
              Turn off
            </Button>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
