'use client';
// ODS T9 · Warehouse OS Packaging materials stock screen (Part B).
import { useState } from 'react';
import { CircleCheck, CirclePause, CirclePlus, Save } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import {
  countMaterialAction,
  receiveMaterialAction,
  saveMaterialAction,
  setMaterialChargeAction,
} from '@/app/office/warehouse/w3b-actions';
import { fmtWh } from '@/lib/warehouse-inbound';
import {
  MATERIAL_KINDS,
  MATERIAL_KIND_LABEL,
  MATERIAL_UNITS,
  MOVE_LABEL,
  UNIT_LABEL,
  chargeText,
  qtyText,
  type Material,
  type MaterialKind,
  type MaterialStation,
  type MaterialUnit,
} from '@/lib/warehouse-w3b';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, useRun } from './wh-ods';

const digits = (s: string) => s.replace(/\D/g, '');
const upper = (s: string) => s.toUpperCase().replace(/\s+/g, '');

function MaterialRow({ m, s }: { m: Material; s: MaterialStation }) {
  const rcv = useRun();
  const cnt = useRun();
  const price = useRun();
  const edit = useRun();
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState('');
  const [p, setP] = useState(m.charge_per_unit_cents == null ? '' : (Number(m.charge_per_unit_cents) / 100).toFixed(2));
  const [low, setLow] = useState(m.low_stock_at == null ? '' : String(m.low_stock_at));

  return (
    <li className="flex flex-col gap-3 rounded-ods-card border border-ods-line bg-ods-canvas p-4" data-testid={`wh-material-${m.code}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-ods-body font-semibold text-ods-navy">{m.code}</span>
        <span className="text-ods-body text-ods-text">{m.name}</span>
        <WhStatus tone="neutral">{MATERIAL_KIND_LABEL[m.kind]}</WhStatus>
        {m.box_code ? <WhStatus tone="info">Box {m.box_code} · used automatically</WhStatus> : null}
        {m.auto_dg_mark ? <WhStatus tone="info">Battery mark · used automatically</WhStatus> : null}
        {!m.active ? <WhStatus tone="neutral">Not in use</WhStatus> : null}
        <span className="ml-auto flex items-center gap-2">
          <strong className="text-ods-h2 text-ods-navy tabular-nums" data-testid={`wh-material-onhand-${m.code}`}>
            {qtyText(m.on_hand, m.unit)}
          </strong>
          {m.low ? <WhStatus tone="warning" testId={`wh-material-low-${m.code}`}>Low stock</WhStatus> : null}
        </span>
      </div>

      <p className="m-0 text-ods-small text-ods-slate">
        Low-stock alert {m.low_stock_at == null ? 'not set' : `at ${m.low_stock_at}`} · used in the last 30 days: {m.used_30d} · price per unit{' '}
        <span data-testid={`wh-material-price-${m.code}`}>{chargeText(m.charge_per_unit_cents)}</span>
      </p>

      {m.active && s.can_receive ? (
        <form
          className="grid grid-cols-1 items-end gap-3 sm:grid-cols-4"
          data-testid={`wh-material-receive-${m.code}`}
          onSubmit={(e) => {
            e.preventDefault();
            rcv.run(() => receiveMaterialAction(m.id, Number(qty), note), () => {
              setQty('');
              setNote('');
            });
          }}
        >
          <Field label={`Receive (${UNIT_LABEL[m.unit]})`} id={`wh-rcv-${m.id}`}>
            <Input inputMode="numeric" value={qty} onChange={(e) => setQty(digits(e.target.value))} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Note (optional)" id={`wh-rcv-note-${m.id}`}>
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Supplier delivery, PO …" />
            </Field>
          </div>
          <Button type="submit" variant="secondary" intent="success" appearance="soft" iconStart={CircleCheck} size="sm" disabled={rcv.pending || !qty} data-testid={`wh-material-receive-submit-${m.code}`}>
            Receive
          </Button>
          <div className="sm:col-span-4"><MsgLine msg={rcv.msg} testId={`wh-material-receive-msg-${m.code}`} /></div>
        </form>
      ) : null}

      {(s.can_count || s.can_price || s.can_manage) ? (
        <details>
          <summary className="flex min-h-8 cursor-pointer items-center text-ods-small font-semibold text-ods-info underline underline-offset-2">
            Count, price and settings
          </summary>
          <div className="mt-2 flex flex-col gap-3">
            {s.can_count ? (
              <form
                className="grid grid-cols-1 items-end gap-3 sm:grid-cols-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  cnt.run(() => countMaterialAction(m.id, Number(counted), reason), () => {
                    setCounted('');
                    setReason('');
                  });
                }}
              >
                <Field label="Counted on the shelf" id={`wh-cnt-${m.id}`}>
                  <Input inputMode="numeric" value={counted} onChange={(e) => setCounted(digits(e.target.value))} />
                </Field>
                <div className="sm:col-span-2">
                  <Field label="Reason" id={`wh-cnt-r-${m.id}`}>
                    <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Stock take, damaged …" />
                  </Field>
                </div>
                <Button type="submit" variant="secondary" intent="success" appearance="soft" iconStart={Save} size="sm" disabled={cnt.pending || counted === '' || !reason.trim()}>
                  Save count
                </Button>
                <div className="sm:col-span-4"><MsgLine msg={cnt.msg} testId={`wh-material-count-msg-${m.code}`} /></div>
              </form>
            ) : null}

            {s.can_price ? (
              <form
                className="grid grid-cols-1 items-end gap-3 sm:grid-cols-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  price.run(() => setMaterialChargeAction(m.id, p));
                }}
              >
                <div className="sm:col-span-3">
                  <Field
                    label="Price per unit charged to the client (US$)"
                    id={`wh-price-${m.id}`}
                    hint="Leave empty for “Not set” — uses are then recorded without a charge."
                  >
                    <Input inputMode="decimal" value={p} onChange={(e) => setP(e.target.value.replace(/[^0-9.]/g, ''))} />
                  </Field>
                </div>
                <Button type="submit" variant="secondary" intent="success" appearance="soft" iconStart={Save} size="sm" disabled={price.pending} data-testid={`wh-material-price-submit-${m.code}`}>
                  Save price
                </Button>
                <div className="sm:col-span-4"><MsgLine msg={price.msg} testId={`wh-material-price-msg-${m.code}`} /></div>
              </form>
            ) : (
              <p className="m-0 text-ods-small text-ods-slate">A warehouse admin sets the price per unit.</p>
            )}

            {s.can_manage ? (
              <form
                className="grid grid-cols-1 items-end gap-3 sm:grid-cols-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  edit.run(() =>
                    saveMaterialAction({
                      warehouse: s.warehouse_code,
                      id: m.id,
                      code: m.code,
                      name: m.name,
                      kind: m.kind,
                      unit: m.unit,
                      boxId: m.box_id,
                      lowStockAt: low,
                      autoDgMark: m.auto_dg_mark,
                      active: m.active,
                    }),
                  );
                }}
              >
                <Field label="Low-stock alert at" id={`wh-low-${m.id}`} hint="Empty = no alert">
                  <Input inputMode="numeric" value={low} onChange={(e) => setLow(digits(e.target.value))} />
                </Field>
                <Button type="submit" variant="secondary" intent="success" appearance="soft" iconStart={Save} size="sm" disabled={edit.pending}>Save alert</Button>
                <Button
                  variant="link"
                  intent={m.active ? 'warning' : 'success'}
                  appearance="soft"
                  iconStart={m.active ? CirclePause : CircleCheck}
                  size="sm"
                  disabled={edit.pending}
                  onClick={() =>
                    edit.run(() =>
                      saveMaterialAction({
                        warehouse: s.warehouse_code,
                        id: m.id,
                        code: m.code,
                        name: m.name,
                        kind: m.kind,
                        unit: m.unit,
                        boxId: m.box_id,
                        lowStockAt: low,
                        autoDgMark: m.auto_dg_mark,
                        active: !m.active,
                      }),
                    )
                  }
                >
                  {m.active ? 'Stop using' : 'Use again'}
                </Button>
                <div className="sm:col-span-4"><MsgLine msg={edit.msg} testId={`wh-material-edit-msg-${m.code}`} /></div>
              </form>
            ) : null}
          </div>
        </details>
      ) : null}
    </li>
  );
}

export function MaterialsScreen({ station: s }: { station: MaterialStation }) {
  const add = useRun();
  const empty = { code: '', name: '', kind: 'tape' as MaterialKind, unit: 'each' as MaterialUnit, boxId: '', low: '', dg: false };
  const [f, setF] = useState(empty);
  const lowCount = s.materials.filter((m) => m.active && m.low).length;

  return (
    <div className="grid min-w-0 gap-4">
      <WhPanel
        title={`${s.name} materials`}
        subtitle={
          s.materials.length === 0
            ? 'No materials yet. Nothing is taken from stock until a material is set up.'
            : `${s.materials.filter((m) => m.active).length} in use${lowCount ? ` · ${lowCount} low on stock` : ''}`
        }
        testId={`wh-materials-${s.warehouse_code}`}
      >
        {s.materials.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {s.materials.map((m) => (
              <MaterialRow key={m.id} m={m} s={s} />
            ))}
          </ul>
        ) : null}

        {s.can_manage ? (
          <form
            className="mt-4 grid grid-cols-2 items-end gap-3 border-t border-ods-line pt-4 sm:grid-cols-6"
            data-testid="wh-material-form"
            onSubmit={(e) => {
              e.preventDefault();
              add.run(
                () =>
                  saveMaterialAction({
                    warehouse: s.warehouse_code,
                    id: null,
                    code: f.code,
                    name: f.name,
                    kind: f.kind,
                    unit: f.unit,
                    boxId: f.boxId || null,
                    lowStockAt: f.low,
                    autoDgMark: f.dg,
                    active: true,
                  }),
                () => setF(empty),
              );
            }}
          >
            <Field label="Material code" id={`wh-madd-code-${s.warehouse_code}`}>
              <Input value={f.code} onChange={(e) => setF({ ...f, code: upper(e.target.value) })} placeholder="TAPE-48" />
            </Field>
            <div className="col-span-2 sm:col-span-2">
              <Field label="Name" id={`wh-madd-name-${s.warehouse_code}`}>
                <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={80} />
              </Field>
            </div>
            <Field label="Kind" id={`wh-madd-kind-${s.warehouse_code}`}>
              <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as MaterialKind, boxId: '', dg: false })}>
                {MATERIAL_KINDS.map((k) => (
                  <option key={k} value={k}>{MATERIAL_KIND_LABEL[k]}</option>
                ))}
              </Select>
            </Field>
            <Field label="Unit" id={`wh-madd-unit-${s.warehouse_code}`}>
              <Select value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value as MaterialUnit })}>
                {MATERIAL_UNITS.map((u) => (
                  <option key={u} value={u}>{UNIT_LABEL[u]}</option>
                ))}
              </Select>
            </Field>
            <Field label="Low-stock alert at" id={`wh-madd-low-${s.warehouse_code}`}>
              <Input inputMode="numeric" value={f.low} onChange={(e) => setF({ ...f, low: digits(e.target.value) })} />
            </Field>
            {(f.kind === 'box' || f.kind === 'mailer') ? (
              <div className="col-span-2 sm:col-span-3">
                <Field
                  label="Packing box it stands for"
                  id={`wh-madd-box-${s.warehouse_code}`}
                  hint={
                    s.boxes_without_material.length
                      ? 'Each parcel closed in this box takes one from stock.'
                      : 'Every packing box here is already stocked (boxes are added under Station settings on the packing station).'
                  }
                >
                  <Select value={f.boxId} onChange={(e) => setF({ ...f, boxId: e.target.value })}>
                    <option value="">No packing box</option>
                    {s.boxes_without_material.map((b) => (
                      <option key={b.id} value={b.id}>{b.name} ({b.code})</option>
                    ))}
                  </Select>
                </Field>
              </div>
            ) : null}
            {f.kind === 'mark' ? (
              <div className="col-span-2 sm:col-span-3">
                <Checkbox
                  label="Use one automatically for every parcel with the battery mark"
                  checked={f.dg}
                  onCheckedChange={(v) => setF({ ...f, dg: v })}
                />
              </div>
            ) : null}
            <div className="col-span-2 sm:col-span-6">
              <Button type="submit" variant="secondary" intent="create" appearance="solid" iconStart={CirclePlus} size="sm" disabled={add.pending || !f.code || !f.name.trim()} data-testid="wh-material-submit">
                Add material
              </Button>
            </div>
            <div className="col-span-2 sm:col-span-6"><MsgLine msg={add.msg} testId="wh-material-msg" /></div>
          </form>
        ) : (
          <p className="mt-3 mb-0 text-ods-small text-ods-slate">Supervisors and admins set up materials; receivers receive them.</p>
        )}
      </WhPanel>

      {s.moves.length > 0 ? (
        <WhPanel title="Recent movements" noPadding testId={`wh-material-moves-${s.warehouse_code}`}>
          <WhScrollRegion label="Recent material movements">
            <table className="ds-tbl min-w-[720px]">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Material</th>
                  <th scope="col">Movement</th>
                  <th scope="col">Change</th>
                  <th scope="col">After</th>
                  <th scope="col">Order / reason</th>
                  <th scope="col">By</th>
                </tr>
              </thead>
              <tbody>
                {s.moves.map((v, i) => (
                  <tr key={i}>
                    <td>{fmtWh(v.at)}</td>
                    <td className="font-mono">{v.material}</td>
                    <td>{MOVE_LABEL[v.kind] ?? v.kind}</td>
                    <td className="tabular-nums">{v.delta > 0 ? '+' : ''}{v.delta}</td>
                    <td className="tabular-nums">{v.balance_after}</td>
                    <td>
                      {v.order_code ? <span className="font-mono">{v.order_code}</span> : null}
                      {v.reason ? <div className="text-ods-small text-ods-slate">{v.reason}</div> : null}
                    </td>
                    <td>{v.by_name ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </WhScrollRegion>
        </WhPanel>
      ) : null}
    </div>
  );
}
