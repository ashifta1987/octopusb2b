'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Card, EmptyState, Notice, StatusBadge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { DEPARTMENT_META, LAUNCH_FINDING_LABELS, LAUNCH_STEPS } from '@/lib/pricing/metadata';
import { formatInTimeZones, PRICING_TIMEZONES } from '@/lib/pricing/versions';
import type { PricingDepartment, PricingDepartmentSwitch, PricingLaunchCheckResult, PricingReadinessCounts } from '@/lib/pricing/types';
import {
  approveDeptSwitchAction,
  proposeDeptSwitchAction,
  rejectDeptSwitchAction,
  rollbackDeptSwitchAction,
  runLaunchChecksAction,
  withdrawDeptSwitchAction,
  type PricingActionResult,
} from '@/app/admin/pricing/actions';

export interface SwitchRequestRow {
  id: string;
  department: PricingDepartment;
  target_enabled: boolean;
  target_published: boolean;
  effective_from: string | null;
  status: string;
  note: string | null;
  reject_reason: string | null;
  proposed_by: string;
  proposer_name?: string;
  proposed_at: string;
  approved_by: string | null;
  approver_name?: string | null;
  approved_at: string | null;
  approval_kind: string | null;
  override_reason: string | null;
  blocking_override: boolean;
  blocking_override_reason: string | null;
}

export interface LaunchClientProps {
  switches: PricingDepartmentSwitch[];
  requests: SwitchRequestRow[];
  checksByDept: Record<string, PricingLaunchCheckResult>;
  readinessByDept: Record<string, PricingReadinessCounts>;
  initialDept: PricingDepartment;
  meId: string;
  isAdmin: boolean;
  canPropose: boolean;
  canApprove: boolean;
  otherApprovers: number | null;
  walletEnabledFlag: boolean | null;
}

