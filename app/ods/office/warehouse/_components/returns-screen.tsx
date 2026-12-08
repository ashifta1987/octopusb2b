'use client';
// ODS T9 · Warehouse OS Returns screen (Part B). Reuses HeldResults pattern.
import Link from 'next/link';
import { useState } from 'react';
import { CircleCheck, CircleMinus, CirclePlus, Plus, ShieldCheck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import {
  addReturnPhotoAction,
  applyReturnDefaultAction,
  completeReturnAction,
  inspectReturnAction,
  registerReturnAction,
} from '@/app/office/warehouse/w5-actions';
import { usd } from '@/lib/format';
import { fmtWh } from '@/lib/warehouse-inbound';
import {
  CONDITIONS,
  CONDITION_LABEL,
  DECISION_STAFF,
  RETURN_PHOTO_MAX_BYTES,
  RETURN_STATUS_STAFF,
  decisionOutcome,
  returnPhotoPath,
  sendBackText,
  type Condition,
  type ReturnRow,
  type ReturnsBoard,
} from '@/lib/warehouse-w5';
import { whKpiSlug } from '../_lib/wh-core';
import { OrderLink } from './wh-header-ods';
import { HeldResults, HeldResultsList, MsgLine, WhPanel, WhStatus, WhTileGrid, useRun } from './wh-ods';

const chipCls = (on: boolean) =>
  `inline-flex min-h-ods-control min-w-ods-control items-center justify-center rounded-ods-pill border px-3 text-ods-table font-semibold whitespace-nowrap no-underline transition-colors ${
    on
      ? 'border-ods-navy bg-ods-navy text-white hover:bg-ods-navy-hover'
      : 'border-ods-line-strong bg-ods-surface text-ods-navy hover:bg-ods-canvas'
  }`;

function Register({ board }: { board: ReturnsBoard }) {
  const reg = useRun();
  const whs = board.warehouses.filter((w) => board.can_returns.includes(w.code));
  const [org, setOrg] = useState('');
  const [wh, setWh] = useState(whs[0]?.code ?? '');
  const [order, setOrder] = useState('');
  const [ref, setRef] = useState('');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<{ skuId: string; qty: string }[]>([{ skuId: '', qty: '1' }]);
  const skus = board.skus.filter((k) => k.org_id === org);
  const filled = lines.filter((l) => l.skuId);
  const why = !org
    ? 'Choose the client'
    : !wh
      ? 'Choose the warehouse'
      : filled.length === 0
        ? 'Add at least one product'
        : filled.some((l) => !(Number(l.qty) > 0))
          ? 'Enter the units for every product'
          : new Set(filled.map((l) => l.skuId)).size !== filled.length
            ? 'Each product goes on one line'
            : null;
  const setLine = (i: number, p: Partial<{ skuId: string; qty: string }>) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));

  return (
    <WhPanel
      title="Register a return"
      subtitle="A returned parcel arrived: record whose it is and what is inside. Photos and grading come next."
      testId="wh-rt-register"
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (why) return;
          reg.run(() => registerReturnAction({ orgId: org, warehouse: wh, orderCode: order, carrierRef: ref, reason, lines }), () => {
            setOrder('');
            setRef('');
            setReason('');
            setLines([{ skuId: '', qty: '1' }]);
          });
        }}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Client" id="wh-rt-client">
            <Select value={org} onChange={(e) => { setOrg(e.target.value); setLines([{ skuId: '', qty: '1' }]); }}>
              <option value="">Choose a client</option>
              {board.clients.map((c) => (
                <option key={c.org_id} value={c.org_id}>{c.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Warehouse" id="wh-rt-wh">
            <Select value={wh} onChange={(e) => setWh(e.target.value)}>
              {whs.map((w) => (
                <option key={w.code} value={w.code}>{w.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Original order (optional)" id="wh-rt-order">
            <Input placeholder="WO-000123" value={order} onChange={(e) => setOrder(e.target.value)} maxLength={20} autoComplete="off" />
          </Field>
          <Field label="Return tracking number (optional)" id="wh-rt-ref">
            <Input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={64} autoComplete="off" />
          </Field>
          <div className="sm:col-span-2 lg:col-span-4">
            <Field label="Reason given (optional)" id="wh-rt-reason">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoComplete="off" />
            </Field>
          </div>
        </div>

        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-1 text-ods-label font-semibold text-ods-navy">Products in the parcel</legend>
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-[1fr_120px_auto] items-end gap-2" data-testid={`wh-rt-line-${i}`}>
              <Field label={`Product ${i + 1}`} id={`wh-rt-sku-${i}`}>
                <Select value={l.skuId} onChange={(e) => setLine(i, { skuId: e.target.value })} disabled={!org}>
                  <option value="">{org ? 'Choose a product' : 'Choose the client first'}</option>
                  {skus.map((k) => (
                    <option key={k.id} value={k.id}>{k.sku} · {k.name}{k.status !== 'active' ? ' (archived)' : ''}</option>
                  ))}
                </Select>
              </Field>
              <Field label={`Units of product ${i + 1}`} id={`wh-rt-qty-${i}`}>
                <Input inputMode="numeric" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value.replace(/\D/g, '') })} />
              </Field>
              <Button
                variant="secondary"
                intent="destructive"
                appearance="soft"
                iconStart={CircleMinus}
                size="sm"
                disabled={lines.length === 1}
                onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
                aria-label={`Remove product ${i + 1}`}
              >
                Remove
              </Button>
            </div>
          ))}
          <div>
            <Button
              variant="link"
              intent="create"
              appearance="outline"
              iconStart={Plus}
              size="sm"
              onClick={() => setLines((ls) => [...ls, { skuId: '', qty: '1' }])}
              disabled={lines.length >= 100}
            >
              Add a product
            </Button>
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" intent="create" appearance="solid" iconStart={CirclePlus} size="sm" disabled={reg.pending || Boolean(why)} disabledReason={why ?? undefined} data-testid="wh-rt-register-submit">
            Register return
          </Button>
        </div>
        <MsgLine msg={reg.msg} testId="wh-rt-register-msg" />
      </form>
    </WhPanel>
  );
}

