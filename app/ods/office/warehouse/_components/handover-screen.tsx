'use client';
// ODS T9 · Warehouse OS Handover batches + manifests (Part B). Reuses HeldResults pattern.
import { useState } from 'react';
import { CircleMinus, CirclePlus, Plus, Printer, Truck, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import {
  cancelDispatchAction,
  closeDispatchAction,
  dispatchRemoveAction,
  dispatchScanAction,
  openDispatchAction,
} from '@/app/office/warehouse/w4-actions';
import { fmtWh } from '@/lib/warehouse-inbound';
import { CARRIER_LABEL, SHIPMENT_STATUS, grams, kg, type Dispatch, type DispatchBoard } from '@/lib/warehouse-w4';
import { HeldResults, HeldResultsList, MsgLine, WhPanel, WhScrollRegion, WhStatus, useRun } from './wh-ods';

function OpenBatch({ d }: { d: Dispatch }) {
  const { pending: busy, msg, run, setMsg } = useRun();
  const done = useRun({ holdAs: `wh-dispatch-msg-${d.code}`, holdPrefix: `${d.code}: ` });
  const pending = busy || done.pending;
  const finish = (p: () => ReturnType<typeof closeDispatchAction>) => {
    setMsg(null);
    done.run(p);
  };
  const [scan, setScan] = useState('');
  const [to, setTo] = useState('');
  const [mf, setMf] = useState('');
  const [reason, setReason] = useState('');
  const total = d.lines.reduce((n, l) => n + (l.weight_g ?? 0), 0);

  return (
    <WhPanel
      title={`${d.code} · ${d.account ? `${CARRIER_LABEL[d.account.carrier]} · ${d.account.name}` : ''}`}
      subtitle={`Started ${fmtWh(d.created_at)} · ${d.lines.length} parcel${d.lines.length === 1 ? '' : 's'} · ${kg(total)}`}
      testId={`wh-dispatch-${d.code}`}
    >
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!scan.trim()) {
            setMsg({ ok: false, text: 'Scan a label.' });
            return;
          }
          run(() => dispatchScanAction(d.id, scan), () => setScan(''));
        }}
      >
        <div className="w-[260px]">
          <Field label={`Scan a label into ${d.code}`} id={`wh-disp-scan-${d.id}`}>
            <Input value={scan} autoComplete="off" onChange={(e) => setScan(e.target.value)} />
          </Field>
        </div>
        <Button type="submit" intent="create" appearance="solid" iconStart={Plus} size="sm" disabled={pending} data-testid={`wh-dispatch-scan-${d.code}`}>
          Add
        </Button>
      </form>

      {d.lines.length > 0 ? (
        <WhScrollRegion label={`Parcels in ${d.code}`} className="mt-3">
          <table className="ds-tbl min-w-[560px]">
            <thead>
              <tr>
                <th scope="col">Tracking</th>
                <th scope="col">Order</th>
                <th scope="col">Weight</th>
                <th scope="col">To</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l) => (
                <tr key={l.id} data-testid={`wh-dispatch-line-${l.tracking_no}`}>
                  <td className="font-mono">{l.tracking_no}{l.sandbox ? ' (sandbox)' : ''}</td>
                  <td>{l.order_code} · parcel {l.parcel_seq}</td>
                  <td className="tabular-nums">{grams(l.weight_g)}</td>
                  <td>{l.ship_country}</td>
                  <td>
                    <Button variant="link" intent="destructive" appearance="soft" iconStart={CircleMinus} size="sm" disabled={pending} onClick={() => run(() => dispatchRemoveAction(d.id, l.id))}>
                      Take out<span className="sr-only"> {l.tracking_no}</span>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </WhScrollRegion>
      ) : null}

      <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-ods-line pt-4">
        <div className="w-[280px]">
          <Field label="Handed to (driver or pickup reference)" id={`wh-disp-to-${d.id}`}>
            <Input value={to} maxLength={120} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        <div className="w-[240px]">
          <Field label="Carrier manifest number (optional)" id={`wh-disp-mf-${d.id}`}>
            <Input value={mf} maxLength={64} onChange={(e) => setMf(e.target.value)} />
          </Field>
        </div>
        <Button
          intent="success"
          appearance="solid"
          iconStart={Truck}
          size="sm"
          disabled={pending || d.lines.length === 0 || !to.trim()}
          disabledReason={d.lines.length === 0 ? 'Scan labels in first' : !to.trim() ? 'Enter who took the parcels' : undefined}
          data-testid={`wh-dispatch-close-${d.code}`}
          onClick={() => finish(() => closeDispatchAction(d.id, to, mf))}
        >
          Hand over {d.lines.length} parcel{d.lines.length === 1 ? '' : 's'}
        </Button>
      </div>

      <details className="mt-3">
        <summary className="flex min-h-8 cursor-pointer items-center text-ods-small font-semibold text-ods-slate">
          Cancel this batch
        </summary>
        <div className="mt-2 flex flex-wrap items-end gap-3">
          <div className="w-[280px]">
            <Field label="Why is the batch cancelled?" id={`wh-disp-cancel-${d.id}`}>
              <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
            </Field>
          </div>
          <Button variant="secondary" intent="destructive" appearance="outline" iconStart={X} size="sm" disabled={pending || !reason.trim()} onClick={() => finish(() => cancelDispatchAction(d.id, reason))}>
            Cancel batch
          </Button>
        </div>
      </details>

      <div className="mt-2 grid gap-1">
        <MsgLine msg={msg} testId={`wh-dispatch-msg-${d.code}`} />
        <MsgLine msg={done.msg} testId={`wh-dispatch-error-${d.code}`} />
      </div>
    </WhPanel>
  );
}

