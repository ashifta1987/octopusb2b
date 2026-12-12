'use client';
// ODS T9 · Warehouse OS Label centre screen (Part B).
import { useMemo, useState, type ReactNode } from 'react';
import { FileCog, Printer, Truck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { actionClass } from '@octopus/ui/actions';
import { logLabelPrintAction } from '@/app/office/warehouse/putaway-actions';
import { logLabelPrintAction as logParcelPrintAction } from '@/app/office/warehouse/w4-actions';
import { Barcode128 } from '@/components/warehouse/barcode';
import { fmtWh, itemText } from '@/lib/warehouse-inbound';
import { PALLET_STATUS, cartonRef, type LabelBoard } from '@/lib/warehouse-putaway';
import { CARRIER_LABEL, SHIPMENT_STATUS, grams, type ReadyLabel } from '@/lib/warehouse-w4';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, useRun } from './wh-ods';

export type LabelKind = 'carton' | 'pallet' | 'bin' | 'parcel';
const KIND_TEXT: Record<LabelKind, string> = {
  carton: 'Carton labels',
  pallet: 'Pallet labels',
  bin: 'Bin location labels',
  parcel: 'Parcel labels',
};
const MAX_SHEET = 600;

type Label = { ref: string; wh: string; render: () => ReactNode; title: string; detail: string; printed: number };

const PRINT_CSS = `
@media print {
  @page { margin: 6mm; }
  body * { visibility: hidden !important; }
  #wh-label-sheet, #wh-label-sheet * { visibility: visible !important; }
  #wh-label-sheet { position: absolute; left: 0; top: 0; width: 100%; padding: 0 !important; border: 0 !important; box-shadow: none !important; }
  .wh-label { break-inside: avoid; page-break-inside: avoid; }
}`;

function LabelBox({ children, size }: { children: ReactNode; size: 'large' | 'small' }) {
  return (
    <div
      className={`wh-label box-border flex max-w-full flex-col gap-1.5 overflow-hidden rounded-ods-control border border-black bg-white p-3 text-black ${
        size === 'large' ? 'min-h-[70mm] w-[100mm]' : 'min-h-[45mm] w-[100mm]'
      }`}
    >
      {children}
    </div>
  );
}

