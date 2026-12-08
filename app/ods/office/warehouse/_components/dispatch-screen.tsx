'use client';
// ODS T9 · Warehouse OS Dispatch and freight screen (Part B).
import { useState } from 'react';
import { ArrowLeft, Ban, FileCog, Printer, ShieldCheck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { actionClass } from '@octopus/ui/actions';
import { confirmLabelAction, createLabelAction, logLabelPrintAction, voidLabelAction } from '@/app/office/warehouse/w4-actions';
import { fmtWh } from '@/lib/warehouse-inbound';
import { DG_LABEL } from '@/lib/warehouse-orders';
import { CARRIER_LABEL, SCAN_RESULT_LABEL, SHIPMENT_STATUS, grams, type DispatchBoard, type DispatchOrder, type DispatchParcel } from '@/lib/warehouse-w4';
import { COLLECTION_BADGE, COLLECTION_NO_LABEL_REASON } from '@/lib/warehouse-collections';
import { InlineNotice } from '../../_components/sales-bits';
import { Freight } from './freight-screen';
import { Handover } from './handover-screen';
import { OnTheWay } from './tracking-screen';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, useRun } from './wh-ods';

export const PRINT_CSS = `
@media print {
  @page { margin: 8mm; }
  body * { visibility: hidden !important; }
  .wh-print-on, .wh-print-on * { visibility: visible !important; }
  .wh-print-on { position: absolute; left: 0; top: 0; width: 100%; border: 0 !important; box-shadow: none !important; }
}`;

function ParcelRow({ o, p, url, canLabel, canVoid, pending, run, collection }: {
  o: DispatchOrder;
  p: DispatchParcel;
  url?: string;
  canLabel: boolean;
  canVoid: boolean;
  pending: boolean;
  run: ReturnType<typeof useRun>['run'];
  collection: boolean;
}) {
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState('');
  const l = p.label;
  const id = `${o.code}-${p.seq}`;

  return (
    <li className="flex flex-wrap items-center gap-3 border-t border-ods-line pt-2" data-testid={`wh-parcel-row-${id}`}>
      <span className="text-ods-body font-semibold text-ods-navy">Parcel {p.seq}</span>
      <span className="text-ods-small text-ods-slate">
        {grams(p.weight_g)}{p.box ? ` · box ${p.box}` : ''}
      </span>
      {p.pallet ? (
        <WhStatus tone="info">{`On freight pallet ${p.pallet}`}</WhStatus>
      ) : l ? (
        <>
          <span className="font-mono text-ods-body text-ods-navy" data-testid={`wh-label-info-${id}`}>{l.tracking_no}</span>
          <span className="text-ods-small text-ods-text">{CARRIER_LABEL[l.carrier]} · {l.service_name}</span>
          {l.sandbox ? <WhStatus tone="warning">Sandbox</WhStatus> : null}
          <WhStatus tone={SHIPMENT_STATUS[l.status][1]}>{SHIPMENT_STATUS[l.status][0]}</WhStatus>
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className={actionClass('utility', 'soft', 'sm')}
              data-testid={`wh-label-print-${id}`}
              onClick={() => {
                void logLabelPrintAction(l.id);
              }}
            >
              <Printer className="act-i" aria-hidden="true" />
              {l.printed > 0 ? 'Reprint label' : 'Print label'}
              <span className="sr-only"> for {o.code} parcel {p.seq} (opens the PDF)</span>
            </a>
          ) : null}
          {canVoid && !voiding ? (
            <Button variant="link" intent="destructive" appearance="soft" iconStart={Ban} size="sm" onClick={() => setVoiding(true)}>
              Void label<span className="sr-only"> {l.tracking_no}</span>
            </Button>
          ) : null}
          {voiding ? (
            <span className="flex flex-wrap items-end gap-2">
              <div className="w-[240px]">
                <Field label={`Why is ${l.tracking_no} voided?`} id={`wh-void-lbl-${l.id}`}>
                  <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
                </Field>
              </div>
              <Button
                variant="danger"
                intent="destructive"
                appearance="solid"
                iconStart={Ban}
                size="sm"
                disabled={pending || !reason.trim()}
                onClick={() =>
                  run(() => voidLabelAction(l.id, reason), () => {
                    setVoiding(false);
                    setReason('');
                  })
                }
              >
                Void
              </Button>
              <Button variant="link" intent="secondary" appearance="outline" iconStart={ArrowLeft} size="sm" onClick={() => setVoiding(false)}>Keep it</Button>
            </span>
          ) : null}
          {l.rule_reason ? <span className="basis-full text-ods-small text-ods-slate">Why this service: {l.rule_reason}</span> : null}
        </>
      ) : collection ? (
        <Button intent="utility" appearance="soft" iconStart={FileCog} size="sm" disabled disabledReason={COLLECTION_NO_LABEL_REASON} data-testid={`wh-label-make-${id}`}>
          Make label<span className="sr-only"> for {o.code} parcel {p.seq}</span>
        </Button>
      ) : canLabel ? (
        <Button intent="utility" appearance="soft" iconStart={FileCog} size="sm" disabled={pending} data-testid={`wh-label-make-${id}`} onClick={() => run(() => createLabelAction(p.id))}>
          Make label<span className="sr-only"> for {o.code} parcel {p.seq}</span>
        </Button>
      ) : (
        <span className="text-ods-small text-ods-slate">No label yet</span>
      )}
    </li>
  );
}

