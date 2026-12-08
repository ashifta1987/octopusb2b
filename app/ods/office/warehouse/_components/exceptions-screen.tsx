'use client';
// ODS T9 · Warehouse OS Exceptions queue screen (Part B). Reuses HeldResults pattern.
import Link from 'next/link';
import { useState } from 'react';
import { CircleCheck, Send, UserCheck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { assignExceptionAction, raiseExceptionAction, resolveExceptionItemAction } from '@/app/office/warehouse/w3b-actions';
import { fmtWh } from '@/lib/warehouse-inbound';
import {
  ACTION_HINT,
  ACTION_LABEL,
  EXCEPTION_KINDS,
  EXCEPTION_KIND_LABEL,
  EXCEPTION_STATUS,
  MANUAL_KINDS,
  ageText,
  type ExceptionAction,
  type ExceptionKind,
  type ExceptionRow,
  type ExceptionsBoard,
} from '@/lib/warehouse-w3b';
import { OrderLink, OrderStatusBadge } from './wh-header-ods';
import { HeldResults, HeldResultsList, MsgLine, WhPanel, WhStatus, useRun } from './wh-ods';

const chipCls = (on: boolean) =>
  `inline-flex min-h-ods-control min-w-ods-control items-center justify-center rounded-ods-pill border px-3 text-ods-table font-semibold whitespace-nowrap no-underline transition-colors ${
    on
      ? 'border-ods-navy bg-ods-navy text-white hover:bg-ods-navy-hover'
      : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:bg-ods-canvas'
  }`;

function Resolve({
  e,
  board,
  onResolve,
}: {
  e: ExceptionRow;
  board: ExceptionsBoard;
  onResolve?: (input: { exceptionId: string; action: ExceptionAction; resolution: string; qty: string }) => Promise<{ ok: boolean; message?: string; error?: string }>;
}) {
  const asg = useRun();
  const res = useRun({ holdAs: `wh-exc-resolve-msg-${e.code}` });
  const [owner, setOwner] = useState(e.owner_id ?? '');
  const [action, setAction] = useState<ExceptionAction>(e.actions[0] ?? 'close');
  const [text, setText] = useState('');
  const [qty, setQty] = useState(e.lot ? String(e.lot.qty) : '');
  const people = board.people.filter((p) => p.warehouse_code === e.warehouse_code);
  const adminOnly = action === 'unlock_override' && !e.can_unlock;
  const doResolve = onResolve ?? resolveExceptionItemAction;

  return (
    <div className="mt-3 flex flex-col gap-3 border-t border-ods-line pt-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(ev) => {
          ev.preventDefault();
          asg.run(() => assignExceptionAction(e.id, owner || null));
        }}
      >
        <div className="min-w-[200px] flex-1">
          <Field label="Owner" id={`wh-exc-owner-${e.code}`}>
            <Select value={owner} onChange={(ev) => setOwner(ev.target.value)}>
              <option value="">Me</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </Field>
        </div>
        <Button type="submit" variant="secondary" intent="success" appearance="outline" iconStart={UserCheck} size="sm" disabled={asg.pending} data-testid={`wh-exc-assign-${e.code}`}>
          Assign
        </Button>
        <div className="w-full"><MsgLine msg={asg.msg} testId={`wh-exc-assign-msg-${e.code}`} /></div>
      </form>

      <form
        className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          res.run(() => doResolve({ exceptionId: e.id, action, resolution: text, qty }));
        }}
      >
        <Field label="Release" id={`wh-exc-action-${e.code}`} hint={ACTION_HINT[action]}>
          <Select value={action} onChange={(ev) => setAction(ev.target.value as ExceptionAction)}>
            {e.actions.map((a) => (
              <option key={a} value={a}>{ACTION_LABEL[a]}</option>
            ))}
          </Select>
        </Field>
        {action === 'approve_lot' ? (
          <Field label={`Approved quantity (up to ${e.lot?.max ?? '?'})`} id={`wh-exc-qty-${e.code}`}>
            <Input inputMode="numeric" value={qty} onChange={(ev) => setQty(ev.target.value.replace(/\D/g, ''))} />
          </Field>
        ) : null}
        <div className={action === 'approve_lot' ? '' : 'sm:col-span-2'}>
          <Field label="Resolution" id={`wh-exc-res-${e.code}`}>
            <Textarea
              value={text}
              onChange={(ev) => setText(ev.target.value)}
              maxLength={1000}
              rows={2}
              placeholder="What was found and what was done"
            />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
          <Button
            type="submit"
            intent="success"
            appearance="solid"
            iconStart={CircleCheck}
            size="sm"
            disabled={res.pending || text.trim().length < 3 || adminOnly}
            disabledReason={
              adminOnly ? 'A warehouse admin unlocks weight overrides.' : text.trim().length < 3 ? 'Write the resolution first.' : undefined
            }
            data-testid={`wh-exc-resolve-${e.code}`}
          >
            Resolve
          </Button>
        </div>
        <div className="sm:col-span-3"><MsgLine msg={res.msg} testId={`wh-exc-resolve-msg-${e.code}`} /></div>
      </form>
    </div>
  );
}

