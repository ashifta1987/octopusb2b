'use client';
// Warehouse OS · Collections (self-collect, FCA Octopus warehouse): packed collection orders waiting for the buyer's own
// carrier, and the hand-over form (collector's name, carrier, proof). No label is ever printed for these orders.
// White-label: no supplier name, supplier SKU or factory address appears here — only the Octopus warehouse.
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Truck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { collectionProofPathAction, releaseCollectionAction } from '@/app/office/warehouse/collection-actions';
import { fmtDay, fmtWh } from '@/lib/warehouse-inbound';
import {
  COLLECTION_HANDOVER_NOTE, COLLECTION_OVERDUE, COLLECTION_STATUS, PROOF_EXT, PROOF_MAX_BYTES, canHandOver, type CollectionRow,
} from '@/lib/warehouse-collections';
import { OrderLink } from './wh-header-ods';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, type Msg } from './wh-ods';

const FILE_CLASS = 'min-h-[44px] w-full text-ods-small text-ods-text file:mr-2 file:rounded-ods-control file:border file:border-ods-line-strong file:bg-ods-surface file:px-2.5 file:py-1.5 file:text-ods-small file:font-semibold file:text-ods-navy';

function HandOverForm({ row }: { row: CollectionRow }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const [collector, setCollector] = useState('');
  const [carrier, setCarrier] = useState(row.carrier_name ?? '');
  const [ref, setRef] = useState(row.carrier_ref ?? '');
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  // a proof already uploaded for this file is reused when the hand-over is retried (nothing uploads twice)
  const [uploaded, setUploaded] = useState<{ file: File; path: string } | null>(null);
  const code = row.wh_order_code ?? '';
  const k = code || row.id;
  const fileWhy = !file ? 'Attach a photo or signed note of the hand-over'
    : !PROOF_EXT[file.type] ? 'Use a JPG, PNG or WebP photo, or a PDF'
    : file.size > PROOF_MAX_BYTES ? 'The proof file can be up to 8 MB' : undefined;
  const why = collector.trim().length < 2 ? 'Enter the name of the person collecting'
    : carrier.trim().length < 2 ? 'Enter the collecting carrier'
    : ref.trim().length === 1 ? 'The carrier reference is 2 to 80 characters'
    : fileWhy;

  return (
    <form
      className="grid gap-3"
      data-testid={`wh-collect-form-${k}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (why || !file) return;
        setMsg(null);
        start(async () => {
          let path = uploaded && uploaded.file === file ? uploaded.path : null;
          if (!path) {
            const p = await collectionProofPathAction(code, file.type, file.size);
            if (!p.ok || !p.path) { setMsg({ ok: false, text: p.error ?? 'Something went wrong.' }); return; }
            const { createClient } = await import('@/lib/supabase/client');
            const { error } = await createClient().storage.from('wh-collection-proofs').upload(p.path, file, { contentType: file.type, upsert: false });
            if (error) { setMsg({ ok: false, text: 'The proof did not upload. Check the connection and try again.' }); return; }
            path = p.path;
            setUploaded({ file, path });
          }
          const r = await releaseCollectionAction({ orderCode: code, collectedBy: collector, carrier, carrierRef: ref, proofPath: path, note });
          setMsg({ ok: r.ok, text: r.ok ? (r.message ?? 'Handed over.') : (r.error ?? 'Something went wrong.') });
          if (r.ok) router.refresh();
        });
      }}
    >
      <p className="m-0 text-ods-small text-ods-slate">{COLLECTION_HANDOVER_NOTE}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Collector’s name" required id={`wh-col-name-${k}`}>
          <Input value={collector} onChange={(e) => setCollector(e.target.value)} maxLength={120} autoComplete="off" data-testid="wh-col-name" />
        </Field>
        <Field label="Carrier" required id={`wh-col-carrier-${k}`} hint={row.carrier_name ? 'From the merchant’s booking' : undefined}>
          <Input value={carrier} onChange={(e) => setCarrier(e.target.value)} maxLength={80} autoComplete="off" data-testid="wh-col-carrier" />
        </Field>
        <Field label="Carrier reference" optional id={`wh-col-ref-${k}`}>
          <Input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={80} autoComplete="off" data-testid="wh-col-ref" />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={`wh-col-proof-${k}`} className="text-ods-small font-semibold text-ods-navy">
            Proof of hand-over <span className="font-normal text-ods-slate">(photo or signed note · JPG, PNG, WebP or PDF · up to 8 MB)</span>
          </label>
          <input
            id={`wh-col-proof-${k}`}
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            capture="environment"
            required
            disabled={pending}
            className={FILE_CLASS}
            data-testid="wh-col-proof"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          {file && fileWhy ? <span className="text-ods-small text-ods-danger" role="alert">{fileWhy}.</span> : null}
        </div>
        <Field label="Note" optional id={`wh-col-note-${k}`}>
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} data-testid="wh-col-note" />
        </Field>
      </div>
      <div>
        <Button type="submit" intent="success" appearance="solid" iconStart={Truck} disabled={pending || Boolean(why)} disabledReason={why} data-testid="wh-col-submit">
          {pending ? 'Handing over…' : 'Hand over to the carrier'}
        </Button>
      </div>
      <MsgLine msg={msg} testId={`wh-col-msg-${k}`} />
    </form>
  );
}

function Waiting({ row }: { row: CollectionRow }) {
  const [open, setOpen] = useState(false);
  const ready = canHandOver(row);
  const [label, tone] = COLLECTION_STATUS[row.status] ?? [row.status, 'neutral'];
  return (
    <li className="flex flex-col gap-2 border-b border-ods-line px-4 py-3 last:border-0" data-testid={`wh-collection-${row.wh_order_code ?? row.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        {row.wh_order_code ? <OrderLink code={row.wh_order_code} /> : <span className="text-ods-small text-ods-slate">No warehouse order</span>}
        <span className="text-ods-small text-ods-slate">Order {row.order_number ?? '—'}</span>
        <WhStatus tone={tone}>{label}</WhStatus>
        {row.overdue ? <WhStatus tone="bad" testId="wh-collection-overdue">{COLLECTION_OVERDUE}</WhStatus> : null}
        {row.wh_status && row.wh_status !== 'packed' ? <WhStatus tone="neutral">{`Warehouse: ${row.wh_status}`}</WhStatus> : null}
      </div>
      <div className="text-ods-small text-ods-text">
        Ready since {fmtWh(row.ready_at)}
        {row.collection_date ? ` · collection on ${fmtDay(row.collection_date)}` : ' · not booked yet'}
        {row.carrier_name ? ` · ${row.carrier_name}${row.carrier_ref ? ` · ref ${row.carrier_ref}` : ''}` : ''}
      </div>
      {ready ? (
        open ? <HandOverForm row={row} /> : (
          <div><Button intent="success" appearance="soft" iconStart={Truck} size="sm" onClick={() => setOpen(true)} data-testid="wh-col-open">Hand over<span className="sr-only"> {row.wh_order_code}</span></Button></div>
        )
      ) : (
        <p className="m-0 text-ods-small text-ods-slate">Handed over once the warehouse order is packed.</p>
      )}
    </li>
  );
}

export function CollectionsScreen({ rows, point }: { rows: CollectionRow[]; point: { name: string; address: string | null } | null }) {
  const waiting = rows.filter((r) => r.status === 'ready' || r.status === 'booked');
  const done = rows.filter((r) => r.status === 'collected' || r.status === 'cancelled');
  return (
    <div className="grid min-w-0 gap-4">
      <WhPanel
        title={`Waiting for collection · ${waiting.length}`}
        subtitle={`${COLLECTION_HANDOVER_NOTE}${point ? ` Collection point: ${point.name}${point.address ? `, ${point.address}` : ''}.` : ''}`}
        noPadding
        testId="wh-collections-waiting"
      >
        {waiting.length ? (
          <ul className="m-0 list-none p-0">{waiting.map((r) => <Waiting key={r.id} row={r} />)}</ul>
        ) : (
          <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">Nothing is waiting for collection.</p>
        )}
      </WhPanel>
      <WhPanel title="Collected and cancelled" noPadding testId="wh-collections-done">
        {done.length ? (
          <WhScrollRegion label="Collected and cancelled">
            <table className="ds-tbl min-w-[760px]">
              <thead>
                <tr>
                  <th scope="col">Order</th><th scope="col">Warehouse order</th><th scope="col">Status</th><th scope="col">Carrier</th>
                  <th scope="col">Collected by</th><th scope="col">Handed over</th>
                </tr>
              </thead>
              <tbody>
                {done.map((r) => (
                  <tr key={r.id}>
                    <td>{r.order_number ?? '—'}</td>
                    <td className="font-mono">{r.wh_order_code ?? '—'}</td>
                    <td><WhStatus tone={COLLECTION_STATUS[r.status]?.[1] ?? 'neutral'}>{COLLECTION_STATUS[r.status]?.[0] ?? r.status}</WhStatus></td>
                    <td>{r.carrier_name ? `${r.carrier_name}${r.carrier_ref ? ` · ref ${r.carrier_ref}` : ''}` : '—'}</td>
                    <td>{r.collected_by_name ?? '—'}</td>
                    <td>{r.released_at ? fmtWh(r.released_at) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </WhScrollRegion>
        ) : (
          <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">No collections handed over yet.</p>
        )}
      </WhPanel>
    </div>
  );
}