function Inspect({ r }: { r: ReturnRow }) {
  const up = useRun();
  const ins = useRun();
  const [grades, setGrades] = useState<Record<string, Condition | ''>>(
    Object.fromEntries(r.lines.map((l) => [l.id, (CONDITIONS as readonly string[]).includes(l.condition) ? (l.condition as Condition) : ''])),
  );
  const [note, setNote] = useState(r.condition_note ?? '');
  const ungraded = r.lines.some((l) => !grades[l.id]);
  const why = r.photos.length === 0 ? 'Add at least one photo first' : ungraded ? 'Grade every product' : null;

  return (
    <div className="mt-3 flex flex-col gap-3 border-t border-ods-line pt-3">
      <div>
        <label htmlFor={`wh-rt-photo-${r.code}`} className="mb-1 block text-ods-label font-semibold text-ods-navy">
          Add a photo to {r.code}
        </label>
        <input
          id={`wh-rt-photo-${r.code}`}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          className="min-h-ods-control text-ods-small text-ods-text file:mr-2 file:rounded-ods-control file:border file:border-ods-line-strong file:bg-ods-surface file:px-2.5 file:py-1 file:text-ods-small file:font-semibold file:text-ods-navy"
          disabled={up.pending}
          data-testid={`wh-rt-photo-input-${r.code}`}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            if (file.size > RETURN_PHOTO_MAX_BYTES) {
              up.setMsg({ ok: false, text: 'The photo is larger than 10 MB.' });
              return;
            }
            const path = returnPhotoPath(r.warehouse_code, r.code, crypto.randomUUID(), file.type);
            if (!path) {
              up.setMsg({ ok: false, text: 'Use a JPG, PNG or WebP photo.' });
              return;
            }
            up.run(async () => {
              const { createClient } = await import('@/lib/supabase/client');
              const { error } = await createClient().storage.from('wh-returns').upload(path, file, { contentType: file.type, upsert: false });
              if (error) return { ok: false, error: `The photo could not be uploaded: ${error.message}` };
              return addReturnPhotoAction(r.id, path);
            });
          }}
        />
        <div className="mt-1"><MsgLine msg={up.msg} testId={`wh-rt-photo-msg-${r.code}`} /></div>
      </div>

      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (why) return;
          ins.run(() => inspectReturnAction({ returnId: r.id, lines: r.lines.map((l) => ({ lineId: l.id, condition: grades[l.id] ?? '' })), note }));
        }}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {r.lines.map((l) => (
            <Field key={l.id} label={`Condition of ${l.sku} (${l.qty} unit${l.qty === 1 ? '' : 's'})`} id={`wh-rt-cond-${r.code}-${l.sku}`}>
              <Select value={grades[l.id] ?? ''} onChange={(e) => setGrades((g) => ({ ...g, [l.id]: e.target.value as Condition }))}>
                <option value="">Choose</option>
                {CONDITIONS.map((c) => (
                  <option key={c} value={c}>{CONDITION_LABEL[c]}</option>
                ))}
              </Select>
            </Field>
          ))}
        </div>
        <Field label="Inspection notes (the client reads these)" id={`wh-rt-note-${r.code}`}>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} placeholder="e.g. outer carton crushed, product unused" />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" intent="verify" appearance="solid" iconStart={ShieldCheck} size="sm" disabled={ins.pending || Boolean(why)} disabledReason={why ?? undefined} data-testid={`wh-rt-inspect-${r.code}`}>
            {r.status === 'inspected' ? 'Update inspection' : 'Finish inspection'}
          </Button>
        </div>
        <MsgLine msg={ins.msg} testId={`wh-rt-inspect-msg-${r.code}`} />
      </form>
    </div>
  );
}

