'use client';
// ODS T9 · Warehouse OS Bins admin screen (Part B floor — comfortable density layout).
import { useMemo, useState } from 'react';
import { Archive, Ban, CircleCheck, CirclePlus, Plus, RotateCcw } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { createBinAction, createBinRangeAction, setBinStatusAction } from '@/app/office/warehouse/putaway-actions';
import { BIN_CODE, BIN_STATUS, binRange } from '@/lib/warehouse-putaway';
import { MsgLine, WhPanel, WhStatus, useRun } from './wh-ods';

export type BinAdminRow = {
  id: string;
  code: string;
  warehouse_code: string;
  zone: string | null;
  status: string;
  block_reason: string | null;
  created_at: string;
  units: number | null;
};

type Place = { code: string; name: string };
const digits = (s: string) => s.replace(/\D/g, '').slice(0, 2);
const upper = (s: string) => s.toUpperCase().replace(/\s+/g, '');

function RangeForm({ places }: { places: Place[] }) {
  const { pending, msg, run } = useRun();
  const [wh, setWh] = useState(places[0]?.code ?? '');
  const [rack, setRack] = useState('');
  const [rowFrom, setRowFrom] = useState('1');
  const [rowTo, setRowTo] = useState('5');
  const [binFrom, setBinFrom] = useState('1');
  const [binTo, setBinTo] = useState('10');
  const [zone, setZone] = useState('');
  const codes = binRange(rack, Number(rowFrom), Number(rowTo), Number(binFrom), Number(binTo));
  const why = !rack
    ? 'Enter the rack'
    : codes.length === 0
      ? 'Rows and bins run from 1 to 99, first to last'
      : codes.length > 500
        ? `Up to 500 bins at a time (this range has ${codes.length})`
        : undefined;

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="wh-bin-range-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!why) {
          run(() =>
            createBinRangeAction({
              warehouse: wh,
              rack,
              rowFrom: Number(rowFrom),
              rowTo: Number(rowTo),
              binFrom: Number(binFrom),
              binTo: Number(binTo),
              zone,
            }),
          );
        }
      }}
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {places.length > 1 ? (
          <div className="col-span-2 sm:col-span-3">
            <Field label="Warehouse" id="wh-bin-rng-wh">
              <Select value={wh} onChange={(e) => setWh(e.target.value)}>
                {places.map((p) => (
                  <option key={p.code} value={p.code}>{p.name}</option>
                ))}
              </Select>
            </Field>
          </div>
        ) : null}
        <Field label="Rack" id="wh-bin-rng-rack">
          <Input placeholder="A" value={rack} maxLength={5} autoCapitalize="characters" onChange={(e) => setRack(upper(e.target.value))} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Zone (optional)" id="wh-bin-rng-zone">
            <Input placeholder="Fast movers" value={zone} maxLength={30} onChange={(e) => setZone(e.target.value)} />
          </Field>
        </div>
        <Field label="Rows from" id="wh-bin-rng-r1">
          <Input inputMode="numeric" value={rowFrom} onChange={(e) => setRowFrom(digits(e.target.value))} />
        </Field>
        <Field label="Rows to" id="wh-bin-rng-r2">
          <Input inputMode="numeric" value={rowTo} onChange={(e) => setRowTo(digits(e.target.value))} />
        </Field>
        <span className="hidden sm:block" aria-hidden="true" />
        <Field label="Bins from" id="wh-bin-rng-b1">
          <Input inputMode="numeric" value={binFrom} onChange={(e) => setBinFrom(digits(e.target.value))} />
        </Field>
        <Field label="Bins to" id="wh-bin-rng-b2">
          <Input inputMode="numeric" value={binTo} onChange={(e) => setBinTo(digits(e.target.value))} />
        </Field>
      </div>
      <p className="m-0 text-ods-small text-ods-slate" data-testid="wh-bin-range-preview" aria-live="polite">
        {codes.length
          ? `${codes.length} bin(s): ${codes[0]} … ${codes[codes.length - 1]}. Bins that already exist are skipped.`
          : 'Enter a rack, rows and bins to see the codes.'}
      </p>
      <div>
        <Button type="submit" intent="create" appearance="solid" iconStart={CirclePlus} disabled={pending || Boolean(why)} disabledReason={why} data-testid="wh-bin-range-submit">
          Create bins
        </Button>
      </div>
      <MsgLine msg={msg} testId="wh-bin-range-msg" />
    </form>
  );
}

