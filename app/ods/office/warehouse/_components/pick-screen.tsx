'use client';
// ODS T9 · Warehouse OS Handheld Picking screen (Part B floor — runs inside comfortable layout).
import { useState } from 'react';
import { CircleCheck, CirclePause, Play, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { pickScanAction, reportShortAction, startPickAction } from '@/app/office/warehouse/order-actions';
import { fmtWh } from '@/lib/warehouse-inbound';
import type { DetailLine, OrderDetail, PickBoard } from '@/lib/warehouse-orders';
import { DgBadge, OrderStatusBadge, WhInlineLink } from './wh-header-ods';
import { InlineNotice } from '../../_components/sales-bits';
import { MsgLine, WhPanel, WhStatus, useRun } from './wh-ods';

const upper = (s: string) => s.toUpperCase().replace(/\s+/g, '');
const focusItem = () => document.getElementById('wh-pick-item')?.focus();

function ShortForm({ d, line }: { d: OrderDetail; line: DetailLine }) {
  const { pending, msg, run } = useRun();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  if (!open) {
    return (
      <Button variant="link" onClick={() => setOpen(true)} data-testid={`wh-short-toggle-${line.sku}`}>
        Can’t find the rest?
      </Button>
    );
  }
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => reportShortAction(d.order.id, d.order.code, line.id, reason));
      }}
    >
      <Field label="What did you find?" id={`wh-short-reason-${line.id}`}>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Bin empty, damaged units …" />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="danger" intent="warning" appearance="solid" iconStart={CirclePause} disabled={pending || !reason.trim()} data-testid={`wh-short-submit-${line.sku}`}>
          Report short
        </Button>
        <Button variant="link" intent="secondary" appearance="outline" iconStart={X} onClick={() => setOpen(false)}>Keep picking</Button>
      </div>
      <MsgLine msg={msg} testId="wh-short-msg" />
    </form>
  );
}

