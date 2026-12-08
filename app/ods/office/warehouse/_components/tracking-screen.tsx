'use client';
// ODS T9 · Warehouse OS On the way tracking panel (Part B).
import { useState } from 'react';
import { Play, Plus, Save, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { addTrackingEventAction, sandboxNextEventAction } from '@/app/office/warehouse/w4-actions';
import { fmtWh } from '@/lib/warehouse-inbound';
import { CARRIER_LABEL, SHIPMENT_STATUS, TRACKING_STATUSES, TRACKING_STATUS_LABEL, trackingPath, type DispatchBoard, type OnTheWay as Row } from '@/lib/warehouse-w4';
import { WhInlineLink } from './wh-header-ods';
import { MsgLine, WhPanel, WhStatus, useRun } from './wh-ods';

function TrackRow({ r, staging, canAdd }: { r: Row; staging: boolean; canAdd: boolean }) {
  const { pending, msg, run } = useRun();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ status: 'in_transit', description: '', location: '' });
  const [label, tone] = SHIPMENT_STATUS[r.status];

  return (
    <li className="flex flex-col gap-2 border-b border-ods-line px-4 py-3 last:border-0" data-testid={`wh-track-${r.tracking_no}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono font-semibold text-ods-navy">{r.tracking_no}</span>
        <span className="text-ods-small text-ods-text">
          {r.order_code} · parcel {r.parcel_seq} · {CARRIER_LABEL[r.carrier]} {r.service_name} · to {r.ship_country}
        </span>
        {r.sandbox ? <WhStatus tone="warning">Sandbox</WhStatus> : null}
        <WhStatus tone={tone}>{label}</WhStatus>
        {r.tracking_token ? (
          <WhInlineLink href={trackingPath(r.tracking_token)} target="_blank" className="text-ods-small">
            Customer tracking page<span className="sr-only"> for {r.order_code}</span>
          </WhInlineLink>
        ) : null}
      </div>

      {r.last_event ? (
        <p className="m-0 text-ods-small text-ods-slate">
          Last: {r.last_event.description} · {fmtWh(r.last_event.at)}
        </p>
      ) : null}

      {canAdd ? (
        <div className="flex flex-wrap gap-2">
          {staging && r.sandbox && r.status !== 'delivered' ? (
            <Button
              variant="secondary"
              intent="utility"
              appearance="soft"
              iconStart={Play}
              size="sm"
              disabled={pending}
              data-testid={`wh-track-sandbox-${r.tracking_no}`}
              onClick={() => run(() => sandboxNextEventAction(r.id))}
            >
              Next sandbox event<span className="sr-only"> for {r.tracking_no}</span>
            </Button>
          ) : null}
          <Button variant="link" intent={open ? 'secondary' : 'create'} appearance="soft" iconStart={open ? X : Plus} size="sm" onClick={() => setOpen((x) => !x)}>
            {open ? 'Close' : 'Add a tracking event'}<span className="sr-only"> for {r.tracking_no}</span>
          </Button>
        </div>
      ) : null}

      {open ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => addTrackingEventAction({ shipmentId: r.id, palletId: null, ...f }),
              () => {
                setOpen(false);
                setF({ status: 'in_transit', description: '', location: '' });
              },
            );
          }}
        >
          <div className="w-[220px]">
            <Field label="What happened" id={`wh-trk-st-${r.id}`}>
              <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
                {TRACKING_STATUSES.map((s) => (
                  <option key={s} value={s}>{TRACKING_STATUS_LABEL[s]}</option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="w-[300px]">
            <Field label="What the customer reads" id={`wh-trk-desc-${r.id}`}>
              <Input value={f.description} maxLength={300} onChange={(e) => setF({ ...f, description: e.target.value })} />
            </Field>
          </div>
          <div className="w-[180px]">
            <Field label="Place (optional)" id={`wh-trk-loc-${r.id}`}>
              <Input value={f.location} maxLength={120} onChange={(e) => setF({ ...f, location: e.target.value })} />
            </Field>
          </div>
          <Button type="submit" intent="success" appearance="solid" iconStart={Save} size="sm" disabled={pending || f.description.trim().length < 3}>Save event</Button>
        </form>
      ) : null}
      <MsgLine msg={msg} testId={`wh-track-msg-${r.tracking_no}`} />
    </li>
  );
}

export function OnTheWay({ board }: { board: DispatchBoard }) {
  return (
    <WhPanel
      title={`On the way · ${board.on_the_way.length}`}
      subtitle="Live carrier accounts are polled for tracking; add what the carrier or the customer reported here. The customer reads the description on the tracking page."
      noPadding
      testId="wh-on-the-way"
    >
      {board.on_the_way.length === 0 ? (
        <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">Nothing on the way.</p>
      ) : (
        <ul className="m-0 list-none p-0">
          {board.on_the_way.map((r) => (
            <TrackRow key={r.id} r={r} staging={board.staging} canAdd={board.can_dispatch.includes(r.warehouse_code)} />
          ))}
        </ul>
      )}
    </WhPanel>
  );
}
