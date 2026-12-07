'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Card, EmptyState, Notice, StatusBadge, Table } from '@/components/ui';
import { Field } from '@/components/admin/ui';
import { goStepUp, StepUpLink } from '@/components/admin/client';
import type { Result } from '@/components/admin/server';
import { fmtDate, money } from '@/lib/format';
import {
  DUPLICATE_KIND_LABELS,
  FAILED_CHARGE_REASON_LABELS,
  RECON_CHECK_LABELS,
  canDecideWalletAdjustment,
} from '@/lib/core/wallet-helpers';
import type {
  StaffPv2WalletData,
  StaffReconciliationFindingRow,
} from '@/lib/core/wallet-staff';
import {
  decideWalletAdjustmentAction,
  detectWalletDuplicatesAction,
  requestWalletAdjustmentAction,
  retryFinanceFailedChargeAction,
  runDailyWalletReconciliationAction,
  toggleNewDebitsEnabledAction,
} from '@/app/admin/wallet/pv2-actions';

function FeedbackBanner({ msg }: { msg: Result | null }) {
  if (!msg) return null;
  if (!msg.ok && msg.error === 'STEP_UP_REQUIRED') {
    return (
      <Notice tone="red">
        Please re-enter your 2FA code to continue. <StepUpLink redirect={msg.redirect} />
      </Notice>
    );
  }
  return (
    <Notice tone={msg.ok ? 'green' : 'red'}>
      {msg.ok ? msg.message ?? 'Done' : msg.error}
    </Notice>
  );
}