function PickOrder({ d }: { d: OrderDetail }) {
  const o = d.order;
  const { pending, msg, run } = useRun();
  const [bin, setBin] = useState('');
  const [item, setItem] = useState('');
  const [qty, setQty] = useState('1');
  const open = ['allocated', 'picking'].includes(o.status);
  const left = d.lines.reduce((n, l) => n + l.qty - l.picked - l.short, 0);
  const qtyNum = Number(qty);
  const why = !bin
    ? 'Scan the bin'
    : !item
      ? 'Scan the product'
      : !(Number.isInteger(qtyNum) && qtyNum > 0)
        ? 'Enter the units'
        : undefined;

  const submit = () => {
    if (why || pending) return;
    run(() => pickScanAction({ orderId: o.id, code: o.code, bin, item, qty: qtyNum }), () => {
      setItem('');
      setQty('1');
      focusItem();
    });
  };

  return (
    <div className="flex max-w-[640px] flex-col gap-4" data-testid="wh-pick-order">
      <WhPanel
        title={<span className="font-mono">{o.code}</span>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <OrderStatusBadge status={o.status} testId="wh-pick-status" />
            <DgBadge kinds={o.dg_kinds} />
          </div>
        }
      >
        <p className="m-0 text-ods-body text-ods-text">{o.owner} · {o.ship_name} · {o.ship_country}</p>
        <p className="mt-1 mb-0 text-ods-h2 font-bold text-ods-navy tabular-nums" data-testid="wh-pick-left">
          {left} unit{left === 1 ? '' : 's'} left to pick
        </p>
        {!d.can_pick ? (
          <p className="mt-2 mb-0 text-ods-small text-ods-slate">Packers, supervisors and admins of this warehouse pick.</p>
        ) : null}
        {o.status === 'picked' ? (
          <div className="mt-3">
            <InlineNotice tone="success" role="status">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span><strong className="text-ods-navy">Fully picked.</strong> Take the items to packing.</span>
                <WhInlineLink href={`/office/warehouse/pack?order=${o.code}`}>Packing station</WhInlineLink>
              </div>
            </InlineNotice>
          </div>
        ) : null}
        {o.status === 'exception' ? (
          <div className="mt-3">
            <InlineNotice tone="danger" role="alert">
              <strong className="text-ods-navy">Stopped.</strong> {o.exception_reason}
            </InlineNotice>
          </div>
        ) : null}
        {o.status === 'allocated' && d.can_pick ? (
          <div className="mt-3">
            <Button
              intent="create"
              appearance="solid"
              iconStart={Play}
              disabled={pending}
              onClick={() => run(() => startPickAction(o.id, o.code))}
              data-testid="wh-pick-start"
              className="min-h-[52px] w-full sm:w-auto"
            >
              Start picking
            </Button>
          </div>
        ) : null}
      </WhPanel>

      {open && d.can_pick && o.status === 'picking' ? (
        <WhPanel title="Scan" testId="wh-pick-scan">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <Field label="Bin" id="wh-pick-bin">
              <Input
                placeholder="A-01-03"
                value={bin}
                autoComplete="off"
                autoCapitalize="characters"
                inputMode="text"
                className="min-h-[52px] text-[20px] font-mono"
                onChange={(e) => setBin(upper(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    focusItem();
                  }
                }}
              />
            </Field>
            <Field label="Product (SKU or barcode)" id="wh-pick-item">
              <Input
                value={item}
                autoComplete="off"
                autoCapitalize="characters"
                className="min-h-[52px] text-[20px] font-mono"
                onChange={(e) => setItem(upper(e.target.value))}
              />
            </Field>
            <Field label="Units" id="wh-pick-qty" hint="Scan once per unit, or type how many you took from this bin">
              <Input
                inputMode="numeric"
                pattern="[0-9]*"
                value={qty}
                className="min-h-[52px] text-[20px]"
                onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))}
              />
            </Field>
            <Button
              type="submit"
              intent="success"
              appearance="solid"
              iconStart={CircleCheck}
              disabled={pending || Boolean(why)}
              disabledReason={why}
              className="min-h-[52px] w-full"
              data-testid="wh-pick-submit"
            >
              Confirm pick
            </Button>
            <MsgLine msg={msg} testId="wh-pick-msg" />
          </form>
        </WhPanel>
      ) : (
        <MsgLine msg={msg} testId="wh-pick-msg" />
      )}

      {d.lines.map((l) => {
        const rest = l.qty - l.picked - l.short;
        return (
          <WhPanel
            key={l.id}
            title={<span className="font-mono">{l.sku}</span>}
            testId={`wh-pick-line-${l.sku}`}
            actions={
              rest === 0 ? (
                <WhStatus tone={l.short ? 'danger' : 'success'}>{l.short ? `${l.short} short` : 'Picked'}</WhStatus>
              ) : (
                <WhStatus tone="info">{rest} to pick</WhStatus>
              )
            }
          >
            <p className="m-0 text-ods-body font-semibold text-ods-navy">{l.name}</p>
            <p className="mt-1 mb-0 text-ods-small text-ods-slate">
              {l.picked} of {l.qty} picked{l.barcode ? ` · barcode ${l.barcode}` : ''}
            </p>
            {rest > 0 ? (
              l.suggest.length ? (
                <ul className="mt-2 mb-0 flex list-none flex-col gap-1 p-0" data-testid="wh-pick-suggest">
                  {l.suggest.map((s, i) => (
                    <li key={i} className={`text-ods-body ${i === 0 ? 'font-bold text-ods-navy' : 'text-ods-slate'}`}>
                      {i === 0 ? 'Go to ' : 'Then '}
                      <button
                        type="button"
                        className="min-h-11 font-mono font-semibold text-ods-info underline underline-offset-2"
                        onClick={() => {
                          setBin(s.bin);
                          focusItem();
                        }}
                      >
                        {s.bin}
                      </button>{' '}
                      · {s.lot} · {s.qty} there
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 mb-0 text-ods-small font-semibold text-ods-danger">
                  Not in any bin here — it must be put away first.
                </p>
              )
            ) : null}
            {rest > 0 && open && d.can_pick ? (
              <div className="mt-2"><ShortForm d={d} line={l} /></div>
            ) : null}
          </WhPanel>
        );
      })}

      <div>
        <WhInlineLink href="/office/warehouse/pick">← All orders to pick</WhInlineLink>
      </div>
    </div>
  );
}

export function PickScreen({ board, detail }: { board: PickBoard; detail: OrderDetail | null }) {
  if (detail) return <PickOrder d={detail} />;
  if (board.orders.length === 0) {
    return (
      <div data-testid="wh-pick-empty">
        <WhPanel>
          <EmptyState title="Nothing to pick" description="Orders appear here once their stock is reserved." headingLevel={2} />
        </WhPanel>
      </div>
    );
  }
  return (
    <ul className="m-0 flex max-w-[640px] list-none flex-col gap-3 p-0" data-testid="wh-pick-list">
      {board.orders.map((o) => (
        <li key={o.id}>
          <a
            href={`/office/warehouse/pick?order=${o.code}`}
            data-testid={`wh-pick-open-${o.code}`}
            className="flex min-h-[64px] flex-wrap items-center gap-3 rounded-ods-card border border-ods-line bg-ods-surface p-ods-pad-card text-ods-navy no-underline shadow-ods-card hover:border-ods-line-strong hover:bg-ods-canvas"
          >
            <span className="font-mono text-[17px] font-bold">{o.code}</span>
            <OrderStatusBadge status={o.status} />
            <span className="text-ods-body font-medium">{o.units - o.picked} unit(s) · {o.lines} line(s)</span>
            <span className="w-full text-ods-small text-ods-slate">
              {o.owner} · {o.warehouse_code} · since {fmtWh(o.allocated_at ?? o.created_at)}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}
