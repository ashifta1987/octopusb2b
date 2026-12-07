import { Suspense } from 'react';
import Link from 'next/link';
import { serviceName } from '@/lib/service-names';
import { getCompanyBankAccount } from '@/components/account/bank-data';
import { bankLines } from '@/lib/bank-accounts';
import { notFound } from 'next/navigation';
import { requireCustomer } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { getSiteContent } from '@/lib/content';
import { UAE_ENTITY } from '@/lib/company-entity';
import { Card, StatusBadge, Notice, Money, FactoryBadge, OrderProgress, Timeline } from '@/components/ui';
import { DocumentButton } from '@/components/client';
import { fmtDate, humanize } from '@/lib/format';
import { BL_RELEASE_STATE_LABEL, BL_TYPE_LABEL, NON_CONFORMITY_NOTICE, type BlReleaseState, type BlType } from '@/lib/orders/gates';
import { getSettings, getWalletFunds, orderFactoryMap, DOC_LABEL } from '@/components/account/data';
import { RealtimeRefresh } from '@/components/account/realtime-refresh';
import { OrderList, type OrderListItem } from '@/components/account/order-list';
import { PayWalletButton, CancelOrderButton } from '@/components/account/order-actions';
import { OrderGatesClient } from '@/components/account/order-gates-client';
import { ChooseHowToPay, type EscrowHoldSummary } from '@/components/account/choose-how-to-pay';
import {
  resolveActiveOnlineProvider,
  type CustomerCreditStatus,
  type PaymentOptionMatrixRow,
  type PaymentProviderSettingRow,
  type PaymentServiceCode,
} from '@/lib/payments';
import { dueNow, CANCELLABLE, relTime, nowMs } from '@/components/account/order-utils';
import { computeOrderPayState } from '@/app/ods/account/orders/_lib/order-logic';
import {
  acceptOrderForPayment,
  cancelOrder,
  confirmOrderConformity,
  payFromWallet,
  raiseOrderDefect,
} from '../actions';
import { customerCarrierLabel } from '@/lib/carrier-label';
import { customerTrackingEvents } from '@/lib/tracking/customer-events';
import { CustomerEmergencyStopBanner } from '@/components/wallet/emergency-stop-banner';

export const metadata = { title: 'Order' };

