'use client';
// Warehouse OS · Stock disposal: return to supplier, write off (two people), and a pointer to Transfers.
import { useState, useTransition } from 'react';
import { CircleCheck, CircleX, Send } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { binsForItemAction, decideDisposalAction, raiseDisposalAction } from '@/app/office/warehouse/disposal-actions';
import { searchStockItemsAction, type StockItemHit } from '@/app/office/warehouse/inbound-actions';
import { WhInlineLink } from './wh-header-ods';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, useRun, type Msg } from './wh-ods';

export type DisposalRow = {
  id: string; code: string; kind: string; warehouse_code: string; qty: number; reason_code: string | null; supplier_ref: string | null;
  carrier_name: string | null; tracking_ref: string | null; status: string; raised_by: string | null; raised_by_name: string | null;
  approved_by_name: string | null; raised_at: string; item: string;
};

const REASONS = [['damaged', 'Damaged'], ['lost', 'Lost'], ['expired', 'Expired'], ['shrinkage', 'Shrinkage']] as const;

function RaiseForm({ warehouses }: { warehouses: { code: string; name: string }[] }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const [kind, setKind] = useState<'returned_to_supplier' | 'written_off'>('returned_to_supplier');
  const [wh, setWh] = useState(warehouses[0]?.code ?? '');
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<StockItemHit[]>([]);
  const [item, setItem] = useState<StockItemHit | null>(null);
  const [bins, setBins] = useState<{ id: string; code: string; qty: number }[]>([]);
  const [bin, setBin] = useState('');
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [rma, setRma] = useState('');
  const [carrier, setCarrier] = useState('');
  const [tracking, setTracking] = useState('');
  const [note, setNote] = useState('');
  const why = !item ? 'Choose the product' : !/^\d+$/.test(qty) || Number(qty) <= 0 ? 'Enter the units'
    : kind === 'returned_to_supplier' && !rma.trim() ? 'Enter the supplier RMA or reference'
    : kind === 'written_off' && !reason ? 'Choose a reason' : undefined;

  const search = (v: string) => {
    setQ(v);
    if (v.trim().length < 2) { setHits([]); return; }
    start(async () => { const r = await searchStockItemsAction(null, v.trim()); setHits(r.hits); });
  };
  const pick = (h: StockItemHit) => {
    setItem(h); setHits([]); setQ(h.model_no);
    start(async () => { const b = await binsForItemAction(h.item_id, wh); setBins(b); setBin(b[0]?.id ?? ''); });
  };

  return (
    <form className="grid gap-3" data-testid="wh-disposal-form" onSubmit={(e) => {
      e.preventDefault();
      if (why || !item) return;
      start(async () => {
        const r = await raiseDisposalAction({ kind, warehouse: wh, itemId: item.item_id, qty: Number(qty), reasonCode: kind === 'written_off' ? reason : null,
          supplierRef: rma, note, binId: bin || null, carrier, tracking });
        setMsg({ ok: r.ok, text: r.ok ? r.message ?? 'Done.' : r.error ?? 'Something went wrong.' });
        if (r.ok) { setQty(''); setRma(''); setNote(''); setTracking(''); }
      });
    }}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="What" id="dsp-kind">
          <Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} data-testid="dsp-kind">
            <option value="returned_to_supplier">Return to supplier</option>
            <option value="written_off">Write off</option>
          </Select>
        </Field>
        <Field label="Warehouse" id="dsp-wh">
          <Select value={wh} onChange={(e) => setWh(e.target.value)}>{warehouses.map((w) => <option key={w.code} value={w.code}>{w.name}</option>)}</Select>
        </Field>
        <Field label="Product" id="dsp-q" hint="Model no. or name">
          <Input value={q} onChange={(e) => search(e.target.value)} autoComplete="off" data-testid="dsp-product" />
        </Field>
      </div>
      {hits.length ? (
        <ul className="m-0 p-0 list-none divide-y divide-ods-line rounded-ods-control border border-ods-line" aria-label="Products">
          {hits.map((h) => <li key={h.item_id}><button type="button" className="w-full px-3 py-2 text-start hover:bg-ods-canvas" onClick={() => pick(h)}><span className="font-mono">{h.model_no}</span> · {h.title}</button></li>)}
        </ul>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Units" id="dsp-qty"><Input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} data-testid="dsp-qty" /></Field>
        <Field label="From bin" id="dsp-bin" hint={bins.length ? 'Units leave this bin' : 'No units in bins'}>
          <Select value={bin} onChange={(e) => setBin(e.target.value)}>
            <option value="">— none —</option>
            {bins.map((b) => <option key={b.id} value={b.id}>{b.code} ({b.qty})</option>)}
          </Select>
        </Field>
        {kind === 'written_off' ? (
          <Field label="Reason" id="dsp-reason">
            <Select value={reason} onChange={(e) => setReason(e.target.value)} data-testid="dsp-reason"><option value="">Choose…</option>{REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
          </Field>
        ) : (
          <Field label="Supplier RMA / reference" id="dsp-rma"><Input value={rma} onChange={(e) => setRma(e.target.value)} maxLength={120} data-testid="dsp-rma" /></Field>
        )}
      </div>
      {kind === 'returned_to_supplier' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Carrier (outbound shipment)" optional id="dsp-carrier"><Input value={carrier} onChange={(e) => setCarrier(e.target.value)} maxLength={120} /></Field>
          <Field label="Tracking / waybill" optional id="dsp-tracking"><Input value={tracking} onChange={(e) => setTracking(e.target.value)} maxLength={120} /></Field>
        </div>
      ) : null}
      <Field label="Note" optional id="dsp-note"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      <div>
        <Button type="submit" intent="create" appearance="solid" iconStart={Send} disabled={pending || Boolean(why)} disabledReason={why} data-testid="dsp-submit">
          {kind === 'returned_to_supplier' ? 'Return to supplier' : 'Raise write-off'}
        </Button>
      </div>
      <MsgLine msg={msg} testId="dsp-msg" />
    </form>
  );
}

function Pending({ row, me }: { row: DisposalRow; me: string }) {
  const { pending, msg, run } = useRun();
  const own = row.raised_by === me;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 border-b border-ods-line px-4 py-3 last:border-0" data-testid={`dsp-pending-${row.code}`}>
      <div>
        <div className="font-semibold text-ods-navy"><span className="font-mono">{row.code}</span> · {row.item} · {row.qty} unit(s) · {row.reason_code}</div>
        <div className="text-ods-small text-ods-slate">Raised by {own ? 'you' : row.raised_by_name ?? 'staff'}</div>
      </div>
      <div className="flex gap-2">
        <Button intent="success" appearance="soft" iconStart={CircleCheck} size="sm" disabled={pending || own} disabledReason={own ? 'You raised it — another supervisor approves' : undefined} onClick={() => run(() => decideDisposalAction(row.id, true))} data-testid="dsp-approve">Approve write-off</Button>
        <Button size="sm" variant="secondary" intent="destructive" appearance="soft" iconStart={CircleX} disabled={pending || own} onClick={() => run(() => decideDisposalAction(row.id, false))}>Reject</Button>
      </div>
      <div className="basis-full"><MsgLine msg={msg} testId="dsp-decide-msg" /></div>
    </li>
  );
}

