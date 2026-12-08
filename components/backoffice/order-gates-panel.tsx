'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Card, Notice, StatusBadge } from '@/components/ui';
import { fmtDate } from '@/lib/format';
import { actionClass } from '@octopus/ui/actions';
import { CircleCheck, Send, Upload } from 'lucide-react';
import {
  BL_RELEASE_STATE_LABEL,
  BL_TYPE_LABEL,
  INSPECTION_STATUS_LABEL,
  NON_CONFORMITY_NOTICE,
  buildPaymentDocumentTimeline,
  isBalanceCleared,
  isDdpIncoterm,
  isOrderBlIncoterm,
  type BlReleaseState,
  type BlType,
  type InspectionStatus,
  type OrderGateSnapshot,
} from '@/lib/orders/gates';

type Res = { ok: boolean; error?: string; message?: string };

export function ClassicOfficeOrderGatesPanel({
  orderId,
  orderCode,
  gates,
  qcDraft,
  shipments,
  canEdit,
  canPay,
  actions,
}: {
  orderId: string;
  orderCode: string;
  gates: OrderGateSnapshot;
  qcDraft: { id: string; number: string; result: string } | null;
  shipments: { id: string; code: string | null; tracking_no: string | null; bl_type: string | null; bl_number: string | null; bl_consignee: string | null; bl_release_state: string | null; bl_released_at: string | null }[];
  canEdit: boolean;
  canPay: boolean;
  actions: {
    saveOrderQcReport: (orderId: string, fd: FormData) => Promise<Res>;
    issueOrderQcReport: (orderId: string, docId?: string | null) => Promise<Res>;
    resolveOrderDefect: (orderId: string, resolution: string, action?: 'resume_window' | 'reset_window' | 'due_now') => Promise<Res>;
    releaseShipmentBl: (shipmentId: string, input: { releaseState: 'released' | 'telex_released' | 'surrendered'; blNumber?: string; reason?: string; orderId?: string }) => Promise<Res>;
  };
}) {
  const router = useRouter();
  const [result, setResult] = useState<'pass' | 'pass_with_remarks' | 'fail'>('pass');
  const [summary, setSummary] = useState('');
  const [issueNow, setIssueNow] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const [resolution, setResolution] = useState('');
  const [resolveAction, setResolveAction] = useState<'resume_window' | 'reset_window' | 'due_now'>('resume_window');
  const [blNumByShip, setBlNumByShip] = useState<Record<string, string>>({});
  const [blReasonByShip, setBlReasonByShip] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const cleared = isBalanceCleared({ totalCents: gates.totalCents, paidCents: gates.paidCents, balanceClearedAt: gates.balanceClearedAt });
  const ddp = isDdpIncoterm(gates.incoterm);
  const orderBl = isOrderBlIncoterm(gates.incoterm);
  const steps = buildPaymentDocumentTimeline(gates, (iso) => fmtDate(iso));
  const canUploadQc = canEdit && !['pi_issued', 'deposit_pending', 'cancelled', 'delivered', 'closed'].includes(gates.status);
  const canReleaseBl = canEdit || canPay;
  const relevantShips = shipments.filter((s) => orderBl || (s.bl_release_state && s.bl_release_state !== 'not_applicable') || s.bl_number);

  const run = (fn: () => Promise<Res>) => {
    setErr(null);
    setMsg(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setErr(r.error ?? 'Action failed');
        return;
      }
      setMsg(r.message ?? 'Updated');
      router.refresh();
    });
  };

  return (
    <Card title={`Inspection, payment & document gates · ${orderCode}`}>
      <div className="px-6 pb-6 space-y-4 text-sm" data-testid="staff-order-gates">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted">Gate status</span>
          <StatusBadge status={INSPECTION_STATUS_LABEL[gates.inspectionStatus as InspectionStatus] ?? gates.inspectionStatus} />
        </div>

        <div className="grid sm:grid-cols-4 gap-2" data-testid="staff-gates-timeline">
          {steps.map((st) => (
            <div key={st.id} className="rounded-[10px] border border-line bg-pearl p-3">
              <div className="font-semibold text-xs">{st.label}</div>
              <div className="text-xs text-muted mt-1">{st.detail}</div>
            </div>
          ))}
        </div>

        <dl className="grid sm:grid-cols-4 gap-3 border-t border-line pt-3" data-testid="staff-payment-conformity">
          <div><dt className="text-xs text-muted">Accepted for payment</dt><dd className="font-semibold">{gates.acceptedForPayment ? `Yes (${fmtDate(gates.acceptedForPaymentAt)})` : 'Not yet'}</dd></div>
          <div><dt className="text-xs text-muted">Accepted as conforming</dt><dd className="font-semibold">{gates.acceptedAsConforming ? `Confirmed (${fmtDate(gates.acceptedAsConformingAt)})` : 'No (claim window preserved)'}</dd></div>
          <div><dt className="text-xs text-muted">Inspection window</dt><dd className="font-semibold">{gates.inspectionWindowDays} days{gates.inspectionWindowEndsAt ? ` · ends ${fmtDate(gates.inspectionWindowEndsAt)}` : ''}</dd></div>
          <div><dt className="text-xs text-muted">Claim window</dt><dd className="font-semibold">{gates.claimWindowDays} days{gates.claimWindowEndsAt ? ` · until ${fmtDate(gates.claimWindowEndsAt)}` : ''}</dd></div>
        </dl>

        {ddp && !cleared && (
          <div data-testid="ddp-gate-notice">
            <Notice tone="red">
              <b>DDP shipment gate:</b> Full balance payment must clear before a B2B shipment can be booked or dispatched.
            </Notice>
          </div>
        )}

        {gates.inspectionStatus === 'defect_raised' && (
          <div className="rounded-[10px] border border-warn-line bg-warn-bg p-4 space-y-3" data-testid="staff-defect-box">
            <div className="font-semibold text-warn">Open inspection defect (due date paused)</div>
            {gates.defectSummary && <div>{gates.defectSummary}</div>}
            {canEdit && (
              <div className="space-y-2 border-t border-warn-line pt-3">
                <label className="label" htmlFor="classic-res-input">Resolution note</label>
                <textarea id="classic-res-input" className="input min-h-20 py-2" value={resolution} onChange={(e) => setResolution(e.target.value)} data-testid="defect-resolution-input" />
                <div className="flex flex-wrap gap-2 items-center">
                  <select aria-label="Inspection window resolution action" className="input w-auto" value={resolveAction} onChange={(e) => setResolveAction(e.target.value as typeof resolveAction)} data-testid="defect-resolve-action">
                    <option value="resume_window">Resume remaining inspection window</option>
                    <option value="reset_window">Restart full {gates.inspectionWindowDays}-day inspection window</option>
                    <option value="due_now">Resolve &amp; make balance due now</option>
                  </select>
                  <button
                    type="button"
                    className={actionClass('success', 'solid', 'sm')}
                    disabled={pending || resolution.trim().length < 3}
                    onClick={() =>
                      run(async () => {
                        const r = await actions.resolveOrderDefect(orderId, resolution, resolveAction);
                        if (r.ok) setResolution('');
                        return r;
                      })
                    }
                    data-testid="resolve-defect-btn"
                  >
                    <CircleCheck className="act-i" aria-hidden="true" />
                    Resolve defect
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {qcDraft && canEdit && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line bg-pearl p-3" data-testid="qc-draft-banner">
            <div><b>Draft QC report:</b> <span className="mono">{qcDraft.number}</span> ({qcDraft.result})</div>
            <button type="button" className={actionClass('create', 'solid', 'sm')} disabled={pending} onClick={() => run(() => actions.issueOrderQcReport(orderId, qcDraft.id))} data-testid="issue-qc-btn">
              <Send className="act-i" aria-hidden="true" />
              Issue to buyer &amp; start {gates.inspectionWindowDays}d window
            </button>
          </div>
        )}

        {canUploadQc && (
          <details className="rounded-[10px] border border-line p-4" open={gates.inspectionStatus === 'not_started'} data-testid="upload-qc-panel">
            <summary className="cursor-pointer font-semibold">Upload / issue QC inspection report</summary>
            <div className="mt-3 space-y-3">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="label" htmlFor="classic-qc-outcome">Outcome</label>
                  <select id="classic-qc-outcome" className="input" value={result} onChange={(e) => setResult(e.target.value as typeof result)} data-testid="qc-result-select">
                    <option value="pass">Pass</option>
                    <option value="pass_with_remarks">Pass with remarks</option>
                    <option value="fail">Fail</option>
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor="classic-qc-file">Report file (PDF / image, optional)</label>
                  <input id="classic-qc-file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="qc-file-input" />
                </div>
              </div>
              <div>
                <label className="label" htmlFor="classic-qc-summary">Inspection findings summary</label>
                <textarea id="classic-qc-summary" className="input min-h-20 py-2" value={summary} onChange={(e) => setSummary(e.target.value)} data-testid="qc-summary-input" />
              </div>
              <label className="inline-flex items-center gap-2">
                <input type="checkbox" checked={issueNow} onChange={(e) => setIssueNow(e.target.checked)} data-testid="qc-issue-now" />
                Issue immediately to buyer (starts {gates.inspectionWindowDays}-day inspection window)
              </label>
              <div>
                <button
                  type="button"
                  className={actionClass('success', 'solid', 'sm')}
                  disabled={pending || (summary.trim().length < 3 && !file)}
                  onClick={() => {
                    const fd = new FormData();
                    fd.set('result', result);
                    fd.set('summary', summary);
                    fd.set('issue_now', issueNow ? 'true' : 'false');
                    if (file) fd.set('file', file);
                    run(async () => {
                      const r = await actions.saveOrderQcReport(orderId, fd);
                      if (r.ok) {
                        setSummary('');
                        setFile(null);
                      }
                      return r;
                    });
                  }}
                  data-testid="save-qc-btn"
                >
                  <Upload className="act-i" aria-hidden="true" />
                  {issueNow ? 'Upload & issue QC report' : 'Save QC report draft'}
                </button>
              </div>
            </div>
          </details>
        )}

        {relevantShips.length > 0 && (
          <div className="rounded-[10px] border border-line bg-pearl p-4 space-y-3" data-testid="staff-bl-panel">
            <div className="font-semibold">Bill of Lading gate ({gates.incoterm ?? 'Ocean'})</div>
            {relevantShips.map((sh) => {
              const rel = (sh.bl_release_state ?? 'held') as BlReleaseState;
              const isReleased = rel === 'released' || rel === 'telex_released' || rel === 'surrendered';
              const blNum = blNumByShip[sh.id] ?? sh.bl_number ?? '';
              const blReason = blReasonByShip[sh.id] ?? '';
              return (
                <div key={sh.id} className="rounded-[8px] border border-line bg-white p-3 space-y-2" data-testid={`bl-card-${sh.id}`}>
                  <div className="flex flex-wrap justify-between gap-2">
                    <div>
                      <span className="mono font-semibold">{sh.code ?? sh.tracking_no ?? sh.id}</span> ·{' '}
                      {BL_TYPE_LABEL[(sh.bl_type ?? 'order') as BlType] ?? sh.bl_type ?? 'Order BL'} · Consignee:{' '}
                      <b>{sh.bl_consignee ?? 'To order'}</b>
                    </div>
                    <StatusBadge status={BL_RELEASE_STATE_LABEL[rel] ?? rel} />
                  </div>
                  {sh.bl_number && <div className="text-xs text-muted">BL number: <span className="mono font-semibold text-ink">{sh.bl_number}</span>{sh.bl_released_at ? ` · Released ${fmtDate(sh.bl_released_at)}` : ''}</div>}
                  {canReleaseBl && !isReleased && (
                    <div className="flex flex-wrap gap-2 items-end pt-2 border-t border-line">
                      <div>
                        <label className="label" htmlFor={`bl-num-${sh.id}`}>BL number</label>
                        <input id={`bl-num-${sh.id}`} className="input mono" value={blNum} onChange={(e) => setBlNumByShip({ ...blNumByShip, [sh.id]: e.target.value })} placeholder="OOLU202611001" data-testid="bl-number-input" />
                      </div>
                      <div>
                        <label className="label" htmlFor={`bl-note-${sh.id}`}>Note (optional)</label>
                        <input id={`bl-note-${sh.id}`} className="input" value={blReason} onChange={(e) => setBlReasonByShip({ ...blReasonByShip, [sh.id]: e.target.value })} />
                      </div>
                      <button type="button" className={actionClass('success', 'solid', 'sm')} disabled={pending} onClick={() => run(() => actions.releaseShipmentBl(sh.id, { releaseState: 'released', blNumber: blNum, reason: blReason, orderId }))} data-testid="release-bl-btn"><CircleCheck className="act-i" aria-hidden="true" />Release BL</button>
                      <button type="button" className={actionClass('success', 'outline', 'sm')} disabled={pending} onClick={() => run(() => actions.releaseShipmentBl(sh.id, { releaseState: 'telex_released', blNumber: blNum, reason: blReason, orderId }))} data-testid="telex-release-bl-btn"><Send className="act-i" aria-hidden="true" />Telex release</button>
                      <button type="button" className={actionClass('success', 'outline', 'sm')} disabled={pending} onClick={() => run(() => actions.releaseShipmentBl(sh.id, { releaseState: 'surrendered', blNumber: blNum, reason: blReason, orderId }))} data-testid="surrender-bl-btn"><CircleCheck className="act-i" aria-hidden="true" />Surrender</button>
                    </div>
                  )}
                  {!cleared && !isReleased && (
                    <div className="text-xs text-warn">Balance has not cleared — BL release and telex release are blocked in the database.</div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <p className="text-xs text-muted">{NON_CONFORMITY_NOTICE}</p>
        {msg && <Notice tone="green">{msg}</Notice>}
        {err && <Notice tone="red">{err}</Notice>}
      </div>
    </Card>
  );
}