function Row({
  e,
  board,
  onResolve,
}: {
  e: ExceptionRow;
  board: ExceptionsBoard;
  onResolve?: (input: { exceptionId: string; action: ExceptionAction; resolution: string; qty: string }) => Promise<{ ok: boolean; message?: string; error?: string }>;
}) {
  const [label, tone] = EXCEPTION_STATUS[e.status] ?? [e.status, 'neutral'];

  return (
    <li className="rounded-ods-card border border-ods-line bg-ods-surface p-4 shadow-ods-card" data-testid={`wh-exc-${e.code}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono font-semibold text-ods-navy">{e.code}</span>
        <WhStatus tone={e.kind === 'weight' || e.kind === 'short_pick' ? 'danger' : 'warning'}>
          {EXCEPTION_KIND_LABEL[e.kind]}
        </WhStatus>
        <WhStatus tone={tone} testId={`wh-exc-status-${e.code}`}>{label}</WhStatus>
        {e.held ? <WhStatus tone="danger">Holding {e.order ? 'the order' : 'the lot'}</WhStatus> : null}
        <span className="ml-auto text-ods-small text-ods-slate">
          {e.status === 'resolved' ? `Resolved ${fmtWh(e.resolved_at)}` : `Open ${ageText(e.created_at)}`} · {e.warehouse_code}
        </span>
      </div>

      <p className="mt-2 mb-0 text-ods-body text-ods-navy">{e.title}</p>

      <p className="mt-1 mb-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-ods-small text-ods-slate">
        {e.order ? (
          <span className="inline-flex items-center gap-1.5">
            <span>Order</span>
            <OrderLink code={e.order.code} />
            <OrderStatusBadge status={e.order.status} />
          </span>
        ) : null}
        {e.parcel_seq != null ? <span>Parcel {e.parcel_seq}</span> : null}
        {e.asn ? <span>Notice <span className="font-mono">{e.asn}</span></span> : null}
        {e.lot ? <span>Lot <span className="font-mono">{e.lot.code}</span> · {e.lot.qty} counted</span> : null}
        {e.client ? <span>Client: {e.client}</span> : null}
        <span>{e.source === 'auto' ? 'Raised automatically' : `Reported by ${e.raised_by_name ?? 'staff'}`}</span>
        {e.owner_name ? <span data-testid={`wh-exc-owner-name-${e.code}`}>Owner: {e.owner_name}</span> : null}
      </p>

      {e.status === 'resolved' ? (
        <p className="mt-2 mb-0 text-ods-body text-ods-text" data-testid={`wh-exc-resolution-${e.code}`}>
          <strong>Resolution:</strong> {e.resolution}
          {e.resolution_action ? ` (${ACTION_LABEL[e.resolution_action as ExceptionAction] ?? e.resolution_action})` : ''}
          {e.resolved_by_name ? ` — ${e.resolved_by_name}` : ''}
        </p>
      ) : null}

      {e.status !== 'resolved' ? (
        e.can_resolve ? (
          <Resolve e={e} board={board} onResolve={onResolve} />
        ) : (
          <p className="mt-2 mb-0 text-ods-small text-ods-slate">A supervisor or admin assigns and resolves exceptions.</p>
        )
      ) : null}
    </li>
  );
}

function Raise({ board }: { board: ExceptionsBoard }) {
  const { pending, msg, run } = useRun();
  const empty = { warehouse: board.can_raise[0] ?? '', kind: 'label' as ExceptionKind, title: '', orderCode: '', asnCode: '' };
  const [f, setF] = useState(empty);
  if (!board.can_raise.length) return null;

  return (
    <WhPanel title="Report a problem" testId="wh-exc-raise">
      <form
        className="grid grid-cols-1 items-end gap-3 sm:grid-cols-4"
        onSubmit={(ev) => {
          ev.preventDefault();
          run(() => raiseExceptionAction(f), () => setF({ ...empty, warehouse: f.warehouse }));
        }}
      >
        {board.can_raise.length > 1 ? (
          <Field label="Warehouse" id="wh-exc-raise-wh">
            <Select value={f.warehouse} onChange={(ev) => setF({ ...f, warehouse: ev.target.value })}>
              {board.can_raise.map((w) => (
                <option key={w} value={w}>{w}</option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Kind" id="wh-exc-raise-kind">
          <Select value={f.kind} onChange={(ev) => setF({ ...f, kind: ev.target.value as ExceptionKind })}>
            {MANUAL_KINDS.map((k) => (
              <option key={k} value={k}>{EXCEPTION_KIND_LABEL[k]}</option>
            ))}
          </Select>
        </Field>
        <Field label="Order (optional)" id="wh-exc-raise-ord">
          <Input value={f.orderCode} onChange={(ev) => setF({ ...f, orderCode: ev.target.value.toUpperCase() })} placeholder="WO-000123" />
        </Field>
        <Field label="Notice (optional)" id="wh-exc-raise-asn">
          <Input value={f.asnCode} onChange={(ev) => setF({ ...f, asnCode: ev.target.value.toUpperCase() })} placeholder="ASN-0001" />
        </Field>
        <div className="sm:col-span-4">
          <Field label="What is wrong" id="wh-exc-raise-title">
            <Textarea value={f.title} onChange={(ev) => setF({ ...f, title: ev.target.value })} maxLength={600} rows={2} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-4">
          <Button type="submit" variant="secondary" intent="create" appearance="solid" iconStart={Send} size="sm" disabled={pending || f.title.trim().length < 3} data-testid="wh-exc-raise-submit">
            Report
          </Button>
          <span className="text-ods-small text-ods-slate">
            Short picks are reported on the picking screen; blocked lots and locked overrides appear here by themselves.
          </span>
        </div>
        <div className="sm:col-span-4"><MsgLine msg={msg} testId="wh-exc-raise-msg" /></div>
      </form>
    </WhPanel>
  );
}

export function ExceptionsScreen({ board, status, kind, basePath = '/office/warehouse/exceptions', onResolve }: {
  board: ExceptionsBoard;
  status: string;
  kind: ExceptionKind | null;
  basePath?: string;
  onResolve?: (input: { exceptionId: string; action: ExceptionAction; resolution: string; qty: string }) => Promise<{ ok: boolean; message?: string; error?: string }>;
}) {
  const open = Object.values(board.counts).reduce((n, x) => n + (x ?? 0), 0);
  const href = (s: string, k: string | null) => `${basePath}?status=${s}${k ? `&kind=${k}` : ''}`;

  return (
    <HeldResults>
      <div className="grid min-w-0 gap-4">
        <nav aria-label="Exception filters" className="flex flex-wrap items-center gap-2" data-testid="wh-exc-filters">
          {[['open', `Open (${open})`], ['resolved', 'Resolved'], ['all', 'All']].map(([s, l]) => (
            <Link key={s} href={href(s, kind)} aria-current={status === s ? 'page' : undefined} className={chipCls(status === s)}>
              {l}
            </Link>
          ))}
          <span className="mx-1 h-5 w-px bg-ods-line" aria-hidden="true" />
          <Link href={href(status, null)} aria-current={kind === null ? 'page' : undefined} className={chipCls(kind === null)}>
            Every kind
          </Link>
          {EXCEPTION_KINDS.map((k) => (
            <Link key={k} href={href(status, k)} aria-current={kind === k ? 'page' : undefined} className={chipCls(kind === k)}>
              {EXCEPTION_KIND_LABEL[k]}{board.counts[k] ? ` (${board.counts[k]})` : ''}
            </Link>
          ))}
        </nav>

        <HeldResultsList testId="wh-exc-results" />

        {board.exceptions.length === 0 ? (
          <div data-testid="wh-exc-empty">
            <WhPanel>
              <EmptyState
                title={status === 'open' ? 'No open exceptions' : 'Nothing here'}
                description="Short picks, locked weight overrides and blocked lots appear here automatically."
                headingLevel={2}
              />
            </WhPanel>
          </div>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="wh-exc-list">
            {board.exceptions.map((e) => (
              <Row key={e.id} e={e} board={board} onResolve={onResolve} />
            ))}
          </ul>
        )}

        <Raise board={board} />
      </div>
    </HeldResults>
  );
}
