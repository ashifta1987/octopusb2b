'use client';
// ODS T9 · Warehouse OS Inter-warehouse Transfers screen (Part B).
import { useState } from 'react';
import { CircleCheck, CircleMinus, FilePenLine, Plus, Truck, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { cancelTransferAction, createTransferAction, transferStepAction } from '@/app/office/warehouse/putaway-actions';
import { fmtWh, itemText } from '@/lib/warehouse-inbound';
import { TRANSFER_STATUS, type TransferRow, type TransfersBoard } from '@/lib/warehouse-putaway';
import { whKpiSlug } from '../_lib/wh-core';
import { MsgLine, WhPanel, WhStatus, WhTileGrid, useRun } from './wh-ods';

type Line = { itemId: string; qty: string };

function NewTransfer({ board, current, names }: { board: TransfersBoard; current: string | null; names: (c: string) => string }) {
  const { pending, msg, run } = useRun();
  const origins = board.warehouses.filter((w) => w.can_send && (!current || w.code === current));
  const [from, setFrom] = useState(origins[0]?.code ?? '');
  const dests = board.warehouses.filter((w) => w.code !== from);
  const [to, setTo] = useState('');
  const [lines, setLines] = useState<Line[]>([{ itemId: '', qty: '' }]);
  const [note, setNote] = useState('');
  const stock = board.stock.filter((s) => s.warehouse_code === from);
  const avail = (id: string) => stock.find((s) => s.item_id === id);
  const filled = lines.filter((l) => l.itemId);
  const over = filled.find((l) => Number(l.qty) > (avail(l.itemId)?.available ?? 0));
  const why = !from
    ? 'Choose where the stock leaves from'
    : !to
      ? 'Choose where it goes'
      : filled.length === 0
        ? 'Add a product'
        : filled.some((l) => !(Number(l.qty) > 0))
          ? 'Every line needs a quantity'
          : over
            ? `Only ${avail(over.itemId)?.available ?? 0} available of ${itemText(avail(over.itemId)?.item ?? null)}`
            : undefined;

  if (origins.length === 0) {
    return (
      <p className="m-0 text-ods-body text-ods-slate" data-testid="wh-transfer-readonly">
        Only receivers, supervisors and admins at an active warehouse send transfers.
      </p>
    );
  }
  if (board.warehouses.length < 2) {
    return (
      <p className="m-0 text-ods-body text-ods-slate" data-testid="wh-transfer-one-wh">
        Transfers need a second active warehouse. Add one in Locations.
      </p>
    );
  }

  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="wh-transfer-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!why) {
          run(
            () => createTransferAction({ from, to, note, lines: filled.map((l) => ({ itemId: l.itemId, qty: Number(l.qty) })) }),
            () => {
              setLines([{ itemId: '', qty: '' }]);
              setNote('');
            },
          );
        }
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="From" id="wh-trf-from">
          <Select
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setTo('');
              setLines([{ itemId: '', qty: '' }]);
            }}
          >
            {origins.map((w) => (
              <option key={w.code} value={w.code}>{w.name}</option>
            ))}
          </Select>
        </Field>
        <Field label="To" id="wh-trf-to">
          <Select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose a warehouse</option>
            {dests.map((w) => (
              <option key={w.code} value={w.code}>{w.name}</option>
            ))}
          </Select>
        </Field>
      </div>

      {stock.length === 0 ? (
        <p className="m-0 text-ods-body text-ods-slate" data-testid="wh-transfer-no-stock">
          {names(from)} has no available stock to send.
        </p>
      ) : (
        <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
          <legend className="mb-1 text-ods-label font-semibold text-ods-navy">Products</legend>
          {lines.map((l, i) => {
            const a = avail(l.itemId);
            return (
              <div key={i} className="grid grid-cols-[1fr_110px] items-end gap-3 sm:grid-cols-[1fr_140px_auto]">
                <Field label={`Product ${i + 1}`} id={`wh-trf-item-${i}`}>
                  <Select value={l.itemId} onChange={(e) => set(i, { itemId: e.target.value })}>
                    <option value="">Choose a product</option>
                    {stock
                      .filter((s) => s.item_id === l.itemId || !lines.some((x) => x.itemId === s.item_id))
                      .map((s) => (
                        <option key={s.item_id} value={s.item_id}>
                          {itemText(s.item)} · {s.available} available · {s.placed} in bins
                        </option>
                      ))}
                  </Select>
                </Field>
                <Field
                  label={`Units of product ${i + 1}`}
                  id={`wh-trf-qty-${i}`}
                  hint={a && a.placed < a.available ? `${a.placed} in bins` : undefined}
                >
                  <Input inputMode="numeric" value={l.qty} onChange={(e) => set(i, { qty: e.target.value.replace(/\D/g, '') })} />
                </Field>
                {lines.length > 1 ? (
                  <Button variant="link" intent="destructive" appearance="soft" iconStart={CircleMinus} size="sm" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={`Remove product ${i + 1}`}>
                    Remove
                  </Button>
                ) : null}
              </div>
            );
          })}
          {lines.length < Math.min(stock.length, 200) ? (
            <div>
              <Button variant="link" intent="create" appearance="outline" iconStart={Plus} size="sm" onClick={() => setLines((ls) => [...ls, { itemId: '', qty: '' }])}>
                Add a product
              </Button>
            </div>
          ) : null}
        </fieldset>
      )}

      <Field label="Note (optional)" id="wh-trf-note">
        <Textarea value={note} maxLength={500} rows={2} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <p className="m-0 text-ods-small text-ods-slate">
        Dispatch picks the oldest lots first from the bins. Units not yet put away can’t be sent.
      </p>
      <div>
        <Button type="submit" intent="secondary" appearance="outline" iconStart={FilePenLine} size="sm" disabled={pending || Boolean(why)} disabledReason={why} data-testid="wh-transfer-create">
          Save draft
        </Button>
      </div>
      <MsgLine msg={msg} testId="wh-transfer-msg" />
    </form>
  );
}

