'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, CheckCircle2, FileCheck2, Lock, ShieldAlert } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Card } from '@octopus/ui/components/card';
import { Field } from '@octopus/ui/components/field';
import { Modal } from '@octopus/ui/components/modal';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { Textarea } from '@octopus/ui/components/input';
import { Timeline } from '@octopus/ui/components/timeline';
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
} from '@/lib/orders/gates';
import { dateText } from '../_lib/commerce-format';
import type { OrderGatesVM } from '../_lib/order-types';
import { KV } from './commerce-ui';

export type OrderGateActions = {
  raiseOrderDefect?: (orderId: string, summary: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  acceptOrderForPayment?: (orderId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  confirmOrderConformity?: (orderId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
};

export function OrderGatesPanel({
  orderId,
  orderRef,
  gates,
  actions,
}: {
  orderId: string;
  orderRef: string;
  gates: OrderGatesVM;
  actions: OrderGateActions;
}) {
  const router = useRouter();
  const [defectOpen, setDefectOpen] = useState(false);
  const [summary, setSummary] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const steps = buildPaymentDocumentTimeline(gates, (iso) => dateText(iso) || '—');
  const windowOpen = gates.inspectionStatus === 'window_open';
  const defectPaused = gates.inspectionStatus === 'defect_raised';
  const canConfirmConformity = (gates.status === 'delivered' || gates.status === 'closed' || !!gates.deliveredAt) && !gates.acceptedAsConforming;
  const orderBl = isOrderBlIncoterm(gates.incoterm);
  const ddp = isDdpIncoterm(gates.incoterm);

  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, okText: string, close?: () => void) => {
    setError(null);
    setNotice(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setError(r.error);
        return;
      }
      close?.();
      setNotice(okText);
      router.refresh();
    });
  };

  return (
    <Card
      title="Inspection, payment & document release"
      headingLevel={2}
      data-testid="order-gates-card"
      actions={
        <StatusPill tone={defectPaused ? 'warning' : gates.balanceClearedAt ? 'success' : 'info'}>
          {INSPECTION_STATUS_LABEL[gates.inspectionStatus as InspectionStatus] ?? gates.inspectionStatus}
        </StatusPill>
      }
    >
      <div className="flex flex-col gap-4">
        <div data-testid="order-gates-timeline">
          <Timeline
            label={`${orderRef} payment and document release timeline`}
            items={steps.map((s) => ({
              id: s.id,
              title: s.label,
              description: s.detail,
              date: s.date ?? undefined,
              state: s.state === 'done' ? 'done' : s.state === 'current' || s.state === 'paused' || s.state === 'blocked' ? 'current' : 'next',
            }))}
          />
        </div>

        {defectPaused ? (
          <div className="rounded-ods-control border border-ods-warning/30 bg-ods-warning-tint p-3 text-ods-small text-ods-warning" role="status" data-testid="defect-paused-banner">
            <p className="m-0 flex items-center gap-1.5 font-semibold">
              <AlertTriangle aria-hidden className="size-4" /> Defect raised — balance due date is paused until staff resolve this
            </p>
            {gates.defectSummary ? <p className="m-0 mt-1 text-ods-navy">{gates.defectSummary}</p> : null}
          </div>
        ) : null}

        {gates.defectResolvedAt && gates.defectResolution ? (
          <div className="rounded-ods-control border border-ods-line bg-ods-canvas p-3 text-ods-small" data-testid="defect-resolved-banner">
            <p className="m-0 font-semibold text-ods-navy">Previous defect resolved ({dateText(gates.defectResolvedAt)})</p>
            <p className="m-0 mt-1 text-ods-slate">{gates.defectResolution}</p>
          </div>
        ) : null}

        {windowOpen ? (
          <div className="flex flex-wrap items-center gap-2 rounded-ods-control border border-ods-line bg-ods-canvas p-3" data-testid="inspection-window-actions">
            <p className="m-0 w-full text-ods-small text-ods-slate">
              Your {gates.inspectionWindowDays}-day inspection window ends on{' '}
              <strong className="text-ods-navy">{dateText(gates.inspectionWindowEndsAt)}</strong>. Raise a defect to pause the due date, or accept for payment.
            </p>
            {actions.acceptOrderForPayment ? (
              <Button
                size="sm"
                loading={pending}
                onClick={() => run(() => actions.acceptOrderForPayment!(orderId), 'Accepted for payment. Balance is now due.')}
                data-testid="accept-payment-btn"
              >
                Accept for payment
              </Button>
            ) : null}
            {actions.raiseOrderDefect ? (
              <Button size="sm" variant="secondary" disabled={pending} onClick={() => setDefectOpen(true)} data-testid="raise-defect-btn">
                Raise a defect
              </Button>
            ) : null}
          </div>
        ) : null}

        <dl className="m-0 grid gap-3 border-t border-ods-line pt-3 text-ods-small ods-tablet:grid-cols-2" data-testid="payment-conformity-status">
          <KV k="Accepted for payment">
            {gates.acceptedForPayment ? (
              <span className="inline-flex items-center gap-1 text-ods-success">
                <CheckCircle2 aria-hidden className="size-4" /> Yes{gates.acceptedForPaymentAt ? ` (${dateText(gates.acceptedForPaymentAt)})` : ''}
              </span>
            ) : (
              'Not yet'
            )}
          </KV>
          <KV k="Accepted as conforming">
            {gates.acceptedAsConforming ? (
              <span className="inline-flex items-center gap-1 text-ods-success">
                <FileCheck2 aria-hidden className="size-4" /> Confirmed{gates.acceptedAsConformingAt ? ` (${dateText(gates.acceptedAsConformingAt)})` : ''}
              </span>
            ) : (
              <span className="text-ods-slate">Not confirmed (claim period unaffected)</span>
            )}
          </KV>
          <KV k="Post-delivery claim window">
            {gates.claimWindowDays} days after delivery
            {gates.claimWindowEndsAt ? ` · ends ${dateText(gates.claimWindowEndsAt)}` : ''}
          </KV>
          <KV k="Release rule">
            {ddp ? (
              <span className="inline-flex items-center gap-1">
                <Lock aria-hidden className="size-3.5" /> DDP: balance clears before shipment
              </span>
            ) : orderBl ? (
              <span className="inline-flex items-center gap-1">
                <Lock aria-hidden className="size-3.5" /> {gates.incoterm}: Order BL (&quot;To order&quot;) until balance clears
              </span>
            ) : (
              gates.incoterm ?? 'Standard terms'
            )}
          </KV>
        </dl>

        {gates.shipment && (orderBl || (gates.shipment.blReleaseState && gates.shipment.blReleaseState !== 'not_applicable')) ? (
          <div className="rounded-ods-control border border-ods-line bg-ods-canvas p-3 text-ods-small" data-testid="buyer-bl-status">
            <p className="m-0 font-semibold text-ods-navy">Bill of Lading status</p>
            <dl className="m-0 mt-2 grid gap-2 ods-tablet:grid-cols-2">
              <KV k="BL type">{BL_TYPE_LABEL[(gates.shipment.blType ?? 'order') as BlType] ?? gates.shipment.blType ?? 'Order BL'}</KV>
              <KV k="Consignee">{gates.shipment.blConsignee ?? 'To order'}</KV>
              <KV k="BL number">
                <span className="font-mono">{gates.shipment.blNumber ?? 'Pending'}</span>
              </KV>
              <KV k="Release state">
                {BL_RELEASE_STATE_LABEL[(gates.shipment.blReleaseState ?? 'held') as BlReleaseState] ?? gates.shipment.blReleaseState}
                {gates.shipment.blReleasedAt ? ` (${dateText(gates.shipment.blReleasedAt)})` : ''}
              </KV>
            </dl>
          </div>
        ) : null}

        {canConfirmConformity && actions.confirmOrderConformity ? (
          <div>
            <Button
              size="sm"
              variant="secondary"
              loading={pending}
              onClick={() => run(() => actions.confirmOrderConformity!(orderId), 'Confirmed that delivered goods conform.')}
              data-testid="confirm-conformity-btn"
            >
              Confirm goods conform
            </Button>
          </div>
        ) : null}

        <p className="m-0 rounded-ods-control bg-ods-canvas px-3 py-2 text-ods-small text-ods-slate" data-testid="non-conformity-notice">
          <ShieldAlert aria-hidden className="me-1 inline size-4 align-text-bottom text-ods-navy" />
          {NON_CONFORMITY_NOTICE}
        </p>

        {notice ? (
          <p className="m-0 rounded-ods-control bg-ods-success-tint p-3 text-ods-small text-ods-success" role="status">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p className="m-0 rounded-ods-control bg-ods-danger-tint p-3 text-ods-small text-ods-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <Modal
        open={defectOpen}
        onClose={() => setDefectOpen(false)}
        title={`Raise an inspection defect · ${orderRef}`}
        description="Raising a defect pauses the balance due date until our team resolves it."
        footer={
          <>
            <Button variant="secondary" onClick={() => setDefectOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button
              loading={pending}
              disabled={summary.trim().length < 3}
              onClick={() =>
                actions.raiseOrderDefect &&
                run(() => actions.raiseOrderDefect!(orderId, summary), 'Defect raised. Balance due date is paused until staff resolve it.', () => {
                  setDefectOpen(false);
                  setSummary('');
                })
              }
              data-testid="submit-defect-btn"
            >
              Submit defect &amp; pause due date
            </Button>
          </>
        }
      >
        <Field label="Describe the defect found in the QC report" required>
          {(c) => <Textarea {...c} rows={4} maxLength={2000} value={summary} onChange={(e) => setSummary(e.target.value)} data-testid="defect-summary-input" />}
        </Field>
        {error ? (
          <p className="m-0 mt-2 text-ods-small text-ods-danger" role="alert">
            {error}
          </p>
        ) : null}
      </Modal>
    </Card>
  );
}
