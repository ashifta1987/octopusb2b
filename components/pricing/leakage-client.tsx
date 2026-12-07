'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Card, EmptyState, Notice, StatusBadge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { fmtDate } from '@/lib/format';
import {
  LEAKAGE_DEPARTMENTS,
  LEAKAGE_DETECTOR_KINDS,
  LEAKAGE_DETECTOR_META,
  evidenceRefLink,
  groupCheckedExclusions,
  leakageSeverityTone,
  leakageStatusTone,
  refundBypassLabel,
  type LeakageFindingRow,
  type LeakageRunRow,
  type LeakageSummaryResult,
  type RefundCapAuditPath,
} from '@/lib/pricing/leakage';
import {
  dismissRevenueLeakageFindingAction,
  runRevenueLeakageScanAction,
} from '@/app/admin/pricing/report-actions';
import type { PricingActionResult } from '@/app/admin/pricing/actions';

export interface LeakageFiltersState {
  kind: string;
  department: string;
  status: string;
  run: string;
  from: string;
  to: string;
}

export interface LeakageClientProps {
  summary: LeakageSummaryResult;
  runs: LeakageRunRow[];
  findings: LeakageFindingRow[];
  refundPaths: RefundCapAuditPath[];
  filters: LeakageFiltersState;
  canDismiss: boolean;
}