function SingleForm({ places }: { places: Place[] }) {
  const { pending, msg, run } = useRun();
  const [wh, setWh] = useState(places[0]?.code ?? '');
  const [code, setCode] = useState('');
  const [zone, setZone] = useState('');
  const why = !BIN_CODE.test(code) ? 'Use rack-row-bin, e.g. A-01-03' : undefined;

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="wh-bin-single-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!why) run(() => createBinAction(wh, code, zone), () => setCode(''));
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {places.length > 1 ? (
          <div className="sm:col-span-2">
            <Field label="Warehouse" id="wh-bin-sgl-wh">
              <Select value={wh} onChange={(e) => setWh(e.target.value)}>
                {places.map((p) => (
                  <option key={p.code} value={p.code}>{p.name}</option>
                ))}
              </Select>
            </Field>
          </div>
        ) : null}
        <Field label="Bin code" id="wh-bin-sgl-code">
          <Input placeholder="A-01-03" value={code} autoCapitalize="characters" onChange={(e) => setCode(upper(e.target.value))} />
        </Field>
        <Field label="Zone (optional)" id="wh-bin-sgl-zone">
          <Input value={zone} maxLength={30} onChange={(e) => setZone(e.target.value)} />
        </Field>
      </div>
      <div>
        <Button
          type="submit"
          variant="secondary"
          intent="create"
          appearance="solid"
          iconStart={Plus}
          disabled={pending || Boolean(why)}
          disabledReason={code ? why : undefined}
          data-testid="wh-bin-single-submit"
        >
          Add bin
        </Button>
      </div>
      <MsgLine msg={msg} testId="wh-bin-single-msg" />
    </form>
  );
}

