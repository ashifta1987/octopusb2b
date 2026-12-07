'use client';

import { useState } from 'react';
import { Card, EmptyState, Notice, StatusBadge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { PRICING_RATE_STATUSES, type PricingVersionImpact } from '@/lib/pricing/types';
import {
  COMMERCIAL_RULE_FIELDS,
  PRICING_TIMEZONES,
  analyzeVersionMissingRates,
  extractCommercialKeys,
  formatFieldValueLabel,
  formatInTimeZones,
  versionStatusTone,
  type VersionDiffResult,
  type VersionEventRow,
  type VersionRecord,
} from '@/lib/pricing/versions';
import {
  activatePricingVersionAction,
  approvePricingVersionAction,
  cancelPricingVersionAction,
  copyPricingVersionAction,
  diffPricingVersionsAction,
  inspectPricingVersionAction,
  publishPricingVersionAction,
  rejectPricingVersionAction,
  rollbackPricingVersionAction,
  schedulePricingVersionAction,
  submitPricingVersionAction,
  updatePricingDraftAction,
  withdrawPricingVersionAction,
  type PricingActionResult,
} from '@/app/admin/pricing/actions';

export type VersionRowWithTable = VersionRecord & { table_name: string };

interface VersionDetailPanelProps {
  selectedVersion: VersionRowWithTable | null;
  sameTableVersions: VersionRowWithTable[];
  actorNames: Record<string, string>;
  meId: string;
  isAdmin: boolean;
  canPropose: boolean;
  canApprove: boolean;
  canPublish: boolean;
  pending: boolean;
  onRunAction: (
    fn: () => Promise<PricingActionResult<unknown>>,
    onSuccess?: (res: PricingActionResult<unknown>) => void,
  ) => void;
  onSelectKey: (key: string) => void;
}

function buildInitialEdits(v: VersionRowWithTable | null): Record<string, string> {
  if (!v) return {};
  const next: Record<string, string> = {};
  for (const k of extractCommercialKeys(v, v.table_name)) {
    const val = v[k];
    if (typeof val === 'boolean') next[k] = val ? 'true' : 'false';
    else if (val === null || val === undefined) next[k] = '';
    else if (typeof val === 'object') next[k] = JSON.stringify(val);
    else next[k] = String(val);
  }
  return next;
}

export function VersionDetailPanel({
  selectedVersion,
  sameTableVersions,
  actorNames,
  meId,
  isAdmin,
  canPropose,
  canApprove,
  canPublish,
  pending: parentPending,
  onRunAction,
  onSelectKey,
}: VersionDetailPanelProps) {
  const [localPending, setLocalPending] = useState(false);
  const pending = parentPending || localPending;
  const [activeTab, setActiveTab] = useState<'overview' | 'timeline' | 'diff' | 'impact'>('overview');

  const [inspectData, setInspectData] = useState<{ impact: PricingVersionImpact; events: VersionEventRow[] } | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const defaultOther = selectedVersion
    ? (
        sameTableVersions.find(
          (v) => v.id !== selectedVersion.id && (v.scope_key ?? 'default') === (selectedVersion.scope_key ?? 'default'),
        )?.id ??
        sameTableVersions.find((v) => v.id !== selectedVersion.id)?.id ??
        selectedVersion.id
      )
    : '';
  const [diffFromId, setDiffFromId] = useState<string>(defaultOther);
  const [diffToId, setDiffToId] = useState<string>(selectedVersion?.id ?? '');
  const [diffResult, setDiffResult] = useState<VersionDiffResult | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);

  const [draftNote, setDraftNote] = useState<string>(() => String(selectedVersion?.note ?? ''));
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>(() => buildInitialEdits(selectedVersion));
  const [draftExtraJson, setDraftExtraJson] = useState<string>('');

  const [actionNote, setActionNote] = useState<string>('');
  const [approveMode, setApproveMode] = useState<'approve_only' | 'activate_now' | 'schedule'>('approve_only');
  const [schedLocal, setSchedLocal] = useState<string>('');
  const [schedTz, setSchedTz] = useState<string>(() => String(selectedVersion?.effective_timezone ?? 'UTC') || 'UTC');
  const [ownerOverride, setOwnerOverride] = useState<boolean>(false);
  const [overrideReason, setOverrideReason] = useState<string>('');
  const [rejectReason, setRejectReason] = useState<string>('');
  const [cancelReason, setCancelReason] = useState<string>('');
  const [rollbackReason, setRollbackReason] = useState<string>('');
  const [rollbackSchedLocal, setRollbackSchedLocal] = useState<string>('');
  const [rollbackSchedTz, setRollbackSchedTz] = useState<string>('UTC');

  const loadInspection = async (tbl: string, id: string) => {
    setInspectError(null);
    setLocalPending(true);
    try {
      const res = await inspectPricingVersionAction(tbl, id);
      if (res.ok && res.data) setInspectData(res.data);
      else setInspectError(res.error ?? 'Could not inspect version.');
    } finally {
      setLocalPending(false);
    }
  };

  const handleTabSelect = (tabKey: 'overview' | 'timeline' | 'diff' | 'impact') => {
    setActiveTab(tabKey);
    if (selectedVersion && (tabKey === 'timeline' || tabKey === 'impact') && !inspectData) {
      void loadInspection(selectedVersion.table_name, selectedVersion.id);
    }
  };

  const runDiff = async () => {
    if (!selectedVersion || !diffFromId || !diffToId) return;
    setDiffError(null);
    setLocalPending(true);
    try {
      const res = await diffPricingVersionsAction(selectedVersion.table_name, diffFromId, diffToId);
      if (res.ok && res.data) setDiffResult(res.data);
      else setDiffError(res.error ?? 'Could not compare versions.');
    } finally {
      setLocalPending(false);
    }
  };

  const selectedAnalysis = selectedVersion ? analyzeVersionMissingRates(selectedVersion) : null;
  const selectedIsSelf = selectedVersion ? selectedVersion.proposed_by === meId : false;
  const selectedEff = selectedVersion ? formatInTimeZones(selectedVersion.effective_from, selectedVersion.effective_timezone) : null;

  return (
    <Card
      className="min-w-0 overflow-hidden"
      title={
        selectedVersion ? (
          <span className="break-all">
            {selectedVersion.table_name} · {selectedVersion.scope_key ?? 'default'} · v{selectedVersion.version}
          </span>
        ) : (
          'Version details'
        )
      }
    >
      <div data-testid="version-detail-panel" className="min-w-0">
      {!selectedVersion ? (
        <div className="px-6 pb-6">
          <EmptyState
            title="Select a version"
            body="Choose a version from the table to view details, timeline, diff, impact, and lifecycle actions."
          />
        </div>
      ) : (
        <div className="px-6 pb-6 flex min-w-0 flex-col gap-5">
          {/* Sub-tabs */}
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Version inspection sections">
            {(
              [
                ['overview', 'Detail & Actions'],
                ['timeline', 'History timeline'],
                ['diff', 'Diff / Compare'],
                ['impact', 'Impact list'],
              ] as const
            ).map(([tabKey, tabLabel]) => (
              <button
                key={tabKey}
                type="button"
                role="tab"
                aria-selected={activeTab === tabKey}
                onClick={() => handleTabSelect(tabKey)}
                data-testid={`version-tab-${tabKey}`}
                className={cn('chip', activeTab === tabKey && 'is-on')}
              >
                {tabLabel}
              </button>
            ))}
          </div>

          {selectedAnalysis?.hasMissingRate && (
            <div data-testid="version-missing-rate-warning">
              <Notice tone="amber">
                <strong>Missing-rate warning:</strong> {selectedAnalysis.reasons.join(' ')}
                {selectedAnalysis.unsetFields.length > 0 && (
                  <div className="mt-1 text-xs">
                    Unset fields ({selectedAnalysis.unsetFields.length}):{' '}
                    <span className="mono">
                      {selectedAnalysis.unsetFields.slice(0, 8).join(', ')}
                      {selectedAnalysis.unsetFields.length > 8 ? '…' : ''}
                    </span>
                  </div>
                )}
              </Notice>
            </div>
          )}

          {selectedAnalysis?.isInternalCost && (
            <Notice tone="red">
              <strong>INTERNAL_COST:</strong> Staff-only cost record. Never publishable to customers.
            </Notice>
          )}

          {/* OVERVIEW & LIFECYCLE ACTIONS */}
          {activeTab === 'overview' && (
            <div className="flex flex-col gap-5">
              <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-2 rounded-[12px] border border-line bg-pearl p-4 text-xs">
                <div className="min-w-0">
                  <dt className="text-muted">Status</dt>
                  <dd className="mt-0.5">
                    <StatusBadge status={String(selectedVersion.status)} tone={versionStatusTone(String(selectedVersion.status))} />
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted">Publication</dt>
                  <dd className="mt-0.5 font-semibold text-ink">{selectedVersion.published ? 'Published' : 'Unpublished'}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted">Proposer</dt>
                  <dd className="mt-0.5 font-semibold text-ink break-words">
                    {selectedVersion.proposed_by ? actorNames[selectedVersion.proposed_by] || 'Staff' : '—'}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted">Approver &amp; kind</dt>
                  <dd className="mt-0.5 font-semibold text-ink break-words">
                    {selectedVersion.approved_by
                      ? `${actorNames[selectedVersion.approved_by] || 'Staff'} (${selectedVersion.approval_kind ?? 'approved'})`
                      : '—'}
                  </dd>
                </div>
                {selectedEff && (
                  <div className="col-span-2 min-w-0">
                    <dt className="text-muted">Effective schedule</dt>
                    <dd className="mt-0.5 font-semibold text-ink break-words">
                      {selectedEff.primary ? `${selectedEff.primary} · ` : ''}
                      {selectedEff.utc} · {selectedEff.dubai} · {selectedEff.shanghai}
                    </dd>
                  </div>
                )}
                {selectedVersion.reject_reason && (
                  <div className="col-span-2 min-w-0">
                    <dt className="text-muted">Reject / Cancel reason</dt>
                    <dd className="mt-0.5 text-bad font-semibold break-words">{selectedVersion.reject_reason}</dd>
                  </div>
                )}
                {selectedVersion.rollback_of_version_id && (
                  <div className="col-span-2 min-w-0">
                    <dt className="text-muted">Rollback lineage</dt>
                    <dd className="mt-0.5 mono text-ink break-all">Restored from {selectedVersion.rollback_of_version_id}</dd>
                  </div>
                )}
              </dl>

              {/* Copy to draft (available on any status) */}
              {canPropose && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line px-4 py-3">
                  <span className="text-xs text-muted">Clone this version&apos;s parameters into a new editable draft.</span>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => {
                      const fd = new FormData();
                      fd.set('table', selectedVersion.table_name);
                      fd.set('id', selectedVersion.id);
                      fd.set('note', actionNote || `Copied from v${selectedVersion.version}`);
                      onRunAction(
                        () => copyPricingVersionAction(fd),
                        (res) => {
                          const newId = (res.data as { id?: string } | undefined)?.id;
                          if (newId) onSelectKey(`${selectedVersion.table_name}:${newId}`);
                        },
                      );
                    }}
                    data-testid="version-copy-btn"
                    className="btn btn-ghost btn-sm"
                  >
                    Copy to new draft
                  </button>
                </div>
              )}

              {/* Draft Editor + Submit */}
              {selectedVersion.status === 'draft' && canPropose && (selectedIsSelf || isAdmin) ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fd = new FormData();
                    fd.set('table', selectedVersion.table_name);
                    fd.set('id', selectedVersion.id);
                    fd.set('note', draftNote);
                    fd.set('extra_json', draftExtraJson);
                    const currentServerEdits = buildInitialEdits(selectedVersion);
                    for (const [k, v] of Object.entries(draftEdits)) {
                      if (v !== (currentServerEdits[k] ?? '')) {
                        fd.set(`field__${k}`, v);
                      }
                    }
                    onRunAction(() => updatePricingDraftAction(fd));
                  }}
                  className="rounded-[12px] border border-line p-4 flex flex-col gap-3"
                  data-testid="version-draft-editor"
                >
                  <h3 className="text-sm font-bold text-ink">Edit draft fields (empty = UNSET/null · 0 = FREE)</h3>
                  <div>
                    <label htmlFor="edit-draft-note" className="label">Note</label>
                    <input
                      id="edit-draft-note"
                      value={draftNote}
                      onChange={(e) => setDraftNote(e.target.value)}
                      className="input"
                      data-testid="edit-draft-note"
                    />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {Object.keys(draftEdits).map((k) => {
                      const meta = COMMERCIAL_RULE_FIELDS.find((f) => f.key === k);
                      const id = `edit-f-${k}`;
                      const val = draftEdits[k] ?? '';
                      if (k === 'rate_status' || meta?.kind === 'enum') {
                        const opts = k === 'rate_status' ? PRICING_RATE_STATUSES : meta?.options ?? [];
                        return (
                          <div key={k}>
                            <label htmlFor={id} className="label">{meta?.label ?? k}</label>
                            <select
                              id={id}
                              value={val}
                              onChange={(e) => setDraftEdits((prev) => ({ ...prev, [k]: e.target.value }))}
                              className="input"
                              data-testid={`edit-field-${k}`}
                            >
                              {opts.map((o) => (
                                <option key={o || '_empty'} value={o}>{o || 'UNSET (null)'}</option>
                              ))}
                            </select>
                          </div>
                        );
                      }
                      if (meta?.kind === 'bool') {
                        return (
                          <label key={k} className="inline-flex items-center gap-2 min-h-11 pt-4 text-xs font-semibold text-ink">
                            <input
                              type="checkbox"
                              checked={val === 'true'}
                              onChange={(e) => setDraftEdits((prev) => ({ ...prev, [k]: e.target.checked ? 'true' : 'false' }))}
                            />
                            {meta.label}
                          </label>
                        );
                      }
                      return (
                        <div key={k}>
                          <label htmlFor={id} className="label">{meta?.label ?? k}</label>
                          <input
                            id={id}
                            value={val}
                            onChange={(e) => setDraftEdits((prev) => ({ ...prev, [k]: e.target.value }))}
                            placeholder="UNSET (null)"
                            className="input mono"
                            data-testid={`edit-field-${k}`}
                          />
                        </div>
                      );
                    })}
                  </div>
                  <div>
                    <label htmlFor="edit-extra-json" className="label">Extra JSON patch (optional)</label>
                    <input
                      id="edit-extra-json"
                      value={draftExtraJson}
                      onChange={(e) => setDraftExtraJson(e.target.value)}
                      placeholder='{"field": null}'
                      className="input mono text-xs"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2 pt-2">
                    <button type="submit" disabled={pending} data-testid="version-save-draft-btn" className="btn btn-ghost btn-sm">
                      Save draft
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        const fd = new FormData();
                        fd.set('table', selectedVersion.table_name);
                        fd.set('id', selectedVersion.id);
                        fd.set('note', draftNote);
                        onRunAction(() => submitPricingVersionAction(fd));
                      }}
                      data-testid="version-submit-btn"
                      className="btn btn-primary btn-sm"
                    >
                      Submit for approval
                    </button>
                  </div>
                </form>
              ) : (
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Version commercial fields">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr>
                        <th scope="col" className="th">Field</th>
                        <th scope="col" className="th">Stored value / status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {extractCommercialKeys(selectedVersion, selectedVersion.table_name).map((k) => {
                        const val = selectedVersion[k];
                        return (
                          <tr key={k}>
                            <td className="td mono font-semibold text-ink">{k}</td>
                            <td className="td mono">
                              {val === null || val === undefined || val === '' ? (
                                <span className="rounded bg-warn-bg px-1.5 py-0.5 text-warn font-semibold">UNSET (null)</span>
                              ) : val === 0 ? (
                                <span className="rounded bg-ok-bg px-1.5 py-0.5 text-ok font-semibold">0 (FREE)</span>
                              ) : (
                                <span>{formatFieldValueLabel(val)}</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Submitted -> Approve / Reject */}
              {selectedVersion.status === 'submitted' && canApprove && (
                <div className="rounded-[12px] border border-line p-4 flex flex-col gap-3" data-testid="version-approval-box">
                  <h3 className="text-sm font-bold text-ink">Maker-Checker Decision</h3>
                  {selectedIsSelf && (
                    <Notice tone="amber">
                      <span data-testid="version-maker-checker-warn">
                        You proposed this version. A different approver must approve (or an admin may use audited owner override).
                      </span>
                    </Notice>
                  )}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="ver-app-mode" className="label">Approval action</label>
                      <select
                        id="ver-app-mode"
                        value={approveMode}
                        onChange={(e) => setApproveMode(e.target.value as 'approve_only' | 'activate_now' | 'schedule')}
                        className="input"
                        data-testid="version-approve-mode"
                      >
                        <option value="approve_only">Approve only (stay approved)</option>
                        <option value="activate_now">Approve &amp; activate now</option>
                        <option value="schedule">Approve &amp; schedule effective time</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="ver-app-note" className="label">Approval note</label>
                      <input
                        id="ver-app-note"
                        value={actionNote}
                        onChange={(e) => setActionNote(e.target.value)}
                        placeholder="Optional note"
                        className="input"
                      />
                    </div>
                  </div>
                  {approveMode === 'schedule' && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor="ver-app-dt" className="label">Effective date &amp; time</label>
                        <input
                          id="ver-app-dt"
                          type="datetime-local"
                          value={schedLocal}
                          onChange={(e) => setSchedLocal(e.target.value)}
                          className="input"
                          data-testid="version-approve-datetime"
                        />
                      </div>
                      <div>
                        <label htmlFor="ver-app-tz" className="label">Timezone</label>
                        <select
                          id="ver-app-tz"
                          value={schedTz}
                          onChange={(e) => setSchedTz(e.target.value)}
                          className="input"
                          data-testid="version-approve-timezone"
                        >
                          {PRICING_TIMEZONES.map((tz) => (
                            <option key={tz} value={tz}>{tz}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                  {selectedIsSelf && isAdmin && (
                    <div className="rounded border border-warn-line bg-warn-bg/40 p-3 grid gap-2">
                      <label className="inline-flex items-center gap-2 text-xs font-bold text-ink">
                        <input
                          type="checkbox"
                          checked={ownerOverride}
                          onChange={(e) => setOwnerOverride(e.target.checked)}
                          data-testid="version-owner-override-check"
                        />
                        Admin owner override (self-approval; audited)
                      </label>
                      {ownerOverride && (
                        <input
                          aria-label="Owner override reason"
                          value={overrideReason}
                          onChange={(e) => setOverrideReason(e.target.value)}
                          placeholder="Owner override reason (min 10 chars)"
                          className="input"
                          data-testid="version-owner-override-reason"
                        />
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={pending || (selectedIsSelf && (!isAdmin || !ownerOverride))}
                      onClick={() => {
                        const fd = new FormData();
                        fd.set('table', selectedVersion.table_name);
                        fd.set('id', selectedVersion.id);
                        fd.set('approval_mode', approveMode);
                        fd.set('effective_local', schedLocal);
                        fd.set('effective_timezone', schedTz);
                        fd.set('note', actionNote);
                        fd.set('owner_override', ownerOverride ? 'true' : 'false');
                        fd.set('override_reason', overrideReason);
                        onRunAction(() => approvePricingVersionAction(fd));
                      }}
                      data-testid="version-approve-btn"
                      className="btn btn-primary btn-sm"
                    >
                      Approve
                    </button>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-[1fr_auto] items-end pt-2 border-t border-line">
                    <div>
                      <label htmlFor="ver-reject-reason" className="label">Reject reason (min 3 chars)</label>
                      <input
                        id="ver-reject-reason"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="Why this version is rejected"
                        className="input"
                        data-testid="version-reject-reason"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={pending || rejectReason.trim().length < 3}
                      onClick={() => {
                        const fd = new FormData();
                        fd.set('table', selectedVersion.table_name);
                        fd.set('id', selectedVersion.id);
                        fd.set('reason', rejectReason);
                        onRunAction(() => rejectPricingVersionAction(fd));
                      }}
                      data-testid="version-reject-btn"
                      className="btn btn-danger btn-sm"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              )}

              {/* Approved / Scheduled -> Schedule + Activate */}
              {(selectedVersion.status === 'approved' || selectedVersion.status === 'scheduled') && canApprove && (
                <div className="rounded-[12px] border border-line p-4 flex flex-col gap-3" data-testid="version-schedule-box">
                  <h3 className="text-sm font-bold text-ink">Schedule with Date &amp; Time Zone / Activate</h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="ver-sched-dt" className="label">Effective date &amp; time</label>
                      <input
                        id="ver-sched-dt"
                        type="datetime-local"
                        value={schedLocal}
                        onChange={(e) => setSchedLocal(e.target.value)}
                        className="input"
                        data-testid="version-schedule-datetime"
                      />
                    </div>
                    <div>
                      <label htmlFor="ver-sched-tz" className="label">Timezone</label>
                      <select
                        id="ver-sched-tz"
                        value={schedTz}
                        onChange={(e) => setSchedTz(e.target.value)}
                        className="input"
                        data-testid="version-schedule-timezone"
                      >
                        {PRICING_TIMEZONES.map((tz) => (
                          <option key={tz} value={tz}>{tz}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={pending || !schedLocal}
                      onClick={() => {
                        const fd = new FormData();
                        fd.set('table', selectedVersion.table_name);
                        fd.set('id', selectedVersion.id);
                        fd.set('effective_local', schedLocal);
                        fd.set('effective_timezone', schedTz);
                        fd.set('note', actionNote);
                        onRunAction(() => schedulePricingVersionAction(fd));
                      }}
                      data-testid="version-schedule-btn"
                      className="btn btn-primary btn-sm"
                    >
                      Schedule activation
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        const fd = new FormData();
                        fd.set('table', selectedVersion.table_name);
                        fd.set('id', selectedVersion.id);
                        fd.set('note', actionNote);
                        onRunAction(() => activatePricingVersionAction(fd));
                      }}
                      data-testid="version-activate-btn"
                      className="btn btn-dark btn-sm"
                    >
                      Activate now
                    </button>
                  </div>
                </div>
              )}

              {/* Publish toggle */}
              {['approved', 'scheduled', 'active'].includes(String(selectedVersion.status)) &&
                canPublish &&
                !selectedAnalysis?.isInternalCost && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line px-4 py-3">
                    <span className="text-xs text-muted">
                      Customer visibility requires <code className="mono">status = active</code> AND{' '}
                      <code className="mono">published = true</code>.
                    </span>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        const fd = new FormData();
                        fd.set('table', selectedVersion.table_name);
                        fd.set('id', selectedVersion.id);
                        fd.set('published', selectedVersion.published ? 'false' : 'true');
                        fd.set('reason', actionNote || 'Publication toggled via Versions UI');
                        onRunAction(() => publishPricingVersionAction(fd));
                      }}
                      data-testid="version-publish-toggle-btn"
                      className="btn btn-ghost btn-sm"
                    >
                      {selectedVersion.published ? 'Unpublish' : 'Mark published'}
                    </button>
                  </div>
                )}

              {/* Withdraw & Cancel */}
              {['draft', 'submitted', 'approved', 'scheduled'].includes(String(selectedVersion.status)) && (
                <div className="rounded-[12px] border border-line p-4 flex flex-col gap-3">
                  {['draft', 'submitted'].includes(String(selectedVersion.status)) && selectedIsSelf && canPropose && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-muted">Proposer may withdraw this pre-decision version.</span>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          const fd = new FormData();
                          fd.set('table', selectedVersion.table_name);
                          fd.set('id', selectedVersion.id);
                          fd.set('reason', actionNote || 'Withdrawn');
                          onRunAction(() => withdrawPricingVersionAction(fd));
                        }}
                        data-testid="version-withdraw-btn"
                        className="btn btn-ghost btn-sm"
                      >
                        Withdraw
                      </button>
                    </div>
                  )}
                  {canApprove && (
                    <div className="grid gap-2 sm:grid-cols-[1fr_auto] items-end">
                      <div>
                        <label htmlFor="ver-cancel-reason" className="label">Cancel pre-active version (min 3 chars)</label>
                        <input
                          id="ver-cancel-reason"
                          value={cancelReason}
                          onChange={(e) => setCancelReason(e.target.value)}
                          placeholder="Reason for cancellation"
                          className="input"
                          data-testid="version-cancel-reason"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={pending || cancelReason.trim().length < 3}
                        onClick={() => {
                          const fd = new FormData();
                          fd.set('table', selectedVersion.table_name);
                          fd.set('id', selectedVersion.id);
                          fd.set('reason', cancelReason);
                          onRunAction(() => cancelPricingVersionAction(fd));
                        }}
                        data-testid="version-cancel-btn"
                        className="btn btn-danger btn-sm"
                      >
                        Cancel version
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Rollback (approved superseded version) */}
              {selectedVersion.status === 'superseded' && selectedVersion.approved_by && canApprove && (
                <div className="rounded-[12px] border border-warn-line bg-warn-bg/30 p-4 flex flex-col gap-3" data-testid="version-rollback-box">
                  <h3 className="text-sm font-bold text-ink">Rollback to v{selectedVersion.version}</h3>
                  <p className="text-xs text-muted">
                    Creates a new superseding version restoring v{selectedVersion.version}&apos;s approved fields without mutating historical versions or frozen quotes.
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="ver-rb-reason" className="label">Rollback reason (min 10 chars)</label>
                      <input
                        id="ver-rb-reason"
                        value={rollbackReason}
                        onChange={(e) => setRollbackReason(e.target.value)}
                        placeholder="Why rolling back to this approved version"
                        className="input"
                        data-testid="version-rollback-reason"
                      />
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="min-w-0">
                        <label htmlFor="ver-rb-dt" className="label">Schedule (optional)</label>
                        <input
                          id="ver-rb-dt"
                          type="datetime-local"
                          value={rollbackSchedLocal}
                          onChange={(e) => setRollbackSchedLocal(e.target.value)}
                          className="input"
                        />
                      </div>
                      <div>
                        <label htmlFor="ver-rb-tz" className="label">Timezone</label>
                        <select
                          id="ver-rb-tz"
                          value={rollbackSchedTz}
                          onChange={(e) => setRollbackSchedTz(e.target.value)}
                          className="input"
                        >
                          {PRICING_TIMEZONES.map((tz) => (
                            <option key={tz} value={tz}>{tz}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={pending || rollbackReason.trim().length < 10}
                    onClick={() => {
                      const fd = new FormData();
                      fd.set('table', selectedVersion.table_name);
                      fd.set('id', selectedVersion.id);
                      fd.set('reason', rollbackReason);
                      fd.set('effective_local', rollbackSchedLocal);
                      fd.set('effective_timezone', rollbackSchedTz);
                      onRunAction(
                        () => rollbackPricingVersionAction(fd),
                        (res) => {
                          const newId = (res.data as { newVersionId?: string } | undefined)?.newVersionId;
                          if (newId) onSelectKey(`${selectedVersion.table_name}:${newId}`);
                        },
                      );
                    }}
                    data-testid="version-rollback-btn"
                    className="btn btn-danger btn-sm self-start"
                  >
                    Rollback to v{selectedVersion.version}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* HISTORY TIMELINE */}
          {activeTab === 'timeline' && (
            <div data-testid="version-timeline-panel" className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-ink">Immutable event timeline</h3>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => loadInspection(selectedVersion.table_name, selectedVersion.id)}
                  className="btn btn-ghost btn-sm"
                >
                  Refresh
                </button>
              </div>
              {inspectError && <Notice tone="red">{inspectError}</Notice>}
              {!inspectData ? (
                <p className="text-sm text-muted">Loading event history…</p>
              ) : inspectData.events.length === 0 ? (
                <EmptyState title="No events recorded" />
              ) : (
                <ol className="relative ml-2" aria-label="Version event timeline">
                  {inspectData.events.map((ev, i) => {
                    const z = formatInTimeZones(ev.created_at, ev.effective_timezone);
                    return (
                      <li key={ev.id} className="relative pl-6 pb-5 last:pb-0">
                        {i < inspectData.events.length - 1 && (
                          <span className="absolute left-[5px] top-3 bottom-0 w-px bg-line" aria-hidden />
                        )}
                        <span className="absolute left-0 top-1.5 w-[11px] h-[11px] rounded-full border-2 border-coral bg-coral" aria-hidden />
                        <div className="font-semibold text-sm text-ink">
                          <span className="mono uppercase">{ev.event_type}</span>
                          {ev.from_status ? ` (${ev.from_status} → ${ev.to_status})` : ` (→ ${ev.to_status})`}
                        </div>
                        <div className="text-xs text-muted">
                          By {ev.actor_name || 'System'}
                          {ev.approval_kind ? ` · ${ev.approval_kind}` : ''}
                          {z ? ` · ${z.utc}` : ''}
                        </div>
                        {ev.reason && <div className="text-xs text-black mt-0.5">{ev.reason}</div>}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          )}

          {/* DIFF / COMPARE */}
          {activeTab === 'diff' && (
            <div data-testid="version-diff-panel" className="flex flex-col gap-4">
              <div className="grid min-w-0 gap-3 sm:grid-cols-[1fr_1fr_auto] items-end">
                <div className="min-w-0">
                  <label htmlFor="diff-from-select" className="label">From version</label>
                  <select
                    id="diff-from-select"
                    value={diffFromId}
                    onChange={(e) => setDiffFromId(e.target.value)}
                    className="input w-full"
                    data-testid="diff-from-select"
                  >
                    {sameTableVersions.map((sv) => (
                      <option key={sv.id} value={sv.id}>
                        {sv.scope_key ?? 'default'} · v{sv.version} ({sv.status})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0">
                  <label htmlFor="diff-to-select" className="label">To version</label>
                  <select
                    id="diff-to-select"
                    value={diffToId}
                    onChange={(e) => setDiffToId(e.target.value)}
                    className="input w-full"
                    data-testid="diff-to-select"
                  >
                    {sameTableVersions.map((sv) => (
                      <option key={sv.id} value={sv.id}>
                        {sv.scope_key ?? 'default'} · v{sv.version} ({sv.status})
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={pending || !diffFromId || !diffToId}
                  onClick={runDiff}
                  data-testid="diff-run-btn"
                  className="btn btn-primary btn-sm"
                >
                  Compare
                </button>
              </div>

              {diffError && <Notice tone="red">{diffError}</Notice>}

              {diffResult && (
                <div data-testid="diff-results">
                  <div className="text-xs font-semibold text-ink mb-2">
                    Comparing v{diffResult.from_version} → v{diffResult.to_version}: {diffResult.change_count} field change(s)
                  </div>
                  {diffResult.changes.length === 0 ? (
                    <Notice tone="blue">No commercial or status field differences between these two versions.</Notice>
                  ) : (
                    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Version field comparison">
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr>
                            <th scope="col" className="th">Field</th>
                            <th scope="col" className="th">From (v{diffResult.from_version})</th>
                            <th scope="col" className="th">To (v{diffResult.to_version})</th>
                          </tr>
                        </thead>
                        <tbody>
                          {diffResult.changes.map((c) => (
                            <tr key={c.field}>
                              <td className="td mono font-semibold text-ink">{c.field}</td>
                              <td className="td mono text-muted">{formatFieldValueLabel(c.from)}</td>
                              <td className="td mono font-semibold text-ink">{formatFieldValueLabel(c.to)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* IMPACT LIST */}
          {activeTab === 'impact' && (
            <div data-testid="version-impact-panel" className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-ink">Affected records &amp; frozen quote protection</h3>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => loadInspection(selectedVersion.table_name, selectedVersion.id)}
                  className="btn btn-ghost btn-sm"
                >
                  Refresh
                </button>
              </div>
              {inspectError && <Notice tone="red">{inspectError}</Notice>}
              {!inspectData ? (
                <p className="text-sm text-muted">Loading impact list…</p>
              ) : (
                <>
                  <Notice tone="green">
                    Counts and IDs only (zero commercial values). Frozen accepted quotes (
                    <strong>{inspectData.impact.counts.frozen_quotes_unaffected}</strong>) remain locked at their accepted calculation snapshot.
                  </Notice>
                  <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                    {Object.entries(inspectData.impact.counts).map(([k, val]) => (
                      <div key={k} className="rounded border border-line bg-pearl p-2.5">
                        <dt className="text-muted">{k.replace(/_/g, ' ')}</dt>
                        <dd className="mono text-lg font-extrabold text-ink mt-0.5">{val}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="grid gap-2 text-xs">
                    {Object.entries(inspectData.impact.affected_ids).map(([k, ids]) => (
                      <div key={k} className="rounded border border-line p-2.5">
                        <div className="font-semibold text-ink">
                          {k.replace(/_/g, ' ')} ({ids.length})
                        </div>
                        <div className="mono text-muted mt-1 break-all">
                          {ids.length ? ids.slice(0, 12).join(', ') + (ids.length > 12 ? ` (+${ids.length - 12} more)` : '') : 'None'}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
      </div>
    </Card>
  );
}