export function LeakageClient({
  summary,
  runs,
  findings,
  refundPaths,
  filters,
  canDismiss,
}: LeakageClientProps) {
  const router = useRouter();
  const [navPending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<PricingActionResult<unknown> | null>(null);

  const [scanFrom, setScanFrom] = useState('');
  const [scanTo, setScanTo] = useState('');

  const [draftFilters, setDraftFilters] = useState<LeakageFiltersState>(filters);
  const [selectedId, setSelectedId] = useState<string | null>(() => findings[0]?.id ?? null);
  const [dismissReason, setDismissReason] = useState('');

  const selectedFinding = useMemo(() => {
    if (!findings.length) return null;
    if (selectedId) {
      const hit = findings.find((f) => f.id === selectedId);
      if (hit) return hit;
    }
    return findings[0] ?? null;
  }, [findings, selectedId]);

  const applyUrlFilters = (next: Partial<LeakageFiltersState>) => {
    const merged = { ...draftFilters, ...next };
    setDraftFilters(merged);
    const sp = new URLSearchParams();
    if (merged.kind && merged.kind !== 'all') sp.set('kind', merged.kind);
    if (merged.department && merged.department !== 'all') sp.set('dept', merged.department);
    if (merged.status && merged.status !== 'all') sp.set('status', merged.status);
    if (merged.run && merged.run !== 'latest') sp.set('run', merged.run);
    if (merged.from) sp.set('from', merged.from);
    if (merged.to) sp.set('to', merged.to);
    const qs = sp.toString();
    startTransition(() => {
      router.push(qs ? `/admin/pricing/leakage?${qs}` : '/admin/pricing/leakage');
    });
  };

  const handleRunScan = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setBusy(true);
    try {
      const fd = new FormData();
      if (scanFrom) fd.set('from', scanFrom);
      if (scanTo) fd.set('to', scanTo);
      const res = await runRevenueLeakageScanAction(fd);
      setFeedback(res);
      if (res.ok && res.data?.run_id) {
        const sp = new URLSearchParams();
        sp.set('run', res.data.run_id);
        startTransition(() => router.push(`/admin/pricing/leakage?${sp.toString()}`));
      } else if (res.ok) {
        startTransition(() => router.refresh());
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDismiss = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFinding) return;
    setFeedback(null);
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set('finding_id', selectedFinding.id);
      fd.set('reason', dismissReason);
      const res = await dismissRevenueLeakageFindingAction(fd);
      setFeedback(res);
      if (res.ok) {
        setDismissReason('');
        startTransition(() => router.refresh());
      }
    } finally {
      setBusy(false);
    }
  };

  const groupedExclusions = selectedFinding
    ? groupCheckedExclusions(selectedFinding.exclusions_checked)
    : null;

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="pricing-leakage-page">
      {/* Zero-row non-auto-conversion & zero-amounts notices */}
      <div className="grid gap-3">
        <Notice tone="amber">
          <div data-testid="leakage-zero-review-notice">
            <strong>Existing zero rows reported as review — never auto-converted.</strong>{' '}
            Legacy zero-priced RFQs and service requests without trial, credit, or contractual inclusion surface under{' '}
            <code className="mono">incorrect_free_classification</code> with status <code className="mono">review</code> for staff review.
          </div>
        </Notice>
        <Notice tone="blue">
          <strong>Read-only detection · zero commercial amounts stored or displayed.</strong>{' '}
          All findings record references, counts, and checked exclusions only.
        </Notice>
      </div>

      {feedback && (
        <div data-testid="leakage-feedback">
          <Notice tone={feedback.ok ? 'green' : 'red'}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{feedback.ok ? feedback.message : feedback.error}</span>
              {feedback.redirect && (
                <a href={feedback.redirect} className="btn btn-dark btn-sm">
                  Verify 2FA code →
                </a>
              )}
            </div>
          </Notice>
        </div>
      )}

      {/* Run Leakage Scan Bar */}
      <Card title="Run revenue leakage scan" className="min-w-0 overflow-hidden">
        <form
          onSubmit={handleRunScan}
          className="px-6 pb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto] items-end"
          data-testid="leakage-scan-form"
        >
          <div className="min-w-0">
            <label htmlFor="scan-from" className="label">Window start (optional)</label>
            <input
              id="scan-from"
              type="date"
              value={scanFrom}
              onChange={(e) => setScanFrom(e.target.value)}
              className="input w-full"
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="scan-to" className="label">Window end (optional)</label>
            <input
              id="scan-to"
              type="date"
              value={scanTo}
              onChange={(e) => setScanTo(e.target.value)}
              className="input w-full"
            />
          </div>
          <button
            type="submit"
            disabled={busy || navPending}
            data-testid="leakage-run-scan-btn"
            className="btn btn-primary"
          >
            {busy ? 'Scanning…' : 'Run leakage scan'}
          </button>
        </form>
      </Card>

      {/* Clickable Summary Tiles per Detector Kind */}
      <Card
        title={
          <span>
            Detector summary{' '}
            <span className="text-sm font-normal text-muted">
              ({summary.run_id ? `Run ${summary.run_id.slice(0, 8)} · ${summary.status} · ${summary.total} finding(s)` : 'No scan runs yet'})
            </span>
          </span>
        }
        action={
          filters.kind !== 'all' ? (
            <button
              type="button"
              onClick={() => applyUrlFilters({ kind: 'all' })}
              className="btn btn-ghost btn-sm"
              data-testid="leakage-clear-kind"
            >
              Show all kinds
            </button>
          ) : undefined
        }
      >
        <div
          className="px-6 pb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          data-testid="leakage-summary-tiles"
        >
          {LEAKAGE_DETECTOR_KINDS.map((kind) => {
            const meta = LEAKAGE_DETECTOR_META[kind];
            const count = Number(summary.by_kind?.[kind] ?? 0);
            const active = filters.kind === kind;
            return (
              <button
                key={kind}
                type="button"
                onClick={() => applyUrlFilters({ kind: active ? 'all' : kind })}
                data-testid={`leakage-tile-${kind}`}
                aria-pressed={active}
                className={cn(
                  'rounded-[12px] border p-4 text-left transition flex flex-col justify-between gap-2',
                  active
                    ? 'border-ink bg-tint-2 ring-2 ring-ink/20'
                    : count > 0
                      ? 'border-warn-line bg-warn-bg/40 hover:border-coral'
                      : 'border-line bg-pearl hover:border-coral',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-bold text-ink">{meta.label}</span>
                  <span className="mono text-lg font-extrabold text-ink tabular-nums">{count}</span>
                </div>
                <p className="m-0 text-[11px] text-muted leading-snug">{meta.description}</p>
              </button>
            );
          })}
        </div>
      </Card>

      {/* Filter Bar */}
      <Card title="Filter findings" className="min-w-0 overflow-hidden">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            applyUrlFilters(draftFilters);
          }}
          className="px-6 pb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-6 items-end"
          data-testid="leakage-filters-form"
        >
          <div className="min-w-0">
            <label htmlFor="lf-kind" className="label">Detector kind</label>
            <select
              id="lf-kind"
              value={draftFilters.kind}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, kind: e.target.value }))}
              className="input w-full"
              data-testid="leakage-filter-kind"
            >
              <option value="all">All kinds (11)</option>
              {LEAKAGE_DETECTOR_KINDS.map((k) => (
                <option key={k} value={k}>
                  {LEAKAGE_DETECTOR_META[k].label}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="lf-dept" className="label">Department</label>
            <select
              id="lf-dept"
              value={draftFilters.department}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, department: e.target.value }))}
              className="input w-full"
              data-testid="leakage-filter-dept"
            >
              <option value="all">All departments</option>
              {LEAKAGE_DEPARTMENTS.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="lf-status" className="label">Status</label>
            <select
              id="lf-status"
              value={draftFilters.status}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, status: e.target.value }))}
              className="input w-full"
              data-testid="leakage-filter-status"
            >
              <option value="all">All statuses</option>
              <option value="open">Open</option>
              <option value="review">Review (zero rows)</option>
              <option value="dismissed">Dismissed</option>
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="lf-run" className="label">Scan run</label>
            <select
              id="lf-run"
              value={draftFilters.run}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, run: e.target.value }))}
              className="input w-full"
              data-testid="leakage-filter-run"
            >
              <option value="latest">Latest run</option>
              <option value="all">All runs</option>
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {fmtDate(r.run_at, true)} ({r.finding_count})
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="lf-from" className="label">Occurred from</label>
            <input
              id="lf-from"
              type="date"
              value={draftFilters.from}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, from: e.target.value }))}
              className="input w-full"
              data-testid="leakage-filter-from"
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="lf-to" className="label">Occurred to</label>
            <input
              id="lf-to"
              type="date"
              value={draftFilters.to}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, to: e.target.value }))}
              className="input w-full"
              data-testid="leakage-filter-to"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-6 flex flex-wrap gap-2">
            <button type="submit" disabled={navPending} data-testid="leakage-apply-filters" className="btn btn-dark btn-sm">
              Apply filters
            </button>
            <button
              type="button"
              onClick={() =>
                applyUrlFilters({
                  kind: 'all',
                  department: 'all',
                  status: 'all',
                  run: 'latest',
                  from: '',
                  to: '',
                })
              }
              data-testid="leakage-reset-filters"
              className="btn btn-ghost btn-sm"
            >
              Reset filters
            </button>
          </div>
        </form>
      </Card>

      {/* Findings List + Finding Detail Split */}
      <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] items-start">
        <Card title={`Findings (${findings.length})`} className="min-w-0 overflow-hidden">
          <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Revenue leakage findings">
            <table className="w-full border-collapse" data-testid="leakage-findings-table">
              <thead>
                <tr>
                  <th scope="col" className="th">Detector / Dept</th>
                  <th scope="col" className="th">Severity</th>
                  <th scope="col" className="th">Status</th>
                  <th scope="col" className="th">Reference &amp; summary</th>
                  <th scope="col" className="th">Action</th>
                </tr>
              </thead>
              <tbody>
                {findings.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <EmptyState
                        title="No leakage findings in this view"
                        body="Run a leakage scan above or adjust kind, department, status, date, or run filters."
                      />
                    </td>
                  </tr>
                ) : (
                  findings.map((f) => {
                    const isSel = selectedFinding?.id === f.id;
                    const meta = LEAKAGE_DETECTOR_META[f.kind as keyof typeof LEAKAGE_DETECTOR_META];
                    return (
                      <tr
                        key={f.id}
                        data-testid={`leakage-finding-row-${f.id}`}
                        className={isSel ? 'bg-tint-2' : undefined}
                      >
                        <td className="td">
                          <div className="font-bold text-xs text-ink">{meta?.shortLabel ?? f.kind}</div>
                          <div className="mono text-[11px] text-muted">{f.department} · {fmtDate(f.occurred_at, true)}</div>
                        </td>
                        <td className="td">
                          <StatusBadge status={String(f.severity)} tone={leakageSeverityTone(String(f.severity))} />
                        </td>
                        <td className="td">
                          <StatusBadge status={String(f.status)} tone={leakageStatusTone(String(f.status))} />
                        </td>
                        <td className="td">
                          <div className="mono text-[11px] text-ink">{f.ref_type}:{f.ref_id.slice(0, 12)}</div>
                          <div className="text-xs text-muted max-w-[260px]">{f.summary}</div>
                        </td>
                        <td className="td">
                          <button
                            type="button"
                            onClick={() => setSelectedId(f.id)}
                            data-testid={`leakage-inspect-${f.id}`}
                            className={cn('btn btn-sm', isSel ? 'btn-dark' : 'btn-ghost')}
                          >
                            {isSel ? 'Selected' : 'Inspect'}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>

        {/* Finding Detail Panel */}
        <Card
          title="Finding detail & checked exclusions"
          className="min-w-0 overflow-hidden"
        >
          <div className="px-6 pb-6" data-testid="leakage-finding-detail">
            {!selectedFinding ? (
              <EmptyState
                title="No finding selected"
                body="Select any finding row to inspect evidence references, exclusions checked, and audited dismissal."
              />
            ) : (
              <div className="flex flex-col gap-5">
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-[12px] border border-line bg-pearl p-4 text-xs">
                  <div>
                    <dt className="text-muted">Detector kind</dt>
                    <dd className="mt-0.5 font-bold text-ink">{selectedFinding.kind}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Department</dt>
                    <dd className="mt-0.5 font-bold text-ink">{selectedFinding.department}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Status</dt>
                    <dd className="mt-0.5">
                      <StatusBadge status={selectedFinding.status} tone={leakageStatusTone(selectedFinding.status)} />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Severity</dt>
                    <dd className="mt-0.5">
                      <StatusBadge status={selectedFinding.severity} tone={leakageSeverityTone(selectedFinding.severity)} />
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-muted">Reference</dt>
                    <dd className="mt-0.5 mono text-ink break-all">
                      {selectedFinding.ref_type} · {selectedFinding.ref_id}
                      {selectedFinding.org_name ? ` · ${selectedFinding.org_name}` : ''}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-muted">Summary (zero amounts)</dt>
                    <dd className="mt-0.5 text-ink">{selectedFinding.summary}</dd>
                  </div>
                </dl>

                {/* Evidence Refs */}
                <section aria-labelledby="ev-refs-h" data-testid="leakage-evidence-refs">
                  <h3 id="ev-refs-h" className="text-sm font-bold text-ink mb-2">
                    Evidence references ({selectedFinding.evidence_refs?.length ?? 0})
                  </h3>
                  {!selectedFinding.evidence_refs?.length ? (
                    <p className="text-xs text-muted m-0">No extra evidence references recorded.</p>
                  ) : (
                    <ul className="m-0 p-0 list-none flex flex-col gap-2">
                      {selectedFinding.evidence_refs.map((ev, idx) => {
                        const link = evidenceRefLink(ev);
                        return (
                          <li
                            key={idx}
                            className="rounded-[10px] border border-line bg-white px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
                          >
                            <div className="mono text-ink break-all">
                              {Object.entries(ev)
                                .map(([k, v]) => `${k}=${String(v)}`)
                                .join(' · ')}
                            </div>
                            {link && (
                              <Link href={link.href} className="text-xs font-bold text-coral-text underline shrink-0">
                                {link.label} →
                              </Link>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                {/* Exclusions Checked (Shown Distinctly) */}
                {groupedExclusions && (
                  <section aria-labelledby="excl-h" data-testid="leakage-exclusions-checked">
                    <h3 id="excl-h" className="text-sm font-bold text-ink mb-2">
                      Exclusions checked prior to flagging
                    </h3>
                    <div className="grid gap-3">
                      <div className="rounded-[10px] border border-ok/30 bg-ok-bg/40 p-3" data-testid="excl-group-free">
                        <div className="text-xs font-extrabold text-ok uppercase tracking-wide">
                          1. Legitimately FREE / Trial / Credit
                        </div>
                        {groupedExclusions.legitimatelyFree.length === 0 ? (
                          <p className="text-xs text-muted m-0 mt-1">Not applicable for this detector.</p>
                        ) : (
                          <ul className="m-0 mt-1.5 pl-4 text-xs text-ink flex flex-col gap-1">
                            {groupedExclusions.legitimatelyFree.map((ex) => (
                              <li key={ex.code}>
                                <strong>{ex.label}</strong> (<code className="mono">{ex.code}</code>) — {ex.detail}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <div className="rounded-[10px] border border-coral-text/30 bg-tint p-3" data-testid="excl-group-credit">
                        <div className="text-xs font-extrabold text-coral-text uppercase tracking-wide">
                          2. Approved Credit Terms
                        </div>
                        {groupedExclusions.approvedCredit.length === 0 ? (
                          <p className="text-xs text-muted m-0 mt-1">Not applicable for this detector.</p>
                        ) : (
                          <ul className="m-0 mt-1.5 pl-4 text-xs text-ink flex flex-col gap-1">
                            {groupedExclusions.approvedCredit.map((ex) => (
                              <li key={ex.code}>
                                <strong>{ex.label}</strong> (<code className="mono">{ex.code}</code>) — {ex.detail}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <div className="rounded-[10px] border border-line bg-pearl p-3" data-testid="excl-group-contract">
                        <div className="text-xs font-extrabold text-ink uppercase tracking-wide">
                          3. Contractual Inclusion &amp; Fulfilment Exclusions
                        </div>
                        {groupedExclusions.contractualInclusion.length === 0 &&
                        groupedExclusions.otherExclusions.length === 0 ? (
                          <p className="text-xs text-muted m-0 mt-1">None checked.</p>
                        ) : (
                          <ul className="m-0 mt-1.5 pl-4 text-xs text-ink flex flex-col gap-1">
                            {[...groupedExclusions.contractualInclusion, ...groupedExclusions.otherExclusions].map((ex) => (
                              <li key={ex.code}>
                                <strong>{ex.label}</strong> (<code className="mono">{ex.code}</code>) — {ex.detail}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  </section>
                )}

                {/* Dismiss with Reason (Audited) */}
                {selectedFinding.status === 'dismissed' ? (
                  <Notice tone="green">
                    <div data-testid="leakage-dismissed-info">
                      <strong>Dismissed (audited):</strong> {selectedFinding.dismiss_reason}
                      <div className="text-xs mt-1">
                        By {selectedFinding.dismissed_by_name ?? 'Staff'} on{' '}
                        {fmtDate(selectedFinding.dismissed_at, true)} — finding row preserved permanently.
                      </div>
                    </div>
                  </Notice>
                ) : canDismiss ? (
                  <form
                    onSubmit={handleDismiss}
                    className="rounded-[12px] border border-line p-4 flex flex-col gap-3"
                    data-testid="leakage-dismiss-form"
                  >
                    <h3 className="text-sm font-bold text-ink m-0">Dismiss finding (audited)</h3>
                    <p className="text-xs text-muted m-0">
                      Dismissal preserves the immutable finding row and writes <code className="mono">pricing.leakage_finding_dismissed</code> to <code className="mono">audit_log</code>.
                    </p>
                    <div>
                      <label htmlFor="dismiss-reason-input" className="label">Dismissal reason (min 5 characters)</label>
                      <input
                        id="dismiss-reason-input"
                        value={dismissReason}
                        onChange={(e) => setDismissReason(e.target.value)}
                        minLength={5}
                        required
                        placeholder="Explain why this finding is verified or excluded"
                        className="input w-full"
                        data-testid="leakage-dismiss-reason"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy || dismissReason.trim().length < 5}
                      data-testid="leakage-dismiss-submit"
                      className="btn btn-dark btn-sm self-start"
                    >
                      {busy ? 'Dismissing…' : 'Dismiss finding'}
                    </button>
                  </form>
                ) : (
                  <Notice tone="blue">View-only: Pricing/Finance edit or approval permission required to dismiss findings.</Notice>
                )}
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Run History */}
      <Card title={`Scan run history (${runs.length})`} className="min-w-0 overflow-hidden">
        <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Leakage scan run history">
          <table className="w-full border-collapse" data-testid="leakage-runs-table">
            <thead>
              <tr>
                <th scope="col" className="th">Run at</th>
                <th scope="col" className="th">Trigger</th>
                <th scope="col" className="th">Status</th>
                <th scope="col" className="th">Findings</th>
                <th scope="col" className="th">Department counts</th>
                <th scope="col" className="th">Action</th>
              </tr>
            </thead>
            <tbody>
              {runs.length === 0 ? (
                <tr>
                  <td colSpan={6}>
                    <EmptyState
                      title="No leakage scan runs recorded yet"
                      body="Click Run leakage scan above to execute the read-only detector suite."
                    />
                  </td>
                </tr>
              ) : (
                runs.map((r) => (
                  <tr key={r.id} data-testid={`leakage-run-row-${r.id}`}>
                    <td className="td text-xs mono">{fmtDate(r.run_at, true)}</td>
                    <td className="td text-xs">{r.trigger_source}</td>
                    <td className="td">
                      <StatusBadge
                        status={r.status}
                        tone={r.status === 'clean' ? 'green' : 'amber'}
                      />
                    </td>
                    <td className="td mono font-bold">{r.finding_count}</td>
                    <td className="td text-xs mono">
                      {Object.keys(r.counts_by_department ?? {}).length
                        ? Object.entries(r.counts_by_department)
                            .map(([d, c]) => `${d}:${c}`)
                            .join(', ')
                        : '—'}
                    </td>
                    <td className="td">
                      <button
                        type="button"
                        onClick={() => applyUrlFilters({ run: r.id })}
                        className={cn('btn btn-sm', filters.run === r.id ? 'btn-dark' : 'btn-ghost')}
                      >
                        Inspect run
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Refund Cap Protection Audit (M335) */}
      <Card
        title={`Refund cap enforcement audit (${refundPaths.length} paths)`}
        className="min-w-0 overflow-hidden"
      >
        <p className="px-6 -mt-1 pb-3 text-xs text-muted">
          Live status from <code className="mono">pricing_refund_cap_audit()</code> showing completed + pending refund cap enforcement across all 14 paths.
        </p>
        <div className="overflow-x-auto max-w-full" tabIndex={0} role="region" aria-label="Refund cap protection audit">
          <table className="w-full border-collapse" data-testid="leakage-refund-cap-audit">
            <thead>
              <tr>
                <th scope="col" className="th">Refund path</th>
                <th scope="col" className="th">Uses refund_event</th>
                <th scope="col" className="th">Completed + pending cap</th>
                <th scope="col" className="th">Bypass / protection status</th>
              </tr>
            </thead>
            <tbody>
              {refundPaths.map((rp) => {
                const info = refundBypassLabel(rp.bypass_status);
                return (
                  <tr key={rp.path}>
                    <td className="td mono text-xs font-semibold text-ink">{rp.path}</td>
                    <td className="td text-xs">{rp.uses_refund_event ? 'Yes' : 'Direct'}</td>
                    <td className="td text-xs font-semibold text-ok">
                      {rp.enforces_completed_plus_pending_cap ? 'Enforced' : 'Unprotected'}
                    </td>
                    <td className="td">
                      <StatusBadge status={rp.bypass_status} label={info.label} tone={info.tone} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