function BinItem({ b, can, whName }: { b: BinAdminRow; can: boolean; whName: string | null }) {
  const { pending, msg, run } = useRun();
  const [blocking, setBlocking] = useState(false);
  const [reason, setReason] = useState('');
  const [label, tone] = BIN_STATUS[b.status] ?? [b.status, 'neutral'];

  return (
    <li className="flex flex-col gap-2 border-b border-ods-line px-4 py-3 last:border-0" data-testid={`wh-bin-${b.code}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="font-mono font-semibold text-ods-navy">{b.code}</span>
          <span className="text-ods-small text-ods-slate">
            {whName ? ` · ${whName}` : ''}{b.zone ? ` · ${b.zone}` : ''} · {b.units ? `${b.units} unit(s)` : 'empty'}
          </span>
          {b.block_reason ? <div className="text-ods-small text-ods-slate">Blocked: {b.block_reason}</div> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <WhStatus tone={tone}>{label}</WhStatus>
          {can && b.status === 'active' ? (
            <Button variant="link" intent="destructive" appearance="soft" iconStart={Ban} size="sm" onClick={() => setBlocking((v) => !v)} aria-expanded={blocking} data-testid="wh-bin-block-toggle">
              Block
            </Button>
          ) : null}
          {can && b.status !== 'active' ? (
            <Button
              variant="link"
              intent="success"
              appearance="soft"
              iconStart={b.status === 'blocked' ? CircleCheck : RotateCcw}
              size="sm"
              disabled={pending}
              onClick={() => run(() => setBinStatusAction(b.id, 'active', ''))}
              data-testid="wh-bin-activate"
            >
              {b.status === 'blocked' ? 'Unblock' : 'Restore'}
            </Button>
          ) : null}
          {can && b.status !== 'archived' ? (
            <Button
              variant="link"
              intent="warning"
              appearance="soft"
              iconStart={Archive}
              size="sm"
              disabled={pending || Boolean(b.units)}
              disabledReason={b.units ? 'Empty the bin first' : undefined}
              onClick={() => run(() => setBinStatusAction(b.id, 'archived', ''))}
              data-testid="wh-bin-archive"
            >
              Archive
            </Button>
          ) : null}
        </div>
      </div>

      {blocking ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => setBinStatusAction(b.id, 'blocked', reason), () => {
              setBlocking(false);
              setReason('');
            });
          }}
        >
          <div className="min-w-[220px] flex-1">
            <Field label="Why is it blocked?" id={`wh-bin-blk-${b.id}`}>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            </Field>
          </div>
          <Button type="submit" variant="danger" intent="destructive" appearance="solid" iconStart={Ban} disabled={pending || !reason.trim()} data-testid="wh-bin-block">
            Block bin
          </Button>
        </form>
      ) : null}
      <MsgLine msg={msg} testId="wh-bin-msg" />
    </li>
  );
}

export function BinsScreen({ rows, manageable, warehouseNames }: {
  rows: BinAdminRow[]; manageable: Place[]; warehouseNames: Record<string, string>;
}) {
  const [filter, setFilter] = useState('');
  const [status, setStatus] = useState('live');
  const can = new Set(manageable.map((p) => p.code));
  const multi = new Set(rows.map((r) => r.warehouse_code)).size > 1;
  const shown = useMemo(
    () => rows.filter((r) => (status === 'live' ? r.status !== 'archived' : r.status === status) && (!filter || r.code.includes(filter.toUpperCase()))),
    [rows, filter, status],
  );

  return (
    <div className="grid min-w-0 gap-5">
      {manageable.length === 0 ? (
        <WhPanel>
          <p className="m-0 text-ods-body text-ods-slate" data-testid="wh-bins-readonly">
            Only receivers, supervisors and admins create or change bins.
          </p>
        </WhPanel>
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
          <WhPanel title="Create a range" subtitle="Rack A, rows 1–5, bins 1–10 makes A-01-01 to A-05-10." testId="wh-bin-range">
            <RangeForm places={manageable} />
          </WhPanel>
          <WhPanel title="Add one bin" testId="wh-bin-single">
            <SingleForm places={manageable} />
          </WhPanel>
        </div>
      )}

      <WhPanel title={`Bins (${rows.filter((r) => r.status !== 'archived').length})`} noPadding testId="wh-bin-list">
        <div className="flex flex-wrap gap-3 border-b border-ods-line px-4 py-3">
          <div className="w-[180px]">
            <Field label="Find a bin" id="wh-bin-filter">
              <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="A-01" />
            </Field>
          </div>
          <div className="w-[180px]">
            <Field label="Show" id="wh-bin-status">
              <Select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="live">Active and blocked</option>
                <option value="active">Active</option>
                <option value="blocked">Blocked</option>
                <option value="archived">Archived</option>
              </Select>
            </Field>
          </div>
        </div>
        {shown.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title="No bins"
              description={rows.length ? 'No bin matches this filter.' : 'Create a range of bins to start putting stock away.'}
              headingLevel={3}
            />
          </div>
        ) : (
          <ul className="m-0 list-none p-0">
            {shown.slice(0, 500).map((b) => (
              <BinItem key={b.id} b={b} can={can.has(b.warehouse_code)} whName={multi ? (warehouseNames[b.warehouse_code] ?? b.warehouse_code) : null} />
            ))}
          </ul>
        )}
        {shown.length > 500 ? (
          <p className="m-0 px-4 py-3 text-ods-small text-ods-slate">
            Showing the first 500 of {shown.length}. Use Find a bin to narrow down.
          </p>
        ) : null}
      </WhPanel>
    </div>
  );
}