async function OrderDetailContent({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string }> }) {
  const { id } = await params;
  const { created } = await searchParams;
  const s = await requireCustomer(`/account/orders/${id}`);
  if (!s.org) return <Notice tone="amber">Complete your company profile first.</Notice>;
  const sb = await createClient();
  const { data: o } = await sb
    .from('orders')
    .select(
      'id, code, org_id, division_id, payment_option, quote_id, rfq_id, status, title, quantity, unit_price_cents, shipping_cents, total_cents, deposit_pct, deposit_cents, paid_cents, incoterm, terms_version_id, delivered_at, claim_visible_until, claim_hidden_until, created_at, updated_at, currency, fx_rate_id, pool_id, pool_pledge_id, inspection_window_days, inspection_report_doc_id, inspection_status, inspection_issued_at, inspection_window_ends_at, inspection_paused_at, inspection_remaining_seconds, defect_raised_at, defect_summary, defect_resolved_at, defect_resolution, balance_due_at, balance_cleared_at, accepted_for_payment, accepted_for_payment_at, accepted_as_conforming, accepted_as_conforming_at, claim_window_days, claim_window_ends_at',
    )
    .eq('id', id)
    .maybeSingle();
  if (!o) notFound();
  const [{ data: docs }, { data: events }, { data: shipments }, { data: list }, { data: pi }, { data: divRow }, { data: holdRow }, { data: resRow }, { data: providerRows }, { data: creditData }, settings, funds, content] = await Promise.all([
    sb.from('documents').select('id, doc_type, number, amount_cents, currency, status, created_at').eq('order_id', id).order('created_at'),
    sb.from('order_events').select('id, kind, title, body, created_at').eq('order_id', id).order('created_at', { ascending: false }),
    sb.from('shipments').select('id, code, order_id, store_order_id, service_code, tracking_no, status, weight_kg, parcels, eta, last_event_at, created_at, bl_type, bl_number, bl_consignee, bl_release_state, bl_released_at').eq('order_id', id).order('created_at', { ascending: false }),
    sb.from('orders').select('id, code, title, quantity, status, updated_at').eq('org_id', o.org_id).order('updated_at', { ascending: false }).limit(12),
    sb.from('proforma_invoices').select('number').eq('order_id', id).maybeSingle(),
    o.division_id ? sb.from('divisions').select('code').eq('id', o.division_id).maybeSingle() : Promise.resolve({ data: null }),
    sb.from('escrow_holds').select('id, amount_cents, released_cents, refunded_cents, currency, release_rule, milestone_label, status, dispute_reason, created_at').eq('order_id', id).order('created_at', { ascending: false }),
    sb.from('credit_reservations').select('id, status, net_days, invoice_trigger, amount_cents').eq('order_id', id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    sb.from('payment_provider_settings').select('provider, display_name, enabled, methods, priority, legal_entity_id, fee_mode, fee_bp, fee_fixed_cents').eq('enabled', true).order('priority', { ascending: true }),
    sb.rpc('get_customer_credit_status', { p_org: o.org_id, p_division: o.division_id ?? null }),
    getSettings(),
    // Orders are paid from the wallet in the ORDER's currency (an old USD order stays payable in USD after a switch).
    getWalletFunds(o.currency as string),
    getSiteContent(),
  ]);

  const divCode = (divRow?.code as string | undefined) ?? 'SRC';
  const orderService: PaymentServiceCode =
    divCode === 'DS' ? 'dropship'
    : divCode === 'MMB' ? 'brand'
    : divCode === 'POOL' ? 'pools'
    : divCode === 'TK' ? 'turnkey'
    : divCode === '3PL' ? 'warehouse'
    : 'sourcing';

  const holdsList = (holdRow ?? []) as { id: string; amount_cents: number; released_cents: number; refunded_cents: number; currency: string; release_rule: string; milestone_label: string; status: string; dispute_reason: string | null }[];
  const activeHolds = holdsList.filter((x) => ['held', 'partially_released', 'disputed'].includes(x.status) && Number(x.amount_cents) - Number(x.released_cents) - Number(x.refunded_cents) > 0);
  const activeHeldCents = activeHolds.reduce((sum, x) => sum + Math.max(0, Number(x.amount_cents) - Number(x.released_cents) - Number(x.refunded_cents)), 0);
  const primaryHold = activeHolds[0] ?? holdsList[0] ?? null;

  const [{ data: optionRows }, { data: holdEventRows }] = await Promise.all([
    sb.from('payment_option_settings').select('service, option, enabled, min_amount_cents, max_amount_cents, release_rule, auto_release_days, pay_later_invoice_trigger').eq('service', orderService),
    primaryHold?.id
      ? sb.from('escrow_hold_events').select('id, step, title, body, amount_cents, created_at').eq('hold_id', primaryHold.id).order('created_at', { ascending: true })
      : Promise.resolve({ data: [] as { id: string; step: string; title: string; body: string | null; amount_cents: number | null; created_at: string }[] }),
  ]);

  const existingHold: EscrowHoldSummary | null = primaryHold
    ? {
        id: primaryHold.id as string,
        amount_cents: Number(primaryHold.amount_cents),
        released_cents: Number(primaryHold.released_cents),
        refunded_cents: Number(primaryHold.refunded_cents),
        currency: (primaryHold.currency as string)?.trim() || 'USD',
        release_rule: primaryHold.release_rule as string,
        milestone_label: primaryHold.milestone_label as string,
        status: primaryHold.status as EscrowHoldSummary['status'],
        dispute_reason: (primaryHold.dispute_reason as string | null) ?? null,
        events: (holdEventRows ?? []).map((ev) => ({
          id: ev.id as string,
          step: ev.step as string,
          title: ev.title as string,
          body: (ev.body as string | null) ?? null,
          amount_cents: ev.amount_cents != null ? Number(ev.amount_cents) : null,
          created_at: ev.created_at as string,
        })),
      }
    : null;

  const creditStatus: CustomerCreditStatus = (creditData as CustomerCreditStatus | null) ?? {
    eligible: false,
    reason: 'CREDIT_NOT_ELIGIBLE',
    credit_limit_cents: 0,
    unpaid_invoices_cents: 0,
    reserved_cents: 0,
    available_cents: 0,
    net_days: 30,
  };
  // Safe wording by default; B2B freight shipments keep the carrier's scan text (documented exception, lib/tracking/customer-events)
  const { events: tracking } = await customerTrackingEvents(sb, (shipments ?? []).map((x) => ({ id: x.id as string, order_id: x.order_id as string | null, store_order_id: x.store_order_id as string | null })), { allowB2bCarrierDetail: true });
  const factory = (await orderFactoryMap([o.id as string])).get(o.id as string);

  const money = {
    status: o.status as string,
    total_cents: Number(o.total_cents),
    deposit_cents: Number(o.deposit_cents),
    paid_cents: Number(o.paid_cents),
    incoterm: (o.incoterm as string | null) ?? null,
    payment_option: (o.payment_option as string | null) ?? null,
    balance_due_at: (o.balance_due_at as string | null) ?? null,
  };
  const due = dueNow(money);
  const payState = computeOrderPayState({
    due,
    totalCents: money.total_cents,
    paidCents: money.paid_cents,
    activeHeldCents,
  });
  const cur = o.currency as string;
  const balanceDue = money.total_cents - money.paid_cents;
  const balance = funds.available;
  const depositLeft = Math.max(0, money.deposit_cents - money.paid_cents);
  const ship = shipments?.[0];
  const lastTrack = tracking?.[0];
  const reference = pi?.number ?? o.code;
  const acct = await getCompanyBankAccount(cur);   // principal company account in the order currency
  const bank = content.blocks['payment.bank_details'] ?? content.blocks['bank.details'] ?? null;
  const company = content.company;
  const qcDoc = [...(docs ?? [])].reverse().find((d) => d.doc_type === 'qc_report' && d.status !== 'draft') ?? null;

  const timeline = [
    ...(tracking ?? []).map((t) => ({ title: t.description || humanize(t.status), body: [t.location, 'Tracking'].filter(Boolean).join(' · '), at: t.occurred_at as string })),
    ...(events ?? []).map((e) => ({ title: e.title as string, body: (e.body as string | null) ?? null, at: e.created_at as string })),
  ].sort((a, b) => +new Date(b.at) - +new Date(a.at)).map((it, i) => ({ ...it, tone: (i === 0 ? 'current' : 'done') as 'current' | 'done' }));

  const now = nowMs();
  const visibleOpen = o.claim_visible_until && new Date(o.claim_visible_until).getTime() > now;
  const hiddenUntilIso = (o.claim_window_ends_at as string | null) ?? (o.claim_hidden_until as string | null);
  const hiddenOpen = hiddenUntilIso && new Date(hiddenUntilIso).getTime() > now;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <div className="mb-2 text-sm"><Link href="/account/orders" className="text-coral-text">← All orders</Link></div>
          <h1 className="text-[30px] font-bold leading-tight">Orders &amp; tracking</h1>
          <p className="mt-1 text-muted">Every update on this order, as it happens.</p>
        </div>
        <RealtimeRefresh channel={`order-${id}`} subs={[{ table: 'order_events', filter: `order_id=eq.${id}` }, { table: 'tracking_events', filter: `org_id=eq.${o.org_id}` }]} />
      </div>
      {created && <div className="mb-6"><Notice tone="green">Quote approved. Proforma invoice {pi?.number ?? ''} has been issued — pay the {o.deposit_pct}% deposit to confirm the order.</Notice></div>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <aside className="hidden lg:block"><OrderList orders={(list ?? []) as OrderListItem[]} activeId={id} /></aside>

        <div className="space-y-6 min-w-0">
          <Card className="p-6">
            <div className="flex flex-wrap justify-between gap-3">
              <div>
                <div className="mono text-xs text-muted">{o.code}{pi?.number ? ` · ${pi.number}` : ''}</div>
                <h2 className="text-2xl font-semibold mt-1">{o.title}</h2>
                <div className="mt-1 text-muted flex flex-wrap items-center gap-x-2">
                  {factory && <FactoryBadge factory={factory} />}
                  <span>· {Number(o.quantity).toLocaleString('en-US')} units · <Money cents={money.total_cents} currency={cur} className="text-ink" />{o.incoterm ? ` · ${o.incoterm}` : ''}</span>
                </div>
              </div>
              <StatusBadge status={o.status} />
            </div>
            {o.status !== 'cancelled' && <div className="mt-6"><OrderProgress status={o.status} /></div>}
            <dl className="mt-6 grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                ['Order total', money.total_cents],
                [`Deposit (${o.deposit_pct}%)`, money.deposit_cents],
                ['Paid', money.paid_cents],
                ['Balance', balanceDue],
              ].map(([l, v]) => (
                <div key={l as string} className="rounded-[10px] bg-pearl px-4 py-3">
                  <dt className="text-xs text-muted">{l}</dt>
                  <dd className="mt-1"><Money cents={v as number} currency={cur} className="text-lg" /></dd>
                </div>
              ))}
            </dl>
          </Card>

          <OrderGatesClient
            orderId={id}
            orderCode={o.code as string}
            actions={{ raiseOrderDefect, acceptOrderForPayment, confirmOrderConformity }}
            gates={{
              status: o.status as string,
              incoterm: (o.incoterm as string | null) ?? null,
              totalCents: money.total_cents,
              paidCents: money.paid_cents,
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
              claimWindowEndsAt: hiddenUntilIso,
              deliveredAt: (o.delivered_at as string | null) ?? null,
              qcDocNumber: qcDoc?.number ?? null,
              shipment: ship
                ? {
                    blType: (ship.bl_type as string | null) ?? null,
                    blNumber: (ship.bl_number as string | null) ?? null,
                    blConsignee: (ship.bl_consignee as string | null) ?? null,
                    blReleaseState: (ship.bl_release_state as string | null) ?? null,
                    blReleasedAt: (ship.bl_released_at as string | null) ?? null,
                  }
                : null,
            }}
          />

          {/* Payment (3 Options: Pay now, Payment protection, Pay later) */}
          {o.status !== 'cancelled' && (due || depositLeft > 0 || existingHold || resRow) && (
            <Card className="p-6">
              <CustomerEmergencyStopBanner theme="classic" />
              <h2 className="text-lg font-semibold mb-3">{due ? `Pay the ${due.purpose}` : 'Payment & protection status'}</h2>
              <p className="text-xs text-muted mb-3" data-testid="payment-non-conformity-notice">{NON_CONFORMITY_NOTICE}</p>
              <ChooseHowToPay
                service={orderService}
                targetType="order"
                targetId={id}
                amountCents={payState.amountToPay}
                currency={(cur.trim() || 'USD') as 'USD' | 'CNY' | 'HKD'}
                reference={reference}
                walletBalanceCents={balance}
                walletEnabled={Boolean(settings.wallet_enabled)}
                bankLines={acct ? bankLines(acct) : [['Account name', company?.legal_name ?? UAE_ENTITY.legal_name]]}
                bankNotes={acct?.notes ?? bank}
                optionSettings={((optionRows ?? []) as unknown) as PaymentOptionMatrixRow[]}
                activeProvider={resolveActiveOnlineProvider(((providerRows ?? []) as unknown) as PaymentProviderSettingRow[])}
                creditStatus={creditStatus}
                existingHold={existingHold}
                existingPayLaterReservation={
                  resRow
                    ? {
                        id: resRow.id as string,
                        status: resRow.status as string,
                        net_days: Number(resRow.net_days),
                        invoice_trigger: resRow.invoice_trigger as string,
                        amount_cents: Number(resRow.amount_cents),
                      }
                    : null
                }
                onPayNowWalletAction={payFromWallet.bind(null, id)}
              />
              {due && payState.amountToPay > 0 && settings.wallet_enabled && !payState.blockingHold && !resRow && (
                <div className="mt-4 border-t border-line pt-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-muted">
                    Quick wallet checkout: {cur} balance <Money cents={balance} currency={cur} className="text-ink" />
                  </div>
                  <PayWalletButton orderId={id} amountCents={payState.amountToPay} balanceCents={balance} creditCents={funds.credit} currency={cur} purpose={due.purpose} action={payFromWallet} />
                </div>
              )}
            </Card>
          )}

          {/* Live tracking */}
          {ship && (
            <Card className="p-6">
              <div className="flex flex-wrap justify-between gap-3">
                <h2 className="text-lg font-semibold flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full bg-ok" aria-hidden />Live tracking · {serviceName(ship.service_code)}</h2>
                <span className="text-sm text-muted">Updated {relTime(ship.last_event_at ?? lastTrack?.occurred_at ?? ship.created_at)}</span>
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                <div className="rounded-[10px] bg-pearl px-4 py-3"><div className="text-xs text-muted">Current location</div><div className="font-semibold mt-1">{lastTrack?.location ?? '—'}</div></div>
                <div className="rounded-[10px] bg-pearl px-4 py-3"><div className="text-xs text-muted">Estimated delivery</div><div className="font-semibold mt-1">{ship.eta ? fmtDate(ship.eta) : '—'}</div></div>
                <div className="rounded-[10px] bg-pearl px-4 py-3"><div className="text-xs text-muted">Carrier</div><div className="font-semibold mt-1">{customerCarrierLabel(settings.raw)}</div></div>
                <div className="rounded-[10px] bg-pearl px-4 py-3"><div className="text-xs text-muted">Waybill</div><div className="mono font-semibold mt-1 break-all">{ship.tracking_no ?? 'Pending'}</div></div>
                <div className="rounded-[10px] bg-pearl px-4 py-3"><div className="text-xs text-muted">Shipment status</div><div className="mt-1"><StatusBadge status={ship.status} /></div></div>
                {(ship.parcels || ship.weight_kg) && <div className="rounded-[10px] bg-pearl px-4 py-3"><div className="text-xs text-muted">Parcels</div><div className="font-semibold mt-1">{ship.parcels ?? 1} cartons{ship.weight_kg ? ` · ${ship.weight_kg} kg` : ''}</div></div>}
                {(ship.bl_type || ship.bl_number || (ship.bl_release_state && ship.bl_release_state !== 'not_applicable')) && (
                  <>
                    <div className="rounded-[10px] bg-pearl px-4 py-3"><div className="text-xs text-muted">Bill of Lading</div><div className="font-semibold mt-1">{BL_TYPE_LABEL[((ship.bl_type as string | null) ?? 'order') as BlType] ?? ship.bl_type} · {ship.bl_consignee ?? 'To order'}</div></div>
                    <div className="rounded-[10px] bg-pearl px-4 py-3"><div className="text-xs text-muted">BL number &amp; release</div><div className="font-semibold mt-1"><span className="mono">{ship.bl_number ?? 'Pending'}</span> · {BL_RELEASE_STATE_LABEL[((ship.bl_release_state as string | null) ?? 'held') as BlReleaseState] ?? ship.bl_release_state}</div></div>
                  </>
                )}
              </div>
            </Card>
          )}

          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_300px]">
            <Card className="p-6">
              <h2 className="text-lg font-semibold mb-4">{ship ? 'Tracking history' : 'Order timeline'}</h2>
              <Timeline items={timeline} />
            </Card>
            <div className="space-y-6">
              <Card className="p-5">
                <h2 className="text-lg font-semibold mb-3">Documents</h2>
                {(docs ?? []).length === 0 ? <p className="text-sm text-muted">No documents yet.</p> : (
                  <ul className="space-y-3">
                    {(docs ?? []).map((d) => (
                      <li key={d.id} className="rounded-[10px] border border-line p-3">
                        <div className="flex justify-between gap-2"><span className="font-semibold text-sm">{DOC_LABEL[d.doc_type] ?? humanize(d.doc_type)}</span><StatusBadge status={d.status ?? 'issued'} /></div>
                        <div className="mono text-xs text-muted mt-0.5">{d.number}{d.amount_cents != null ? ` · ` : ''}{d.amount_cents != null && <Money cents={Number(d.amount_cents)} currency={(d.currency as string) ?? cur} className="font-normal" />}</div>
                        <div className="mt-2"><DocumentButton docId={d.id} compact /></div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              {o.delivered_at && (
                <Card className="p-5">
                  <h2 className="text-lg font-semibold">Claim window</h2>
                  <p className="text-sm text-muted mt-1">Delivered {fmtDate(o.delivered_at)}.</p>
                  <ul className="text-sm mt-2 space-y-1">
                    <li>Visible defects / shortage: until <strong>{fmtDate(o.claim_visible_until)}</strong> {visibleOpen ? '(open)' : '(closed)'}</li>
                    <li>Hidden defects: until <strong>{fmtDate(hiddenUntilIso)}</strong> {hiddenOpen ? '(open)' : '(closed)'}</li>
                  </ul>
                </Card>
              )}
              <Card className="p-5">
                <h2 className="text-lg font-semibold">Need help?</h2>
                <p className="text-sm text-muted mt-1">Message us about {o.code}. Your reference is attached automatically.</p>
                <Link href={`/account/support?order=${id}`} className="btn btn-ghost w-full mt-3">Report a problem</Link>
                {CANCELLABLE.includes(o.status) && <div className="mt-3"><CancelOrderButton orderId={id} orderCode={o.code} action={cancelOrder} /></div>}
              </Card>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

export default function OrderDetail(props: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string }> }) {
  return (
    <Suspense fallback={<div className="min-h-[60vh]" aria-busy="true" />}>
      <OrderDetailContent {...props} />
    </Suspense>
  );
}