function Manifest({ d, onPrint, warehouseName, sheet = false }: {
  d: Dispatch; onPrint: () => void; warehouseName: string; sheet?: boolean;
}) {
  const total = d.lines.reduce((n, l) => n + (l.weight_g ?? 0), 0);

  return (
    <section aria-label={`Manifest ${d.manifest_no ?? d.code}`} data-testid={sheet ? undefined : `wh-manifest-${d.code}`} className={sheet ? 'bg-white p-2 text-black' : ''}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono font-semibold text-ods-navy">{d.manifest_no}</span>
        <span className="text-ods-small text-ods-text">
          {d.code} · {d.account ? `${CARRIER_LABEL[d.account.carrier]} · ${d.account.name}` : ''} · {warehouseName}
        </span>
        {d.account?.mode === 'sandbox' ? <WhStatus tone="warning">Sandbox · not a real hand-over</WhStatus> : null}
        {!sheet ? (
          <Button variant="link" intent="utility" appearance="soft" iconStart={Printer} size="sm" onClick={onPrint} data-testid={`wh-manifest-print-${d.code}`}>
            Print manifest<span className="sr-only"> {d.manifest_no}</span>
          </Button>
        ) : null}
      </div>
      <p className="mt-1 mb-0 text-ods-small text-ods-slate">
        Handed to {d.handed_to} · {fmtWh(d.closed_at)} by {d.closed_by_name ?? 'staff'} · {d.lines.length} parcel{d.lines.length === 1 ? '' : 's'} · {kg(total)}
      </p>
      <div className="mt-2 overflow-x-auto" tabIndex={sheet ? undefined : 0} role={sheet ? undefined : 'region'} aria-label={sheet ? undefined : `Parcels on manifest ${d.manifest_no}`}>
        <table className="ds-tbl min-w-[520px]">
          <thead>
            <tr>
              <th scope="col">Tracking</th>
              <th scope="col">Order</th>
              <th scope="col">Service</th>
              <th scope="col">Weight</th>
              <th scope="col">To</th>
              <th scope="col">Now</th>
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.id}>
                <td className="font-mono">{l.tracking_no}</td>
                <td>{l.order_code} · P{l.parcel_seq}</td>
                <td>{l.service_name}</td>
                <td className="tabular-nums">{grams(l.weight_g)}</td>
                <td>{l.ship_country}</td>
                <td>{SHIPMENT_STATUS[l.status][0]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sheet ? <p className="mt-6 text-[12px]">Received by: ____________________ Signature: ____________________ Date / time: ______________</p> : null}
    </section>
  );
}

