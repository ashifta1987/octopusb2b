'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { Modal } from '@octopus/ui/components/modal';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { EmptyState } from '@octopus/ui/components/states';
import { formatDate } from '@octopus/ui/format';
import { goStepUp } from '@/components/admin/client';
import type { Result } from '@/components/admin/server';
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
import { fmtMinor } from '../../finance/_accounts-b/core';
import { KV, Note } from '../../finance/_accounts-b/kit';

function OdsResultNote({ res }: { res: Result | null }) {
  if (!res) return null;
  if (!res.ok && res.error === 'STEP_UP_REQUIRED') {
    return (
      <Note tone="danger" role="alert">
        Please re-enter your 2FA code to continue.{' '}
        <a href={res.redirect ?? '/staff/verify'} className="font-semibold underline">
          Confirm with your code
        </a>
      </Note>
    );
  }
  return <Note tone={res.ok ? 'success' : 'danger'} role={res.ok ? 'status' : 'alert'}>{res.ok ? res.message ?? 'Done' : res.error}</Note>;
}

export function OdsEmergencyStopPanel({
  data,
  isAdmin,
  fixture = false,
}: {
  data: StaffPv2WalletData;
  isAdmin: boolean;
  fixture?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [reason, setReason] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [msg, setMsg] = useState<Result | null>(null);
  const debitsOn = data.controls ? data.controls.newDebitsEnabled : true;

  const toggle = () => {
    setConfirmOpen(false);
    if (fixture) {
      setMsg({ ok: true, message: debitsOn ? 'Emergency stop toggled (sample)' : 'Resumed (sample)' });
      return;
    }
    start(async () => {
      const r = await toggleNewDebitsEnabledAction(!debitsOn, reason);
      if (goStepUp(r)) return;
      setMsg(r);
      if (r.ok) {
        setReason('');
        router.refresh();
      }
    });
  };

  return (
    <section
      data-testid="emergency-stop-panel"
      className={`rounded-ods-card border px-4 py-3 ${
        debitsOn ? 'border-ods-line bg-ods-surface' : 'border-ods-danger bg-ods-danger-tint'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-ods-h3 font-bold text-ods-navy">Emergency stop · New wallet debits</h2>
            <StatusPill tone={debitsOn ? 'success' : 'danger'}>
              {debitsOn ? 'Debits active' : 'Debits paused'}
            </StatusPill>
          </div>
          <p className="m-0 text-ods-small text-ods-slate">
            {debitsOn
              ? 'New wallet debits, holds, and captures are active. Pausing stops all new debits while refunds, credit adjustments, mandate revocations, and statement history keep working.'
              : `Paused (${data.controls?.emergencyStopReason ?? 'no reason recorded'}). Refunds, credit adjustments, mandate revocations, and history remain active.`}
          </p>
        </div>

        {isAdmin ? (
          <div className="flex w-full flex-col gap-2 ods-tablet:w-96">
            <Field label="Reason (required)" required>
              {(c) => (
                <Input
                  {...c}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={debitsOn ? 'e.g. Incident triage — pause debits' : 'e.g. Verified resolved — resume debits'}
                />
              )}
            </Field>
            <Button
              variant={debitsOn ? 'danger' : 'primary'}
              size="sm"
              loading={pending}
              disabled={reason.trim().length < 3}
              disabledReason={reason.trim().length < 3 ? 'Enter at least 3 characters.' : undefined}
              onClick={() => setConfirmOpen(true)}
              data-testid="emergency-stop-toggle-btn"
            >
              {debitsOn ? 'Pause new debits (Emergency stop)' : 'Resume new debits'}
            </Button>
          </div>
        ) : (
          <Note tone="info">Admin only (step-up 2FA required).</Note>
        )}
      </div>

      {msg ? <div className="mt-3"><OdsResultNote res={msg} /></div> : null}

      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={debitsOn ? 'Pause all new wallet debits?' : 'Resume new wallet debits?'}
        description={
          debitsOn
            ? 'All new wallet debits, holds, and hold captures will be rejected immediately. Refunds and history remain unaffected.'
            : 'New wallet debits, holds, and captures will be re-enabled.'
        }
        destructive={debitsOn}
        confirmLabel={debitsOn ? 'Pause new debits' : 'Resume new debits'}
        onConfirm={toggle}
        loading={pending}
      />
    </section>
  );
}

export function OdsWalletAdjustmentsPanel({
  data,
  fixture = false,
}: {
  data: StaffPv2WalletData;
  fixture?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [orgId, setOrgId] = useState('');
  const [dir, setDir] = useState<'credit' | 'debit'>('credit');
  const [cur, setCur] = useState('USD');
  const [amt, setAmt] = useState('');
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<Result | null>(null);
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});
  const debitsOn = data.controls ? data.controls.newDebitsEnabled : true;

  const run = (fn: () => Promise<Result>, onOk?: () => void) => {
    if (fixture) {
      setMsg({ ok: true, message: 'Sample adjustment action (no write).' });
      return;
    }
    start(async () => {
      const r = await fn();
      if (goStepUp(r)) return;
      setMsg(r);
      if (r.ok) {
        onOk?.();
        router.refresh();
      }
    });
  };

  return (
    <div className="flex flex-col gap-4" data-testid="wallet-adjustments-section">
      <Note tone="info">
        Maker ≠ checker enforced in the database with step-up 2FA. Credit adjustments keep working during emergency stop; debit adjustments respect emergency stop and available balance.
      </Note>
      <OdsResultNote res={msg} />

      {data.canRequestAdjustment ? (
        <Card title="Request manual wallet adjustment" headingLevel={2}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(
                () => requestWalletAdjustmentAction({ orgId, currency: cur, direction: dir, amountMajor: amt, reason }),
                () => {
                  setAmt('');
                  setReason('');
                },
              );
            }}
            className="grid gap-3 ods-tablet:grid-cols-2 ods-desktop:grid-cols-5"
            data-testid="request-adjustment-form"
          >
            <Field label="Customer" required className="ods-desktop:col-span-2">
              {(c) => (
                <Select {...c} value={orgId} onChange={(e) => setOrgId(e.target.value)} required>
                  <option value="">Choose customer…</option>
                  {data.orgs.map((o) => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Direction" required>
              {(c) => (
                <Select {...c} value={dir} onChange={(e) => setDir(e.target.value as 'credit' | 'debit')}>
                  <option value="credit">Credit (+)</option>
                  <option value="debit">Debit (−)</option>
                </Select>
              )}
            </Field>
            <Field label="Currency" required>
              {(c) => (
                <Select {...c} value={cur} onChange={(e) => setCur(e.target.value)}>
                  <option value="USD">USD</option>
                  <option value="CNY">CNY</option>
                </Select>
              )}
            </Field>
            <Field label={`Amount (${cur})`} required>
              {(c) => <Input {...c} inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder="0.00" required />}
            </Field>
            <Field label="Reason (5+ chars)" required className="ods-tablet:col-span-2 ods-desktop:col-span-4">
              {(c) => <Input {...c} value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} maxLength={1000} required />}
            </Field>
            <div className="flex items-end">
              <Button type="submit" size="sm" loading={pending} data-testid="request-adjustment-btn">
                Request adjustment
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      <Card title="Adjustment requests &amp; decisions" headingLevel={2} bodyClassName="p-0">
        {data.adjustments.length === 0 ? (
          <EmptyState title="No wallet adjustments yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-ods-table">
              <thead>
                <tr className="h-ods-head border-y border-ods-line bg-ods-canvas text-ods-label text-ods-slate">
                  <th className="px-3 text-start font-semibold">Code</th>
                  <th className="px-3 text-start font-semibold">Customer</th>
                  <th className="px-3 text-end font-semibold">Amount</th>
                  <th className="px-3 text-start font-semibold">Before → After</th>
                  <th className="px-3 text-start font-semibold">Reason / Actors</th>
                  <th className="px-3 text-start font-semibold">Status</th>
                  <th className="px-3 text-end font-semibold">Action</th>
                </tr>
              </thead>
              <tbody>
                {data.adjustments.map((a) => {
                  const decision = canDecideWalletAdjustment(a, data.currentUserId, data.canApproveAdjustment);
                  const projectedAfter =
                    a.old_balance_minor != null
                      ? a.direction === 'credit'
                        ? a.old_balance_minor + a.amount_minor
                        : a.old_balance_minor - a.amount_minor
                      : null;
                  return (
                    <tr key={a.id} className="border-b border-ods-line last:border-b-0" data-testid={`adjustment-row-${a.code}`}>
                      <td className="px-3 py-2 font-mono font-semibold">{a.code}</td>
                      <td className="px-3 py-2 font-semibold text-ods-navy">{a.org_name}</td>
                      <td className="px-3 py-2 text-end font-mono font-semibold">
                        <span className={a.direction === 'credit' ? 'text-ods-success' : 'text-ods-danger'}>
                          {a.direction === 'credit' ? '+' : '−'}{fmtMinor(a.amount_minor, a.currency)}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-ods-small">
                        <div>Before: {a.old_balance_minor != null ? fmtMinor(a.old_balance_minor, a.currency) : '—'}</div>
                        <div>
                          {a.new_balance_minor != null
                            ? <>After: <b>{fmtMinor(a.new_balance_minor, a.currency)}</b></>
                            : projectedAfter != null
                              ? <span className="text-ods-slate">Est: {fmtMinor(projectedAfter, a.currency)}</span>
                              : '—'}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-ods-small">
                        <div>{a.reason}</div>
                        <div className="text-ods-slate">
                          Maker: {a.requested_by_name}
                          {a.approved_by_name ? ` · Checker: ${a.approved_by_name}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <StatusPill tone={a.status === 'executed' ? 'success' : a.status === 'rejected' ? 'danger' : 'warning'}>
                          {a.status}
                        </StatusPill>
                      </td>
                      <td className="px-3 py-2 text-end">
                        {a.status === 'requested' ? (
                          decision.allowed ? (
                            <div className="flex flex-col items-end gap-1.5">
                              <div className="flex flex-wrap gap-1.5">
                                <Button
                                  size="sm"
                                  loading={pending}
                                  disabled={a.direction === 'debit' && !debitsOn}
                                  disabledReason={a.direction === 'debit' && !debitsOn ? 'Debits paused' : undefined}
                                  data-testid="approve-adjustment-btn"
                                  onClick={() => run(() => decideWalletAdjustmentAction({ adjustmentId: a.id, approve: true }))}
                                >
                                  Approve &amp; execute
                                </Button>
                                <Button
                                  variant="danger"
                                  size="sm"
                                  loading={pending}
                                  disabled={(rejectNotes[a.id]?.trim().length ?? 0) < 3}
                                  data-testid="reject-adjustment-btn"
                                  onClick={() => run(() => decideWalletAdjustmentAction({ adjustmentId: a.id, approve: false, note: rejectNotes[a.id] }))}
                                >
                                  Reject
                                </Button>
                              </div>
                              <Input
                                aria-label={`Rejection note for ${a.code}`}
                                placeholder="Reject note (3+ chars)"
                                value={rejectNotes[a.id] ?? ''}
                                onChange={(e) => setRejectNotes((p) => ({ ...p, [a.id]: e.target.value }))}
                                className="w-44"
                              />
                            </div>
                          ) : (
                            <span className="text-ods-small text-ods-warning">{decision.reason}</span>
                          )
                        ) : (
                          <span className="text-ods-small text-ods-slate">{a.decided_at ? formatDate(a.decided_at) : 'Decided'}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

export function OdsWalletReconciliationPanel({
  data,
  fixture = false,
}: {
  data: StaffPv2WalletData;
  fixture?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Result | null>(null);
  const [selectedRunId, setSelectedRunId] = useState(data.reconciliationRuns[0]?.id ?? '');
  const [selectedFinding, setSelectedFinding] = useState<StaffReconciliationFindingRow | null>(null);

  const visibleFindings = selectedRunId
    ? data.reconciliationFindings.filter((f) => f.run_id === selectedRunId)
    : data.reconciliationFindings;

  const runRecon = () => {
    if (fixture) {
      setMsg({ ok: true, message: 'Sample reconciliation run completed.' });
      return;
    }
    start(async () => {
      const r = await runDailyWalletReconciliationAction();
      setMsg(r);
      if (r.ok) router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-4" data-testid="wallet-reconciliation-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 text-ods-small text-ods-slate">
          Read-only daily subledger, journal, hold, billable event, and settlement verification. Never auto-corrects.
        </p>
        <Button size="sm" loading={pending} onClick={runRecon} data-testid="run-wallet-recon-btn">
          Run daily reconciliation
        </Button>
      </div>
      <OdsResultNote res={msg} />

      <Card title="Reconciliation runs" headingLevel={2} bodyClassName="p-0">
        {data.reconciliationRuns.length === 0 ? (
          <EmptyState title="No reconciliation runs yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-ods-table">
              <thead>
                <tr className="h-ods-head border-y border-ods-line bg-ods-canvas text-ods-label text-ods-slate">
                  <th className="px-3 text-start font-semibold">Run time</th>
                  <th className="px-3 text-start font-semibold">Source</th>
                  <th className="px-3 text-start font-semibold">Status</th>
                  <th className="px-3 text-end font-semibold">Discrepancies</th>
                  <th className="px-3 text-start font-semibold">Summary</th>
                  <th className="px-3 text-end font-semibold">Action</th>
                </tr>
              </thead>
              <tbody>
                {data.reconciliationRuns.map((run) => (
                  <tr key={run.id} className="border-b border-ods-line last:border-b-0" data-testid={`recon-run-${run.id}`}>
                    <td className="px-3 py-2 whitespace-nowrap">{formatDate(run.run_at)}</td>
                    <td className="px-3 py-2 font-mono uppercase">{run.trigger_source}</td>
                    <td className="px-3 py-2">
                      <StatusPill tone={run.status === 'clean' ? 'success' : 'danger'}>
                        {run.status === 'clean' ? 'Clean' : 'Discrepancies found'}
                      </StatusPill>
                    </td>
                    <td className="px-3 py-2 text-end font-mono font-bold">{run.discrepancy_count}</td>
                    <td className="px-3 py-2 text-ods-small text-ods-slate">
                      Holds: {run.checks_summary.hold_subledger_mismatches ?? 0} · Escrow:{' '}
                      {run.checks_summary.escrow_subledger_mismatches ?? 0} · Settlements:{' '}
                      {run.checks_summary.settlements_checked ?? 0}
                    </td>
                    <td className="px-3 py-2 text-end">
                      <Button variant="secondary" size="sm" onClick={() => setSelectedRunId(selectedRunId === run.id ? '' : run.id)}>
                        {selectedRunId === run.id ? 'All runs' : 'Filter findings'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Reconciliation findings" headingLevel={2} bodyClassName="p-0">
        {visibleFindings.length === 0 ? (
          <EmptyState title="0 discrepancies in scope" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-ods-table">
              <thead>
                <tr className="h-ods-head border-y border-ods-line bg-ods-canvas text-ods-label text-ods-slate">
                  <th className="px-3 text-start font-semibold">Severity</th>
                  <th className="px-3 text-start font-semibold">Check</th>
                  <th className="px-3 text-start font-semibold">Customer</th>
                  <th className="px-3 text-start font-semibold">Expected vs Actual</th>
                  <th className="px-3 text-start font-semibold">Status</th>
                  <th className="px-3 text-end font-semibold">Detail</th>
                </tr>
              </thead>
              <tbody>
                {visibleFindings.map((f) => (
                  <tr key={f.id} className="border-b border-ods-line last:border-b-0" data-testid={`recon-finding-${f.id}`}>
                    <td className="px-3 py-2">
                      <StatusPill tone={f.severity === 'critical' || f.severity === 'high' ? 'danger' : 'warning'}>
                        {f.severity}
                      </StatusPill>
                    </td>
                    <td className="px-3 py-2 font-semibold">{RECON_CHECK_LABELS[f.check_kind] ?? f.check_kind}</td>
                    <td className="px-3 py-2">{f.org_name ?? '—'}</td>
                    <td className="px-3 py-2 font-mono text-ods-small">
                      {f.expected_minor ?? '—'} vs {f.actual_minor ?? '—'} {f.currency ?? ''}
                    </td>
                    <td className="px-3 py-2"><StatusPill tone="neutral">{f.status}</StatusPill></td>
                    <td className="px-3 py-2 text-end">
                      <Button variant="ghost" size="sm" onClick={() => setSelectedFinding(f)} data-testid="recon-finding-detail-btn">
                        Detail
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={!!selectedFinding}
        onClose={() => setSelectedFinding(null)}
        title="Reconciliation finding detail"
        description={selectedFinding?.id ?? undefined}
        size="md"
        data-testid="recon-finding-modal"
        footer={<Button onClick={() => setSelectedFinding(null)}>Done</Button>}
      >
        {selectedFinding ? (
          <dl className="m-0 text-ods-small">
            <KV k="Check">{RECON_CHECK_LABELS[selectedFinding.check_kind] ?? selectedFinding.check_kind}</KV>
            <KV k="Severity">{selectedFinding.severity}</KV>
            <KV k="Customer">{selectedFinding.org_name ?? '—'}</KV>
            <KV k="Reference">{selectedFinding.ref_type ?? '—'}: {selectedFinding.ref_id ?? '—'}</KV>
            <KV k="Expected minor">{selectedFinding.expected_minor ?? '—'} {selectedFinding.currency ?? ''}</KV>
            <KV k="Actual minor">{selectedFinding.actual_minor ?? '—'} {selectedFinding.currency ?? ''}</KV>
            <KV k="Detail">{selectedFinding.detail}</KV>
            <KV k="Detected">{formatDate(selectedFinding.created_at)}</KV>
          </dl>
        ) : null}
      </Modal>
    </div>
  );
}

export function OdsWalletRecoveryPanel({
  data,
  fixture = false,
}: {
  data: StaffPv2WalletData;
  fixture?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Result | null>(null);
  const debitsOn = data.controls ? data.controls.newDebitsEnabled : true;

  const run = (fn: () => Promise<Result>) => {
    if (fixture) {
      setMsg({ ok: true, message: 'Sample scan completed.' });
      return;
    }
    start(async () => {
      const r = await fn();
      if (goStepUp(r)) return;
      setMsg(r);
      if (r.ok) router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <OdsResultNote res={msg} />
      <Card title="Failed-charge queue" headingLevel={2} bodyClassName="p-0" data-testid="finance-failed-charges-section">
        {data.failedCharges.length === 0 ? (
          <EmptyState title="No failed charges in queue" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-ods-table">
              <thead>
                <tr className="h-ods-head border-y border-ods-line bg-ods-canvas text-ods-label text-ods-slate">
                  <th className="px-3 text-start font-semibold">Customer</th>
                  <th className="px-3 text-start font-semibold">Service / Mode</th>
                  <th className="px-3 text-end font-semibold">Amount</th>
                  <th className="px-3 text-start font-semibold">Reason</th>
                  <th className="px-3 text-start font-semibold">Status</th>
                  <th className="px-3 text-end font-semibold">Action</th>
                </tr>
              </thead>
              <tbody>
                {data.failedCharges.map((fc) => (
                  <tr key={fc.id} className="border-b border-ods-line last:border-b-0" data-testid={`staff-failed-charge-${fc.id}`}>
                    <td className="px-3 py-2 font-semibold text-ods-navy">{fc.org_name}</td>
                    <td className="px-3 py-2">{fc.service_code} · <span className="uppercase">{fc.mode}</span></td>
                    <td className="px-3 py-2 text-end font-mono font-semibold">{fmtMinor(fc.amount_minor, fc.currency)}</td>
                    <td className="px-3 py-2 text-ods-small text-ods-danger">{FAILED_CHARGE_REASON_LABELS[fc.reason_code] ?? fc.reason_code}</td>
                    <td className="px-3 py-2"><StatusPill tone={fc.status === 'open' ? 'danger' : 'success'}>{fc.status}</StatusPill></td>
                    <td className="px-3 py-2 text-end">
                      {fc.status === 'open' && data.canApproveAdjustment ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={pending}
                          disabled={!debitsOn}
                          disabledReason={!debitsOn ? 'Debits paused' : undefined}
                          onClick={() => run(() => retryFinanceFailedChargeAction(fc.id))}
                          data-testid="finance-retry-failed-btn"
                        >
                          Retry (step-up)
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card
        title="Duplicate &amp; over-refund detections"
        headingLevel={2}
        actions={
          <Button variant="secondary" size="sm" loading={pending} onClick={() => run(() => detectWalletDuplicatesAction())} data-testid="detect-duplicates-btn">
            Scan duplicates
          </Button>
        }
        bodyClassName="p-0"
        data-testid="finance-duplicates-section"
      >
        {data.duplicates.length === 0 ? (
          <EmptyState title="No duplicate detections" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-ods-table">
              <thead>
                <tr className="h-ods-head border-y border-ods-line bg-ods-canvas text-ods-label text-ods-slate">
                  <th className="px-3 text-start font-semibold">Kind</th>
                  <th className="px-3 text-start font-semibold">Customer</th>
                  <th className="px-3 text-start font-semibold">Detail</th>
                  <th className="px-3 text-end font-semibold">Attempted</th>
                  <th className="px-3 text-start font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.duplicates.map((d) => (
                  <tr key={d.id} className="border-b border-ods-line last:border-b-0" data-testid={`duplicate-row-${d.id}`}>
                    <td className="px-3 py-2 font-semibold">{DUPLICATE_KIND_LABELS[d.duplicate_kind] ?? d.duplicate_kind}</td>
                    <td className="px-3 py-2">{d.org_name ?? '—'}</td>
                    <td className="px-3 py-2 text-ods-small">{d.detail}</td>
                    <td className="px-3 py-2 text-end font-mono">{d.attempted_minor != null && d.currency ? fmtMinor(d.attempted_minor, d.currency) : '—'}</td>
                    <td className="px-3 py-2"><StatusPill tone={d.status === 'open' ? 'warning' : 'success'}>{d.status}</StatusPill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