export function LaunchClient({
  switches,
  requests,
  checksByDept,
  readinessByDept,
  initialDept,
  meId,
  isAdmin,
  canPropose,
  canApprove,
  otherApprovers,
  walletEnabledFlag,
}: LaunchClientProps) {
  const router = useRouter();
  const [selectedDept, setSelectedDept] = useState<PricingDepartment>(initialDept);
  const [liveChecks, setLiveChecks] = useState<Record<string, PricingLaunchCheckResult>>(checksByDept);
  const [simNote, setSimNote] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<PricingActionResult<unknown> | null>(null);
  const [pending, setPending] = useState(false);
  const [, startRefresh] = useTransition();

  // Propose form state
  const [propEnabled, setPropEnabled] = useState(true);
  const [propPublished, setPropPublished] = useState(false);
  const [propEffectiveLocal, setPropEffectiveLocal] = useState('');
  const [propTimezone, setPropTimezone] = useState('UTC');
  const [propNote, setPropNote] = useState('');

  // Approve / Override / Reject / Withdraw / Rollback state
  const [ownerOverride, setOwnerOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [blockingOverride, setBlockingOverride] = useState(false);
  const [blockingReason, setBlockingReason] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [withdrawReason, setWithdrawReason] = useState('');
  const [rollbackReason, setRollbackReason] = useState('');

  const currentSwitch = switches.find((s) => s.department === selectedDept) ?? switches[0];
  const deptMeta = DEPARTMENT_META[selectedDept];
  const deptChecks = liveChecks[selectedDept];
  const deptReadiness = readinessByDept[selectedDept];
  const deptRequests = requests.filter((r) => r.department === selectedDept);
  const pendingReq = deptRequests.find((r) => r.status === 'pending_approval') ?? null;

  const isProposerSelf = pendingReq ? pendingReq.proposed_by === meId : false;
  const effZones = formatInTimeZones(currentSwitch?.effective_from);

  const selectDepartment = (dept: PricingDepartment) => {
    setSelectedDept(dept);
    setFeedback(null);
    router.push(`/admin/pricing/launch?dept=${dept}`);
  };

  const runAction = async (fn: () => Promise<PricingActionResult<unknown>>) => {
    setFeedback(null);
    setPending(true);
    try {
      const res = await fn();
      setFeedback(res);
      if (res.ok) {
        startRefresh(() => router.refresh());
      }
    } finally {
      setPending(false);
    }
  };

  const handleSimulatePreflight = async () => {
    setFeedback(null);
    setPending(true);
    try {
      const res = await runLaunchChecksAction(selectedDept);
      if (res.ok && res.data) {
        setLiveChecks((prev) => ({ ...prev, [selectedDept]: res.data! }));
        setSimNote((prev) => ({
          ...prev,
          [selectedDept]: res.data!.can_enable
            ? `Preflight dry-run passed for ${selectedDept}: 0 blocking findings; fail-closed status gates ready.`
            : `Preflight simulation blocked for ${selectedDept}: ${res.data!.blocking_count} blocking check(s) active. Unconfigured (UNSET) items route to QUOTE_REQUIRED and never coerce to 0.`,
        }));
      }
      setFeedback(res);
    } finally {
      setPending(false);
    }
  };

  // Compute current wizard step status for the 6-step bar
  const stepStates = (() => {
    const hasUnsetBlocking = (deptChecks?.findings ?? []).some((f) => f.code === 'UNCONFIGURED_NON_QUOTE_RATES' && f.blocking);
    const step1Done = !hasUnsetBlocking && (deptReadiness?.unconfigured ?? 1) === 0;
    const step2Done = Boolean(deptChecks?.can_enable);
    const step3Done = Boolean(simNote[selectedDept]);
    const step4Done = Boolean(currentSwitch?.enabled || currentSwitch?.approved_by);
    const step5Done = Boolean(currentSwitch?.effective_from);
    const step6Done = true;
    return [step1Done, step2Done, step3Done, step4Done, step5Done, step6Done];
  })();

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="pricing-launch-page">
      <Notice tone="amber">
        <div data-testid="launch-wallet-isolation-notice">
          <strong>Strict billing isolation:</strong> Enabling or publishing a department switch here{' '}
          <strong>does NOT enable wallet auto-debits</strong> (<code className="mono text-xs">auto_debit_enabled</code>) or{' '}
          <strong>live billing</strong> (<code className="mono text-xs">live_billing_enabled</code>), and never alters{' '}
          <code className="mono text-xs">wallet_enabled</code>
          {walletEnabledFlag !== null ? ` (global wallet_enabled is ${walletEnabledFlag ? 'ON' : 'OFF'})` : ''}.
          Every department starts OFF and operates independently.
        </div>
      </Notice>

      {feedback && (
        <div data-testid="launch-feedback">
          <Notice tone={feedback.ok ? 'green' : 'red'}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{feedback.ok ? feedback.message : feedback.error}</span>
              {feedback.redirect && (
                <a href={feedback.redirect} className="btn btn-dark btn-sm">
                  Verify 2FA code to continue →
                </a>
              )}
            </div>
          </Notice>
        </div>
      )}

      {/* 10 Department Switch Cards (independent OFF/ON state) */}
      <section aria-labelledby="dept-switches-heading">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h2 id="dept-switches-heading" className="text-xl font-bold text-ink">
              Departments (all independent · default OFF)
            </h2>
            <p className="text-sm text-muted">
              Select a department to inspect its 6 launch steps, dependencies, and maker-checker switch controls.
            </p>
          </div>
          <div className="text-sm font-semibold text-ink" data-testid="launch-enabled-summary">
            Enabled: {switches.filter((s) => s.enabled).length} / {switches.length}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" data-testid="launch-dept-grid">
          {switches.map((sw) => {
            const meta = DEPARTMENT_META[sw.department];
            const chk = liveChecks[sw.department];
            const hasPending = requests.some((r) => r.department === sw.department && r.status === 'pending_approval');
            const isSelected = selectedDept === sw.department;
            return (
              <button
                key={sw.department}
                type="button"
                onClick={() => selectDepartment(sw.department)}
                data-testid={`launch-dept-card-${sw.department}`}
                aria-pressed={isSelected}
                className={cn(
                  'card text-left p-4 transition-colors cursor-pointer',
                  isSelected ? 'border-coral ring-2 ring-coral/25 bg-tint-2' : 'hover:border-line-strong',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="mono text-xs font-bold rounded bg-fill px-2 py-0.5 text-ink">
                    {sw.department}
                  </span>
                  <StatusBadge
                    status={sw.enabled ? 'active' : 'off'}
                    label={sw.enabled ? 'ON' : 'OFF'}
                    tone={sw.enabled ? 'green' : 'gray'}
                  />
                </div>
                <div className="mt-2 font-bold text-[15px] text-ink">{meta.name}</div>
                <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                  <span className={cn('rounded px-1.5 py-0.5 font-semibold', sw.published ? 'bg-ok-bg text-ok' : 'bg-pearl border border-line text-muted')}>
                    {sw.published ? 'Published' : 'Unpublished'}
                  </span>
                  {chk ? (
                    <span className={cn('rounded px-1.5 py-0.5 font-semibold', chk.blocking_count > 0 ? 'bg-bad-bg text-bad' : 'bg-ok-bg text-ok')}>
                      {chk.blocking_count} blockers
                    </span>
                  ) : (
                    <span className="rounded px-1.5 py-0.5 font-semibold bg-pearl border border-line text-muted">
                      Select to check
                    </span>
                  )}
                </div>
                <div className="mt-2 text-[11px] text-muted">
                  Auto-debit: {sw.auto_debit_enabled ? 'ON' : 'OFF'} · Live billing: {sw.live_billing_enabled ? 'ON' : 'OFF'}
                </div>
                {hasPending && (
                  <div className="mt-1.5 text-[11px] font-bold text-coral-text">Pending switch request</div>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* Selected Department Launch Wizard */}
      <Card
        title={
          <span className="flex flex-wrap items-center gap-2.5">
            <span className="mono text-sm rounded bg-ink text-white px-2.5 py-0.5">{selectedDept}</span>
            <span>{deptMeta.name} — Launch Wizard</span>
            <StatusBadge
              status={currentSwitch?.enabled ? 'active' : 'off'}
              label={`Switch: ${currentSwitch?.enabled ? 'ON' : 'OFF'}`}
              tone={currentSwitch?.enabled ? 'green' : 'gray'}
            />
            <StatusBadge
              status={currentSwitch?.published ? 'published' : 'off'}
              label={currentSwitch?.published ? 'Published' : 'Unpublished'}
              tone={currentSwitch?.published ? 'blue' : 'gray'}
            />
          </span>
        }
      >
        <div data-testid="launch-wizard-panel" className="px-6 pb-6 flex flex-col gap-6">
          <p className="text-sm text-muted -mt-1">{deptMeta.summary}</p>

          {/* 6-step pipeline */}
          <ol
            aria-label="Department launch wizard steps"
            data-testid="launch-steps-bar"
            className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-6"
          >
            {LAUNCH_STEPS.map((st, idx) => {
              const done = stepStates[idx];
              return (
                <li
                  key={st.id}
                  className={cn(
                    'rounded-[12px] border p-3 text-xs',
                    done ? 'border-ok-line bg-ok-soft' : 'border-line bg-pearl',
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span className={cn('step-pill', done ? 'is-done' : idx === 1 && !done ? 'is-current' : '')}>
                      {st.number}. {st.title}
                    </span>
                  </div>
                  <p className="mt-2 text-muted leading-snug">{st.detail}</p>
                </li>
              );
            })}
          </ol>

          {/* Step 1 + Step 2: Configure & Validate */}
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-[14px] border border-line p-5 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h3 className="text-base font-bold text-ink">Step 1 · Configure rates &amp; gaps</h3>
                <div className="flex flex-wrap gap-3">
                  <Link href={`/admin/pricing/readiness?dept=${selectedDept}`} className="inline-flex min-h-8 items-center text-xs font-semibold text-coral-text underline">
                    Readiness ({selectedDept}) →
                  </Link>
                  <Link href={deptMeta.primaryHref} className="inline-flex min-h-8 items-center text-xs font-semibold text-coral-text underline">
                    {deptMeta.primaryLabel} →
                  </Link>
                </div>
              </div>
              {deptReadiness ? (
                <dl className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-sm">
                  <div className="rounded bg-pearl p-2.5">
                    <dt className="text-xs text-muted">Total items</dt>
                    <dd className="font-bold mono text-lg text-ink">{deptReadiness.total_items}</dd>
                  </div>
                  <div className="rounded bg-pearl p-2.5">
                    <dt className="text-xs text-muted">Configured</dt>
                    <dd className="font-bold mono text-lg text-ok">{deptReadiness.configured}</dd>
                  </div>
                  <div className="rounded bg-pearl p-2.5">
                    <dt className="text-xs text-muted">UNSET (NULL)</dt>
                    <dd className="font-bold mono text-lg text-warn">{deptReadiness.unconfigured}</dd>
                  </div>
                  <div className="rounded bg-pearl p-2.5">
                    <dt className="text-xs text-muted">FREE (0)</dt>
                    <dd className="font-bold mono text-lg text-ok">{deptReadiness.explicitly_free}</dd>
                  </div>
                  <div className="rounded bg-pearl p-2.5">
                    <dt className="text-xs text-muted">Quote required</dt>
                    <dd className="font-bold mono text-lg text-coral-text">{deptReadiness.quote_required}</dd>
                  </div>
                  <div className="rounded bg-pearl p-2.5">
                    <dt className="text-xs text-muted">Launch blockers</dt>
                    <dd className="font-bold mono text-lg text-bad">{deptReadiness.commercial_launch_blockers}</dd>
                  </div>
                </dl>
              ) : (
                <EmptyState title="Readiness data unavailable" />
              )}
            </div>

            {/* Step 2 + Step 3: Launch Checks + Simulate */}
            <div className="rounded-[14px] border border-line p-5 bg-white" data-testid="launch-checks-panel">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h3 className="text-base font-bold text-ink">Step 2 &amp; 3 · Validate &amp; Simulate</h3>
                <button
                  type="button"
                  disabled={pending}
                  onClick={handleSimulatePreflight}
                  data-testid="launch-run-checks"
                  className="btn btn-ghost btn-sm"
                >
                  {pending ? 'Running…' : 'Re-run launch checks & simulate'}
                </button>
              </div>
              {deptChecks ? (
                <>
                  <div className="flex flex-wrap items-center gap-2 mb-3">
                    <StatusBadge
                      status={deptChecks.can_enable ? 'active' : 'failed'}
                      label={deptChecks.can_enable ? 'Ready to enable (0 blockers)' : `Blocked (${deptChecks.blocking_count} blocking)`}
                      tone={deptChecks.can_enable ? 'green' : 'red'}
                    />
                    <span className="text-xs text-muted">
                      Warnings: <strong className="mono">{deptChecks.warning_count}</strong>
                    </span>
                  </div>
                  {simNote[selectedDept] && (
                    <div className="mb-3 rounded-[10px] border border-line bg-tint-2 px-3 py-2 text-xs text-ink" data-testid="launch-sim-result">
                      {simNote[selectedDept]}
                    </div>
                  )}
                  {deptChecks.findings.length === 0 ? (
                    <Notice tone="green">All launch dependency and registry checks pass for {selectedDept}.</Notice>
                  ) : (
                    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`Launch check findings for ${selectedDept}`}>
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr>
                            <th scope="col" className="th">Check code</th>
                            <th scope="col" className="th">Severity</th>
                            <th scope="col" className="th">Count</th>
                          </tr>
                        </thead>
                        <tbody>
                          {deptChecks.findings.map((f) => (
                            <tr key={f.code}>
                              <td className="td">
                                <div className="mono font-semibold text-ink">{f.code}</div>
                                <div className="text-muted">{LAUNCH_FINDING_LABELS[f.code] ?? f.code}</div>
                              </td>
                              <td className="td">
                                <StatusBadge
                                  status={f.blocking ? 'failed' : 'pending'}
                                  label={f.blocking ? 'Blocking' : 'Warning'}
                                  tone={f.blocking ? 'red' : 'amber'}
                                />
                              </td>
                              <td className="td mono font-bold tabular-nums">{f.count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              ) : (
                <EmptyState title="No check results" />
              )}
            </div>
          </div>

          {/* Step 4 & 5: Maker-Checker Proposal / Approval + Effective Date */}
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-[14px] border border-line p-5 bg-white" data-testid="launch-propose-panel">
              <h3 className="text-base font-bold text-ink mb-1">Step 4 &amp; 5 · Propose Switch Change &amp; Effective Date</h3>
              <p className="text-xs text-muted mb-4">
                Requires <code className="mono">pricing:propose</code> (or <code className="mono">pricing:approve</code>) + fresh 2FA step-up.
                Enabling a department NEVER flips <code className="mono">auto_debit_enabled</code> or <code className="mono">live_billing_enabled</code>.
              </p>

              {!canPropose && !canApprove ? (
                <Notice tone="blue">View-only access: proposing or approving department switches requires Pricing propose/approve permission.</Notice>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fd = new FormData(e.currentTarget);
                    fd.set('department', selectedDept);
                    fd.set('enabled', propEnabled ? 'true' : 'false');
                    fd.set('published', propPublished ? 'true' : 'false');
                    runAction(() => proposeDeptSwitchAction(fd));
                  }}
                  className="grid gap-3"
                >
                  <div className="flex flex-wrap gap-4">
                    <label className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
                      <input
                        type="checkbox"
                        checked={propEnabled}
                        onChange={(e) => setPropEnabled(e.target.checked)}
                        data-testid="launch-propose-enabled"
                      />
                      Target enabled (ON)
                    </label>
                    <label className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
                      <input
                        type="checkbox"
                        checked={propPublished}
                        onChange={(e) => setPropPublished(e.target.checked)}
                        data-testid="launch-propose-published"
                      />
                      Target published (customer-visible where eligible)
                    </label>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="launch-eff-dt" className="label">Effective from (optional)</label>
                      <input
                        id="launch-eff-dt"
                        name="effective_local"
                        type="datetime-local"
                        value={propEffectiveLocal}
                        onChange={(e) => setPropEffectiveLocal(e.target.value)}
                        className="input"
                      />
                    </div>
                    <div>
                      <label htmlFor="launch-eff-tz" className="label">Timezone</label>
                      <select
                        id="launch-eff-tz"
                        name="effective_timezone"
                        value={propTimezone}
                        onChange={(e) => setPropTimezone(e.target.value)}
                        className="input"
                      >
                        {PRICING_TIMEZONES.map((tz) => (
                          <option key={tz} value={tz}>{tz}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="launch-propose-note" className="label">Proposal note</label>
                    <input
                      id="launch-propose-note"
                      name="note"
                      value={propNote}
                      onChange={(e) => setPropNote(e.target.value)}
                      placeholder="Reason or readiness reference"
                      className="input"
                      data-testid="launch-propose-note"
                    />
                  </div>
                  <div className="text-xs text-muted rounded bg-pearl px-3 py-2">
                    Billing safety lock: <strong className="text-ink">auto_debit_enabled = OFF</strong>,{' '}
                    <strong className="text-ink">live_billing_enabled = OFF</strong> (enforced by DB trigger).
                  </div>
                  <button
                    type="submit"
                    disabled={pending}
                    data-testid="launch-propose-submit"
                    className="btn btn-primary"
                  >
                    {pending ? 'Submitting…' : `Propose ${selectedDept} switch change`}
                  </button>
                </form>
              )}
            </div>

            {/* Pending Request Approval / Withdraw / Reject */}
            <div className="rounded-[14px] border border-line p-5 bg-white" data-testid="launch-approval-panel">
              <h3 className="text-base font-bold text-ink mb-2">Pending Approval &amp; Maker-Checker Decision</h3>

              {otherApprovers === 0 && (
                <div className="mb-3">
                  <Notice tone="amber">
                    No other active Pricing/Finance approver found besides you — admin owner override would be required to self-approve.
                  </Notice>
                </div>
              )}

              {!pendingReq ? (
                <div className="text-sm text-muted py-4">
                  No pending switch request for {selectedDept}.
                  {effZones && (
                    <div className="mt-3 rounded bg-pearl p-3 text-xs">
                      <div className="font-semibold text-ink mb-1">Current effective schedule</div>
                      <div>{effZones.utc}</div>
                      <div>{effZones.dubai} · {effZones.shanghai}</div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-4" data-testid="launch-pending-request">
                  <div className="rounded-[10px] border border-line bg-pearl p-3.5 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-ink">
                        Proposed by {pendingReq.proposer_name || 'Staff'}
                      </span>
                      <StatusBadge status="pending" label="Pending approval" tone="amber" />
                    </div>
                    <div className="mt-2 text-xs text-black">
                      Target state: <strong>Enabled = {pendingReq.target_enabled ? 'ON' : 'OFF'}</strong> ·{' '}
                      <strong>Published = {pendingReq.target_published ? 'Yes' : 'No'}</strong>
                    </div>
                    {pendingReq.note && <div className="mt-1 text-xs text-muted">Note: {pendingReq.note}</div>}
                    {pendingReq.effective_from && (
                      <div className="mt-1 text-xs text-muted">
                        Requested effective: {formatInTimeZones(pendingReq.effective_from)?.utc}
                      </div>
                    )}
                  </div>

                  {isProposerSelf && (
                    <Notice tone="amber">
                      <span data-testid="launch-maker-checker-warn">
                        You proposed this switch request. A second approver is required unless an admin uses audited owner override.
                      </span>
                    </Notice>
                  )}

                  {canApprove && (
                    <div className="flex flex-col gap-3 border-t border-line pt-3">
                      {isProposerSelf && isAdmin && (
                        <div className="rounded border border-warn-line bg-warn-bg/40 p-3 grid gap-2">
                          <label className="inline-flex items-center gap-2 text-xs font-bold text-ink">
                            <input
                              type="checkbox"
                              checked={ownerOverride}
                              onChange={(e) => setOwnerOverride(e.target.checked)}
                              data-testid="launch-owner-override-check"
                            />
                            Admin owner override (self-approval; audited)
                          </label>
                          {ownerOverride && (
                            <div>
                              <label htmlFor="launch-owner-ov-reason" className="label">Owner override reason (min 10 chars)</label>
                              <input
                                id="launch-owner-ov-reason"
                                value={overrideReason}
                                onChange={(e) => setOverrideReason(e.target.value)}
                                className="input"
                                placeholder="Why second approver is bypassed"
                                data-testid="launch-owner-override-reason"
                              />
                            </div>
                          )}
                        </div>
                      )}

                      {(deptChecks?.blocking_count ?? 0) > 0 && (propEnabled || pendingReq.target_enabled || pendingReq.target_published) && (
                        <div className="rounded border border-bad/30 bg-bad-bg/30 p-3 grid gap-2">
                          <div className="text-xs font-semibold text-bad">
                            {deptChecks?.blocking_count} blocking launch check(s) exist for {selectedDept}.
                            {!isAdmin && ' Approval is blocked until resolved.'}
                          </div>
                          {isAdmin && (
                            <>
                              <label className="inline-flex items-center gap-2 text-xs font-bold text-ink">
                                <input
                                  type="checkbox"
                                  checked={blockingOverride}
                                  onChange={(e) => setBlockingOverride(e.target.checked)}
                                  data-testid="launch-blocking-override-check"
                                />
                                Admin blocking-check override (audited)
                              </label>
                              {blockingOverride && (
                                <div>
                                  <label htmlFor="launch-blk-ov-reason" className="label">Blocking override reason (min 10 chars)</label>
                                  <input
                                    id="launch-blk-ov-reason"
                                    value={blockingReason}
                                    onChange={(e) => setBlockingReason(e.target.value)}
                                    className="input"
                                    placeholder="Audit reason for overriding blocking launch checks"
                                    data-testid="launch-blocking-override-reason"
                                  />
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={
                            pending ||
                            (isProposerSelf && (!isAdmin || !ownerOverride)) ||
                            ((deptChecks?.blocking_count ?? 0) > 0 && (pendingReq.target_enabled || pendingReq.target_published) && (!isAdmin || !blockingOverride))
                          }
                          onClick={() => {
                            const fd = new FormData();
                            fd.set('department', selectedDept);
                            fd.set('request_id', pendingReq.id);
                            fd.set('owner_override', ownerOverride ? 'true' : 'false');
                            fd.set('override_reason', overrideReason);
                            fd.set('blocking_override', blockingOverride ? 'true' : 'false');
                            fd.set('blocking_override_reason', blockingReason);
                            runAction(() => approveDeptSwitchAction(fd));
                          }}
                          data-testid="launch-approve-btn"
                          className="btn btn-primary btn-sm"
                        >
                          Approve switch
                        </button>
                      </div>

                      {/* Reject */}
                      <div className="grid gap-2 sm:grid-cols-[1fr_auto] items-end pt-2 border-t border-line">
                        <div>
                          <label htmlFor="launch-reject-reason" className="label">Rejection reason (min 3 chars)</label>
                          <input
                            id="launch-reject-reason"
                            value={rejectReason}
                            onChange={(e) => setRejectReason(e.target.value)}
                            className="input"
                            placeholder="Why this proposal is rejected"
                            data-testid="launch-reject-reason"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={pending || rejectReason.trim().length < 3}
                          onClick={() => {
                            const fd = new FormData();
                            fd.set('department', selectedDept);
                            fd.set('request_id', pendingReq.id);
                            fd.set('reason', rejectReason);
                            runAction(() => rejectDeptSwitchAction(fd));
                          }}
                          data-testid="launch-reject-btn"
                          className="btn btn-danger btn-sm"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  )}

                  {isProposerSelf && (canPropose || canApprove) && (
                    <div className="grid gap-2 sm:grid-cols-[1fr_auto] items-end pt-2 border-t border-line">
                      <div>
                        <label htmlFor="launch-withdraw-reason" className="label">Withdraw reason (optional)</label>
                        <input
                          id="launch-withdraw-reason"
                          value={withdrawReason}
                          onChange={(e) => setWithdrawReason(e.target.value)}
                          className="input"
                          placeholder="Reason for withdrawing"
                          data-testid="launch-withdraw-reason"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          const fd = new FormData();
                          fd.set('department', selectedDept);
                          fd.set('request_id', pendingReq.id);
                          fd.set('reason', withdrawReason);
                          runAction(() => withdrawDeptSwitchAction(fd));
                        }}
                        data-testid="launch-withdraw-btn"
                        className="btn btn-ghost btn-sm"
                      >
                        Withdraw proposal
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Step 6: Rollback Readiness */}
          <div className="rounded-[14px] border border-line p-5 bg-white" data-testid="launch-rollback-panel">
            <h3 className="text-base font-bold text-ink mb-1">Step 6 · Rollback Readiness (Instant OFF)</h3>
            <p className="text-xs text-muted mb-3">
              Rolling back flips <code className="mono">enabled = false</code> and <code className="mono">published = false</code> immediately for{' '}
              <strong>{selectedDept}</strong> without altering accepted quotes (<code className="mono">pricing_quote_freezes</code>) or ledger entries.
              Auto-debit and live billing remain OFF.
            </p>
            {canApprove ? (
              <div className="grid gap-3 sm:grid-cols-[1fr_auto] items-end">
                <div>
                  <label htmlFor="launch-rollback-reason" className="label">Rollback reason (min 10 chars)</label>
                  <input
                    id="launch-rollback-reason"
                    value={rollbackReason}
                    onChange={(e) => setRollbackReason(e.target.value)}
                    placeholder="Operational or verification reason to switch OFF"
                    className="input"
                    data-testid="launch-rollback-reason"
                  />
                </div>
                <button
                  type="button"
                  disabled={pending || rollbackReason.trim().length < 10}
                  onClick={() => {
                    const fd = new FormData();
                    fd.set('department', selectedDept);
                    fd.set('reason', rollbackReason);
                    runAction(() => rollbackDeptSwitchAction(fd));
                  }}
                  data-testid="launch-rollback-btn"
                  className="btn btn-danger btn-sm"
                >
                  Rollback {selectedDept} to OFF
                </button>
              </div>
            ) : (
              <Notice tone="blue">Rolling back a department switch requires Pricing approve permission + fresh 2FA step-up.</Notice>
            )}
          </div>

          {/* Request history */}
          <div>
            <h3 className="text-base font-bold text-ink mb-2">Recent switch requests ({selectedDept})</h3>
            {deptRequests.length === 0 ? (
              <p className="text-sm text-muted">No switch requests recorded yet for {selectedDept}.</p>
            ) : (
              <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`Switch request history for ${selectedDept}`}>
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr>
                      <th scope="col" className="th">Proposed</th>
                      <th scope="col" className="th">Target</th>
                      <th scope="col" className="th">Status</th>
                      <th scope="col" className="th">Approval / Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deptRequests.slice(0, 10).map((req) => (
                      <tr key={req.id}>
                        <td className="td">
                          <div className="font-semibold text-ink">{req.proposer_name || 'Staff'}</div>
                          <div className="text-muted">{formatInTimeZones(req.proposed_at)?.utc}</div>
                        </td>
                        <td className="td mono">
                          enabled={String(req.target_enabled)} · published={String(req.target_published)}
                        </td>
                        <td className="td">
                          <StatusBadge status={req.status} />
                        </td>
                        <td className="td">
                          {req.approval_kind && <div className="mono font-semibold">{req.approval_kind}</div>}
                          <div className="text-muted">
                            {req.reject_reason || req.blocking_override_reason || req.override_reason || req.note || '—'}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}
