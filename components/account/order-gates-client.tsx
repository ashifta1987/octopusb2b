'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Card, Notice, StatusBadge, Timeline } from '@/components/ui';
import { fmtDate } from '@/lib/format';
import {
  BL_RELEASE_STATE_LABEL,
  BL_TYPE_LABEL,
  INSPECTION_STATUS_LABEL,
  NON_CONFORMITY_NOTICE,
  buildPaymentDocumentTimeline,
  isDdpIncoterm,
  isOrderBlIncoterm,
  type BlReleaseState,
  type BlType,
  type InspectionStatus,
  type OrderGateSnapshot,
} from '@/lib/orders/gates';

export type ClassicGateActions = {
  raiseOrderDefect: (orderId: string, summary: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  acceptOrderForPayment: (orderId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  confirmOrderConformity: (orderId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
};

export function OrderGatesClient({
  orderId,
  orderCode,
  gates,
  actions,
}: {
  orderId: string;
  orderCode: string;
  gates: OrderGateSnapshot;
  actions: ClassicGateActions;
}) {
  const router = useRouter();
  const [defectOpen, setDefectOpen] = useState(false);
  const [summary, setSummary] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const steps = buildPaymentDocumentTimeline(gates, (iso) => fmtDate(iso));
  const windowOpen = gates.inspectionStatus === 'window_open';
  const defectPaused = gates.inspectionStatus === 'defect_raised';
  const canConfirmConformity = (gates.status === 'delivered' || gates.status === 'closed' || !!gates.deliveredAt) && !gates.acceptedAsConforming;
  const orderBl = isOrderBlIncoterm(gates.incoterm);
  const ddp = isDdpIncoterm(gates.incoterm);

  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, okText: string, close?: () => void) => {
    setErr(null);
    setMsg(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setErr(r.error);
        return;
      }
      close?.();
      setMsg(okText);
      router.refresh();
    });
  };

  return (
    <Card className="p-6" data-testid="order-gates-card">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h2 className="text-lg font-semibold">Inspection, payment &amp; document release</h2>
        <StatusBadge status={INSPECTION_STATUS_LABEL[gates.inspectionStatus as InspectionStatus] ?? gates.inspectionStatus} />
      </div>

      <div data-testid="order-gates-timeline">
        <Timeline
          items={steps.map((s) => ({
            title: s.label,
            body: s.detail,
            at: s.date ?? '',
            tone: s.state === 'done' ? 'done' : s.state === 'current' ? 'current' : 'todo',
          }))}
        />
      </div>

      {defectPaused && (
        <div className="mt-4" data-testid="defect-paused-banner">
          <Notice tone="amber">
            <b>Defect raised — balance due date is paused until staff resolve this.</b>
            {gates.defectSummary ? <div className="mt-1">{gates.defectSummary}</div> : null}
          </Notice>
        </div>
      )}

      {gates.defectResolvedAt && gates.defectResolution && (
        <div className="mt-4 rounded-[10px] border border-line bg-pearl p-3 text-sm" data-testid="defect-resolved-banner">
          <div className="font-semibold">Previous defect resolved ({fmtDate(gates.defectResolvedAt)})</div>
          <div className="text-muted mt-0.5">{gates.defectResolution}</div>
        </div>
      )}

      {windowOpen && (
        <div className="mt-4 rounded-[10px] border border-line bg-pearl p-4" data-testid="inspection-window-actions">
          <p className="text-sm text-muted">
            Your {gates.inspectionWindowDays}-day inspection window ends on <strong className="text-ink">{fmtDate(gates.inspectionWindowEndsAt)}</strong>. Raise a defect to pause the due date, or accept for payment.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={pending}
              onClick={() => run(() => actions.acceptOrderForPayment(orderId), 'Accepted for payment. Balance is now due.')}
              data-testid="accept-payment-btn"
            >
              Accept for payment
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={pending}
              onClick={() => {
                setErr(null);
                setDefectOpen(true);
              }}
              data-testid="raise-defect-btn"
            >
              Raise a defect
            </button>
          </div>
        </div>
      )}

      {defectOpen && (
        <div className="mt-4 rounded-[10px] border border-line p-4 space-y-3" data-testid="defect-form">
          <label htmlFor="classic-defect-summary" className="label">
            Describe the defect found in {orderCode} QC report
          </label>
          <textarea
            id="classic-defect-summary"
            className="input min-h-24 py-2"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            maxLength={2000}
            data-testid="defect-summary-input"
          />
          <div className="flex gap-2">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={pending || summary.trim().length < 3}
              onClick={() =>
                run(() => actions.raiseOrderDefect(orderId, summary), 'Defect raised. Balance due date is paused until staff resolve it.', () => {
                  setDefectOpen(false);
                  setSummary('');
                })
              }
              data-testid="submit-defect-btn"
            >
              Submit defect &amp; pause due date
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={pending} onClick={() => setDefectOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <dl className="mt-4 grid sm:grid-cols-2 gap-3 border-t border-line pt-4 text-sm" data-testid="payment-conformity-status">
        <div>
          <dt className="text-xs text-muted">Accepted for payment</dt>
          <dd className="font-semibold mt-0.5">{gates.acceptedForPayment ? `Yes${gates.acceptedForPaymentAt ? ` (${fmtDate(gates.acceptedForPaymentAt)})` : ''}` : 'Not yet'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Accepted as conforming</dt>
          <dd className="font-semibold mt-0.5">{gates.acceptedAsConforming ? `Confirmed (${fmtDate(gates.acceptedAsConformingAt)})` : 'Not confirmed (claim period unaffected)'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Post-delivery claim window</dt>
          <dd className="font-semibold mt-0.5">
            {gates.claimWindowDays} days after delivery{gates.claimWindowEndsAt ? ` · ends ${fmtDate(gates.claimWindowEndsAt)}` : ''}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Release rule</dt>
          <dd className="font-semibold mt-0.5">
            {ddp
              ? 'DDP: balance clears before shipment'
              : orderBl
                ? `${gates.incoterm}: Order BL ("To order") until balance clears`
                : gates.incoterm ?? 'Standard terms'}
          </dd>
        </div>
      </dl>

      {gates.shipment && (orderBl || (gates.shipment.blReleaseState && gates.shipment.blReleaseState !== 'not_applicable')) && (
        <div className="mt-4 rounded-[10px] bg-pearl p-4 text-sm" data-testid="buyer-bl-status">
          <div className="font-semibold mb-2">Bill of Lading status</div>
          <dl className="grid sm:grid-cols-2 gap-2">
            <div><dt className="text-xs text-muted">BL type</dt><dd className="font-semibold">{BL_TYPE_LABEL[(gates.shipment.blType ?? 'order') as BlType] ?? gates.shipment.blType ?? 'Order BL'}</dd></div>
            <div><dt className="text-xs text-muted">Consignee</dt><dd className="font-semibold">{gates.shipment.blConsignee ?? 'To order'}</dd></div>
            <div><dt className="text-xs text-muted">BL number</dt><dd className="mono font-semibold">{gates.shipment.blNumber ?? 'Pending'}</dd></div>
            <div><dt className="text-xs text-muted">Release state</dt><dd className="font-semibold">{BL_RELEASE_STATE_LABEL[(gates.shipment.blReleaseState ?? 'held') as BlReleaseState] ?? gates.shipment.blReleaseState}</dd></div>
          </dl>
        </div>
      )}

      {canConfirmConformity && (
        <div className="mt-4">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={pending}
            onClick={() => run(() => actions.confirmOrderConformity(orderId), 'Confirmed that delivered goods conform.')}
            data-testid="confirm-conformity-btn"
          >
            Confirm goods conform
          </button>
        </div>
      )}

      <p className="mt-4 text-xs text-muted rounded-[8px] bg-pearl px-3 py-2" data-testid="non-conformity-notice">
        {NON_CONFORMITY_NOTICE}
      </p>

      {msg && <div className="mt-3"><Notice tone="green">{msg}</Notice></div>}
      {err && <div className="mt-3"><Notice tone="red">{err}</Notice></div>}
    </Card>
  );
}