function Complete({
  r,
  onComplete,
}: {
  r: ReturnRow;
  onComplete?: (returnId: string, note: string) => Promise<{ ok: boolean; message?: string; error?: string }>;
}) {
  const run = useRun({ holdAs: `wh-rt-complete-msg-${r.code}`, holdPrefix: `${r.code}: ` });
  const [note, setNote] = useState('');
  const label = r.decision === 'restock' ? 'Restock and finish' : r.decision === 'send_back' ? 'Create the send-back order' : 'Disposed of — finish';
  const doComplete = onComplete ?? completeReturnAction;

  return (
    <form
      className="mt-3 flex flex-col gap-3 border-t border-ods-line pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        run.run(() => doComplete(r.id, note));
      }}
    >
      <Field label="Note (optional, staff only)" id={`wh-rt-done-note-${r.code}`}>
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} autoComplete="off" />
      </Field>
      <div>
        <Button type="submit" intent="success" appearance="solid" iconStart={CircleCheck} size="sm" disabled={run.pending} data-testid={`wh-rt-complete-${r.code}`}>
          {label}
        </Button>
      </div>
      <MsgLine msg={run.msg} testId={`wh-rt-complete-msg-${r.code}`} />
    </form>
  );
}

function ApplyDefault({ r }: { r: ReturnRow }) {
  const run = useRun({ holdAs: `wh-rt-default-msg-${r.code}`, holdPrefix: `${r.code}: ` });

  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-ods-line pt-3">
      <p className="m-0 text-ods-small text-ods-slate">
        The client did not decide by {fmtWh(r.decide_by)}. Default: restock the good units ({r.good_units}), dispose of the rest; with no good unit, discard.
      </p>
      <div>
        <Button variant="secondary" intent="success" appearance="soft" iconStart={CircleCheck} size="sm" disabled={run.pending} onClick={() => run.run(() => applyReturnDefaultAction(r.id))} data-testid={`wh-rt-default-${r.code}`}>
          Apply the default
        </Button>
      </div>
      <MsgLine msg={run.msg} testId={`wh-rt-default-msg-${r.code}`} />
    </div>
  );
}

