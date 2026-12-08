'use client';
// ODS T9 · Warehouse OS Putaway and pallets screen (Part B floor — comfortable density layout).
import { useMemo, useState } from 'react';
import { ArrowRight, CircleCheck, CirclePlus } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { createPalletAction, movePalletAction, moveStockAction, putawayAction } from '@/app/office/warehouse/putaway-actions';
import { fmtWh, itemText } from '@/lib/warehouse-inbound';
import { BIN_STATUS, MOVE_KIND, PALLET_STATUS, SOURCE_TEXT, type BinContent, type PalletRow, type PutawayBoard, type UnplacedLot } from '@/lib/warehouse-putaway';
import { whKpiSlug } from '../_lib/wh-core';
import { WhInlineLink } from './wh-header-ods';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, WhTileGrid, useRun } from './wh-ods';

const upper = (s: string) => s.toUpperCase().replace(/\s+/g, '');
const digits = (s: string) => s.replace(/\D/g, '');

function groupLots(lots: UnplacedLot[]) {
  const m = new Map<string, { key: string; owner: string; source: string; ref: string | null; lots: UnplacedLot[] }>();
  for (const l of lots) {
    const key = `${l.source_ref ?? 'none'}|${l.owner ?? ''}`;
    if (!m.has(key)) {
      m.set(key, {
        key,
        owner: l.owner ?? 'Unknown owner',
        source: l.source ? (SOURCE_TEXT[l.source] ?? l.source) : 'No source',
        ref: l.source_ref,
        lots: [],
      });
    }
    m.get(key)!.lots.push(l);
  }
  return [...m.values()];
}

function PutawayForm({ board, lotId, setLotId, canAt }: {
  board: PutawayBoard; lotId: string; setLotId: (v: string) => void; canAt: (wh: string) => boolean;
}) {
  const { pending, msg, run } = useRun();
  const usable = board.unplaced.filter((l) => canAt(l.warehouse_code));
  const lot = usable.find((l) => l.lot_id === lotId) ?? null;
  const [scan, setScan] = useState('');
  const [bin, setBin] = useState('');
  const [qty, setQty] = useState('');
  const [pallet, setPallet] = useState('');
  const pallets = board.pallets.filter((p) => lot && p.warehouse_code === lot.warehouse_code && (p.org_id ?? '') === (lot.org_id ?? ''));
  const qtyNum = qty === '' ? (lot?.free ?? 0) : Number(qty);
  const why = !lot
    ? 'Choose or scan a lot'
    : !bin.trim()
      ? 'Scan or type the bin'
      : !(qtyNum > 0)
        ? 'Enter the units'
        : qtyNum > lot.free
          ? `Only ${lot.free} unit(s) left to put away`
          : undefined;

  if (usable.length === 0) {
    return (
      <div data-testid="wh-putaway-empty">
        <EmptyState
          title="Nothing to put away"
          description="Released lots appear here after receiving or a transfer. Receivers, supervisors and admins put stock away."
          headingLevel={3}
        />
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="wh-putaway-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!why && lot) {
          run(() => putawayAction({ lotId: lot.lot_id, warehouse: lot.warehouse_code, bin, qty: qtyNum, pallet }), () => {
            setBin('');
            setQty('');
            setScan('');
          });
        }
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          label="Scan lot"
          id="wh-pw-scan-lot"
          hint={scan && !usable.some((l) => l.lot_code === scan) ? 'No lot with this code is waiting for putaway here.' : undefined}
        >
          <Input
            placeholder="LOT-00012"
            value={scan}
            autoCapitalize="characters"
            autoComplete="off"
            onChange={(e) => {
              const v = upper(e.target.value);
              setScan(v);
              const hit = usable.find((l) => l.lot_code === v);
              if (hit) {
                setLotId(hit.lot_id);
                setQty('');
                setPallet('');
              }
            }}
          />
        </Field>
        <Field label="Lot" id="wh-pw-lot-select">
          <Select value={lotId} onChange={(e) => { setLotId(e.target.value); setQty(''); setPallet(''); }}>
            <option value="">Choose a lot</option>
            {usable.map((l) => (
              <option key={l.lot_id} value={l.lot_id}>{l.lot_code} · {itemText(l.item)} · {l.free} left</option>
            ))}
          </Select>
        </Field>
        <Field label="Bin" id="wh-pw-bin">
          <Input placeholder="A-01-03" value={bin} autoCapitalize="characters" autoComplete="off" onChange={(e) => setBin(upper(e.target.value))} />
        </Field>
        <Field label="Units" id="wh-pw-qty" hint={lot ? `Leave empty to put away all ${lot.free}` : undefined}>
          <Input inputMode="numeric" value={qty} placeholder={lot ? String(lot.free) : ''} onChange={(e) => setQty(digits(e.target.value))} />
        </Field>
        <Field label="Pallet (optional)" id="wh-pw-pallet" hint={lot ? 'Only pallets of the same owner at this warehouse' : undefined}>
          <Select value={pallet} onChange={(e) => setPallet(e.target.value)} disabled={!lot}>
            <option value="">Loose (no pallet)</option>
            {pallets.map((p) => (
              <option key={p.id} value={p.code}>{p.code}{p.bin_code ? ` · in ${p.bin_code}` : ' · open'}</option>
            ))}
          </Select>
        </Field>
      </div>
      {lot ? (
        <p className="m-0 text-ods-small text-ods-slate" data-testid="wh-putaway-lot">
          {itemText(lot.item)} · {lot.owner} · {lot.free} of {lot.qty} left to put away
        </p>
      ) : null}
      <div>
        <Button type="submit" intent="success" appearance="solid" iconStart={CircleCheck} disabled={pending || Boolean(why)} disabledReason={why} data-testid="wh-putaway-submit">
          Put away
        </Button>
      </div>
      <MsgLine msg={msg} testId="wh-putaway-msg" />
    </form>
  );
}

