'use client';
// ODS T9 · Warehouse OS Freight pallet build + dispatch (Part B). Reuses HeldResults pattern.
import { useState } from 'react';
import { CircleCheck, CircleMinus, CirclePlus, Plus, Printer, RotateCcw, Truck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import {
  freightAddAction,
  freightCloseAction,
  freightCreateAction,
  freightDispatchAction,
  freightLabelPrintedAction,
  freightRemoveAction,
  freightReopenAction,
} from '@/app/office/warehouse/w4-actions';
import { Barcode128 } from '@/components/warehouse/barcode';
import { fmtWh } from '@/lib/warehouse-inbound';
import { PALLET_STATUS, kg, type DispatchBoard, type FreightPallet } from '@/lib/warehouse-w4';
import { HeldResults, HeldResultsList, MsgLine, WhPanel, WhScrollRegion, WhStatus, useRun } from './wh-ods';

export function PalletLabel({ p, warehouse }: { p: FreightPallet; warehouse: string }) {
  const parcels = p.orders.reduce((n, o) => n + o.parcels, 0);
  return (
    <div
      className="box-border flex min-h-[70mm] w-[100mm] max-w-full flex-col gap-1.5 rounded-ods-control border border-black bg-white p-3 text-black"
      data-testid={`wh-pallet-label-${p.code}`}
    >
      <div className="flex justify-between text-[11px] uppercase tracking-[.08em]">
        <span>Freight pallet</span>
        <span>From {warehouse}</span>
      </div>
      <div className="font-mono text-[30px] leading-none font-bold">{p.code}</div>
      <div className="text-[15px] font-semibold">To {p.destination}</div>
      <div className="text-[12px]">
        {p.orders.length} order{p.orders.length === 1 ? '' : 's'} · {parcels} parcel{parcels === 1 ? '' : 's'} · gross {kg(p.gross_weight_g)}
      </div>
      {p.length_mm ? (
        <div className="text-[12px]">
          {p.length_mm / 10} × {(p.width_mm ?? 0) / 10} × {(p.height_mm ?? 0) / 10} cm
        </div>
      ) : null}
      <Barcode128 value={p.code} height={64} />
    </div>
  );
}

function PalletCard({ p, canVoid, onPrint }: { p: FreightPallet; canVoid: boolean; onPrint: (copies: number) => void }) {
  const { pending: busy, msg, run, setMsg } = useRun();
  const sent = useRun({ holdAs: `wh-pallet-msg-${p.code}`, holdPrefix: `${p.code}: ` });
  const pending = busy || sent.pending;
  const [order, setOrder] = useState('');
  const [f, setF] = useState({ grossKg: '', lengthCm: '120', widthCm: '100', heightCm: '' });
  const [fw, setFw] = useState({ forwarder: '', reference: '' });
  const [copies, setCopies] = useState('2');
  const [reason, setReason] = useState('');
  const [label, tone] = PALLET_STATUS[p.status];
  const parcels = p.orders.reduce((n, o) => n + o.parcels, 0);
  const parcelsG = p.orders.reduce((n, o) => n + (o.weight_g ?? 0), 0);

  return (
    <WhPanel
      title={`${p.code} · ${p.destination}`}
      subtitle={`${p.orders.length} order${p.orders.length === 1 ? '' : 's'} · ${parcels} parcel${parcels === 1 ? '' : 's'} · parcels ${kg(parcelsG)}${
        p.gross_weight_g ? ` · gross ${kg(p.gross_weight_g)}` : ''
      } · started ${fmtWh(p.created_at)}`}
      actions={<WhStatus tone={tone}>{label}</WhStatus>}
      testId={`wh-pallet-${p.code}`}
    >
      {p.status === 'open' ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!order.trim()) {
              setMsg({ ok: false, text: 'Scan the order number.' });
              return;
            }
            run(() => freightAddAction(p.id, order), () => setOrder(''));
          }}
        >
          <div className="w-[240px]">
            <Field label={`Scan an order onto ${p.code}`} id={`wh-pal-add-${p.id}`}>
              <Input value={order} placeholder="WO-000123" autoComplete="off" onChange={(e) => setOrder(e.target.value.toUpperCase())} />
            </Field>
          </div>
          <Button type="submit" intent="create" appearance="solid" iconStart={Plus} size="sm" disabled={pending} data-testid={`wh-pallet-add-${p.code}`}>
            Add order
          </Button>
        </form>
      ) : null}

      {p.orders.length > 0 ? (
        <WhScrollRegion label={`Orders on ${p.code}`} className="mt-3">
          <table className="ds-tbl min-w-[520px]">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Client</th>
                <th scope="col">Parcels</th>
                <th scope="col">Weight</th>
                <th scope="col">To</th>
                {p.status === 'open' ? <th scope="col"><span className="sr-only">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {p.orders.map((o) => (
                <tr key={o.order_id}>
                  <td className="font-mono">{o.order_code}</td>
                  <td>{o.owner ?? '—'}</td>
                  <td className="tabular-nums">{o.parcels}</td>
                  <td className="tabular-nums">{kg(o.weight_g)}</td>
                  <td>{o.ship_country}</td>
                  {p.status === 'open' ? (
                    <td>
                      <Button variant="link" intent="destructive" appearance="soft" iconStart={CircleMinus} size="sm" disabled={pending} onClick={() => run(() => freightRemoveAction(p.id, o.order_id))}>
                        Take off<span className="sr-only"> {o.order_code}</span>
                      </Button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </WhScrollRegion>
      ) : null}

      {p.status === 'open' && p.orders.length > 0 ? (
        <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-ods-line pt-4">
          <div className="w-[150px]">
            <Field label="Gross weight (kg)" id={`wh-pal-gross-${p.id}`}>
              <Input inputMode="decimal" value={f.grossKg} onChange={(e) => setF({ ...f, grossKg: e.target.value.replace(/[^\d.,]/g, '').slice(0, 9) })} />
            </Field>
          </div>
          <div className="w-[120px]">
            <Field label="Length (cm)" id={`wh-pal-l-${p.id}`}>
              <Input inputMode="decimal" value={f.lengthCm} onChange={(e) => setF({ ...f, lengthCm: e.target.value.replace(/[^\d.,]/g, '').slice(0, 6) })} />
            </Field>
          </div>
          <div className="w-[120px]">
            <Field label="Width (cm)" id={`wh-pal-w-${p.id}`}>
              <Input inputMode="decimal" value={f.widthCm} onChange={(e) => setF({ ...f, widthCm: e.target.value.replace(/[^\d.,]/g, '').slice(0, 6) })} />
            </Field>
          </div>
          <div className="w-[120px]">
            <Field label="Height (cm)" id={`wh-pal-h-${p.id}`}>
              <Input inputMode="decimal" value={f.heightCm} onChange={(e) => setF({ ...f, heightCm: e.target.value.replace(/[^\d.,]/g, '').slice(0, 6) })} />
            </Field>
          </div>
          <Button
            intent="success"
            appearance="solid"
            iconStart={CircleCheck}
            size="sm"
            disabled={pending || !f.grossKg || !f.heightCm}
            disabledReason={!f.grossKg || !f.heightCm ? 'Weigh and measure the pallet' : undefined}
            data-testid={`wh-pallet-close-${p.code}`}
            onClick={() => run(() => freightCloseAction(p.id, f))}
          >
            Close pallet
          </Button>
        </div>
      ) : null}

      {p.status === 'closed' ? (
        <div className="mt-4 flex flex-col gap-4 border-t border-ods-line pt-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-[120px]">
              <Field label="Label copies" id={`wh-pal-copies-${p.id}`}>
                <Input inputMode="numeric" value={copies} onChange={(e) => setCopies(e.target.value.replace(/\D/g, '').slice(0, 2))} />
              </Field>
            </div>
            <Button
              variant="secondary"
              intent="utility"
              appearance="outline"
              iconStart={Printer}
              size="sm"
              disabled={!(Number(copies) >= 1 && Number(copies) <= 20)}
              data-testid={`wh-pallet-print-${p.code}`}
              onClick={() => onPrint(Number(copies))}
            >
              {p.printed > 0 ? 'Reprint pallet label' : 'Print pallet label'}
            </Button>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-[240px]">
              <Field label="Freight forwarder" id={`wh-pal-fw-${p.id}`}>
                <Input value={fw.forwarder} maxLength={120} onChange={(e) => setFw({ ...fw, forwarder: e.target.value })} />
              </Field>
            </div>
            <div className="w-[220px]">
              <Field label="Booking reference (optional)" id={`wh-pal-ref-${p.id}`}>
                <Input value={fw.reference} maxLength={64} onChange={(e) => setFw({ ...fw, reference: e.target.value })} />
              </Field>
            </div>
            <Button
              intent="success"
              appearance="solid"
              iconStart={Truck}
              size="sm"
              disabled={pending || !fw.forwarder.trim()}
              disabledReason={fw.forwarder.trim() ? undefined : 'Enter the forwarder'}
              data-testid={`wh-pallet-dispatch-${p.code}`}
              onClick={() => {
                setMsg(null);
                sent.run(() => freightDispatchAction(p.id, fw.forwarder, fw.reference));
              }}
            >
              Dispatch pallet
            </Button>
          </div>
          {canVoid ? (
            <details>
              <summary className="flex min-h-8 cursor-pointer items-center text-ods-small font-semibold text-ods-slate">
                Reopen this pallet (supervisor)
              </summary>
              <div className="mt-2 flex flex-wrap items-end gap-3">
                <div className="w-[260px]">
                  <Field label="Why is it reopened?" id={`wh-pal-reopen-${p.id}`}>
                    <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
                  </Field>
                </div>
                <Button variant="secondary" intent="edit" appearance="outline" iconStart={RotateCcw} size="sm" disabled={pending || !reason.trim()} onClick={() => run(() => freightReopenAction(p.id, reason))}>
                  Reopen
                </Button>
              </div>
            </details>
          ) : null}
        </div>
      ) : null}

      <div className="mt-2 grid gap-1">
        <MsgLine msg={msg} testId={`wh-pallet-msg-${p.code}`} />
        <MsgLine msg={sent.msg} testId={`wh-pallet-error-${p.code}`} />
      </div>
    </WhPanel>
  );
}

export function Freight({ board, warehouseNames, cities }: {
  board: DispatchBoard; warehouseNames: Record<string, string>; cities: Record<string, string>;
}) {
  const { pending, msg, run } = useRun();
  const places = board.can_dispatch;
  const [wh, setWh] = useState(places[0] ?? '');
  const [dest, setDest] = useState('');
  const [printing, setPrinting] = useState<{ code: string; copies: number } | null>(null);
  const active = board.pallets.filter((p) => p.status !== 'dispatched');
  const sent = board.pallets.filter((p) => p.status === 'dispatched');
  const print = (p: FreightPallet, copies: number) => {
    void freightLabelPrintedAction(p.id, copies);
    setPrinting({ code: p.code, copies });
    setTimeout(() => {
      window.print();
      setPrinting(null);
    }, 50);
  };

  return (
    <HeldResults>
      <div className="flex flex-col gap-4">
        <div className="print:hidden">
          <WhPanel
            title="Freight pallets"
            subtitle="For client orders that go by freight instead of a parcel carrier. Scan the orders onto the pallet, weigh and measure it, print its label, then dispatch it to the forwarder."
            testId="wh-freight"
          >
            {places.length === 0 ? (
              <p className="m-0 text-ods-small text-ods-slate">Packers, supervisors and admins of this warehouse build pallets.</p>
            ) : (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (dest.trim()) run(() => freightCreateAction(wh, dest), () => setDest(''));
                }}
              >
                {places.length > 1 ? (
                  <div className="w-[200px]">
                    <Field label="Warehouse" id="wh-freight-wh">
                      <Select value={wh} onChange={(e) => setWh(e.target.value)}>
                        {places.map((c) => (
                          <option key={c} value={c}>{warehouseNames[c] ?? c}</option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                ) : null}
                <div className="w-[320px]">
                  <Field label="Destination" id="wh-freight-dest">
                    <Input value={dest} maxLength={160} placeholder="e.g. Amazon FBA DTM2, Germany" onChange={(e) => setDest(e.target.value)} />
                  </Field>
                </div>
                <Button type="submit" intent="create" appearance="solid" iconStart={CirclePlus} size="sm" disabled={pending || !dest.trim()} data-testid="wh-freight-create">
                  New pallet
                </Button>
                <div className="w-full"><MsgLine msg={msg} testId="wh-freight-msg" /></div>
              </form>
            )}
          </WhPanel>
        </div>

        <div className="print:hidden"><HeldResultsList testId="wh-freight-results" /></div>

        {active.map((p) => (
          <div key={p.id} className="print:hidden">
            <PalletCard p={p} canVoid={board.can_void.includes(p.warehouse_code)} onPrint={(n) => print(p, n)} />
          </div>
        ))}

        {sent.length > 0 ? (
          <div className="print:hidden">
            <WhPanel title="Dispatched pallets" noPadding testId="wh-freight-sent">
              <ul className="m-0 list-none p-0">
                {sent.map((p) => (
                  <li key={p.id} className="border-b border-ods-line px-4 py-2 text-ods-small last:border-0">
                    <span className="font-mono font-semibold text-ods-navy">{p.code}</span> · {p.destination} · {p.orders.length} order{p.orders.length === 1 ? '' : 's'} · {kg(p.gross_weight_g)}
                    <span className="text-ods-slate"> · {p.forwarder}{p.reference ? ` ${p.reference}` : ''} · {fmtWh(p.dispatched_at)}</span>
                  </li>
                ))}
              </ul>
            </WhPanel>
          </div>
        ) : null}

        {printing
          ? board.pallets
              .filter((p) => p.code === printing.code)
              .map((p) => (
                <div key={p.code} className="hidden print:flex wh-print-on flex-wrap gap-3">
                  {Array.from({ length: printing.copies }, (_, i) => (
                    <PalletLabel key={i} p={p} warehouse={`${cities[p.warehouse_code] ?? warehouseNames[p.warehouse_code] ?? p.warehouse_code}`} />
                  ))}
                </div>
              ))
          : null}
      </div>
    </HeldResults>
  );
}
