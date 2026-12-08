'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, CheckCircle2, CircleCheck, FileText, Lock, Save, Send, Upload } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { formatDate } from '@octopus/ui/format';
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
} from '@/lib/orders/gates';
import type { OrderShipmentVM, StaffOrderGatesVM } from '../_lib/types';
import type { MoveResult } from '../actions';

export type StaffOrderGateActions = {
  saveQcReport?: (orderId: string, fd: FormData) => Promise<MoveResult>;
  issueQcReport?: (orderId: string, documentId?: string | null) => Promise<MoveResult>;
  resolveDefect?: (orderId: string, resolution: string, action?: 'resume_window' | 'reset_window' | 'due_now') => Promise<MoveResult>;
  releaseBl?: (shipmentId: string, input: { releaseState: 'released' | 'telex_released' | 'surrendered'; blNumber?: string; reason?: string; orderId?: string }) => Promise<MoveResult>;
};

export function OfficeOrderGatesPanel({
  orderId,
  orderCode,
  gates,
  shipments,
  canEdit,
  canPay,
  actions,
  fixture,
}: {
  orderId: string;
  orderCode: string;
  gates: StaffOrderGatesVM;
  shipments: OrderShipmentVM[] | null;
  canEdit: boolean;
  canPay: boolean;
  actions: StaffOrderGateActions;
  fixture?: boolean;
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
  const steps = buildPaymentDocumentTimeline(gates, (iso) => (iso ? formatDate(iso) : '—'));
  const canUploadQc = canEdit && !['pi_issued', 'deposit_pending', 'cancelled', 'delivered', 'closed'].includes(gates.status);
  const canReleaseBl = canEdit || canPay;
  const relevantShips = (shipments ?? []).filter((s) => orderBl || (s.blReleaseState && s.blReleaseState !== 'not_applicable') || s.blNumber);

  const run = (fn: () => Promise<MoveResult>) => {
    setErr(null);
    setMsg(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setErr(r.error);
        return;
      }
      setMsg(r.message ?? 'Updated');
      if (!fixture) router.refresh();
    });
  };

  const submitQc = () => {
    if (!actions.saveQcReport) return;
    const fd = new FormData();
    fd.set('result', result);
    fd.set('summary', summary);
    fd.set('issue_now', issueNow ? 'true' : 'false');
    if (file) fd.set('file', file);
    run(async () => {
      const r = await actions.saveQcReport!(orderId, fd);
      if (r.ok) {
        setSummary('');
        setFile(null);
      }
      return r;
    });
  };

  return (
    <Card
      title={`Inspection, payment & document gates · ${orderCode}`}
      headingLevel={2}
      data-testid="staff-order-gates"
      actions={
        <StatusPill tone={gates.inspectionStatus === 'defect_raised' ? 'warning' : cleared ? 'success' : 'info'}>
          {INSPECTION_STATUS_LABEL[gates.inspectionStatus as InspectionStatus] ?? gates.inspectionStatus}
        </StatusPill>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid gap-2 ods-tablet:grid-cols-4" data-testid="staff-gates-timeline">
          {steps.map((st) => (
            <div key={st.id} className="rounded-ods-control border border-ods-line bg-ods-canvas p-2.5 text-ods-small">
              <div className="font-semibold text-ods-navy">{st.label}</div>
              <div className="mt-1 text-ods-slate">{st.detail}</div>
            </div>
          ))}
        </div>

        <dl className="m-0 grid grid-cols-2 gap-3 border-t border-ods-line pt-3 text-ods-small ods-tablet:grid-cols-4" data-testid="staff-payment-conformity">
          <div>
            <dt className="text-ods-slate">Accepted for payment</dt>
            <dd className="m-0 font-semibold text-ods-navy">
              {gates.acceptedForPayment ? `Yes (${gates.acceptedForPaymentAt ? formatDate(gates.acceptedForPaymentAt) : 'cleared'})` : 'Not yet'}
            </dd>
          </div>
          <div>
            <dt className="text-ods-slate">Accepted as conforming</dt>
            <dd className="m-0 font-semibold text-ods-navy">
              {gates.acceptedAsConforming ? `Confirmed (${gates.acceptedAsConformingAt ? formatDate(gates.acceptedAsConformingAt) : ''})` : 'No (claim window preserved)'}
            </dd>
          </div>
          <div>
            <dt className="text-ods-slate">Inspection window</dt>
            <dd className="m-0 font-semibold text-ods-navy">
              {gates.inspectionWindowDays} days
              {gates.inspectionWindowEndsAt ? ` · ends ${formatDate(gates.inspectionWindowEndsAt)}` : ''}
            </dd>
          </div>
          <div>
            <dt className="text-ods-slate">Claim window (post-delivery)</dt>
            <dd className="m-0 font-semibold text-ods-navy">
              {gates.claimWindowDays} days
              {gates.claimWindowEndsAt ? ` · until ${formatDate(gates.claimWindowEndsAt)}` : ''}
            </dd>
          </div>
        </dl>

        {ddp && !cleared ? (
          <div className="rounded-ods-control border border-ods-danger/30 bg-ods-danger-tint p-3 text-ods-small text-ods-danger" role="status" data-testid="ddp-gate-notice">
            <Lock aria-hidden className="me-1 inline size-4 align-text-bottom" />
            <b>DDP shipment gate:</b> Full balance payment must clear before a B2B shipment can be booked or dispatched.
          </div>
        ) : null}

        {gates.inspectionStatus === 'defect_raised' ? (
          <div className="rounded-ods-control border border-ods-warning/30 bg-ods-warning-tint p-3 text-ods-small" data-testid="staff-defect-box">
            <div className="flex items-center gap-1.5 font-semibold text-ods-warning">
              <AlertTriangle aria-hidden className="size-4" /> Open inspection defect (due date paused)
            </div>
            {gates.defectSummary ? <p className="m-0 mt-1 text-ods-navy">{gates.defectSummary}</p> : null}
            {canEdit && actions.resolveDefect ? (
              <div className="mt-3 flex flex-col gap-2 border-t border-ods-warning/20 pt-3">
                <Field label="Resolution note (shown to buyer)">
                  <Textarea rows={2} value={resolution} onChange={(e) => setResolution(e.target.value)} data-testid="defect-resolution-input" />
                </Field>
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label="Inspection window resolution action"
                    value={resolveAction}
                    onChange={(e) => setResolveAction(e.target.value as typeof resolveAction)}
                    data-testid="defect-resolve-action"
                  >
                    <option value="resume_window">Resume remaining inspection window</option>
                    <option value="reset_window">Restart full {gates.inspectionWindowDays}-day inspection window</option>
                    <option value="due_now">Resolve &amp; make balance due now</option>
                  </Select>
                  <Button
                    size="sm"
                    intent="success"
                    appearance="solid"
                    iconStart={CircleCheck}
                    loading={pending}
                    disabled={resolution.trim().length < 3}
                    onClick={() =>
                      run(async () => {
                        const r = await actions.resolveDefect!(orderId, resolution, resolveAction);
                        if (r.ok) setResolution('');
                        return r;
                      })
                    }
                    data-testid="resolve-defect-btn"
                  >
                    Resolve defect
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {gates.qcDraft && canEdit && actions.issueQcReport ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-ods-control border border-ods-line bg-ods-canvas p-3 text-ods-small" data-testid="qc-draft-banner">
            <div>
              <b>Draft QC report ready:</b> <span className="font-mono">{gates.qcDraft.number}</span> ({gates.qcDraft.result})
            </div>
            <Button size="sm" intent="create" appearance="solid" iconStart={Send} loading={pending} onClick={() => run(() => actions.issueQcReport!(orderId, gates.qcDraft!.id))} data-testid="issue-qc-btn">
              Issue to buyer &amp; start {gates.inspectionWindowDays}d window
            </Button>
          </div>
        ) : null}

        {canUploadQc && actions.saveQcReport ? (
          <details className="rounded-ods-control border border-ods-line p-3" data-testid="upload-qc-panel" open={gates.inspectionStatus === 'not_started'}>
            <summary className="flex cursor-pointer items-center gap-2 font-semibold text-ods-navy">
              <Upload aria-hidden className="size-4" /> Upload / issue QC inspection report
            </summary>
            <div className="mt-3 grid gap-3">
              <div className="grid gap-3 ods-tablet:grid-cols-2">
                <Field label="Outcome">
                  <Select value={result} onChange={(e) => setResult(e.target.value as typeof result)} data-testid="qc-result-select">
                    <option value="pass">Pass</option>
                    <option value="pass_with_remarks">Pass with remarks</option>
                    <option value="fail">Fail</option>
                  </Select>
                </Field>
                <Field label="Report file (PDF / image, optional)">
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png,image/webp"
                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                    className="block w-full text-ods-small"
                    aria-label="Report file (PDF / image, optional)"
                    data-testid="qc-file-input"
                  />
                </Field>
              </div>
              <Field label="Inspection findings summary" required={!file}>
                <Textarea rows={2} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="AQL sample, measurements, defects found, photos summary…" data-testid="qc-summary-input" />
              </Field>
              <label className="inline-flex items-center gap-2 text-ods-small text-ods-navy">
                <input type="checkbox" checked={issueNow} onChange={(e) => setIssueNow(e.target.checked)} data-testid="qc-issue-now" />
                Issue immediately to buyer (starts {gates.inspectionWindowDays}-day inspection window)
              </label>
              <div>
                <Button size="sm" intent="success" appearance="solid" iconStart={Save} loading={pending} disabled={summary.trim().length < 3 && !file} onClick={submitQc} data-testid="save-qc-btn">
                  {issueNow ? 'Upload & issue QC report' : 'Save QC report draft'}
                </Button>
              </div>
            </div>
          </details>
        ) : null}

        {relevantShips.length > 0 ? (
          <div className="rounded-ods-control border border-ods-line bg-ods-canvas p-3" data-testid="staff-bl-panel">
            <h3 className="m-0 mb-2 flex items-center gap-1.5 text-ods-body font-semibold text-ods-navy">
              <FileText aria-hidden className="size-4" /> Bill of Lading gate ({gates.incoterm ?? 'Ocean'})
            </h3>
            <div className="flex flex-col gap-3">
              {relevantShips.map((sh) => {
                const rel = (sh.blReleaseState ?? 'held') as BlReleaseState;
                const isReleased = rel === 'released' || rel === 'telex_released' || rel === 'surrendered';
                const blNum = blNumByShip[sh.id] ?? sh.blNumber ?? '';
                const blReason = blReasonByShip[sh.id] ?? '';
                return (
                  <div key={sh.id} className="rounded-ods-control border border-ods-line bg-ods-surface p-3 text-ods-small" data-testid={`bl-card-${sh.id}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono font-semibold text-ods-navy">{sh.code ?? sh.trackingNo ?? sh.id}</span> ·{' '}
                        {BL_TYPE_LABEL[(sh.blType ?? 'order') as BlType] ?? sh.blType ?? 'Order BL'} · Consignee:{' '}
                        <b>{sh.blConsignee ?? 'To order'}</b>
                      </div>
                      <StatusPill tone={isReleased ? 'success' : cleared ? 'info' : 'warning'} data-testid="bl-release-pill">
                        {BL_RELEASE_STATE_LABEL[rel] ?? rel}
                      </StatusPill>
                    </div>
                    {sh.blNumber ? (
                      <div className="mt-1 text-ods-slate">
                        BL number: <span className="font-mono font-semibold text-ods-navy">{sh.blNumber}</span>
                        {sh.blReleasedAt ? ` · Released ${formatDate(sh.blReleasedAt)}` : ''}
                      </div>
                    ) : null}
                    {canReleaseBl && !isReleased && actions.releaseBl ? (
                      <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-ods-line pt-2">
                        <Field label="BL number">
                          <Input
                            value={blNum}
                            onChange={(e) => setBlNumByShip({ ...blNumByShip, [sh.id]: e.target.value })}
                            placeholder="e.g. OOLU202611001"
                            className="font-mono"
                            data-testid="bl-number-input"
                          />
                        </Field>
                        <Field label="Release note (optional)">
                          <Input value={blReason} onChange={(e) => setBlReasonByShip({ ...blReasonByShip, [sh.id]: e.target.value })} placeholder="Confirmed cleared" />
                        </Field>
                        <Button
                          size="sm"
                          intent="success"
                          appearance="solid"
                          iconStart={CircleCheck}
                          loading={pending}
                          onClick={() => run(() => actions.releaseBl!(sh.id, { releaseState: 'released', blNumber: blNum, reason: blReason, orderId }))}
                          data-testid="release-bl-btn"
                        >
                          Release BL
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          intent="success"
                          appearance="outline"
                          iconStart={Send}
                          loading={pending}
                          onClick={() => run(() => actions.releaseBl!(sh.id, { releaseState: 'telex_released', blNumber: blNum, reason: blReason, orderId }))}
                          data-testid="telex-release-bl-btn"
                        >
                          Telex release
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          intent="success"
                          appearance="outline"
                          iconStart={CircleCheck}
                          loading={pending}
                          onClick={() => run(() => actions.releaseBl!(sh.id, { releaseState: 'surrendered', blNumber: blNum, reason: blReason, orderId }))}
                          data-testid="surrender-bl-btn"
                        >
                          Surrender
                        </Button>
                      </div>
                    ) : null}
                    {!cleared && !isReleased ? (
                      <p className="m-0 mt-2 text-ods-small text-ods-warning">
                        <Lock aria-hidden className="me-1 inline size-3.5" /> Balance has not cleared — BL release and telex release are blocked in the database.
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        <p className="m-0 text-ods-small text-ods-slate">
          <CheckCircle2 aria-hidden className="me-1 inline size-4 text-ods-navy" />
          {NON_CONFORMITY_NOTICE}
        </p>

        {msg ? (
          <p className="m-0 rounded-ods-control bg-ods-success-tint p-2.5 text-ods-small text-ods-success" role="status">
            {msg}
          </p>
        ) : null}
        {err ? (
          <p className="m-0 rounded-ods-control bg-ods-danger-tint p-2.5 text-ods-small text-ods-danger" role="alert">
            {err}
          </p>
        ) : null}
      </div>
    </Card>
  );
}