function ParcelLabels({ labels, urls, filter, setFilter, whName }: {
  labels: ReadyLabel[];
  urls: Record<string, string>;
  filter: string;
  setFilter: (v: string) => void;
  whName: (c: string) => string;
}) {
  const shown = labels.filter((l) => !filter || `${l.tracking_no} ${l.order_code}`.toUpperCase().includes(filter.toUpperCase()));

  return (
    <WhPanel
      title="Parcel labels"
      subtitle="Carrier labels made at Dispatch and freight (last 30 days, and every label not handed over yet). Print opens the 10 × 15 cm PDF."
      noPadding
      testId="wh-label-parcel"
    >
      <div className="flex flex-wrap items-end gap-3 border-b border-ods-line px-4 py-3">
        <div className="w-[220px]">
          <Field label="Find" id="wh-lbl-parcel-find">
            <Input value={filter} onChange={(e) => setFilter(e.target.value)} />
          </Field>
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="p-4">
          <EmptyState
            title="No parcel labels yet"
            description="Make labels for packed orders under Dispatch and freight."
            action={<Button href="/office/shipping/dispatch" intent="secondary" appearance="outline" size="lg" iconStart={Truck}>Open Dispatch and freight</Button>}
            headingLevel={3}
          />
        </div>
      ) : (
        <WhScrollRegion label="Parcel labels" className="max-h-[480px] overflow-y-auto">
          <ul className="m-0 list-none p-0">
            {shown.map((l) => (
              <li
                key={l.id}
                className="flex flex-wrap items-center gap-2 border-b border-ods-line px-4 py-2.5 last:border-0"
                data-testid={`wh-parcel-label-${l.tracking_no}`}
              >
                <span className="font-mono font-semibold text-ods-navy">{l.tracking_no}</span>
                <span className="text-ods-small text-ods-slate">
                  {l.order_code} · parcel {l.parcel_seq} · {CARRIER_LABEL[l.carrier]} {l.service_name} · {grams(l.weight_g)} · to {l.ship_country} · {whName(l.warehouse_code)}
                </span>
                {l.sandbox ? <WhStatus tone="warning">Sandbox</WhStatus> : null}
                <WhStatus tone={SHIPMENT_STATUS[l.status][1]}>{SHIPMENT_STATUS[l.status][0]}</WhStatus>
                {l.printed > 0 ? <WhStatus tone="neutral">Printed {l.printed}×</WhStatus> : null}
                {urls[l.label_path] ? (
                  <a
                    href={urls[l.label_path]}
                    target="_blank"
                    rel="noreferrer"
                    className={`${actionClass('utility', 'soft', 'sm')} ml-auto`}
                    onClick={() => {
                      void logParcelPrintAction(l.id);
                    }}
                    data-testid={`wh-parcel-label-print-${l.tracking_no}`}
                  >
                    <Printer className="act-i" aria-hidden="true" />
                    {l.printed > 0 ? 'Reprint' : 'Print'}
                    <span className="sr-only"> label {l.tracking_no} (opens the PDF)</span>
                  </a>
                ) : (
                  <span className="ml-auto text-ods-small text-ods-slate">PDF not available</span>
                )}
                {l.status !== 'voided' ? (
                  <a
                    href={`/api/labels/commercial-invoice/${l.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className={actionClass('utility', 'soft', 'sm')}
                    data-testid={`wh-parcel-ci-${l.tracking_no}`}
                  >
                    <FileCog className="act-i" aria-hidden="true" />
                    Commercial invoice<span className="sr-only"> for {l.tracking_no} (opens the PDF)</span>
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </WhScrollRegion>
      )}
    </WhPanel>
  );
}

export function LabelsScreen({ board, initialKind, initialRef, current, warehouseNames, parcelLabels, parcelUrls }: {
  board: LabelBoard;
  initialKind: LabelKind;
  initialRef: string | null;
  current: string | null;
  warehouseNames: Record<string, string>;
  parcelLabels: ReadyLabel[];
  parcelUrls: Record<string, string>;
}) {
  const { pending, msg, run, setMsg } = useRun();
  const [kind, setKind] = useState<LabelKind>(initialKind);
  const places = board.can_print;
  const [wh, setWh] = useState(current && places.includes(current) ? current : (places[0] ?? ''));
  const [selected, setSelected] = useState<Set<string>>(new Set(initialRef ? [initialRef] : []));
  const [copies, setCopies] = useState('1');
  const [filter, setFilter] = useState('');
  const whName = (c: string) => warehouseNames[c] ?? c;

  const labels: Label[] = useMemo(() => {
    if (kind === 'bin') {
      return board.bins
        .filter((b) => b.warehouse_code === wh)
        .map((b) => ({
          ref: b.code,
          wh: b.warehouse_code,
          printed: b.printed,
          title: b.code,
          detail: [b.zone, b.status === 'blocked' ? 'blocked' : null].filter(Boolean).join(' · '),
          render: () => (
            <LabelBox size="small">
              <div className="flex justify-between text-[11px] uppercase tracking-[.08em]">
                <span>Bin · {b.warehouse_code}</span>
                <span>{whName(b.warehouse_code)}</span>
              </div>
              <div className="font-mono text-[34px] leading-none font-bold tracking-[.04em]">{b.code}</div>
              {b.zone ? <div className="text-[12px]">Zone {b.zone}</div> : null}
              <Barcode128 value={`${b.warehouse_code}-${b.code}`} height={48} showText={false} testId={`wh-barcode-${b.code}`} />
            </LabelBox>
          ),
        }));
    }
    if (kind === 'pallet') {
      return board.pallets
        .filter((p) => p.warehouse_code === wh)
        .map((p) => ({
          ref: p.code,
          wh: p.warehouse_code,
          printed: p.printed,
          title: p.code,
          detail: [p.owner, p.asn_code, p.bin_code ? `in ${p.bin_code}` : (PALLET_STATUS[p.status]?.[0] ?? p.status)]
            .filter(Boolean)
            .join(' · '),
          render: () => (
            <LabelBox size="large">
              <div className="flex justify-between text-[11px] uppercase tracking-[.08em]">
                <span>Pallet</span>
                <span>{whName(p.warehouse_code)}</span>
              </div>
              <div className="font-mono text-[30px] leading-none font-bold">{p.code}</div>
              <div className="text-[14px] font-semibold">{p.owner}</div>
              <div className="text-[12px]">
                {p.asn_code ? `Source ${p.asn_code}` : 'No stock notice'}
                {p.bin_code ? ` · Bin ${p.bin_code}` : ''}
                {p.units ? ` · ${p.units} units` : ''}
              </div>
              <div className="text-[11px]">Built {fmtWh(p.created_at)}</div>
              <Barcode128 value={p.code} height={64} testId={`wh-barcode-${p.code}`} />
            </LabelBox>
          ),
        }));
    }
    if (kind === 'carton') {
      return board.asns
        .filter((a) => a.warehouse_code === wh)
        .flatMap((a) =>
          a.lines.map((l) => {
            const ref = cartonRef(a.code, l.n);
            return {
              ref,
              wh: a.warehouse_code,
              printed: l.printed,
              title: ref,
              detail: `${itemText(l.item)} · ${l.qty} units · ${a.owner}`,
              render: () => (
                <LabelBox size="large">
                  <div className="flex justify-between text-[11px] uppercase tracking-[.08em]">
                    <span>Carton · {a.code}</span>
                    <span>Line {l.n} of {a.lines.length}</span>
                  </div>
                  <div className="text-[14px] font-semibold">{a.owner}</div>
                  <div className="text-[18px] leading-tight font-bold">{itemText(l.item)}</div>
                  <div className="text-[12px]">
                    {l.qty} units on the notice{l.lot_code ? ` · ${l.lot_code}` : ''} · {whName(a.warehouse_code)}
                  </div>
                  <Barcode128 value={ref} height={64} testId={`wh-barcode-${ref}`} />
                </LabelBox>
              ),
            };
          }),
        );
    }
    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, wh, board]);

  const shown = labels.filter((l) => !filter || `${l.title} ${l.detail}`.toUpperCase().includes(filter.toUpperCase()));
  const chosen = labels.filter((l) => selected.has(l.ref));
  const n = Number(copies);
  const sheetCount = chosen.length * (n > 0 ? n : 0);
  const why =
    chosen.length === 0
      ? 'Choose at least one label'
      : !(n >= 1 && n <= 100)
        ? 'Print 1 to 100 copies'
        : sheetCount > MAX_SHEET
          ? `Up to ${MAX_SHEET} labels per sheet (this is ${sheetCount})`
          : undefined;
  const toggle = (ref: string) =>
    setSelected((s) => {
      const x = new Set(s);
      if (x.has(ref)) x.delete(ref);
      else x.add(ref);
      return x;
    });
  const switchKind = (k: LabelKind) => {
    setKind(k);
    setSelected(new Set());
    setFilter('');
    setMsg(null);
  };

  return (
    <div className="grid min-w-0 gap-5">
      <style>{PRINT_CSS}</style>
      <div className="print:hidden flex flex-col gap-5">
        <div role="group" aria-label="Label type" className="flex flex-wrap gap-2" data-testid="wh-label-kinds">
          {(Object.keys(KIND_TEXT) as LabelKind[]).map((k) => {
            const active = kind === k;
            return (
              <button
                key={k}
                type="button"
                aria-pressed={active}
                onClick={() => switchKind(k)}
                data-testid={`wh-label-kind-${k}`}
                className={`inline-flex min-h-ods-control items-center gap-1.5 rounded-ods-pill border px-3.5 text-ods-table font-semibold whitespace-nowrap transition-colors ${
                  active
                    ? 'border-ods-navy bg-ods-navy text-white hover:bg-ods-navy-hover'
                    : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:bg-ods-canvas'
                }`}
              >
                {KIND_TEXT[k]}
              </button>
            );
          })}
        </div>

        {kind === 'parcel' ? (
          <ParcelLabels labels={parcelLabels} urls={parcelUrls} filter={filter} setFilter={setFilter} whName={whName} />
        ) : places.length === 0 ? (
          <WhPanel>
            <p className="m-0 text-ods-body text-ods-slate">You don’t work at a warehouse here, so you can’t print its labels.</p>
          </WhPanel>
        ) : (
          <WhPanel
            title={KIND_TEXT[kind]}
            subtitle={
              kind === 'bin'
                ? 'Each bin has its own location label.'
                : kind === 'carton'
                  ? 'One label per stock notice line; print one copy per carton.'
                  : 'Pallet number, owner, source and bin.'
            }
            noPadding
            testId="wh-label-picker"
          >
            <div className="flex flex-wrap items-end gap-3 border-b border-ods-line px-4 py-3">
              {places.length > 1 ? (
                <div className="w-[200px]">
                  <Field label="Warehouse" id="wh-lbl-wh">
                    <Select value={wh} onChange={(e) => { setWh(e.target.value); setSelected(new Set()); }}>
                      {places.map((c) => (
                        <option key={c} value={c}>{whName(c)}</option>
                      ))}
                    </Select>
                  </Field>
                </div>
              ) : null}
              <div className="w-[200px]">
                <Field label="Find" id="wh-lbl-find">
                  <Input value={filter} onChange={(e) => setFilter(e.target.value)} />
                </Field>
              </div>
              <Button variant="link" size="sm" onClick={() => setSelected(new Set(shown.map((l) => l.ref)))} disabled={shown.length === 0} data-testid="wh-label-select-all">
                Select all shown ({shown.length})
              </Button>
              <Button variant="link" size="sm" onClick={() => setSelected(new Set())} disabled={selected.size === 0}>
                Clear
              </Button>
            </div>

            {shown.length === 0 ? (
              <p className="m-0 px-4 py-4 text-ods-small text-ods-slate" data-testid="wh-label-none">
                {kind === 'bin'
                  ? 'No bins here yet. Create them under Putaway › Manage bins.'
                  : kind === 'pallet'
                    ? 'No open or stored pallets here.'
                    : 'No stock notices here.'}
              </p>
            ) : (
              <WhScrollRegion label={`${KIND_TEXT[kind]} to print`} className="max-h-[360px] overflow-y-auto">
                <ul className="m-0 list-none p-0">
                  {shown.slice(0, 1000).map((l) => (
                    <li
                      key={l.ref}
                      className="flex items-center justify-between gap-2 border-b border-ods-line px-4 py-1.5 last:border-0"
                      data-testid={`wh-label-row-${l.ref}`}
                    >
                      <Checkbox
                        label={
                          <span>
                            <span className="font-mono font-semibold text-ods-navy">{l.title}</span>
                            {l.detail ? <span className="text-ods-slate"> · {l.detail}</span> : null}
                          </span>
                        }
                        checked={selected.has(l.ref)}
                        onCheckedChange={() => toggle(l.ref)}
                      />
                      {l.printed > 0 ? <WhStatus tone="neutral">Printed {l.printed}×</WhStatus> : null}
                    </li>
                  ))}
                </ul>
              </WhScrollRegion>
            )}

            <div className="flex flex-wrap items-end gap-3 border-t border-ods-line px-4 py-3">
              <div className="w-[140px]">
                <Field label="Copies of each" id="wh-lbl-copies">
                  <Input inputMode="numeric" value={copies} onChange={(e) => setCopies(e.target.value.replace(/\D/g, '').slice(0, 3))} />
                </Field>
              </div>
              <Button
                intent="utility"
                appearance="solid"
                iconStart={Printer}
                size="sm"
                disabled={pending || Boolean(why)}
                disabledReason={chosen.length ? why : undefined}
                data-testid="wh-label-print"
                onClick={() => run(() => logLabelPrintAction(wh, kind, chosen.map((l) => l.ref), n), () => { window.print(); })}
              >
                {chosen.some((l) => l.printed > 0) ? 'Reprint' : 'Print'} {chosen.length || ''} label{chosen.length === 1 ? '' : 's'}
              </Button>
              <div className="w-full"><MsgLine msg={msg} testId="wh-label-msg" /></div>
            </div>
          </WhPanel>
        )}
      </div>

      {kind !== 'parcel' && chosen.length > 0 && !why ? (
        <WhPanel title="Preview" noPadding>
          <WhScrollRegion label="Label sheet preview">
            <section
              id="wh-label-sheet"
              aria-label="Label sheet preview"
              className="flex flex-wrap gap-3 p-ods-pad-card"
              data-testid="wh-label-sheet"
            >
              {chosen.flatMap((l) => Array.from({ length: n }, (_, i) => <div key={`${l.ref}-${i}`}>{l.render()}</div>))}
            </section>
          </WhScrollRegion>
        </WhPanel>
      ) : null}

      <div className="print:hidden">
        <WhPanel title="Print log" subtitle="Who printed which labels, and how many copies." noPadding testId="wh-label-log">
          {board.prints.length === 0 ? (
            <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">Nothing printed yet.</p>
          ) : (
            <ul className="m-0 list-none p-0">
              {board.prints.map((p) => (
                <li key={p.id} className="border-b border-ods-line px-4 py-2 text-ods-small last:border-0">
                  <span className="font-mono font-semibold text-ods-navy">{p.ref}</span> · {p.kind} · {p.copies} cop{p.copies === 1 ? 'y' : 'ies'}
                  <span className="text-ods-slate"> · {p.by_name ?? 'staff'} · {fmtWh(p.created_at)} · {whName(p.warehouse_code)}</span>
                </li>
              ))}
            </ul>
          )}
        </WhPanel>
      </div>
    </div>
  );
}