function TransferItem({ t, names }: { t: TransferRow; names: (c: string) => string }) {
  const { pending, msg, run } = useRun();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [label, tone] = TRANSFER_STATUS[t.status] ?? [t.status, 'neutral'];
  const units = t.lines.reduce((s, l) => s + l.qty, 0);

  return (
    <li className="flex flex-col gap-3 border-b border-ods-line px-4 py-4 last:border-0" data-testid={`wh-transfer-${t.code}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-ods-navy">
            <span className="font-mono">{t.code}</span> · {names(t.from_wh)} → {names(t.to_wh)}
          </div>
          <div className="text-ods-small text-ods-slate">
            {units} unit(s) · {t.lines.length} product(s) · created {fmtWh(t.created_at)}
            {t.created_by_name ? ` by ${t.created_by_name}` : ''}
            {t.dispatched_at ? ` · dispatched ${fmtWh(t.dispatched_at)}${t.dispatched_by_name ? ` by ${t.dispatched_by_name}` : ''}` : ''}
            {t.received_at ? ` · received ${fmtWh(t.received_at)}${t.received_by_name ? ` by ${t.received_by_name}` : ''}` : ''}
          </div>
          {t.note ? <div className="text-ods-small text-ods-slate">“{t.note}”</div> : null}
          {t.cancel_reason ? <div className="text-ods-small text-ods-slate">Cancelled: {t.cancel_reason}</div> : null}
        </div>
        <WhStatus tone={tone} testId="wh-transfer-status">{label}</WhStatus>
      </div>

      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-ods-body">
        {t.lines.map((l) => (
          <li key={l.id}>
            <span className="font-semibold text-ods-navy">{l.qty} × {itemText(l.item)}</span>
            {l.picks.length > 0 ? (
              <span className="text-ods-slate">
                {' · '}picked {l.picks.map((p) => `${p.qty} from ${p.bin_code} (${p.lot_code}${p.pallet_code ? `, ${p.pallet_code}` : ''})`).join(', ')}
              </span>
            ) : null}
            {l.dest_lot ? (
              <span className="text-ods-slate">
                {' · '}arrived as <span className="font-mono">{l.dest_lot}</span>
              </span>
            ) : null}
          </li>
        ))}
      </ul>

      {t.status === 'draft' ? (
        <div className="flex flex-wrap items-start gap-2">
          {t.can_dispatch ? (
            <>
              <Button intent="success" appearance="soft" iconStart={Truck} size="sm" disabled={pending} onClick={() => run(() => transferStepAction(t.id, 'dispatch'))} data-testid="wh-transfer-dispatch">
                Dispatch
              </Button>
              <Button variant="secondary" intent="destructive" appearance="soft" iconStart={X} size="sm" onClick={() => setCancelling((v) => !v)} aria-expanded={cancelling} data-testid="wh-transfer-cancel-toggle">
                Cancel transfer
              </Button>
            </>
          ) : (
            <p className="m-0 text-ods-small text-ods-slate">
              Receivers, supervisors and admins at {names(t.from_wh)} dispatch this transfer.
            </p>
          )}
        </div>
      ) : null}

      {t.status === 'in_transit' ? (
        t.can_receive ? (
          <div>
            <Button intent="success" appearance="soft" iconStart={CircleCheck} size="sm" disabled={pending} onClick={() => run(() => transferStepAction(t.id, 'receive'))} data-testid="wh-transfer-receive">
              Receive at {names(t.to_wh)}
            </Button>
          </div>
        ) : (
          <p className="m-0 text-ods-small text-ods-slate">Receiving staff at {names(t.to_wh)} receive this transfer.</p>
        )
      ) : null}

      {cancelling ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => cancelTransferAction(t.id, reason), () => setCancelling(false));
          }}
        >
          <div className="min-w-[220px] flex-1">
            <Field label="Why is it cancelled?" id={`wh-trf-cancel-${t.id}`}>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            </Field>
          </div>
          <Button type="submit" variant="danger" intent="destructive" appearance="solid" iconStart={X} size="sm" disabled={pending || !reason.trim()} data-testid="wh-transfer-cancel">
            Cancel transfer
          </Button>
        </form>
      ) : null}
      <MsgLine msg={msg} testId="wh-transfer-row-msg" />
    </li>
  );
}

export function TransfersScreen({ board, current, warehouseNames }: {
  board: TransfersBoard; current: string | null; warehouseNames: Record<string, string>;
}) {
  const names = (c: string) => warehouseNames[c] ?? board.warehouses.find((w) => w.code === c)?.name ?? c;
  const open = board.transfers.filter((t) => t.status === 'draft' || t.status === 'in_transit');
  const closed = board.transfers.filter((t) => t.status === 'received' || t.status === 'cancelled');

  return (
    <div className="grid min-w-0 gap-5">
      <WhTileGrid
        label="Summary"
        colsClass="grid-cols-1 sm:grid-cols-3"
        items={[
          { label: 'Drafts', value: board.transfers.filter((t) => t.status === 'draft').length, testId: `wh-trf-${whKpiSlug('Drafts')}` },
          { label: 'In transit', value: board.transfers.filter((t) => t.status === 'in_transit').length, testId: `wh-trf-${whKpiSlug('In transit')}` },
          { label: 'Received', value: board.transfers.filter((t) => t.status === 'received').length, testId: `wh-trf-${whKpiSlug('Received')}` },
        ]}
      />

      <WhPanel title="New transfer" subtitle="Saved as a draft; nothing moves until it is dispatched." testId="wh-transfer-new">
        <NewTransfer board={board} current={current} names={names} />
      </WhPanel>

      <WhPanel title="Open transfers" noPadding testId="wh-transfers-open">
        {open.length === 0 ? (
          <div className="p-4">
            <EmptyState title="No open transfers" description="Drafts and transfers in transit appear here." headingLevel={3} />
          </div>
        ) : (
          <ul className="m-0 list-none p-0">
            {open.map((t) => (
              <TransferItem key={t.id} t={t} names={names} />
            ))}
          </ul>
        )}
      </WhPanel>

      <WhPanel title="Received and cancelled" noPadding testId="wh-transfers-closed">
        {closed.length === 0 ? (
          <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">None yet.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {closed.map((t) => (
              <TransferItem key={t.id} t={t} names={names} />
            ))}
          </ul>
        )}
      </WhPanel>
    </div>
  );
}
