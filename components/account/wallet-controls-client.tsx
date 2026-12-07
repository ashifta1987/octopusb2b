'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Card, EmptyState, Notice, StatusBadge, Table } from '@/components/ui';
import { fmtDate, mapDbError, money } from '@/lib/format';
import {
  DUPLICATE_KIND_LABELS,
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

void DUPLICATE_KIND_LABELS;

const SVC_NAMES: Record<string, string> = {
  sourcing: 'Sourcing',
  dropship: 'Dropshipping',
  warehouse: '3PL warehouse',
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

export function CustomerWalletControlsClient({
  data,
  basePath = '/account/wallet',
}: {
  data: CustomerWalletData;
  basePath?: string;
}) {
  const router = useRouter();
  const [mandatePending, startMandateTransition] = useTransition();
  const [alertPending, startAlertTransition] = useTransition();
  const [fcPending, startFcTransition] = useTransition();
  const [holdPending, startHoldTransition] = useTransition();

  // Transaction detail modal state
  const [selectedTx, setSelectedTx] = useState<WalletStatementRow | null>(null);
  const billableByJournal = useMemo(() => {
    const map = new Map<string, WalletBillableEventRow>();
    for (const ev of data.billableEvents) {
      if (ev.journal_id) map.set(ev.journal_id, ev);
    }
    return map;
  }, [data.billableEvents]);

  useEffect(() => {
    if (!selectedTx) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedTx(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedTx]);

  // Auto-debit mandate creation state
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

  // Low-balance alert state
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

  // Failed charge recovery state
  const [fcMsg, setFcMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [expandedRecoveryId, setExpandedRecoveryId] = useState<string | null>(null);
  const [showResolvedFc, setShowResolvedFc] = useState(false);

  // Hold action state
  const [holdMsg, setHoldMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [disputeTargetId, setDisputeTargetId] = useState<string | null>(null);
  const [disputeReason, setDisputeReason] = useState('');

  const csvQs = buildStatementFilterQuery({
    currency: data.filters.currency,
    from: data.filters.from,
    to: data.filters.to,
    type: data.filters.type,
  });

  const visibleFailed = showResolvedFc
    ? data.failedCharges
    : data.failedCharges.filter((fc) => fc.status === 'open');
  const openFailedCount = data.failedCharges.filter((fc) => fc.status === 'open').length;

  function handleCreateMandate(e: React.FormEvent) {
    e.preventDefault();
    setMandateMsg(null);
    if (!acceptedTerms) {
      setMandateMsg({ ok: false, text: 'Tick the explicit acceptance checkbox to authorise auto-debit.' });
      return;
    }
    startMandateTransition(async () => {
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
  }

  function handleRevokeMandate(id: string) {
    setMandateMsg(null);
    startMandateTransition(async () => {
      const r = await revokeMandateAction(id, revokeReasons[id]);
      if (!r.ok) {
        setMandateMsg({ ok: false, text: r.error });
        return;
      }
      setMandateMsg({ ok: true, text: 'Mandate revoked. Autopay stopped immediately.' });
      router.refresh();
    });
  }

  function handleConvertLegacyDropshipAutopay() {
    setMandateMsg(null);
    startMandateTransition(async () => {
      const r = await createMandateAction({
        serviceCode: 'dropship',
        currency: data.platformCurrency,
        termsVersion: data.termsVersion ?? 'v1.0',
        acceptedTerms: true,
      });
      if (!r.ok) {
        setMandateMsg({ ok: false, text: r.error });
        return;
      }
      setMandateMsg({ ok: true, text: 'Dropship auto-debit mandate authorised.' });
      router.refresh();
    });
  }

  function handleSaveAlert(disable = false) {
    setAlertMsg(null);
    startAlertTransition(async () => {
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
  }

  function handleRetryFailedCharge(fc: FailedChargeRow) {
    setFcMsg(null);
    startFcTransition(async () => {
      const r = await retryFailedChargeAction(fc.id, true);
      if (!r.ok) {
        setFcMsg({ ok: false, text: r.error });
        return;
      }
      setFcMsg({ ok: true, text: `Charge for ${svcLabel(fc.service_code)} paid from wallet.` });
      router.refresh();
    });
  }

  function handleWithdrawPledge(hold: CustomerWalletHoldRow) {
    setHoldMsg(null);
    startHoldTransition(async () => {
      const r = await withdrawPledgeHoldAction(hold.ref_id);
      if (!r.ok) {
        setHoldMsg({ ok: false, text: r.error });
        return;
      }
      setHoldMsg({ ok: true, text: 'Pledge withdrawn and hold released back to your wallet.' });
      router.refresh();
    });
  }

  function handleDisputeHold(holdId: string) {
    setHoldMsg(null);
    startHoldTransition(async () => {
      const r = await disputeEscrowHoldAction(holdId, disputeReason);
      if (!r.ok) {
        setHoldMsg({ ok: false, text: r.error });
        return;
      }
      setDisputeTargetId(null);
      setDisputeReason('');
      setHoldMsg({ ok: true, text: 'Dispute opened — held funds are frozen while Finance reviews your case.' });
      router.refresh();
    });
  }

  const matchedEvent = selectedTx?.journal_id ? billableByJournal.get(selectedTx.journal_id) : undefined;

  return (
    <div className="space-y-6 mt-6">
      {/* ── Failed Charges & Explicit Recovery ── */}
      <Card
        title="Failed charges &amp; payment recovery"
        className="scroll-mt-24"
        action={
          data.failedCharges.length > openFailedCount ? (
            <button
              type="button"
              onClick={() => setShowResolvedFc((v) => !v)}
              className="btn btn-ghost btn-sm"
            >
              {showResolvedFc ? 'Show open only' : `Show all (${data.failedCharges.length})`}
            </button>
          ) : null
        }
      >
        <div id="failed-charges" className="px-6 pb-6 space-y-4" data-testid="failed-charges-section">
          <p className="text-sm text-muted">
            Failed charges are never retried automatically. Choose an explicit action below when you are ready to pay or settle another way.
          </p>
          {fcMsg && (
            <Notice tone={fcMsg.ok ? 'green' : 'red'}>{fcMsg.text}</Notice>
          )}
          {visibleFailed.length === 0 ? (
            <EmptyState
              title={openFailedCount === 0 ? 'No open failed charges' : 'No matching failed charges'}
              body="Any unpaid charge awaiting your action will appear here with top-up and alternative payment options."
            />
          ) : (
            <ul className="divide-y divide-line border border-line rounded-[12px]">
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
                  <li key={fc.id} className="p-4 space-y-3" data-testid={`failed-charge-${fc.id}`}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink">{svcLabel(fc.service_code)}</span>
                          <StatusBadge status={fc.status === 'open' ? 'failed' : fc.status} label={fc.status === 'open' ? 'Needs action' : fc.status} />
                          <span className="text-xs px-2 py-0.5 rounded-full bg-pearl border border-line text-muted uppercase">{fc.mode}</span>
                        </div>
                        <p className="text-sm text-bad mt-1">{reasonText}</p>
                        <p className="text-xs text-muted mt-0.5">
                          <span className="mono">{fc.event_key}</span> · {fmtDate(fc.created_at, true)}
                          {fc.retry_count > 0 ? ` · ${fc.retry_count} retry attempt(s)` : ''}
                        </p>
                      </div>
                      <div className="text-right">
                        <div className="mono text-lg font-bold text-ink">{money(fc.amount_minor, fc.currency)}</div>
                        {fc.status === 'open' && shortfall > 0 && (
                          <div className="text-xs text-warn">Shortfall: {money(shortfall, fc.currency)}</div>
                        )}
                      </div>
                    </div>

                    {fc.status === 'open' && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={fcPending || !canPayNow}
                          onClick={() => handleRetryFailedCharge(fc)}
                          data-testid="retry-failed-charge-btn"
                          className="btn btn-primary btn-sm min-h-11"
                        >
                          Pay now ({money(fc.amount_minor, fc.currency)})
                        </button>
                        <a href="#add-funds" className="btn btn-ghost btn-sm min-h-11">
                          Top up wallet
                        </a>
                        <button
                          type="button"
                          onClick={() => setExpandedRecoveryId(isExpanded ? null : fc.id)}
                          data-testid="pay-another-way-btn"
                          className="btn btn-ghost btn-sm min-h-11"
                        >
                          {isExpanded ? 'Hide options' : 'Pay another way'}
                        </button>
                        {!canPayNow && (
                          <span className="text-xs text-muted">
                            {!data.newDebitsEnabled
                              ? 'New debits are paused.'
                              : !data.walletEnabled
                                ? 'Wallet payments are switched off.'
                                : `Available ${money(avail, fc.currency)} — top up or pay another way.`}
                          </span>
                        )}
                      </div>
                    )}

                    {isExpanded && fc.recovery && (
                      <div className="rounded-[10px] border border-line bg-pearl p-3 space-y-2 text-sm" data-testid="recovery-options-panel">
                        <div className="font-semibold text-ink">Available recovery options (explicit action required)</div>
                        <ul className="space-y-1.5">
                          {fc.recovery.options.map((opt, idx) => (
                            <li key={`${opt.method}-${idx}`} className="flex flex-wrap items-center justify-between gap-2">
                              <span>{opt.label}</span>
                              {opt.enabled ? (
                                <Link href={opt.url ?? '/account/invoices'} className="text-coral-text font-semibold underline">
                                  Open →
                                </Link>
                              ) : (
                                <span className="text-xs text-muted">Unavailable</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Card>

      {/* ── Auto-Debit Controls (All OFF by default, explicit opt-in) ── */}
      <Card
        title="Auto-debit controls"
        className="scroll-mt-24"
        action={
          <StatusBadge
            status={data.mandates.some((m) => m.effective_status === 'active') ? 'active' : 'off'}
            label={
              data.mandates.some((m) => m.effective_status === 'active')
                ? `${data.mandates.filter((m) => m.effective_status === 'active').length} active`
                : 'All off by default'
            }
          />
        }
      >
        <div id="auto-debit" className="px-6 pb-6 space-y-5" data-testid="auto-debit-controls">
          <div className="rounded-[12px] border border-line bg-pearl p-4 text-sm space-y-1.5" data-testid="autopay-disclosures">
            <p className="font-semibold text-ink">Explicit opt-in only (all OFF by default)</p>
            <ul className="list-disc pl-5 text-muted space-y-1">
              <li>A mandate never debits from browsing, calculators, or quotes.</li>
              <li>Price or terms changes require renewed consent before any automated debit can proceed.</li>
              <li>Revoking a mandate stops autopay immediately.</li>
            </ul>
          </div>

          {mandateMsg && (
            <Notice tone={mandateMsg.ok ? 'green' : 'red'}>{mandateMsg.text}</Notice>
          )}

          {data.walletEnabled && data.legacyDropshipAutoPay && (
            <div
              className="rounded-[12px] border border-warn-line bg-warn-bg p-4 text-sm space-y-3"
              data-testid="legacy-dropship-autopay-migrate"
            >
              <div>
                <p className="font-semibold text-ink">Existing Dropship auto-pay setting requires explicit mandate consent</p>
                <p className="text-muted mt-1">
                  Automated Dropship wallet charges now stay awaiting payment until an explicit auto-debit mandate is authorised under terms{' '}
                  <span className="mono font-semibold">{data.termsVersion ?? 'v1.0'}</span>.
                </p>
              </div>
              {data.canManageControls ? (
                <button
                  type="button"
                  disabled={mandatePending}
                  onClick={handleConvertLegacyDropshipAutopay}
                  data-testid="convert-legacy-dropship-mandate-btn"
                  className="btn btn-primary btn-sm min-h-11"
                >
                  {mandatePending ? 'Enabling…' : `Enable Dropship auto-debit mandate (terms ${data.termsVersion ?? 'v1.0'})`}
                </button>
              ) : (
                <p className="text-xs text-warn">Ask an organization owner or admin to authorise the Dropship auto-debit mandate.</p>
              )}
            </div>
          )}

          {!data.walletEnabled ? (
            <div className="rounded-[12px] border border-warn-line bg-warn-bg p-4 text-sm text-warn" data-testid="auto-debit-launch-state">
              <strong>Auto-debit controls · Available at launch.</strong> New mandates cannot be created while the wallet feature is switched off. Existing mandates remain visible and can be revoked at any time.
            </div>
          ) : (
            <>
              {disabledServices.length > 0 && (
                <div className="rounded-[12px] border border-line p-4 space-y-2" data-testid="unavailable-services-launch">
                  <div className="text-sm font-semibold text-ink">Services available at launch</div>
                  <div className="flex flex-wrap gap-2">
                    {disabledServices.map((svc) => (
                      <span
                        key={svc.code}
                        className="inline-flex items-center gap-2 rounded-full border border-line bg-pearl px-3 py-1 text-xs text-muted"
                      >
                        <span>{svc.label}</span>
                        <span className="font-semibold text-ink">· Available at launch</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {enabledServices.length === 0 ? (
                <div className="rounded-[12px] border border-warn-line bg-warn-bg p-4 text-sm text-warn" data-testid="auto-debit-launch-state">
                  <strong>Available at launch.</strong> No auto-debit services are enabled yet.
                </div>
              ) : !data.canManageControls ? (
                <Notice tone="blue">
                  Only an organization owner or admin can create or revoke auto-debit mandates (your role: {data.memberRole}).
                </Notice>
              ) : (
                <form onSubmit={handleCreateMandate} className="rounded-[12px] border border-line p-4 space-y-4" data-testid="create-mandate-form">
                  <h3 className="font-semibold text-ink">Create auto-debit mandate</h3>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    <div>
                      <label htmlFor="m-service" className="label">Service</label>
                      <select
                        id="m-service"
                        className="input min-h-11"
                        value={svcCode}
                        onChange={(e) => setSvcCode(e.target.value)}
                        required
                      >
                        {enabledServices.map((svc) => (
                          <option key={svc.code} value={svc.code}>
                            {svc.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="m-currency" className="label">Currency</label>
                      <select
                        id="m-currency"
                        className="input min-h-11"
                        value={mandateCur}
                        onChange={(e) => setMandateCur(e.target.value)}
                      >
                        <option value="USD">USD</option>
                        <option value="CNY">CNY</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="m-per-tx" className="label">Per-transaction limit ({mandateCur})</label>
                      <input
                        id="m-per-tx"
                        inputMode="decimal"
                        className="input min-h-11 mono"
                        value={perTxLimit}
                        onChange={(e) => setPerTxLimit(e.target.value)}
                        placeholder="Leave blank for no limit"
                      />
                    </div>
                    <div>
                      <label htmlFor="m-period-limit" className="label">Period limit ({mandateCur})</label>
                      <input
                        id="m-period-limit"
                        inputMode="decimal"
                        className="input min-h-11 mono"
                        value={periodLimit}
                        onChange={(e) => setPeriodLimit(e.target.value)}
                        placeholder="Leave blank for no limit"
                      />
                    </div>
                    <div>
                      <label htmlFor="m-period" className="label">Period window</label>
                      <select
                        id="m-period"
                        className="input min-h-11"
                        value={period}
                        onChange={(e) => setPeriod(e.target.value)}
                        disabled={!periodLimit.trim()}
                      >
                        <option value="daily">Daily (UTC)</option>
                        <option value="weekly">Weekly (UTC)</option>
                        <option value="monthly">Monthly (UTC)</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="m-expires" className="label">Expiry (optional)</label>
                      <input
                        id="m-expires"
                        type="datetime-local"
                        className="input min-h-11"
                        value={expiresAt}
                        onChange={(e) => setExpiresAt(e.target.value)}
                      />
                    </div>
                    {data.storeConnections.length > 0 && (
                      <div>
                        <label htmlFor="m-store" className="label">Store connection (optional)</label>
                        <select
                          id="m-store"
                          className="input min-h-11"
                          value={storeConnId}
                          onChange={(e) => setStoreConnId(e.target.value)}
                        >
                          <option value="">All stores / general</option>
                          {data.storeConnections.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.store_domain ?? st.platform}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div>
                      <label htmlFor="m-price-ver" className="label">Approved price version (optional)</label>
                      <input
                        id="m-price-ver"
                        className="input min-h-11 mono"
                        value={priceVer}
                        onChange={(e) => setPriceVer(e.target.value)}
                        placeholder="e.g. PV-1 (optional)"
                      />
                    </div>
                  </div>

                  <div className="text-xs text-muted">
                    Terms version: <strong className="mono text-ink">{data.termsVersion ?? 'v1.0'}</strong> ·{' '}
                    <Link href="/legal/terms" className="text-coral-text underline">
                      View terms
                    </Link>
                  </div>

                  <label className="flex items-start gap-3 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={acceptedTerms}
                      onChange={(e) => setAcceptedTerms(e.target.checked)}
                      data-testid="mandate-accept-terms"
                      className="mt-1 size-4"
                    />
                    <span>
                      I explicitly authorise auto-debit mandates for this service under terms version{' '}
                      <strong className="mono">{data.termsVersion ?? 'v1.0'}</strong>. I understand browsing, calculators, and quotes never trigger charges, price changes need renewed consent, and revoking stops autopay immediately.
                    </span>
                  </label>

                  <div>
                    <button
                      type="submit"
                      disabled={mandatePending}
                      data-testid="create-mandate-btn"
                      className="btn btn-primary min-h-11"
                    >
                      {mandatePending ? 'Saving…' : 'Enable auto-debit mandate'}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}

          {/* Mandates list */}
          <div data-testid="mandates-list">
            <h3 className="font-semibold text-ink mb-2">Your mandates</h3>
            {data.mandates.length === 0 ? (
              <EmptyState title="No auto-debit mandates" body="All auto-debits are off by default. Enable a service above only when you want automatic billing." />
            ) : (
              <ul className="divide-y divide-line border border-line rounded-[12px]">
                {data.mandates.map((m) => (
                  <li key={m.id} className="p-4 flex flex-wrap items-start justify-between gap-4" data-testid={`mandate-row-${m.service_code}`}>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-ink">{svcLabel(m.service_code)}</span>
                        <span className="mono text-xs text-muted">{m.currency} · v{m.mandate_version}</span>
                        <StatusBadge
                          status={m.effective_status}
                          tone={m.effective_status === 'active' ? 'green' : m.effective_status === 'revoked' ? 'red' : 'gray'}
                          label={m.effective_status === 'active' ? 'Active' : m.effective_status === 'revoked' ? 'Revoked' : 'Expired'}
                        />
                        {m.needs_reconsent && m.effective_status === 'active' && (
                          <StatusBadge status="warning" tone="amber" label="Renewed consent required" />
                        )}
                      </div>
                      <p className="text-xs text-muted">
                        Per-tx limit: <strong className="text-ink">{m.per_transaction_limit_minor != null ? money(m.per_transaction_limit_minor, m.currency) : 'No limit'}</strong>
                        {' · '}
                        Period limit: <strong className="text-ink">{m.period_limit_minor != null ? `${money(m.period_limit_minor, m.currency)} / ${m.period}` : 'No limit'}</strong>
                        {' · '}
                        Expiry: <strong className="text-ink">{m.expires_at ? fmtDate(m.expires_at, true) : 'No expiry'}</strong>
                      </p>
                      <p className="text-xs text-muted">
                        Terms <span className="mono">{m.terms_version}</span>
                        {m.approved_price_version ? <> · Price <span className="mono">{m.approved_price_version}</span></> : null}
                        {' · '}Accepted {fmtDate(m.accepted_at, true)}
                        {m.revoked_at ? ` · Revoked ${fmtDate(m.revoked_at, true)}${m.revoke_reason ? ` (${m.revoke_reason})` : ''}` : ''}
                      </p>
                    </div>
                    {m.effective_status === 'active' && data.canManageControls && (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          aria-label="Revoke reason (optional)"
                          placeholder="Reason (optional)"
                          className="input min-h-11 text-sm w-44"
                          value={revokeReasons[m.id] ?? ''}
                          onChange={(e) => setRevokeReasons((prev) => ({ ...prev, [m.id]: e.target.value }))}
                        />
                        <button
                          type="button"
                          disabled={mandatePending}
                          onClick={() => handleRevokeMandate(m.id)}
                          data-testid="revoke-mandate-btn"
                          className="btn btn-ghost text-bad min-h-11"
                        >
                          Revoke immediately
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Card>

      {/* ── Low-Balance Alert Threshold ── */}
      <Card
        title="Low-balance alerts"
        className="scroll-mt-24"
        action={
          <StatusBadge
            status={currentAlert?.low_balance_threshold_minor != null ? 'active' : 'off'}
            label={currentAlert?.low_balance_threshold_minor != null ? `On (${money(currentAlert.low_balance_threshold_minor, alertCur)})` : 'Off by default'}
          />
        }
      >
        <div id="low-balance-alerts" className="px-6 pb-6 space-y-4" data-testid="low-balance-alerts">
          <p className="text-sm text-muted">
            Optional. Alerts are off by default. Receive a simulated in-app notification once when your available balance crosses below your threshold (resets once your balance recovers).
          </p>
          <p className="text-sm font-medium text-ink" data-testid="low-balance-status-text">
            Current setting ({alertCur}):{' '}
            {currentAlert?.low_balance_threshold_minor != null
              ? `On (${money(currentAlert.low_balance_threshold_minor, alertCur)})`
              : 'Off by default'}
          </p>
          {alertMsg && <Notice tone={alertMsg.ok ? 'green' : 'red'}>{alertMsg.text}</Notice>}
          {currentAlert?.is_below_threshold && currentAlert.low_balance_threshold_minor != null && (
            <Notice tone="amber">
              Your {alertCur} available balance is currently below your {money(currentAlert.low_balance_threshold_minor, alertCur)} alert threshold.
            </Notice>
          )}
          <div className="grid gap-4 sm:grid-cols-[140px_1fr_auto_auto] items-end">
            <div>
              <label htmlFor="al-cur" className="label">Currency</label>
              <select id="al-cur" className="input min-h-11" value={alertCur} onChange={(e) => setAlertCur(e.target.value)}>
                <option value="USD">USD</option>
                <option value="CNY">CNY</option>
              </select>
            </div>
            <div>
              <label htmlFor="al-threshold" className="label">Alert threshold ({alertCur}, leave blank = off)</label>
              <input
                id="al-threshold"
                inputMode="decimal"
                className="input min-h-11 mono"
                value={alertMajor}
                onChange={(e) => setAlertMajor(e.target.value)}
                disabled={!data.canManageControls || alertPending}
                placeholder="Off (leave blank)"
              />
            </div>
            <button
              type="button"
              disabled={!data.canManageControls || alertPending}
              onClick={() => handleSaveAlert(false)}
              data-testid="save-alert-threshold-btn"
              className="btn btn-primary min-h-11"
            >
              Save alert setting
            </button>
            {currentAlert?.low_balance_threshold_minor != null && (
              <button
                type="button"
                disabled={!data.canManageControls || alertPending}
                onClick={() => handleSaveAlert(true)}
                data-testid="clear-alert-threshold-btn"
                className="btn btn-ghost min-h-11"
              >
                Turn off
              </button>
            )}
          </div>
        </div>
      </Card>

      {/* ── Holds List (Wallet holds & Protection holds shown separately) ── */}
      <Card title="Holds &amp; reserved funds" className="scroll-mt-24">
        <div id="holds" className="px-6 pb-6 space-y-5" data-testid="holds-section">
          {holdMsg && <Notice tone={holdMsg.ok ? 'green' : 'red'}>{holdMsg.text}</Notice>}

          <div>
            <h3 className="font-semibold text-ink mb-2">Wallet holds (service holds)</h3>
            <Table
              head={['Placed', 'Service', 'Reference', 'Amount', 'Expiry', 'Status', 'Action']}
              empty={<EmptyState title="No wallet holds" body="Service reservations appear here separately from Payment protection holds." />}
            >
              {data.walletHolds.map((h) => (
                <tr key={h.id} data-testid={`wallet-hold-row-${h.id}`}>
                  <td className="td text-sm">{fmtDate(h.created_at, true)}</td>
                  <td className="td">{svcLabel(h.service)}</td>
                  <td className="td mono text-xs">{h.ref_type}: {h.ref_id}</td>
                  <td className="td mono">{money(h.amount_minor, h.currency)}</td>
                  <td className="td text-xs">{h.expires_at ? fmtDate(h.expires_at, true) : '—'}</td>
                  <td className="td">
                    <StatusBadge
                      status={h.status}
                      label={h.status === 'open' ? 'On hold' : h.status === 'captured' ? `Charged ${money(h.captured_minor, h.currency)}` : h.status === 'expired' ? 'Released (expired)' : 'Released'}
                    />
                    {h.release_reason && <div className="text-xs text-muted mt-1">{h.release_reason}</div>}
                  </td>
                  <td className="td">
                    {h.can_withdraw_pledge ? (
                      <button
                        type="button"
                        disabled={holdPending}
                        onClick={() => handleWithdrawPledge(h)}
                        data-testid="release-hold-btn"
                        className="btn btn-ghost btn-sm text-bad min-h-11"
                      >
                        Withdraw &amp; release
                      </button>
                    ) : (
                      <span className="text-xs text-muted">{h.status === 'open' ? 'Released on completion or expiry' : 'Closed'}</span>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          </div>

          <div>
            <h3 className="font-semibold text-ink mb-2">Protection holds (Payment protection escrow)</h3>
            <Table
              head={['Placed', 'Service', 'Milestone', 'Held / Remaining', 'Status', 'Action']}
              empty={<EmptyState title="No protection holds" body="Funds held under Payment protection appear here until milestone release." />}
            >
              {data.escrowHolds.map((h) => (
                <tr key={h.id} data-testid={`escrow-hold-row-${h.id}`}>
                  <td className="td text-sm">{fmtDate(h.created_at, true)}</td>
                  <td className="td">{svcLabel(h.service)}</td>
                  <td className="td text-sm">
                    {h.milestone_label ?? '—'}
                    {h.dispute_reason && <div className="text-xs text-bad mt-0.5">Dispute: {h.dispute_reason}</div>}
                  </td>
                  <td className="td mono">
                    {money(h.amount_minor, h.currency)}
                    <div className="text-xs text-muted">Remaining {money(h.remaining_minor, h.currency)}</div>
                  </td>
                  <td className="td"><StatusBadge status={h.status} /></td>
                  <td className="td">
                    <div className="flex flex-wrap items-center gap-2">
                      {h.can_withdraw_pledge && (
                        <button
                          type="button"
                          disabled={holdPending}
                          onClick={() => handleWithdrawPledge(h)}
                          className="btn btn-ghost btn-sm text-bad min-h-11"
                        >
                          Withdraw pledge
                        </button>
                      )}
                      {h.can_dispute && disputeTargetId !== h.id && (
                        <button
                          type="button"
                          onClick={() => setDisputeTargetId(h.id)}
                          data-testid="dispute-hold-btn"
                          className="btn btn-ghost btn-sm min-h-11"
                        >
                          Open dispute
                        </button>
                      )}
                      {h.order_id && (
                        <Link href={`/account/orders/${h.order_id}`} className="text-xs text-coral-text font-semibold underline">
                          Open order
                        </Link>
                      )}
                    </div>
                    {disputeTargetId === h.id && (
                      <div className="mt-2 space-y-2 rounded-[10px] border border-line bg-pearl p-2.5">
                        <input
                          type="text"
                          className="input min-h-11 text-xs"
                          placeholder="Reason to freeze held funds…"
                          value={disputeReason}
                          onChange={(e) => setDisputeReason(e.target.value)}
                        />
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={holdPending}
                            onClick={() => handleDisputeHold(h.id)}
                            className="btn btn-primary btn-sm"
                          >
                            Freeze &amp; dispute
                          </button>
                          <button
                            type="button"
                            onClick={() => { setDisputeTargetId(null); setDisputeReason(''); }}
                            className="btn btn-ghost btn-sm"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          </div>
        </div>
      </Card>

      {/* ── Statement & Transaction History ── */}
      <Card
        title="Wallet statement &amp; transaction history"
        className="scroll-mt-24"
        action={
          <div className="flex flex-wrap gap-2">
            <a
              href={`/account/wallet/statement${csvQs ? `?${csvQs}` : ''}`}
              data-testid="statement-download"
              className="btn btn-ghost btn-sm min-h-11"
            >
              Export statement CSV
            </a>
            <Link href="/account/ledger?account=wallet" className="btn btn-ghost btn-sm min-h-11">
              Full ledger →
            </Link>
          </div>
        }
      >
        <div id="statement" className="px-6 pb-6 space-y-4" data-testid="transactions">
          <form method="get" action={basePath} className="flex flex-wrap items-end gap-3" aria-label="Filter wallet statement">
            <div>
              <label htmlFor="st-from" className="label">From</label>
              <input id="st-from" name="from" type="date" className="input min-h-11" defaultValue={data.filters.from} />
            </div>
            <div>
              <label htmlFor="st-to" className="label">To</label>
              <input id="st-to" name="to" type="date" className="input min-h-11" defaultValue={data.filters.to} />
            </div>
            <div>
              <label htmlFor="st-type" className="label">Type</label>
              <select id="st-type" name="type" className="input min-h-11" defaultValue={data.filters.type}>
                {STATEMENT_ENTRY_TYPES.map((t) => (
                  <option key={t} value={t}>{STATEMENT_ENTRY_LABELS[t]}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="st-cur" className="label">Currency</label>
              <select id="st-cur" name="currency" className="input min-h-11" defaultValue={data.filters.currency}>
                {data.balances.map((b) => (
                  <option key={b.currency} value={b.currency}>{b.currency}</option>
                ))}
                <option value="all">All currencies</option>
              </select>
            </div>
            <button type="submit" className="btn btn-dark min-h-11" data-testid="statement-filter-apply">
              Apply
            </button>
          </form>

          {data.statementSummary.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2" data-testid="statement-summary">
              {data.statementSummary.map((sum) => {
                const balanced = verifyStatementIntegrity({
                  openingMinor: sum.opening_balance_minor,
                  debitsMinor: sum.debits_minor,
                  creditsMinor: sum.credits_minor,
                  closingMinor: sum.closing_balance_minor,
                });
                return (
                  <div key={sum.currency} className="rounded-[12px] border border-line bg-pearl p-4 text-sm">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <span className="font-semibold text-ink">{sum.currency} statement summary</span>
                      <span className="text-xs text-muted">{sum.entry_count} entries · {balanced ? 'Verified' : 'Check'}</span>
                    </div>
                    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <div><dt className="text-muted">Opening</dt><dd className="mono font-semibold text-ink">{money(sum.opening_balance_minor, sum.currency)}</dd></div>
                      <div><dt className="text-muted">Debits</dt><dd className="mono font-semibold text-ink">{money(sum.debits_minor, sum.currency)}</dd></div>
                      <div><dt className="text-muted">Credits</dt><dd className="mono font-semibold text-ok">{money(sum.credits_minor, sum.currency)}</dd></div>
                      <div><dt className="text-muted">Closing</dt><dd className="mono font-bold text-ink">{money(sum.closing_balance_minor, sum.currency)}</dd></div>
                    </dl>
                  </div>
                );
              })}
            </div>
          )}

          <Table
            head={['Date', 'Type', 'Reason / Journal', 'Linked document', 'Status', 'Amount', 'Running balance', '']}
            empty={<EmptyState title="No wallet transactions in this range" body="Credited transfers, charges, holds, releases, and refunds appear here." />}
          >
            {data.statement.map((r) => (
              <tr key={r.entry_id} data-testid="transaction-row">
                <td className="td text-sm whitespace-nowrap">{fmtDate(r.occurred_at, true)}</td>
                <td className="td">
                  <StatusBadge status={r.entry_type} label={STATEMENT_ENTRY_LABELS[(r.entry_type as StatementEntryType) ?? 'charge'] ?? r.entry_type} />
                </td>
                <td className="td">
                  <div className="font-semibold text-ink">{r.reason ?? '—'}</div>
                  <div className="mono text-xs text-muted">{r.journal_number}{r.reference ? ` · ${r.reference}` : ''}</div>
                </td>
                <td className="td text-xs">
                  {r.linked_document_number ? (
                    <span className="mono font-semibold text-ink">
                      {r.linked_document_type ? `${r.linked_document_type.replace(/_/g, ' ')} · ` : ''}
                      {r.linked_document_number}
                    </span>
                  ) : '—'}
                </td>
                <td className="td"><StatusBadge status={r.status} /></td>
                <td className={`td mono font-semibold whitespace-nowrap ${r.credit_minor > 0 ? 'text-ok' : ''}`}>
                  {r.credit_minor > 0 ? `+${money(r.credit_minor, r.currency)}` : `−${money(r.debit_minor, r.currency)}`}
                </td>
                <td className="td mono text-sm whitespace-nowrap">{money(r.running_balance_minor, r.currency)}</td>
                <td className="td text-right">
                  <button
                    type="button"
                    onClick={() => setSelectedTx(r)}
                    data-testid="tx-detail-btn"
                    className="btn btn-ghost btn-sm min-h-11"
                  >
                    Details
                  </button>
                </td>
              </tr>
            ))}
          </Table>
        </div>
      </Card>

      {/* ── Transaction Detail Modal ── */}
      {selectedTx && (
        <div
          className="fixed inset-0 z-50 bg-ink/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tx-detail-title"
          data-testid="transaction-detail-modal"
        >
          <div className="card w-full max-w-lg p-6 space-y-4 bg-white">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="tx-detail-title" className="text-xl font-bold text-ink">
                  Transaction details
                </h2>
                <p className="text-xs mono text-muted mt-0.5">{selectedTx.journal_number}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTx(null)}
                className="btn btn-ghost btn-sm min-h-11"
              >
                Close
              </button>
            </div>
            <dl className="grid grid-cols-[150px_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm border-t border-b border-line py-4">
              <dt className="text-muted">Occurred</dt>
              <dd className="text-ink">{fmtDate(selectedTx.occurred_at, true)}</dd>
              <dt className="text-muted">Type</dt>
              <dd>{STATEMENT_ENTRY_LABELS[(selectedTx.entry_type as StatementEntryType) ?? 'charge'] ?? selectedTx.entry_type}</dd>
              <dt className="text-muted">Status</dt>
              <dd><StatusBadge status={selectedTx.status} /></dd>
              <dt className="text-muted">Amount</dt>
              <dd className={`mono font-bold ${selectedTx.credit_minor > 0 ? 'text-ok' : 'text-ink'}`}>
                {selectedTx.credit_minor > 0
                  ? `+${money(selectedTx.credit_minor, selectedTx.currency)}`
                  : `−${money(selectedTx.debit_minor, selectedTx.currency)}`}
              </dd>
              <dt className="text-muted">Running balance</dt>
              <dd className="mono font-semibold text-ink">{money(selectedTx.running_balance_minor, selectedTx.currency)}</dd>
              <dt className="text-muted">Reason</dt>
              <dd className="text-ink">{selectedTx.reason ?? '—'}</dd>
              <dt className="text-muted">Reference</dt>
              <dd className="mono text-xs text-ink break-all">{selectedTx.reference ?? '—'}</dd>
              <dt className="text-muted">Linked document</dt>
              <dd>
                {selectedTx.linked_document_number ? (
                  <Link href="/account/invoices" className="text-coral-text font-semibold underline">
                    {selectedTx.linked_document_type ? `${selectedTx.linked_document_type.replace(/_/g, ' ')} · ` : ''}
                    {selectedTx.linked_document_number}
                  </Link>
                ) : '—'}
              </dd>
              {matchedEvent && (
                <>
                  <dt className="text-muted">Service &amp; mode</dt>
                  <dd>{svcLabel(matchedEvent.service_code)} · {matchedEvent.mode}</dd>
                  {matchedEvent.refunded_minor > 0 && (
                    <>
                      <dt className="text-muted">Refunded</dt>
                      <dd className="mono">{money(matchedEvent.refunded_minor, matchedEvent.currency)}</dd>
                    </>
                  )}
                </>
              )}
            </dl>
            <div className="flex justify-end gap-2">
              <Link href="/account/invoices" className="btn btn-ghost btn-sm min-h-11">
                Invoices &amp; refunds
              </Link>
              <button type="button" onClick={() => setSelectedTx(null)} className="btn btn-primary btn-sm min-h-11">
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