function Row({
  r,
  board,
  focus,
  onComplete,
}: {
  r: ReturnRow;
  board: ReturnsBoard;
  focus: boolean;
  onComplete?: (returnId: string, note: string) => Promise<{ ok: boolean; message?: string; error?: string }>;
}) {
  const [label, tone] = RETURN_STATUS_STAFF[r.status] ?? [r.status, 'neutral'];
  const can = board.can_returns.includes(r.warehouse_code);

  return (
    <li
      id={r.code}
      className={`rounded-ods-card border bg-ods-surface p-4 shadow-ods-card ${focus ? 'border-ods-blue ring-2 ring-ods-blue-tint' : 'border-ods-line'}`}
      data-testid={`wh-rt-${r.code}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono font-semibold text-ods-navy">{r.code}</span>
        <WhStatus tone={tone} testId={`wh-rt-status-${r.code}`}>{label}</WhStatus>
        {r.overdue ? <WhStatus tone="danger">Decision overdue</WhStatus> : null}
        <span className="text-ods-body font-semibold text-ods-navy">{r.owner}</span>
        <span className="ml-auto text-ods-small text-ods-slate">
          {r.warehouse_code} · received {fmtWh(r.created_at)}{r.received_by_name ? ` by ${r.received_by_name}` : ''}
        </span>
      </div>

      <div className="mt-1 text-ods-small text-ods-slate">
        {r.order_code ? (
          <>Order <OrderLink code={r.order_code} /></>
        ) : (
          'No original order'
        )}
        {r.carrier_ref ? ` · tracking ${r.carrier_ref}` : ''}
        {r.reason ? ` · “${r.reason}”` : ''}
      </div>

      <ul className="mt-2 mb-0 pl-5 text-ods-body">
        {r.lines.map((l) => (
          <li key={l.id}>
            <span className="font-mono">{l.sku}</span> · {l.name} × {l.qty} — <strong>{CONDITION_LABEL[l.condition] ?? l.condition}</strong>
            {l.lot_code ? ` · ${l.lot_code}` : ''}
          </li>
        ))}
      </ul>

      {r.photos.length > 0 ? (
        <ul className="mt-2 mb-0 flex list-none flex-wrap gap-2 p-0" aria-label={`Photos of ${r.code}`} data-testid={`wh-rt-photos-${r.code}`}>
          {r.photos.map((p, i) => (
            <li key={p.path}>
              {p.url ? (
                <a href={p.url} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-ods-card border border-ods-line">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.url} alt={`Photo ${i + 1} of ${r.code}`} width={88} height={88} loading="lazy" decoding="async" className="block h-[88px] w-[88px] object-cover" />
                </a>
              ) : (
                <span className="text-ods-small text-ods-slate">Photo unavailable</span>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {r.condition_note ? (
        <p className="mt-2 mb-0 text-ods-small">
          <span className="text-ods-slate">Notes for the client:</span> {r.condition_note}
        </p>
      ) : null}

      {r.status !== 'received' ? (
        <p className="mt-2 mb-0 text-ods-small text-ods-slate">
          Inspected {fmtWh(r.inspected_at)}{r.inspected_by_name ? ` by ${r.inspected_by_name}` : ''} · client decides by {fmtWh(r.decide_by)}
          {' · '}
          {r.charge_cents != null && r.charge_per_item_cents != null
            ? `charge ${r.charge_units} × ${usd(r.charge_per_item_cents)} = ${usd(r.charge_cents)}`
            : 'returns rate not set for this client (no charge recorded)'}
        </p>
      ) : null}

      {r.decision ? (
        <p className="mt-2 mb-0 text-ods-body text-ods-navy" data-testid={`wh-rt-decision-${r.code}`}>
          <strong>{DECISION_STAFF[r.decision]}</strong>
          {r.decision_source === 'default' ? ' (default after the date)' : ' (client)'} · {decisionOutcome(r)}
          {r.decision === 'send_back' && r.send_back_to ? <> · to {sendBackText(r)}</> : null}
        </p>
      ) : null}

      {r.outbound_order ? (
        <p className="mt-1 mb-0 text-ods-small">
          Send-back order <OrderLink code={r.outbound_order.code} /> · {r.outbound_order.status}
        </p>
      ) : null}

      {r.status === 'done' ? (
        <p className="mt-1 mb-0 text-ods-small text-ods-slate">
          Done {fmtWh(r.done_at)}{r.done_by_name ? ` by ${r.done_by_name}` : ''}{r.done_note ? ` · ${r.done_note}` : ''}
        </p>
      ) : null}

      {can && (r.status === 'received' || r.status === 'inspected') ? <Inspect r={r} /> : null}
      {can && r.status === 'decided' ? <Complete r={r} onComplete={onComplete} /> : null}
      {r.overdue && board.can_default.includes(r.warehouse_code) ? <ApplyDefault r={r} /> : null}
    </li>
  );
}

export function ReturnsScreen({ board, status, focus, basePath = '/office/warehouse/returns', onComplete }: {
  board: ReturnsBoard;
  status: string;
  focus: string;
  basePath?: string;
  onComplete?: (returnId: string, note: string) => Promise<{ ok: boolean; message?: string; error?: string }>;
}) {
  const c = board.counts;

  return (
    <HeldResults>
      <div className="grid min-w-0 gap-4">
        <WhTileGrid
          label="Return summary"
          items={[
            { label: 'To inspect', value: c.received, testId: `wh-rt-count-${whKpiSlug('To inspect')}` },
            { label: 'Waiting for the client', value: c.inspected, testId: `wh-rt-count-${whKpiSlug('Waiting for the client')}` },
            { label: 'To carry out', value: c.decided, testId: `wh-rt-count-${whKpiSlug('To carry out')}` },
            { label: 'Decision overdue', value: c.overdue, testId: `wh-rt-count-${whKpiSlug('Decision overdue')}` },
          ]}
        />

        {board.can_returns.length > 0 ? (
          <Register board={board} />
        ) : (
          <p className="m-0 text-ods-body text-ods-slate">
            Receivers, supervisors and warehouse admins register and inspect returns.
          </p>
        )}

        <nav aria-label="Return filters" className="flex flex-wrap gap-2">
          {[['open', 'Open'], ['done', 'Done'], ['all', 'All']].map(([s, l]) => (
            <Link key={s} href={`${basePath}?status=${s}`} aria-current={status === s ? 'page' : undefined} className={chipCls(status === s)}>
              {l}
            </Link>
          ))}
        </nav>

        <HeldResultsList testId="wh-rt-results" />

        {board.returns.length === 0 ? (
          <div data-testid="wh-rt-empty">
            <WhPanel>
              <EmptyState
                title={status === 'done' ? 'No finished returns' : 'No open returns'}
                description="Registered returns appear here with their photos, grading and the client's decision."
                headingLevel={2}
              />
            </WhPanel>
          </div>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="wh-rt-list">
            {board.returns.map((r) => (
              <Row key={r.id} r={r} board={board} focus={focus === r.code} onComplete={onComplete} />
            ))}
          </ul>
        )}
      </div>
    </HeldResults>
  );
}