export function DisposalsScreen({ rows, me, warehouses }: { rows: DisposalRow[]; me: string; warehouses: { code: string; name: string }[] }) {
  const pending = rows.filter((r) => r.status === 'pending');
  return (
    <div className="grid min-w-0 gap-4">
      <WhPanel title="Dispose of stock" subtitle="On hand only ever changes through the ledger. None of this changes whether the product is on sale.">
        <RaiseForm warehouses={warehouses} />
        <p className="mb-0 mt-3 text-ods-small text-ods-slate">Moving stock to another warehouse? Use <WhInlineLink href="/office/warehouse/transfers">Transfers</WhInlineLink> — a paired out / in that nets to zero.</p>
      </WhPanel>
      <WhPanel title="Write-offs waiting for approval" subtitle="A different supervisor approves; the person who raised it cannot." noPadding testId="dsp-pending">
        {pending.length ? <ul className="m-0 list-none p-0">{pending.map((r) => <Pending key={r.id} row={r} me={me} />)}</ul> : <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">Nothing waiting.</p>}
      </WhPanel>
      <WhPanel title="Recent disposals" noPadding>
        <WhScrollRegion label="Recent disposals">
          <table className="ds-tbl min-w-[760px]">
            <thead><tr><th scope="col">Ref</th><th scope="col">What</th><th scope="col">Product</th><th scope="col">Units</th><th scope="col">Reason / RMA</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="font-mono">{r.code}</td>
                  <td>{r.kind === 'returned_to_supplier' ? 'Returned to supplier' : 'Written off'}</td>
                  <td>{r.item}</td>
                  <td className="tabular-nums">{r.qty}</td>
                  <td>{r.kind === 'returned_to_supplier' ? `${r.supplier_ref ?? ''}${r.tracking_ref ? ` · ${r.carrier_name ?? ''} ${r.tracking_ref}` : ''}` : r.reason_code}</td>
                  <td><WhStatus tone={r.status === 'done' ? 'ok' : r.status === 'pending' ? 'warn' : 'neutral'}>{r.status}</WhStatus></td>
                </tr>
              ))}
            </tbody>
          </table>
        </WhScrollRegion>
      </WhPanel>
    </div>
  );
}
