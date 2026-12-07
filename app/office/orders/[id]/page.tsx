import { Suspense } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireStaff, can } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { withSuppliers } from '@/components/backoffice/hidden-columns';
import { Card, PageHeader, StatusBadge, Money, Timeline, OrderProgress, EmptyState } from '@/components/ui';
import { DocumentButton } from '@/components/client';
import { ReasonButton } from '@/components/backoffice/action-form';
import { ClassicOfficeOrderGatesPanel } from '@/components/backoffice/order-gates-panel';
import { one } from '@/components/backoffice/server-utils';
import { fmtDate, humanize, money } from '@/lib/format';
import { BL_RELEASE_STATE_LABEL, BL_TYPE_LABEL, isBalanceCleared, isOrderBlIncoterm, type BlReleaseState, type BlType } from '@/lib/orders/gates';
import {
  issueOrderQcReport,
  releaseShipmentBl,
  resolveOrderDefect,
  saveOrderQcReport,
  transitionOrder,
} from '../../actions';
import { recordPaymentStepUp } from './payment-actions';
import { ActionForm as PaymentForm } from '@/components/admin/client';
import { StepUpCallout, StepUpNote } from '@/components/admin/step-up';
import { b2bShippingAccess } from '@/lib/warehouse-retire';
import { StaffOrderProfitabilityEmbed } from '@/components/pricing/staff-order-profitability-embed';

export const metadata = { title: 'Order' };

// mirrors order_transition_allowed()
const NEXT: Record<string, string[]> = {
  pi_issued: ['deposit_pending', 'cancelled'], deposit_pending: ['deposit_paid', 'cancelled'], deposit_paid: ['confirmed'], confirmed: ['in_production'],
  in_production: ['qc', 'balance_pending'], qc: ['balance_pending'], balance_pending: ['balance_paid', 'ready_to_ship'], balance_paid: ['ready_to_ship'],
  ready_to_ship: ['shipped'], shipped: ['delivered'], delivered: ['closed', 'disputed'], disputed: ['closed'],
};