function NewPallet({ board, current, warehouseNames }: {
  board: PutawayBoard; current: string | null; warehouseNames: Record<string, string>;
}) {
  const { pending, msg, run } = useRun();
  const places = board.can_putaway;
  const [wh, setWh] = useState(current && places.includes(current) ? current : (places[0] ?? ''));
  const [asn, setAsn] = useState('');
  const [org, setOrg] = useState('');
  const [note, setNote] = useState('');

  if (places.length === 0) {
    return <p className="m-0 text-ods-small text-ods-slate">Only receivers, supervisors and admins build pallets.</p>;
  }

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="wh-pallet-form"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createPalletAction(wh, asn, org, note), () => setNote(''));
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {places.length > 1 ? (
          <Field label="Warehouse" id="wh-pal-wh">
            <Select value={wh} onChange={(e) => { setWh(e.target.value); setAsn(''); }}>
              {places.map((c) => (
                <option key={c} value={c}>{warehouseNames[c] ?? c}</option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Source" id="wh-pal-source">
          <Select value={asn} onChange={(e) => setAsn(e.target.value)}>
            <option value="">No stock notice</option>
            {board.asns.filter((a) => a.warehouse_code === wh).map((a) => (
              <option key={a.id} value={a.id}>{a.code} · {a.owner}</option>
            ))}
          </Select>
        </Field>
        {!asn ? (
          <Field label="Owner" id="wh-pal-owner">
            <Select value={org} onChange={(e) => setOrg(e.target.value)}>
              <option value="">Octopus stock</option>
              {board.clients.map((c) => (
                <option key={c.org_id} value={c.org_id}>{c.name}</option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Note (optional)" id="wh-pal-note">
          <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div>
        <Button type="submit" variant="secondary" intent="create" appearance="solid" iconStart={CirclePlus} disabled={pending || !wh} data-testid="wh-pallet-create">
          New pallet
        </Button>
      </div>
      <MsgLine msg={msg} testId="wh-pallet-msg" />
    </form>
  );
}

function PalletItem({ p, can, warehouseNames }: { p: PalletRow; can: boolean; warehouseNames: Record<string, string> }) {
  const { pending, msg, run } = useRun();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [label, tone] = PALLET_STATUS[p.status] ?? [p.status, 'neutral'];

  return (
    <li className="flex flex-col gap-2 border-b border-ods-line px-4 py-3 last:border-0" data-testid={`wh-pallet-${p.code}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="font-mono font-semibold text-ods-navy">{p.code}</div>
          <div className="text-ods-small text-ods-slate">
            {p.owner ?? 'Unknown owner'} · {p.asn_code ? <span className="font-mono">{p.asn_code}</span> : 'no stock notice'} ·{' '}
            {warehouseNames[p.warehouse_code] ?? p.warehouse_code}
            {p.units ? ` · ${p.units} unit(s) in ${p.lots} lot(s)` : ' · empty'}
            {p.bin_code ? <> · bin <span className="font-mono">{p.bin_code}</span></> : null}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <WhStatus tone={tone}>{label}</WhStatus>
          {can && p.status === 'stored' ? (
            <Button variant="link" size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="wh-pallet-move-toggle">
              Move
            </Button>
          ) : null}
        </div>
      </div>

      {open ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => movePalletAction(p.id, p.warehouse_code, to, reason), () => {
              setOpen(false);
              setTo('');
              setReason('');
            });
          }}
        >
          <div className="w-[150px]">
            <Field label="To bin" id={`wh-pal-to-${p.id}`}>
              <Input placeholder="A-02-01" value={to} onChange={(e) => setTo(upper(e.target.value))} autoCapitalize="characters" />
            </Field>
          </div>
          <div className="min-w-[200px] flex-1">
            <Field label="Reason" id={`wh-pal-rsn-${p.id}`}>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            </Field>
          </div>
          <Button type="submit" variant="secondary" intent="success" appearance="soft" iconStart={CircleCheck} disabled={pending || !to || !reason.trim()} data-testid="wh-pallet-move">
            Move pallet
          </Button>
        </form>
      ) : null}
      <MsgLine msg={msg} testId="wh-pallet-move-msg" />
    </li>
  );
}

function MoveStock({ contents, canAt }: { contents: BinContent[]; canAt: (wh: string) => boolean }) {
  const { pending, msg, run } = useRun();
  const rows = contents.filter((c) => canAt(c.warehouse_code));
  const [key, setKey] = useState('');
  const [to, setTo] = useState('');
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const keyOf = (c: BinContent) => `${c.bin_id}|${c.lot_id}|${c.pallet_code ?? ''}`;
  const sel = rows.find((c) => keyOf(c) === key);
  const max = sel ? rows.filter((c) => c.bin_id === sel.bin_id && c.lot_id === sel.lot_id).reduce((s, c) => s + c.qty, 0) : 0;
  const why = !sel
    ? 'Choose what to move'
    : !to
      ? 'Scan or type the bin to move to'
      : !(Number(qty) > 0)
        ? 'Enter the units'
        : Number(qty) > max
          ? `Only ${max} unit(s) of this lot are in ${sel.bin_code}`
          : !reason.trim()
            ? 'Enter a reason'
            : undefined;

  if (rows.length === 0) return <p className="m-0 text-ods-small text-ods-slate">No stock in bins yet.</p>;

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="wh-move-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!why && sel) {
          run(
            () =>
              moveStockAction({
                warehouse: sel.warehouse_code,
                fromBin: sel.bin_id,
                toBin: to,
                itemId: sel.item_id,
                lotId: sel.lot_id,
                qty: Number(qty),
                reason,
              }),
            () => {
              setQty('');
              setReason('');
              setTo('');
            },
          );
        }
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Field label="From" id="wh-move-from">
            <Select value={key} onChange={(e) => setKey(e.target.value)}>
              <option value="">Choose a bin and lot</option>
              {rows.map((c) => (
                <option key={keyOf(c)} value={keyOf(c)}>
                  {c.bin_code} · {c.lot_code} · {itemText(c.item)}{c.pallet_code ? ` · ${c.pallet_code}` : ''} · {c.qty}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="To bin" id="wh-move-to">
          <Input placeholder="A-02-01" value={to} onChange={(e) => setTo(upper(e.target.value))} autoCapitalize="characters" />
        </Field>
        <Field label="Units to move" id="wh-move-qty">
          <Input inputMode="numeric" value={qty} onChange={(e) => setQty(digits(e.target.value))} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Reason" id="wh-move-reason">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          </Field>
        </div>
      </div>
      <div>
        <Button type="submit" variant="secondary" intent="success" appearance="solid" iconStart={CircleCheck} disabled={pending || Boolean(why)} disabledReason={why} data-testid="wh-move-submit">
          Move stock
        </Button>
      </div>
      <MsgLine msg={msg} testId="wh-move-msg" />
    </form>
  );
}

export function PutawayScreen({ board, warehouseNames, current }: {
  board: PutawayBoard; warehouseNames: Record<string, string>; current: string | null;
}) {
  const canAt = (wh: string) => board.can_putaway.includes(wh);
  const [lotId, setLotId] = useState('');
  const groups = useMemo(() => groupLots(board.unplaced), [board.unplaced]);
  const waitingUnits = board.unplaced.reduce((s, l) => s + l.free, 0);
  const usedBins = board.bins.filter((b) => (b.units ?? 0) > 0 || b.pallets > 0).length;
  const blocked = board.bins.filter((b) => b.status === 'blocked').length;

  const tiles = [
    { label: 'Waiting for putaway', value: waitingUnits, hint: `${board.unplaced.length} lot(s)`, testId: `wh-pw-${whKpiSlug('Waiting for putaway')}` },
    { label: 'Open pallets', value: board.pallets.filter((p) => p.status === 'open').length, hint: `${board.pallets.filter((p) => p.status === 'stored').length} stored`, testId: `wh-pw-${whKpiSlug('Open pallets')}` },
    { label: 'Bins in use', value: usedBins, hint: `of ${board.bins.length}`, testId: `wh-pw-${whKpiSlug('Bins in use')}` },
    { label: 'Blocked bins', value: blocked, hint: 'refuse putaway', testId: `wh-pw-${whKpiSlug('Blocked bins')}` },
  ];

  return (
    <div className="grid min-w-0 gap-5">
      <WhTileGrid label="Summary" items={tiles} />

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        <WhPanel title="Waiting for putaway" subtitle="Released lots not yet in a bin, by source and owner." noPadding testId="wh-unplaced">
          {groups.length === 0 ? (
            <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">No released lots are waiting.</p>
          ) : (
            <ul className="m-0 list-none p-0">
              {groups.map((g) => (
                <li key={g.key} className="border-b border-ods-line last:border-0">
                  <div className="px-4 pt-3 text-ods-small font-semibold text-ods-slate">
                    {g.source}
                    {g.ref ? (
                      <>
                        {' · '}
                        {g.ref.startsWith('ASN-') ? (
                          <WhInlineLink href={`/office/warehouse/receive/${g.ref}`} className="font-mono">
                            {g.ref}
                          </WhInlineLink>
                        ) : (
                          <span className="font-mono">{g.ref}</span>
                        )}
                      </>
                    ) : null}
                    {' · '}
                    {g.owner}
                  </div>
                  <ul className="m-0 list-none p-0">
                    {g.lots.map((l) => (
                      <li key={l.lot_id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5" data-testid={`wh-unplaced-${l.lot_code}`}>
                        <div className="min-w-0">
                          <div className="font-semibold text-ods-navy">{itemText(l.item)}</div>
                          <div className="text-ods-small text-ods-slate">
                            <span className="font-mono">{l.lot_code}</span> · {l.free} of {l.qty} left · {warehouseNames[l.warehouse_code] ?? l.warehouse_code}
                          </div>
                        </div>
                        {canAt(l.warehouse_code) ? (
                          <Button variant="secondary" intent="create" appearance="soft" iconStart={ArrowRight} size="sm" onClick={() => setLotId(l.lot_id)} aria-label={`Put away ${l.lot_code}`}>
                            Put away
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </WhPanel>

        <WhPanel title="Put away" subtitle="Scan the lot, then the bin label. A blocked bin refuses stock." testId="wh-putaway-card">
          <PutawayForm board={board} lotId={lotId} setLotId={setLotId} canAt={canAt} />
        </WhPanel>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        <WhPanel title="Pallets" subtitle="Open and stored pallets with their source and owner. One owner per pallet." noPadding testId="wh-pallets">
          <div className="border-b border-ods-line px-4 py-4">
            <NewPallet board={board} current={current} warehouseNames={warehouseNames} />
          </div>
          {board.pallets.length === 0 ? (
            <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">No open or stored pallets.</p>
          ) : (
            <ul className="m-0 list-none p-0">
              {board.pallets.map((p) => (
                <PalletItem key={p.id} p={p} can={canAt(p.warehouse_code)} warehouseNames={warehouseNames} />
              ))}
            </ul>
          )}
        </WhPanel>

        <WhPanel title="Move stock between bins" subtitle="Units taken off a pallet arrive loose. Moving between warehouses is a transfer." testId="wh-move-card">
          <MoveStock contents={board.contents} canAt={canAt} />
        </WhPanel>
      </div>

      <WhPanel
        title="Bin occupancy"
        subtitle="Units, products and pallets in each bin."
        noPadding
        testId="wh-bins-occupancy"
        actions={<WhInlineLink href="/office/warehouse/putaway/bins">Manage bins</WhInlineLink>}
      >
        {board.bins.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title="No bins yet"
              description="Create bins (rack, row and bin) before putting stock away."
              action={<Button href="/office/warehouse/putaway/bins" intent="create" appearance="solid" size="lg" iconStart={CirclePlus}>Create bins</Button>}
              headingLevel={3}
            />
          </div>
        ) : (
          <WhScrollRegion label="Bin occupancy">
            <table className="ds-tbl min-w-[560px]">
              <thead>
                <tr>
                  <th scope="col">Bin</th>
                  <th scope="col">Zone</th>
                  <th scope="col">Status</th>
                  <th scope="col">Units</th>
                  <th scope="col">Products</th>
                  <th scope="col">Pallets</th>
                </tr>
              </thead>
              <tbody>
                {board.bins.map((b) => {
                  const [label, tone] = BIN_STATUS[b.status] ?? [b.status, 'neutral'];
                  return (
                    <tr key={b.id} data-testid={`wh-bin-row-${b.code}`}>
                      <td>
                        <span className="font-mono font-semibold text-ods-navy">{b.code}</span>
                        {current ? null : (
                          <span className="text-ods-small text-ods-slate"> · {warehouseNames[b.warehouse_code] ?? b.warehouse_code}</span>
                        )}
                      </td>
                      <td>{b.zone ?? '—'}</td>
                      <td>
                        <WhStatus tone={tone}>{label}</WhStatus>
                        {b.block_reason ? <span className="mt-1 block text-ods-small text-ods-slate">{b.block_reason}</span> : null}
                      </td>
                      <td className="tabular-nums">{b.units ?? 'Empty'}</td>
                      <td className="tabular-nums">{b.items}</td>
                      <td className="tabular-nums">{b.pallets}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </WhScrollRegion>
        )}
      </WhPanel>

      <WhPanel title="Recent placement" noPadding testId="wh-recent-moves">
        {board.recent.length === 0 ? (
          <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">Nothing put away or moved yet.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {board.recent.map((m) => (
              <li key={m.id} className="border-b border-ods-line px-4 py-2.5 text-ods-small last:border-0">
                <span className="font-semibold text-ods-navy">{MOVE_KIND[m.kind] ?? m.kind}</span> · {m.qty} × {itemText(m.item)} ·{' '}
                <span className="font-mono">{m.lot_code}</span>
                {m.from_bin ? <> · from <span className="font-mono">{m.from_bin}</span></> : null}
                {m.to_bin ? <> · to <span className="font-mono">{m.to_bin}</span></> : null}
                {m.pallet_code ? <> · <span className="font-mono">{m.pallet_code}</span></> : null}
                <span className="text-ods-slate"> · {m.by_name ?? 'staff'} · {fmtWh(m.created_at)}{m.reason ? ` · “${m.reason}”` : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </WhPanel>
    </div>
  );
}