export function Handover({ board, warehouseNames }: { board: DispatchBoard; warehouseNames: Record<string, string> }) {
  const { pending, msg, run } = useRun();
  const accounts = board.accounts.filter((a) => board.can_dispatch.includes(a.warehouse_code));
  const [account, setAccount] = useState(accounts[0]?.id ?? '');
  const [printing, setPrinting] = useState<string | null>(null);
  const open = board.dispatches.filter((d) => d.status === 'open');
  const closed = board.dispatches.filter((d) => d.status === 'handed_over');
  const print = (code: string) => {
    setPrinting(code);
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
            title="Hand over to the carrier"
            subtitle={`One batch per carrier account. ${board.ready.length} checked label${board.ready.length === 1 ? '' : 's'} waiting for a batch.`}
            testId="wh-handover"
          >
            {accounts.length === 0 ? (
              <p className="m-0 text-ods-small text-ods-slate">No carrier account here yet (Carriers and rules).</p>
            ) : (
              <div className="flex flex-wrap items-end gap-3">
                <div className="w-[280px]">
                  <Field label="Carrier account" id="wh-handover-acct">
                    <Select value={account} onChange={(e) => setAccount(e.target.value)}>
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {`${CARRIER_LABEL[a.carrier]} · ${a.name}${a.mode === 'sandbox' ? ' (sandbox)' : ''}${
                            Object.keys(warehouseNames).length > 1 ? ` · ${warehouseNames[a.warehouse_code] ?? a.warehouse_code}` : ''
                          }`}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <Button intent="create" appearance="solid" iconStart={CirclePlus} size="sm" disabled={pending || !account} data-testid="wh-dispatch-open" onClick={() => run(() => openDispatchAction(account))}>
                  Start a batch
                </Button>
                <div className="w-full"><MsgLine msg={msg} testId="wh-dispatch-open-msg" /></div>
              </div>
            )}
            {board.ready.length > 0 ? (
              <ul className="mt-3 mb-0 pl-5 text-ods-small text-ods-slate" aria-label="Checked labels waiting for a batch">
                {board.ready.map((l) => (
                  <li key={l.id}>
                    <span className="font-mono">{l.tracking_no}</span> · {l.order_code} parcel {l.parcel_seq} · {CARRIER_LABEL[l.carrier]} {l.service_name}
                  </li>
                ))}
              </ul>
            ) : null}
          </WhPanel>
        </div>

        <div className="print:hidden"><HeldResultsList testId="wh-dispatch-results" /></div>

        {open.map((d) => (
          <div key={d.id} className="print:hidden">
            <OpenBatch d={d} />
          </div>
        ))}

        {closed.length > 0 ? (
          <div className="print:hidden">
            <WhPanel title="Manifests" subtitle="Handed-over batches of the last 30 days." noPadding testId="wh-manifests">
              <ul className="m-0 list-none p-0">
                {closed.map((d) => (
                  <li key={d.id} className="border-b border-ods-line px-4 py-3 last:border-0">
                    <Manifest d={d} onPrint={() => print(d.code)} warehouseName={warehouseNames[d.warehouse_code] ?? d.warehouse_code} />
                  </li>
                ))}
              </ul>
            </WhPanel>
          </div>
        ) : null}

        {printing
          ? closed
              .filter((d) => d.code === printing)
              .map((d) => (
                <div key={d.code} className="hidden print:block wh-print-on">
                  <Manifest d={d} onPrint={() => undefined} warehouseName={warehouseNames[d.warehouse_code] ?? d.warehouse_code} sheet />
                </div>
              ))
          : null}
      </div>
    </HeldResults>
  );
}