async function OfficeOrderContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await requireStaff('orders', 'view', `/office/orders/${id}`);
  const sb = await createClient();
  const { data: oRow } = await sb.from('orders')
    .select(
      'id, code, title, status, quantity, unit_price_cents, shipping_cents, total_cents, deposit_cents, deposit_pct, paid_cents, currency, incoterm, created_at, delivered_at, claim_visible_until, claim_hidden_until, inspection_window_days, inspection_report_doc_id, inspection_status, inspection_issued_at, inspection_window_ends_at, inspection_paused_at, inspection_remaining_seconds, defect_raised_at, defect_summary, defect_resolved_at, defect_resolution, balance_due_at, balance_cleared_at, accepted_for_payment, accepted_for_payment_at, accepted_as_conforming, accepted_as_conforming_at, claim_window_days, claim_window_ends_at, organizations(id, name, country, city, kyc_status), quotes(code), rfqs(code)',
    )
    .eq('id', id).maybeSingle();
  if (!oRow) notFound();
  const canSeeSuppliers = s.isAdmin || can(s, 'suppliers', 'view') || can(s, 'finance', 'view');
  const canEdit = can(s, 'orders', 'edit');
  const canDownloadLabels = s.isAdmin || canEdit || can(s, 'warehouse', 'view');
  // W7 (audit F-05): carrier name and service only for admin / orders editors / Finance / warehouse:view — same rule as
  // Warehouse OS › B2B shipments (lib/warehouse-retire b2bShippingAccess). Support alone reads waybill, status and code.
  const canSeeCarrier = b2bShippingAccess({ isAdmin: s.isAdmin, can: (area, action) => can(s, area, action) }).canSeeCarrier;
  const canPay = can(s, 'finance', 'approve');
  // suppliers(...) embed went through orders.supplier_id (hidden, migration 195): load only when caller holds supplier/finance permission
  const [o] = canSeeSuppliers
    ? await withSuppliers(sb, 'orders', [oRow], 'code, legal_name, country')
    : [{ ...oRow, supplier_id: null as string | null, suppliers: null as { code: string; legal_name: string; country: string } | null }];
  const [{ data: events }, { data: docs }, { data: pays }, { data: shipsRaw }] = await Promise.all([
    sb.from('order_events').select('id, kind, title, body, created_at').eq('order_id', id).order('created_at'),
    sb.from('documents').select('id, doc_type, number, amount_cents, currency, status, data, created_at').eq('order_id', id).order('created_at'),
    sb.from('payments').select('id, purpose, method, amount_cents, currency, reference, status, created_at').eq('order_id', id).order('created_at'),
    sb.from('shipments').select('id, code, tracking_no, status, service_code, label_url, created_at, bl_type, bl_number, bl_consignee, bl_release_state, bl_released_at, divisions(code)').eq('order_id', id).order('created_at'),
  ]);
  const shipIds = (shipsRaw ?? []).map((sh) => sh.id as string);
  const { data: carrierRows } = canSeeCarrier && shipIds.length ? await sb.rpc('get_shipment_carriers', { p_ids: shipIds }) : { data: [] as { shipment_id: string; carrier_name: string | null }[] };
  const carrierMap = new Map<string, string | null>((carrierRows ?? []).map((r: { shipment_id: string; carrier_name: string | null }) => [r.shipment_id, r.carrier_name]));
  const ships = (shipsRaw ?? []).map((sh) => ({
    ...sh,
    label_url: canDownloadLabels ? sh.label_url : null,
    carrier_name: canSeeCarrier ? (carrierMap.get(sh.id) ?? null) : null,
    service_code: canSeeCarrier ? sh.service_code : null,
  }));
  const org = one(o.organizations as unknown as { id: string; name: string; country: string | null; city: string | null; kyc_status: string } | null);
  const sup = canSeeSuppliers ? one(o.suppliers as unknown as { code: string; legal_name: string; country: string } | null) : null;
  // record_payment is a money action with step-up (SPEC §17.3): show "Confirm with your code" when the code is already stale
  const payFresh = canPay ? (await sb.rpc('mfa_fresh')).data as boolean | null : null;
  const outstanding = o.total_cents - o.paid_cents;
  const depositDue = Math.max(0, o.deposit_cents - o.paid_cents);
  const balanceCleared = isBalanceCleared({ totalCents: o.total_cents, paidCents: o.paid_cents, balanceClearedAt: (o.balance_cleared_at as string | null) ?? null });
  const defectOpen = String(o.inspection_status ?? '') === 'defect_raised';
  const next = (NEXT[o.status] ?? []).filter((t) => {
    if (t === 'shipped') return false;
    if (defectOpen && (t === 'balance_pending' || t === 'ready_to_ship')) return false;
    if (o.status === 'balance_pending' && t === 'ready_to_ship' && !balanceCleared && !isOrderBlIncoterm(o.incoterm)) return false;
    return true;
  });
  const qcDocs = (docs ?? []).filter((d) => d.doc_type === 'qc_report');
  const qcDraftRow = [...qcDocs].reverse().find((d) => d.status === 'draft') ?? null;
  const qcIssuedRow = [...qcDocs].reverse().find((d) => d.status !== 'draft') ?? null;
  const firstShip = ships[0] ?? null;

  return (
    <>
      <PageHeader
        eyebrow={<nav aria-label="Breadcrumb" className="text-sm text-muted"><Link href="/office/orders">Orders</Link> / {o.code}</nav>}
        title={`${o.code} · ${o.title}`}
        subtitle={[org?.name ?? '', [org?.city, org?.country].filter(Boolean).join(', '), canSeeSuppliers ? `supplier ${sup?.code ?? '—'}` : null, `created ${fmtDate(o.created_at)}`].filter(Boolean).join(' · ')}
        actions={<StatusBadge status={o.status} />}
      />
      <div className="card p-6 mb-6"><OrderProgress status={o.status} /></div>
      <div className="grid lg:grid-cols-[1fr_380px] gap-6 items-start">
        <div className="space-y-6">
          <Card title="Summary">
            <dl className="grid sm:grid-cols-3 gap-4 px-6 pb-6 text-[15px]">
              <div><dt className="text-sm text-muted">Quantity</dt><dd className="font-semibold">{o.quantity.toLocaleString()} × {money(o.unit_price_cents, o.currency)}</dd></div>
              <div><dt className="text-sm text-muted">Shipping</dt><dd><Money cents={o.shipping_cents} currency={o.currency} /></dd></div>
              <div><dt className="text-sm text-muted">Total</dt><dd><Money cents={o.total_cents} currency={o.currency} /></dd></div>
              <div><dt className="text-sm text-muted">Deposit ({o.deposit_pct}%)</dt><dd><Money cents={o.deposit_cents} currency={o.currency} /></dd></div>
              <div><dt className="text-sm text-muted">Paid</dt><dd><Money cents={o.paid_cents} currency={o.currency} /></dd></div>
              <div><dt className="text-sm text-muted">Outstanding</dt><dd><Money cents={outstanding} currency={o.currency} className={outstanding > 0 ? 'text-warn' : 'text-ok'} /></dd></div>
              <div><dt className="text-sm text-muted">Incoterm</dt><dd className="font-semibold">{o.incoterm ?? '—'}</dd></div>
              <div><dt className="text-sm text-muted">Quote / RFQ</dt><dd className="mono text-sm">{one(o.quotes as unknown as { code: string } | null)?.code ?? '—'} · {one(o.rfqs as unknown as { code: string } | null)?.code ?? '—'}</dd></div>
              {canSeeSuppliers && <div><dt className="text-sm text-muted">Supplier</dt><dd className="text-sm"><span className="mono">{sup?.code}</span> · {sup?.legal_name}</dd></div>}
              {o.delivered_at && <div className="sm:col-span-3 text-sm text-muted">Delivered {fmtDate(o.delivered_at)} · visible-defect claims until {fmtDate(o.claim_visible_until)} · hidden-defect claims until {fmtDate((o.claim_window_ends_at as string | null) ?? o.claim_hidden_until)}</div>}
            </dl>
          </Card>

          <ClassicOfficeOrderGatesPanel
            orderId={o.id}
            orderCode={o.code}
            canEdit={canEdit}
            canPay={canPay}
            actions={{ saveOrderQcReport, issueOrderQcReport, resolveOrderDefect, releaseShipmentBl }}
            qcDraft={qcDraftRow ? { id: qcDraftRow.id, number: qcDraftRow.number, result: String((qcDraftRow.data as Record<string, unknown> | null)?.result ?? 'pass') } : null}
            shipments={ships.map((sh) => ({
              id: sh.id as string,
              code: (sh.code as string | null) ?? null,
              tracking_no: (sh.tracking_no as string | null) ?? null,
              bl_type: (sh.bl_type as string | null) ?? null,
              bl_number: (sh.bl_number as string | null) ?? null,
              bl_consignee: (sh.bl_consignee as string | null) ?? null,
              bl_release_state: (sh.bl_release_state as string | null) ?? null,
              bl_released_at: (sh.bl_released_at as string | null) ?? null,
            }))}
            gates={{
              status: o.status,
              incoterm: o.incoterm,
              totalCents: Number(o.total_cents),
              paidCents: Number(o.paid_cents),
              inspectionStatus: String(o.inspection_status ?? 'not_started'),
              inspectionWindowDays: Number(o.inspection_window_days ?? 7),
              inspectionIssuedAt: (o.inspection_issued_at as string | null) ?? null,
              inspectionWindowEndsAt: (o.inspection_window_ends_at as string | null) ?? null,
              inspectionPausedAt: (o.inspection_paused_at as string | null) ?? null,
              inspectionRemainingSeconds: o.inspection_remaining_seconds == null ? null : Number(o.inspection_remaining_seconds),
              defectRaisedAt: (o.defect_raised_at as string | null) ?? null,
              defectSummary: (o.defect_summary as string | null) ?? null,
              defectResolvedAt: (o.defect_resolved_at as string | null) ?? null,
              defectResolution: (o.defect_resolution as string | null) ?? null,
              balanceDueAt: (o.balance_due_at as string | null) ?? null,
              balanceClearedAt: (o.balance_cleared_at as string | null) ?? null,
              acceptedForPayment: Boolean(o.accepted_for_payment),
              acceptedForPaymentAt: (o.accepted_for_payment_at as string | null) ?? null,
              acceptedAsConforming: Boolean(o.accepted_as_conforming),
              acceptedAsConformingAt: (o.accepted_as_conforming_at as string | null) ?? null,
              claimWindowDays: Number(o.claim_window_days ?? 30),
              claimWindowEndsAt: ((o.claim_window_ends_at as string | null) ?? (o.claim_hidden_until as string | null)) ?? null,
              deliveredAt: (o.delivered_at as string | null) ?? null,
              qcDocNumber: qcIssuedRow?.number ?? null,
              shipment: firstShip
                ? {
                    blType: (firstShip.bl_type as string | null) ?? null,
                    blNumber: (firstShip.bl_number as string | null) ?? null,
                    blConsignee: (firstShip.bl_consignee as string | null) ?? null,
                    blReleaseState: (firstShip.bl_release_state as string | null) ?? null,
                    blReleasedAt: (firstShip.bl_released_at as string | null) ?? null,
                  }
                : null,
            }}
          />

          <Card title="Documents">
            {!docs?.length ? <EmptyState title="No documents yet" /> : (
              <ul className="px-6 pb-6 space-y-2">
                {docs.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center gap-3 border border-line rounded-[10px] px-4 py-2">
                    <span className="mono text-sm font-semibold">{d.number}</span>
                    <span className="text-sm text-muted">{humanize(d.doc_type)}</span>
                    <Money cents={d.amount_cents} currency={d.currency} className="text-sm" />
                    <StatusBadge status={d.status ?? 'issued'} />
                    <span className="ml-auto"><DocumentButton docId={d.id} compact /></span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Payments">
            {!pays?.length ? <EmptyState title="No payments recorded" /> : (
              <ul className="px-6 pb-6 divide-y divide-line">
                {pays.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                    <Money cents={p.amount_cents} currency={p.currency} /> <span>{humanize(p.purpose)} · {humanize(p.method)}</span>
                    <span className="mono text-muted">{p.reference}</span>
                    <span className="text-muted">{fmtDate(p.created_at, true)}</span>
                    <span className="ml-auto"><StatusBadge status={p.status} /></span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Order events">
            <div className="px-6 pb-6"><Timeline items={(events ?? []).map((e) => ({ title: e.title, body: e.body, at: e.created_at }))} /></div>
          </Card>
        </div>
        <div className="space-y-6">
          <Card title="Move order">
            <div className="px-6 pb-6">
              {!canEdit ? <p className="text-sm text-muted">View only.</p> : !next.length && o.status !== 'ready_to_ship' ? <p className="text-sm text-muted">No further moves from {humanize(o.status)}.</p> : (
                <div className="flex flex-wrap gap-2">
                  {next.map((to) => ['cancelled', 'disputed'].includes(to)
                    ? <ReasonButton key={to} action={transitionOrder.bind(null, o.id, to)} label={humanize(to)} title={`${humanize(to)} ${o.code}`} className="btn btn-ghost btn-sm text-bad" danger confirmLabel={humanize(to)} />
                    : <ReasonButton key={to} action={transitionOrder.bind(null, o.id, to)} label={`→ ${humanize(to)}`} title={`Move ${o.code} to ${humanize(to)}`} placeholder="Note for the order timeline (optional)" required={false} className="btn btn-primary btn-sm" confirmLabel="Move" />)}
                  {o.status === 'ready_to_ship' && <Link href={`/office/shipping/b2b-shipments?order=${o.id}`} className="btn btn-primary btn-sm">Create shipment →</Link>}
                </div>
              )}
              <p className="text-xs text-muted mt-3">Moves follow the order state machine; payment steps advance automatically when Finance matches money.</p>
            </div>
          </Card>
          <Card title="Record bank payment">
            <div className="px-6 pb-6">
              {!canPay ? <p className="text-sm text-muted">Only Finance can record payments.</p> : outstanding <= 0 ? <p className="text-sm text-ok">Fully paid.</p> : (
                <>
                {payFresh === false && <div className="mb-3"><StepUpCallout path={`/office/orders/${o.id}`} text="Recording a payment needs a fresh 2FA code (yours is older than 10 minutes)." /></div>}
                <PaymentForm action={recordPaymentStepUp.bind(null, o.id)} submitLabel="Record payment" resetOnSuccess confirm={`Record this payment in ${o.currency}? It posts to the ledger and cannot be edited.`}>
                  <div className="space-y-3">
                    <div>
                      <label htmlFor="rp-amt" className="label">Amount ({o.currency})</label>
                      <p className="text-xs text-muted mb-1">This order is locked in {o.currency}; record the amount received in {o.currency}.</p>
                      <input id="rp-amt" name="amount" type="number" step="0.01" min="0.01" max={outstanding / 100} defaultValue={((depositDue || outstanding) / 100).toFixed(2)} className="input mono" required />
                      <p className="text-xs text-muted mt-1">{depositDue > 0 ? `Deposit due ${money(depositDue, o.currency)}` : `Balance due ${money(outstanding, o.currency)}`}</p>
                    </div>
                    <div>
                      <label htmlFor="rp-m" className="label">Method</label>
                      <select id="rp-m" name="method" className="input"><option value="bank_transfer">Bank transfer</option><option value="card">Card</option><option value="other">Other</option></select>
                    </div>
                    <div>
                      <label htmlFor="rp-ref" className="label">Bank reference *</label>
                      <input id="rp-ref" name="reference" className="input mono" required placeholder="e.g. SWIFT ref / PI number" />
                    </div>
                  </div>
                </PaymentForm>
                <StepUpNote className="mt-3" />
                </>
              )}
            </div>
          </Card>
          <Card title="Shipments">
            {!ships?.length ? <EmptyState title="No shipments" /> : (
              <ul className="px-6 pb-6 space-y-2">
                {ships.map((sh) => (
                  <li key={sh.id} className="border border-line rounded-[10px] px-4 py-2 text-sm">
                    <div className="flex justify-between gap-2"><span className="mono font-semibold">{sh.tracking_no ?? sh.code}</span><StatusBadge status={sh.status} /></div>
                    <div className="text-muted">{[sh.carrier_name, sh.code, sh.service_code].filter(Boolean).join(' · ')}</div>
                    {(sh.bl_type || (sh.bl_release_state && sh.bl_release_state !== 'not_applicable')) && (
                      <div className="text-xs text-muted mt-1">
                        {BL_TYPE_LABEL[((sh.bl_type as string | null) ?? 'order') as BlType] ?? sh.bl_type} · {sh.bl_number ?? 'No BL #'} · {BL_RELEASE_STATE_LABEL[((sh.bl_release_state as string | null) ?? 'held') as BlReleaseState] ?? sh.bl_release_state}
                      </div>
                    )}
                    {canDownloadLabels && sh.label_url && <a href={sh.label_url} target="_blank" rel="noopener" className="text-coral-text font-semibold text-xs">Print label</a>}
                    {/* dropship parcels: packing slip with the seller's brand + approved return address (migration 196) */}
                    {canDownloadLabels && sh.tracking_no && one(sh.divisions as unknown as { code: string } | null)?.code === 'DS' && (
                      <a href={`/api/packing-slips/${encodeURIComponent(sh.tracking_no)}`} target="_blank" rel="noopener" className="ml-3 text-coral-text font-semibold text-xs">Packing slip</a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      <div className="mt-6">
        <StaffOrderProfitabilityEmbed
          orderId={o.id}
          initialInputs={{
            mode: 'actual',
            revenue_minor: o.total_cents,
            has_shipping: (o.shipping_cents ?? 0) > 0,
            goods_cost_basis: 'none',
            currency: o.currency,
          }}
        />
      </div>
    </>
  );
}

// Batch 3 (F-14): the request-time data loads inside a Suspense boundary (Next 16 Cache Components / instant navigation)
export default function OfficeOrder(props: Parameters<typeof OfficeOrderContent>[0]) {
  return (
    <Suspense fallback={<div className="card p-6 text-ink" role="status">Loading…</div>}>
      <OfficeOrderContent {...props} />
    </Suspense>
  );
}