function OrderRow({ o, labelUrls, canLabel, canVoid, pending, run, collection }: {
  o: DispatchOrder;
  labelUrls: Record<string, string>;
  canLabel: boolean;
  canVoid: boolean;
  pending: boolean;
  run: ReturnType<typeof useRun>['run'];
  collection: boolean;
}) {
  return (
    <li className="flex flex-col gap-2 rounded-ods-card border border-ods-line bg-ods-canvas p-4" data-testid={`wh-dispatch-order-${o.code}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono font-semibold text-ods-navy">{o.code}</span>
        <span className="text-ods-small text-ods-slate">
          {o.owner} · to {o.ship_country} · {o.parcels.length} parcel{o.parcels.length === 1 ? '' : 's'}
        </span>
        {o.dg_kinds.map((k) => (
          <WhStatus key={k} tone="warning">{DG_LABEL[k] ?? k}</WhStatus>
        ))}
        <WhStatus tone={o.status === 'labelled' ? 'success' : 'info'}>
          {o.status === 'labelled' ? 'All parcels labelled' : 'Packed'}
        </WhStatus>
        {collection ? <WhStatus tone="warning" testId={`wh-collection-badge-${o.code}`}>{COLLECTION_BADGE}</WhStatus> : null}
      </div>
      {collection ? (
        <p className="m-0 text-ods-small text-ods-slate">{COLLECTION_NO_LABEL_REASON}</p>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {o.parcels.map((p) => (
          <ParcelRow
            key={p.id}
            o={o}
            p={p}
            url={p.label ? labelUrls[p.label.label_path] : undefined}
            canLabel={canLabel}
            canVoid={canVoid}
            pending={pending}
            run={run}
            collection={collection}
          />
        ))}
      </ul>
    </li>
  );
}

function LabelQueue({ board, labelUrls, collections }: { board: DispatchBoard; labelUrls: Record<string, string>; collections: string[] }) {
  const { pending, msg, run } = useRun();

  return (
    <WhPanel
      title={`Label parcels · ${board.orders.length}`}
      subtitle="Packed orders. The carrier rules choose the service for each parcel; print the label, stick it on, then scan it at Label check."
      testId="wh-label-queue"
    >
      <div className="mb-2"><MsgLine msg={msg} testId="wh-label-msg" /></div>
      {board.orders.length === 0 ? (
        <p className="m-0 text-ods-small text-ods-slate">Nothing packed is waiting for a label.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {board.orders.map((o) => (
            <OrderRow
              key={o.id}
              o={o}
              labelUrls={labelUrls}
              canLabel={board.can_dispatch.includes(o.warehouse_code)}
              canVoid={board.can_void.includes(o.warehouse_code)}
              pending={pending}
              run={run}
              collection={collections.includes(o.code)}
            />
          ))}
        </ul>
      )}
    </WhPanel>
  );
}

function LabelCheck({ board }: { board: DispatchBoard }) {
  const { pending, msg, run, setMsg } = useRun();
  const [order, setOrder] = useState('');
  const [scan, setScan] = useState('');
  const can = board.can_dispatch.length > 0;

  return (
    <WhPanel
      title="Label check"
      subtitle="Scan the order number, then the label on the parcel. A label that belongs to another order is refused and logged on the Exceptions queue."
      testId="wh-label-check"
    >
      {!can ? (
        <p className="m-0 text-ods-small text-ods-slate">Packers, supervisors and admins of this warehouse check labels.</p>
      ) : (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!order.trim() || !scan.trim()) {
              setMsg({ ok: false, text: 'Scan the order number and the label.' });
              return;
            }
            run(() => confirmLabelAction(order, scan), () => setScan(''));
          }}
        >
          <div className="w-[180px]">
            <Field label="Order number" id="wh-lc-order">
              <Input value={order} placeholder="WO-000123" autoComplete="off" onChange={(e) => setOrder(e.target.value.toUpperCase())} />
            </Field>
          </div>
          <div className="w-[240px]">
            <Field label="Scan the label" id="wh-lc-scan">
              <Input value={scan} autoComplete="off" onChange={(e) => setScan(e.target.value)} />
            </Field>
          </div>
          <Button type="submit" intent="verify" appearance="solid" iconStart={ShieldCheck} size="sm" disabled={pending} data-testid="wh-label-check-submit">
            Check label
          </Button>
        </form>
      )}
      <div className="mt-2"><MsgLine msg={msg} testId="wh-label-check-msg" /></div>
      {board.scans.length > 0 ? (
        <WhScrollRegion label="Recent label checks" className="mt-4">
          <table className="ds-tbl min-w-[560px]">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Order</th>
                <th scope="col">Scanned</th>
                <th scope="col">Result</th>
                <th scope="col">By</th>
              </tr>
            </thead>
            <tbody>
              {board.scans.map((s, i) => (
                <tr key={i}>
                  <td>{fmtWh(s.at)}</td>
                  <td className="font-mono">{s.order_code}</td>
                  <td className="font-mono">{s.code}</td>
                  <td>
                    {['ok', 'already'].includes(s.result) ? (
                      <WhStatus tone="success">{SCAN_RESULT_LABEL[s.result]}</WhStatus>
                    ) : (
                      <WhStatus tone="danger">
                        {`${SCAN_RESULT_LABEL[s.result] ?? s.result}${s.exception ? ` · ${s.exception}` : ''}`}
                      </WhStatus>
                    )}
                  </td>
                  <td>{s.by_name ?? 'staff'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </WhScrollRegion>
      ) : null}
    </WhPanel>
  );
}

export function DispatchScreen({ board, labelUrls, warehouseNames, cities, collections = [] }: {
  board: DispatchBoard;
  labelUrls: Record<string, string>;
  warehouseNames: Record<string, string>;
  cities: Record<string, string>;
  /** 296: warehouse order codes collected by the buyer's carrier — no label for these */
  collections?: string[];
}) {
  return (
    <div className="grid min-w-0 gap-5">
      <style>{PRINT_CSS}</style>
      {board.staging ? (
        <div className="print:hidden">
          <InlineNotice tone="warning" role="status" testId="wh-dispatch-sandbox-note">
            <strong className="text-ods-navy">Staging.</strong>{' '}
            Sandbox accounts make test labels whose tracking numbers start with <span className="font-mono">SBX</span>. They are never sent to a carrier.
          </InlineNotice>
        </div>
      ) : null}
      <div className="print:hidden flex flex-col gap-5">
        <LabelQueue board={board} labelUrls={labelUrls} collections={collections} />
        <LabelCheck board={board} />
      </div>
      <Handover board={board} warehouseNames={warehouseNames} />
      <Freight board={board} warehouseNames={warehouseNames} cities={cities} />
      <div className="print:hidden"><OnTheWay board={board} /></div>
    </div>
  );
}