export function StaffWalletPv2Client({
  data,
  isAdmin,
  canApproveFinance,
}: {
  data: StaffPv2WalletData;
  isAdmin: boolean;
  canApproveFinance: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  // Emergency stop state
  const [stopReason, setStopReason] = useState('');
  const [stopMsg, setStopMsg] = useState<Result | null>(null);
  const debitsOn = data.controls ? data.controls.newDebitsEnabled : true;

  // Adjustment request state
  const [adjOrgId, setAdjOrgId] = useState('');
  const [adjCur, setAdjCur] = useState('USD');
  const [adjDir, setAdjDir] = useState<'credit' | 'debit'>('credit');
  const [adjAmount, setAdjAmount] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [adjMsg, setAdjMsg] = useState<Result | null>(null);
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});

  // Recon state
  const [reconMsg, setReconMsg] = useState<Result | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string>(data.reconciliationRuns[0]?.id ?? '');
  const [selectedFinding, setSelectedFinding] = useState<StaffReconciliationFindingRow | null>(null);

  // Failed charges / duplicate state
  const [recoveryMsg, setRecoveryMsg] = useState<Result | null>(null);

  useEffect(() => {
    if (!selectedFinding) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedFinding(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedFinding]);

  function runAction(fn: () => Promise<Result>, setMsg: (r: Result) => void) {
    startTransition(async () => {
      const r = await fn();
      if (goStepUp(r)) return;
      setMsg(r);
      if (r.ok) router.refresh();
    });
  }

  const visibleFindings = selectedRunId
    ? data.reconciliationFindings.filter((f) => f.run_id === selectedRunId)
    : data.reconciliationFindings;

  return (
    <div className="space-y-6 mb-6">
      {/* ── Emergency Stop Panel ── */}
      <section
        className={`rounded-[14px] border p-6 ${
          debitsOn ? 'border-line bg-white' : 'border-bad bg-bad-bg'
        }`}
        data-testid="emergency-stop-panel"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold text-ink">Emergency stop · New wallet debits</h2>
              <StatusBadge
                status={debitsOn ? 'active' : 'failed'}
                tone={debitsOn ? 'green' : 'red'}
                label={debitsOn ? 'Debits active' : 'Debits paused'}
              />
            </div>
            <p className="text-sm text-muted">
              {debitsOn
                ? 'New wallet debits, holds, and hold captures are currently permitted. Pausing stops all new debits across the platform while refunds, credit adjustments, mandate revocations, and statement history stay unaffected.'
                : `Emergency stop is active (${data.controls?.emergencyStopReason ?? 'no reason recorded'}). Refunds, credit adjustments, mandate revocations, and statement history continue working.`}
            </p>
            {data.controls?.pausedAt && (
              <p className="text-xs text-muted">Paused at {fmtDate(data.controls.pausedAt, true)}</p>
            )}
          </div>

          {isAdmin ? (
            <div className="w-full sm:w-[380px] space-y-2">
              <Field label="Reason (required, audited)" htmlFor="es-reason">
                <input
                  id="es-reason"
                  className="input bg-white"
                  value={stopReason}
                  onChange={(e) => setStopReason(e.target.value)}
                  placeholder={debitsOn ? 'e.g. Incident triage — pause debits' : 'e.g. Incident resolved — resume debits'}
                  minLength={3}
                />
              </Field>
              <button
                type="button"
                disabled={pending || stopReason.trim().length < 3}
                data-testid="emergency-stop-toggle-btn"
                onClick={() => {
                  const target = !debitsOn;
                  if (
                    !window.confirm(
                      target
                        ? 'Resume new wallet debits across all services?'
                        : 'ACTIVATE EMERGENCY STOP: pause all new wallet debits, holds, and captures?',
                    )
                  ) {
                    return;
                  }
                  runAction(
                    () => toggleNewDebitsEnabledAction(target, stopReason),
                    (r) => {
                      setStopMsg(r);
                      if (r.ok) setStopReason('');
                    },
                  );
                }}
                className={`btn min-h-11 w-full ${debitsOn ? 'bg-bad text-white hover:opacity-90' : 'btn-primary'}`}
              >
                {debitsOn ? 'Pause new debits (Emergency stop)' : 'Resume new debits'}
              </button>
            </div>
          ) : (
            <Notice tone="blue">Only an Admin can toggle the emergency stop (step-up 2FA required).</Notice>
          )}
        </div>
        {stopMsg && <div className="mt-4"><FeedbackBanner msg={stopMsg} /></div>}
      </section>

      {data.canSeeFinanceControls && (
        <>
          {/* ── Manual Wallet Adjustments (Maker != Checker, Step-up, Before/After) ── */}
          <Card title="Manual wallet adjustments (two-person maker–checker)" className="scroll-mt-24">
            <div className="px-6 pb-6 space-y-5" data-testid="wallet-adjustments-section">
              <p className="text-sm text-muted">
                Every manual credit or debit requires a Finance request (step-up 2FA) and independent approval by a different Finance/Admin user (maker ≠ checker, step-up 2FA). Credit adjustments work even during emergency stop; debit adjustments respect available balance and emergency stop.
              </p>

              {adjMsg && <FeedbackBanner msg={adjMsg} />}

              {data.canRequestAdjustment && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    runAction(
                      () =>
                        requestWalletAdjustmentAction({
                          orgId: adjOrgId,
                          currency: adjCur,
                          direction: adjDir,
                          amountMajor: adjAmount,
                          reason: adjReason,
                        }),
                      (r) => {
                        setAdjMsg(r);
                        if (r.ok) {
                          setAdjAmount('');
                          setAdjReason('');
                        }
                      },
                    );
                  }}
                  className="rounded-[12px] border border-line bg-pearl p-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end"
                  data-testid="request-adjustment-form"
                >
                  <Field label="Customer" htmlFor="wadj-org" className="lg:col-span-2">
                    <select
                      id="wadj-org"
                      className="input bg-white"
                      value={adjOrgId}
                      onChange={(e) => setAdjOrgId(e.target.value)}
                      required
                    >
                      <option value="">Choose customer…</option>
                      {data.orgs.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Direction" htmlFor="wadj-dir">
                    <select
                      id="wadj-dir"
                      className="input bg-white"
                      value={adjDir}
                      onChange={(e) => setAdjDir(e.target.value as 'credit' | 'debit')}
                    >
                      <option value="credit">Credit (+)</option>
                      <option value="debit">Debit (−)</option>
                    </select>
                  </Field>
                  <Field label="Currency" htmlFor="wadj-cur">
                    <select
                      id="wadj-cur"
                      className="input bg-white"
                      value={adjCur}
                      onChange={(e) => setAdjCur(e.target.value)}
                    >
                      <option value="USD">USD</option>
                      <option value="CNY">CNY</option>
                    </select>
                  </Field>
                  <Field label={`Amount (${adjCur})`} htmlFor="wadj-amt">
                    <input
                      id="wadj-amt"
                      inputMode="decimal"
                      className="input mono bg-white"
                      value={adjAmount}
                      onChange={(e) => setAdjAmount(e.target.value)}
                      placeholder="0.00"
                      required
                    />
                  </Field>
                  <Field label="Reason (5+ chars, audited)" htmlFor="wadj-reason" className="sm:col-span-2 lg:col-span-4">
                    <input
                      id="wadj-reason"
                      className="input bg-white"
                      value={adjReason}
                      onChange={(e) => setAdjReason(e.target.value)}
                      minLength={5}
                      maxLength={1000}
                      placeholder="Explain why this manual adjustment is needed"
                      required
                    />
                  </Field>
                  <button
                    type="submit"
                    disabled={pending}
                    data-testid="request-adjustment-btn"
                    className="btn btn-primary min-h-11"
                  >
                    {pending ? 'Submitting…' : 'Request adjustment'}
                  </button>
                </form>
              )}

              <Table
                head={['Code', 'Customer', 'Direction & amount', 'Before → After balance', 'Reason', 'Maker / Checker', 'Status', 'Decision']}
                empty={<EmptyState title="No manual wallet adjustments yet" />}
              >
                {data.adjustments.map((a) => {
                  const decision = canDecideWalletAdjustment(a, data.currentUserId, canApproveFinance);
                  const projectedAfter =
                    a.old_balance_minor != null
                      ? a.direction === 'credit'
                        ? a.old_balance_minor + a.amount_minor
                        : a.old_balance_minor - a.amount_minor
                      : null;
                  return (
                    <tr key={a.id} data-testid={`adjustment-row-${a.code}`}>
                      <td className="td mono text-xs font-semibold">{a.code}</td>
                      <td className="td font-semibold">{a.org_name}</td>
                      <td className="td mono font-semibold whitespace-nowrap">
                        <span className={a.direction === 'credit' ? 'text-ok' : 'text-bad'}>
                          {a.direction === 'credit' ? '+' : '−'}
                          {money(a.amount_minor, a.currency)}
                        </span>
                      </td>
                      <td className="td mono text-xs whitespace-nowrap">
                        <div>Before: {a.old_balance_minor != null ? money(a.old_balance_minor, a.currency) : '—'}</div>
                        <div>
                          {a.new_balance_minor != null
                            ? <>After: <strong className="text-ink">{money(a.new_balance_minor, a.currency)}</strong></>
                            : projectedAfter != null
                              ? <span className="text-muted">Est. after: {money(projectedAfter, a.currency)}</span>
                              : 'After: —'}
                        </div>
                      </td>
                      <td className="td text-sm max-w-[240px]">
                        {a.reason}
                        {a.decision_note && <div className="text-xs text-muted mt-0.5">Note: {a.decision_note}</div>}
                      </td>
                      <td className="td text-xs">
                        <div>Maker: {a.requested_by_name}</div>
                        {a.approved_by_name && <div>Checker: {a.approved_by_name}</div>}
                      </td>
                      <td className="td">
                        <StatusBadge
                          status={a.status}
                          tone={a.status === 'executed' ? 'green' : a.status === 'rejected' ? 'red' : 'amber'}
                        />
                      </td>
                      <td className="td">
                        {a.status === 'requested' ? (
                          decision.allowed ? (
                            <div className="space-y-2">
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={pending || (a.direction === 'debit' && !debitsOn)}
                                  data-testid="approve-adjustment-btn"
                                  onClick={() => {
                                    if (
                                      !window.confirm(
                                        `Approve ${a.code} (${a.direction} ${money(a.amount_minor, a.currency)} for ${a.org_name})? This posts to the ledger.`,
                                      )
                                    ) {
                                      return;
                                    }
                                    runAction(
                                      () => decideWalletAdjustmentAction({ adjustmentId: a.id, approve: true }),
                                      setAdjMsg,
                                    );
                                  }}
                                  className="btn btn-primary btn-sm"
                                >
                                  Approve &amp; execute
                                </button>
                                <button
                                  type="button"
                                  disabled={pending || (rejectNotes[a.id]?.trim().length ?? 0) < 3}
                                  data-testid="reject-adjustment-btn"
                                  onClick={() =>
                                    runAction(
                                      () =>
                                        decideWalletAdjustmentAction({
                                          adjustmentId: a.id,
                                          approve: false,
                                          note: rejectNotes[a.id],
                                        }),
                                      setAdjMsg,
                                    )
                                  }
                                  className="btn btn-ghost btn-sm text-bad"
                                >
                                  Reject
                                </button>
                              </div>
                              <input
                                type="text"
                                aria-label={`Rejection note for ${a.code}`}
                                className="input text-xs py-1"
                                placeholder="Rejection note (3+ chars)"
                                value={rejectNotes[a.id] ?? ''}
                                onChange={(e) => setRejectNotes((p) => ({ ...p, [a.id]: e.target.value }))}
                              />
                            </div>
                          ) : (
                            <span className="text-xs text-warn">{decision.reason}</span>
                          )
                        ) : (
                          <span className="text-xs text-muted">{a.decided_at ? fmtDate(a.decided_at, true) : 'Decided'}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </Table>
            </div>
          </Card>

          {/* ── Daily Reconciliation Results Viewer ── */}
          <Card
            title="Daily wallet &amp; subledger reconciliation"
            action={
              <button
                type="button"
                disabled={pending}
                data-testid="run-wallet-recon-btn"
                onClick={() => runAction(() => runDailyWalletReconciliationAction(), setReconMsg)}
                className="btn btn-primary btn-sm min-h-11"
              >
                {pending ? 'Running…' : 'Run daily reconciliation'}
              </button>
            }
          >
            <div className="px-6 pb-6 space-y-5" data-testid="wallet-reconciliation-section">
              <p className="text-sm text-muted">
                Read-only verification of ledger balances, wallet_holds vs hold:, escrow_holds vs hold_prot:, billable_events vs journals, settlements, and duplicates. Never auto-corrects financial tables.
              </p>
              {reconMsg && <FeedbackBanner msg={reconMsg} />}

              <Table
                head={['Run time', 'Source', 'Status', 'Discrepancies', 'Summary', '']}
                empty={<EmptyState title="No reconciliation runs recorded yet" body="Click Run daily reconciliation to check subledgers and journals." />}
              >
                {data.reconciliationRuns.map((run) => (
                  <tr key={run.id} data-testid={`recon-run-${run.id}`}>
                    <td className="td text-sm whitespace-nowrap">{fmtDate(run.run_at, true)}</td>
                    <td className="td text-xs uppercase mono">{run.trigger_source}</td>
                    <td className="td">
                      <StatusBadge
                        status={run.status}
                        tone={run.status === 'clean' ? 'green' : 'red'}
                        label={run.status === 'clean' ? 'Clean' : 'Discrepancies found'}
                      />
                    </td>
                    <td className="td mono font-bold">{run.discrepancy_count}</td>
                    <td className="td text-xs text-muted">
                      Hold mismatches: {run.checks_summary.hold_subledger_mismatches ?? 0} · Escrow mismatches:{' '}
                      {run.checks_summary.escrow_subledger_mismatches ?? 0} · Settlements checked:{' '}
                      {run.checks_summary.settlements_checked ?? 0} ({run.checks_summary.settlement_mismatches ?? 0} mismatch)
                    </td>
                    <td className="td text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedRunId(selectedRunId === run.id ? '' : run.id)}
                        className="btn btn-ghost btn-sm"
                      >
                        {selectedRunId === run.id ? 'Show all runs' : 'Filter findings'}
                      </button>
                    </td>
                  </tr>
                ))}
              </Table>

              <div>
                <h3 className="font-semibold text-ink mb-2">
                  Reconciliation findings {selectedRunId ? '(filtered to selected run)' : '(all recent runs)'}
                </h3>
                <Table
                  head={['Severity', 'Check', 'Customer', 'Currency', 'Expected vs Actual', 'Status', '']}
                  empty={<EmptyState title="0 discrepancies in scope" body="All checked subledgers, journals, and settlements matched." />}
                >
                  {visibleFindings.map((f) => (
                    <tr key={f.id} data-testid={`recon-finding-${f.id}`}>
                      <td className="td">
                        <StatusBadge
                          status={f.severity}
                          tone={f.severity === 'critical' || f.severity === 'high' ? 'red' : 'amber'}
                        />
                      </td>
                      <td className="td text-sm font-semibold">{RECON_CHECK_LABELS[f.check_kind] ?? f.check_kind}</td>
                      <td className="td text-sm">{f.org_name ?? '—'}</td>
                      <td className="td mono text-xs">{f.currency ?? '—'}</td>
                      <td className="td mono text-xs whitespace-nowrap">
                        {f.expected_minor != null ? f.expected_minor : '—'} vs {f.actual_minor != null ? f.actual_minor : '—'}
                      </td>
                      <td className="td"><StatusBadge status={f.status} /></td>
                      <td className="td text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedFinding(f)}
                          data-testid="recon-finding-detail-btn"
                          className="btn btn-ghost btn-sm"
                        >
                          Detail
                        </button>
                      </td>
                    </tr>
                  ))}
                </Table>
              </div>
            </div>
          </Card>

          {/* ── Failed-Charge Queue & Duplicate Detections ── */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Failed-charge queue">
              <div className="px-6 pb-6 space-y-4" data-testid="finance-failed-charges-section">
                <p className="text-sm text-muted">
                  Customer wallet debit failures awaiting explicit customer or Finance-approved retry (no automatic retry).
                </p>
                {recoveryMsg && <FeedbackBanner msg={recoveryMsg} />}
                <Table
                  head={['Customer', 'Service', 'Amount', 'Reason', 'Status', '']}
                  empty={<EmptyState title="No failed charges in queue" />}
                >
                  {data.failedCharges.map((fc) => (
                    <tr key={fc.id} data-testid={`staff-failed-charge-${fc.id}`}>
                      <td className="td font-semibold">{fc.org_name}<div className="mono text-xs text-muted">{fc.mode}</div></td>
                      <td className="td text-sm">{fc.service_code}</td>
                      <td className="td mono font-semibold whitespace-nowrap">{money(fc.amount_minor, fc.currency)}</td>
                      <td className="td text-xs text-bad">{FAILED_CHARGE_REASON_LABELS[fc.reason_code] ?? fc.reason_code}</td>
                      <td className="td"><StatusBadge status={fc.status} /></td>
                      <td className="td text-right">
                        {fc.status === 'open' && canApproveFinance && (
                          <button
                            type="button"
                            disabled={pending || !debitsOn}
                            data-testid="finance-retry-failed-btn"
                            onClick={() => runAction(() => retryFinanceFailedChargeAction(fc.id), setRecoveryMsg)}
                            className="btn btn-ghost btn-sm"
                          >
                            Retry (step-up)
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </Table>
              </div>
            </Card>

            <Card
              title="Duplicate &amp; over-refund detections"
              action={
                <button
                  type="button"
                  disabled={pending}
                  data-testid="detect-duplicates-btn"
                  onClick={() => runAction(() => detectWalletDuplicatesAction(), setRecoveryMsg)}
                  className="btn btn-ghost btn-sm"
                >
                  Scan duplicates
                </button>
              }
            >
              <div className="px-6 pb-6 space-y-4" data-testid="finance-duplicates-section">
                <p className="text-sm text-muted">
                  Blocked duplicate business events, event-key conflicts, and over-refund attempts.
                </p>
                <Table
                  head={['Kind', 'Customer', 'Service / Ref', 'Attempted', 'Status']}
                  empty={<EmptyState title="No duplicate detections" />}
                >
                  {data.duplicates.map((d) => (
                    <tr key={d.id} data-testid={`duplicate-row-${d.id}`}>
                      <td className="td text-xs font-semibold">{DUPLICATE_KIND_LABELS[d.duplicate_kind] ?? d.duplicate_kind}</td>
                      <td className="td text-sm">{d.org_name ?? '—'}</td>
                      <td className="td text-xs">
                        <div>{d.service_code ?? '—'}</div>
                        <div className="mono text-muted">{d.detail}</div>
                      </td>
                      <td className="td mono text-xs whitespace-nowrap">
                        {d.attempted_minor != null && d.currency ? money(d.attempted_minor, d.currency) : '—'}
                      </td>
                      <td className="td"><StatusBadge status={d.status} /></td>
                    </tr>
                  ))}
                </Table>
              </div>
            </Card>
          </div>
        </>
      )}

      {/* Finding detail modal */}
      {selectedFinding && (
        <div
          className="fixed inset-0 z-50 bg-ink/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="recon-finding-title"
          data-testid="recon-finding-modal"
        >
          <div className="card w-full max-w-lg p-6 space-y-4 bg-white">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="recon-finding-title" className="text-xl font-bold text-ink">
                  Reconciliation finding detail
                </h2>
                <p className="text-xs mono text-muted mt-0.5">{selectedFinding.id}</p>
              </div>
              <button type="button" onClick={() => setSelectedFinding(null)} className="btn btn-ghost btn-sm">
                Close
              </button>
            </div>
            <dl className="grid grid-cols-[150px_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm border-t border-b border-line py-4">
              <dt className="text-muted">Check</dt>
              <dd className="font-semibold text-ink">{RECON_CHECK_LABELS[selectedFinding.check_kind] ?? selectedFinding.check_kind}</dd>
              <dt className="text-muted">Severity</dt>
              <dd><StatusBadge status={selectedFinding.severity} /></dd>
              <dt className="text-muted">Customer</dt>
              <dd>{selectedFinding.org_name ?? '—'}</dd>
              <dt className="text-muted">Reference</dt>
              <dd className="mono text-xs break-all">{selectedFinding.ref_type ?? '—'}: {selectedFinding.ref_id ?? '—'}</dd>
              <dt className="text-muted">Expected minor</dt>
              <dd className="mono">{selectedFinding.expected_minor ?? '—'} {selectedFinding.currency ?? ''}</dd>
              <dt className="text-muted">Actual minor</dt>
              <dd className="mono">{selectedFinding.actual_minor ?? '—'} {selectedFinding.currency ?? ''}</dd>
              <dt className="text-muted">Detail</dt>
              <dd className="text-ink">{selectedFinding.detail}</dd>
              <dt className="text-muted">Detected</dt>
              <dd>{fmtDate(selectedFinding.created_at, true)}</dd>
            </dl>
            <div className="flex justify-end">
              <button type="button" onClick={() => setSelectedFinding(null)} className="btn btn-primary btn-sm">
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
