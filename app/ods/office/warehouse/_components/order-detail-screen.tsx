'use client';
// ODS T9 · Warehouse OS Order Detail screen (Part B).
import { useState } from 'react';
import { ArrowRight, CircleCheck, CircleX, Eye, RefreshCw } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { Timeline } from '@octopus/ui/components/timeline';
import {
  cancelOrderStaffAction,
  resolveExceptionAction,
  retryAllocationAction,
  unlockOverrideAction,
} from '@/app/office/warehouse/order-actions';
import { fmtWh } from '@/lib/warehouse-inbound';
import { DG_LABEL, HISTORY_TEXT, SCAN_RESULT, SOURCE_TEXT, addressText, grams, type OrderDetail } from '@/lib/warehouse-orders';
import { volumetricGrams, weightDiff } from '../_lib/wh-core';
import { DgBadge, EvidenceGallery, KeyValueList, OrderStatusBadge, WhInlineLink } from './wh-header-ods';
import { InlineNotice } from '../../_components/sales-bits';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, useRun } from './wh-ods';

export function OrderDetailScreen({ detail: d }: { detail: OrderDetail }) {
  const o = d.order;
  const act = useRun();
  const [action, setAction] = useState<'retry' | 'ship_short' | 'cancel'>('retry');
  const [reason, setReason] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [unlockReason, setUnlockReason] = useState('');
  const diff = weightDiff(o.expected_weight_g, o.measured_weight_g);
  const within = diff != null && o.tolerance_g != null ? Math.abs(diff) <= o.tolerance_g : null;
  const vol = volumetricGrams(o.box);
  const canCancel = d.can_resolve && ['new', 'allocated', 'picking'].includes(o.status) && o.picked === 0;

  return (
    <div className="grid min-w-0 gap-4">
      <WhPanel
        title={<span className="font-mono">{o.code}</span>}
        testId="wh-order-summary"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <OrderStatusBadge status={o.status} testId="wh-order-status" />
            <DgBadge kinds={o.dg_kinds} />
          </div>
        }
      >
        <KeyValueList
          rows={[
            { label: 'Owner', value: o.owner },
            {
              label: 'Source',
              value: `${SOURCE_TEXT[o.source] ?? o.source}${o.store_order ? ` · ${o.store_order}` : ''}${o.external_ref ? ` · ref ${o.external_ref}` : ''}`,
            },
            {
              label: 'Ship to',
              value: (
                <div>
                  <div>{o.ship_name}{o.ship_phone ? ` · ${o.ship_phone}` : ''}</div>
                  <div className="text-ods-small text-ods-slate">{addressText(o.ship_address, o.ship_country)}</div>
                </div>
              ),
            },
            { label: 'Warehouse', value: <span className="font-mono">{o.warehouse_code}</span> },
            { label: 'Received', value: `${fmtWh(o.created_at)}${o.created_by_name ? ` · ${o.created_by_name}` : ''}` },
            ...(o.allocated_at ? [{ label: 'Stock reserved', value: fmtWh(o.allocated_at) }] : []),
            ...(o.picked_at ? [{ label: 'Picked', value: fmtWh(o.picked_at) }] : []),
            ...(o.packed_at ? [{ label: 'Packed', value: `${fmtWh(o.packed_at)}${o.packed_by_name ? ` · ${o.packed_by_name}` : ''}` }] : []),
            ...(o.exception_reason ? [{ label: 'Exception', value: <span className="font-semibold text-ods-danger">{o.exception_reason}</span> }] : []),
            ...(o.cancel_reason ? [{ label: 'Cancelled', value: o.cancel_reason }] : []),
          ]}
        />

        {o.store_order_cancelled && !['cancelled', 'packed'].includes(o.status) ? (
          <div className="mt-3">
            <InlineNotice tone="danger" role="alert">
              <strong className="text-ods-navy">The Dropship order was cancelled.</strong>{' '}
              Don’t pick or pack it. A supervisor cancels this warehouse order to release the stock.
            </InlineNotice>
          </div>
        ) : null}

        <div className="mt-4 flex flex-wrap gap-2">
          {d.can_pick && ['allocated', 'picking'].includes(o.status) ? (
            <Button href={`/office/warehouse/pick?order=${o.code}`} intent="create" appearance="solid" iconStart={ArrowRight} size="sm" data-testid="wh-order-go-pick">Pick this order</Button>
          ) : null}
          {d.can_pack && ['picked', 'packing'].includes(o.status) ? (
            <Button href={`/office/warehouse/pack?order=${o.code}`} intent="create" appearance="solid" iconStart={ArrowRight} size="sm" data-testid="wh-order-go-pack">Pack this order</Button>
          ) : null}
          {['packed', 'labelled', 'shipped'].includes(o.status) ? (
            <Button href={`/office/warehouse/evidence/${o.code}`} variant="secondary" intent="secondary" appearance="outline" iconStart={Eye} size="sm" data-testid="wh-order-go-evidence">
              Packing evidence
            </Button>
          ) : null}
          {o.status === 'new' ? (
            <Button
              variant="secondary"
              intent="utility"
              appearance="outline"
              iconStart={RefreshCw}
              size="sm"
              disabled={act.pending}
              onClick={() => act.run(() => retryAllocationAction(o.id, o.code))}
              data-testid="wh-order-retry"
            >
              Check stock again
            </Button>
          ) : null}
        </div>

        {d.can_resolve && o.status === 'exception' ? (
          <form
            className="mt-4 grid grid-cols-1 items-end gap-3 border-t border-ods-line pt-3 sm:grid-cols-[200px_1fr_auto]"
            data-testid="wh-resolve-form"
            onSubmit={(e) => {
              e.preventDefault();
              act.run(() => resolveExceptionAction(o.id, o.code, action, reason), () => setReason(''));
            }}
          >
            <Field label="Resolution" id="wh-order-res-action">
              <Select value={action} onChange={(e) => setAction(e.target.value as typeof action)}>
                <option value="retry">Pick again</option>
                <option value="ship_short" disabled={o.picked === 0}>Pack what was picked (ship short)</option>
                <option value="cancel" disabled={o.picked > 0}>Cancel the order</option>
              </Select>
            </Field>
            <Field label="What was decided" id="wh-order-res-reason">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            </Field>
            <Button
              type="submit"
              intent="success"
              appearance="solid"
              iconStart={CircleCheck}
              size="sm"
              disabled={act.pending || !reason.trim()}
              disabledReason={!reason.trim() ? 'Enter the resolution' : undefined}
              data-testid="wh-resolve-submit"
            >
              Resolve
            </Button>
          </form>
        ) : null}

        {canCancel ? (
          <form
            className="mt-4 flex flex-wrap items-end gap-2 border-t border-ods-line pt-3"
            data-testid="wh-cancel-form"
            onSubmit={(e) => {
              e.preventDefault();
              act.run(() => cancelOrderStaffAction(o.id, o.code, cancelReason));
            }}
          >
            <div className="min-w-[220px] flex-1">
              <Field label="Cancel this order — why?" id="wh-order-cancel-reason">
                <Input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} maxLength={300} />
              </Field>
            </div>
            <Button type="submit" variant="danger" intent="destructive" appearance="solid" iconStart={CircleX} size="sm" disabled={act.pending || !cancelReason.trim()}>
              Cancel order
            </Button>
          </form>
        ) : null}

        <div className="mt-2"><MsgLine msg={act.msg} testId="wh-order-msg" /></div>
      </WhPanel>

      <WhPanel title="Box and weight" testId="wh-order-weight">
        <KeyValueList
          rows={[
            {
              label: 'Box',
              value: o.box
                ? `${o.box.name} (${o.box.code}) · empty ${grams(o.box.tare_g)}${o.box.length_mm ? ` · ${o.box.length_mm}×${o.box.width_mm}×${o.box.height_mm} mm` : ''}`
                : 'Not chosen yet',
            },
            {
              label: 'Expected weight',
              value: o.box
                ? o.expected_weight_g == null
                  ? 'Unknown — a product has no weight'
                  : `${grams(o.expected_weight_g)} ± ${o.tolerance_g} g`
                : '—',
            },
            {
              label: 'Measured weight',
              value: (
                <span className="flex flex-wrap items-center gap-2">
                  <span data-testid="wh-order-measured">{grams(o.measured_weight_g)}</span>
                  {o.weighed_by_name ? <span className="text-ods-small text-ods-slate">weighed by {o.weighed_by_name}</span> : null}
                  {within === true ? <WhStatus tone="success">Inside tolerance</WhStatus> : null}
                  {within === false ? <WhStatus tone="danger">{diff! > 0 ? '+' : ''}{diff} g · outside tolerance</WhStatus> : null}
                </span>
              ),
            },
            { label: 'Volumetric (÷5000)', value: vol == null ? '—' : grams(vol) },
            { label: 'Tolerance rule', value: `${d.settings.tolerance_g} g or ${d.settings.tolerance_pct} %, whichever is larger` },
            ...(o.override_by_name
              ? [{ label: 'Supervisor approval', value: `${o.override_by_name} · ${grams(o.override_weight_g)} · “${o.override_reason}” · ${fmtWh(o.override_at)}` }]
              : []),
            ...(o.has_dangerous_goods ? [{ label: 'Battery mark', value: o.battery_mark ? 'Applied' : 'Not yet' }] : []),
          ]}
        />

        {o.override_locked_at ? (
          <div className="mt-3 flex flex-col gap-3 border-t border-ods-line pt-3" data-testid="wh-override-locked">
            <InlineNotice tone="danger" role="alert">
              <strong className="text-ods-navy">Override locked.</strong>{' '}
              Three wrong PINs at {fmtWh(o.override_locked_at)}. A warehouse admin unlocks it.
            </InlineNotice>
            {d.can_unlock ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  act.run(() => unlockOverrideAction(o.id, o.code, unlockReason), () => setUnlockReason(''));
                }}
              >
                <div className="min-w-[220px] flex-1">
                  <Field label="Why unlock?" id="wh-order-unlock-reason">
                    <Input value={unlockReason} onChange={(e) => setUnlockReason(e.target.value)} maxLength={300} />
                  </Field>
                </div>
                <Button type="submit" variant="secondary" intent="success" appearance="solid" iconStart={CircleCheck} size="sm" disabled={act.pending || !unlockReason.trim()} data-testid="wh-unlock-submit">
                  Unlock override
                </Button>
              </form>
            ) : null}
          </div>
        ) : null}

        {d.attempts.length > 0 ? (
          <ul className="mt-3 mb-0 pl-5 text-ods-small text-ods-text" data-testid="wh-override-attempts">
            {d.attempts.map((a, i) => (
              <li key={i}>
                {fmtWh(a.at)} · {a.supervisor_name ?? 'supervisor'} · {a.ok ? 'PIN accepted' : 'wrong PIN'}
                {a.reason ? ` · “${a.reason}”` : ''}
                {a.by_name ? ` · at ${a.by_name}’s station` : ''}
              </li>
            ))}
          </ul>
        ) : null}
      </WhPanel>

      <WhPanel title="Lines" noPadding testId="wh-order-lines">
        <WhScrollRegion label="Order lines">
          <table className="ds-tbl min-w-[720px]">
            <thead>
              <tr>
                <th scope="col">SKU</th>
                <th scope="col">Product</th>
                <th scope="col">Ordered</th>
                <th scope="col">Picked</th>
                <th scope="col">Short</th>
                <th scope="col">Packed</th>
                <th scope="col">Unit weight</th>
                <th scope="col">Dangerous goods</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l) => (
                <tr key={l.id} data-testid={`wh-order-line-${l.sku}`}>
                  <td className="font-mono font-semibold text-ods-navy">{l.sku}</td>
                  <td>{l.name}</td>
                  <td className="tabular-nums">{l.qty}</td>
                  <td className="tabular-nums">{l.picked}</td>
                  <td className="tabular-nums">{l.short || '—'}</td>
                  <td className="tabular-nums">{l.packed}</td>
                  <td className="tabular-nums">{grams(l.unit_weight_g)}</td>
                  <td>{l.dg.length ? l.dg.map((k) => DG_LABEL[k] ?? k).join(', ') : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </WhScrollRegion>
      </WhPanel>

      {d.picks.length > 0 ? (
        <WhPanel title="Picked from" noPadding testId="wh-order-picks">
          <WhScrollRegion label="Picked lots and bins">
            <table className="ds-tbl min-w-[640px]">
              <thead>
                <tr>
                  <th scope="col">SKU</th>
                  <th scope="col">Bin</th>
                  <th scope="col">Lot</th>
                  <th scope="col">Pallet</th>
                  <th scope="col">Units</th>
                  <th scope="col">By</th>
                  <th scope="col">When</th>
                </tr>
              </thead>
              <tbody>
                {d.picks.map((p, i) => (
                  <tr key={i}>
                    <td className="font-mono">{p.sku}</td>
                    <td className="font-mono">{p.bin}</td>
                    <td className="font-mono">{p.lot}</td>
                    <td className="font-mono">{p.pallet ?? '—'}</td>
                    <td className="tabular-nums">{p.qty}</td>
                    <td>{p.by_name ?? '—'}</td>
                    <td>{fmtWh(p.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </WhScrollRegion>
        </WhPanel>
      ) : null}

      <WhPanel
        title="Packing photos"
        testId="wh-order-photos"
        actions={<WhInlineLink href={`/office/warehouse/evidence/${o.code}`}>Evidence view</WhInlineLink>}
      >
        <EvidenceGallery items={d.evidence} />
      </WhPanel>

      {d.scans.length > 0 ? (
        <WhPanel title="Scan log" noPadding testId="wh-order-scans">
          <WhScrollRegion label="Station scan log">
            <table className="ds-tbl min-w-[600px]">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Station</th>
                  <th scope="col">Scanned</th>
                  <th scope="col">Result</th>
                  <th scope="col">Units</th>
                  <th scope="col">By</th>
                </tr>
              </thead>
              <tbody>
                {d.scans.map((s, i) => (
                  <tr key={i}>
                    <td>{fmtWh(s.at)}</td>
                    <td>{s.station === 'pick' ? 'Picking' : 'Packing'}</td>
                    <td className="font-mono">{s.code}</td>
                    <td>
                      <WhStatus tone={s.result === 'ok' ? 'success' : 'danger'}>
                        {s.result === 'ok' ? SCAN_RESULT.ok : (SCAN_RESULT[s.result] ?? s.result)}
                      </WhStatus>
                    </td>
                    <td className="tabular-nums">{s.qty}</td>
                    <td>{s.by_name ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </WhScrollRegion>
        </WhPanel>
      ) : null}

      <WhPanel title="History" testId="wh-order-history">
        <Timeline
          label="Order history"
          showTime
          timeZone="Asia/Shanghai"
          timeZoneLabel="China time"
          items={d.history.map((h, i) => ({
            id: `${h.action}-${h.at}-${i}`,
            title: HISTORY_TEXT[h.action] ?? h.action,
            date: h.at,
            actor: h.by_name ?? undefined,
            description:
              [
                typeof h.details?.sku === 'string' ? `${h.details.sku} × ${h.details.qty}` : null,
                typeof h.details?.bin === 'string' ? `from ${h.details.bin}` : null,
                typeof h.details?.reason === 'string' ? `“${h.details.reason}”` : null,
                typeof h.details?.measured_g === 'number' ? `${h.details.measured_g} g` : null,
              ]
                .filter(Boolean)
                .join(' · ') || undefined,
            state: 'done' as const,
          }))}
        />
      </WhPanel>
    </div>
  );
}
