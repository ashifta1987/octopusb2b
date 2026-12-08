'use client';
// ODS T9 · Warehouse OS Multi-parcel packing screen (Part B floor — comfortable density layout).
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { CircleCheck, CircleMinus, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import {
  addParcelAction,
  closeOrderParcelsAction,
  parcelBoxAction,
  parcelCloseAction,
  parcelEvidenceAction,
  parcelOverrideAction,
  parcelRemoveAction,
  parcelReopenAction,
  parcelScanAction,
  parcelUnlockAction,
  parcelUnscanAction,
  parcelWeighAction,
  recordMaterialAction,
  voidMaterialAction,
} from '@/app/office/warehouse/w3b-actions';
import { fmtWh } from '@/lib/warehouse-inbound';
import { DG_LABEL, EVIDENCE_KINDS, EVIDENCE_LABEL, EVIDENCE_MAX_BYTES, evidencePath, grams, type EvidenceKind } from '@/lib/warehouse-orders';
import {
  USE_SOURCE_LABEL,
  benchOptionText,
  benchUsable,
  firstUsableBench,
  orderCloseBlocker,
  parcelCloseBlocker,
  parcelWeight,
  qtyText,
  type MultiParcel,
  type Parcel,
} from '@/lib/warehouse-w3b';
import { InlineNotice } from '../../_components/sales-bits';
import { DgBadge, EvidenceGallery, OrderStatusBadge, WhInlineLink } from './wh-header-ods';
import { HeldResults, HeldResultsList, MsgLine, WhPanel, WhStatus, useRun, type Msg } from './wh-ods';

const upper = (s: string) => s.toUpperCase().replace(/\s+/g, '');
const digits = (s: string) => s.replace(/\D/g, '');

function ParcelPhoto({ d, p, kind }: { d: MultiParcel; p: Parcel; kind: EvidenceKind }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const has = p.evidence.some((e) => e.kind === kind);
  const id = `wh-p${p.seq}-photo-${kind}`;

  return (
    <div className="flex flex-col gap-2 rounded-ods-card border border-ods-line bg-ods-canvas p-3" data-testid={`wh-p${p.seq}-photo-step-${kind}`}>
      <div className="flex items-center gap-2">
        <strong className="text-ods-body text-ods-navy">{EVIDENCE_LABEL[kind]}</strong>
        {has ? <WhStatus tone="success">Saved</WhStatus> : null}
      </div>
      <label htmlFor={id} className="text-ods-small text-ods-slate">
        {has ? 'Add another photo' : 'Take or choose a photo'} (parcel {p.seq})
      </label>
      <input
        id={id}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        disabled={pending}
        data-testid={`wh-p${p.seq}-photo-file-${kind}`}
        className="min-h-[44px] w-full text-ods-small text-ods-text file:mr-2 file:rounded-ods-control file:border file:border-ods-line-strong file:bg-ods-surface file:px-2.5 file:py-1.5 file:text-ods-small file:font-semibold file:text-ods-navy"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          if (file.size > EVIDENCE_MAX_BYTES) {
            setMsg({ ok: false, text: 'Photos can be up to 10 MB.' });
            return;
          }
          const path = evidencePath(d.order.warehouse_code, d.order.code, kind, crypto.randomUUID(), file.type);
          if (!path) {
            setMsg({ ok: false, text: 'Use a JPG, PNG or WebP photo.' });
            return;
          }
          start(async () => {
            const { createClient } = await import('@/lib/supabase/client');
            const { error } = await createClient().storage.from('wh-evidence').upload(path, file, { contentType: file.type, upsert: false });
            if (error) {
              setMsg({ ok: false, text: 'The photo did not upload. Check the connection and try again.' });
              return;
            }
            const r = await parcelEvidenceAction(p.id, d.order.code, kind, path);
            setMsg({ ok: r.ok, text: r.ok ? (r.message ?? 'Saved.') : (r.error ?? 'Something went wrong.') });
            if (r.ok) router.refresh();
          });
        }}
      />
      {pending ? <p className="m-0 text-ods-small text-ods-slate" role="status">Uploading…</p> : null}
      <MsgLine msg={msg} testId={`wh-p${p.seq}-photo-msg-${kind}`} />
    </div>
  );
}

function ParcelCard({ d, p, last }: { d: MultiParcel; p: Parcel; last: boolean }) {
  const code = d.order.code;
  const scan = useRun();
  const box = useRun();
  const weigh = useRun();
  const ovr = useRun();
  const close = useRun();
  const misc = useRun();
  const mats = useRun();
  const open = p.status === 'open' && ['picked', 'packing'].includes(d.order.status);
  const [item, setItem] = useState('');
  const [boxId, setBoxId] = useState(p.box?.id ?? '');
  const [bench, setBench] = useState(firstUsableBench(d.benches) ?? '');
  const [g, setG] = useState(p.measured_weight_g ? String(p.measured_weight_g) : '');
  const [sup, setSup] = useState('');
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [mark, setMark] = useState(p.battery_mark);
  const [why, setWhy] = useState('');
  const [mat, setMat] = useState('');
  const [mqty, setMqty] = useState('1');
  const w = parcelWeight(p);
  const blocker = parcelCloseBlocker(p, mark, d.me);
  const benchMissing = d.bench_required && !bench;

  return (
    <WhPanel
      testId={`wh-parcel-${p.seq}`}
      title={<span>Parcel {p.seq}{p.source === 'single' ? ' (packing station)' : ''}</span>}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <WhStatus tone={p.status === 'closed' ? 'success' : 'info'} testId={`wh-parcel-${p.seq}-state`}>
            {p.status === 'closed' ? 'Closed' : 'Open'}
          </WhStatus>
          {p.dg.length > 0 ? (
            <WhStatus tone="warning">DG: {p.dg.map((k) => DG_LABEL[k] ?? k).join(', ')}</WhStatus>
          ) : null}
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <section aria-label={`Items in parcel ${p.seq}`}>
          {open ? (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (item) scan.run(() => parcelScanAction(p.id, code, item), () => setItem(''));
              }}
            >
              <div className="min-w-[200px] flex-1">
                <Field label={`Scan product into parcel ${p.seq}`} id={`wh-p${p.seq}-scan`}>
                  <Input
                    value={item}
                    onChange={(e) => setItem(upper(e.target.value))}
                    autoComplete="off"
                    autoCapitalize="characters"
                    className="min-h-[48px] text-[18px] font-mono"
                  />
                </Field>
              </div>
              <Button type="submit" intent="create" appearance="solid" iconStart={Plus} disabled={scan.pending || !item} data-testid={`wh-p${p.seq}-scan-submit`} className="min-h-[48px]">
                Scan
              </Button>
            </form>
          ) : null}
          <div className="mt-2"><MsgLine msg={scan.msg} testId={`wh-p${p.seq}-scan-msg`} /></div>
          {p.items.length === 0 ? (
            <p className="mt-2 mb-0 text-ods-small text-ods-slate">No items in this parcel yet.</p>
          ) : (
            <ul className="mt-2 mb-0 flex list-none flex-col gap-1.5 p-0">
              {p.items.map((i) => (
                <li key={i.line_id} className="flex flex-wrap items-center gap-2 text-ods-body" data-testid={`wh-p${p.seq}-item-${i.sku}`}>
                  <span className="font-mono font-semibold text-ods-navy">{i.sku}</span>
                  <span>{i.name}</span>
                  <span className="ml-auto"><WhStatus tone="info">× {i.qty}</WhStatus></span>
                  {open ? (
                    <Button
                      variant="link"
                      intent="destructive"
                      appearance="soft"
                      iconStart={CircleMinus}
                      size="sm"
                      disabled={misc.pending}
                      onClick={() => misc.run(() => parcelUnscanAction(p.id, code, i.line_id))}
                    >
                      Take one out<span className="sr-only"> ({i.sku}, parcel {p.seq})</span>
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label={`Box of parcel ${p.seq}`}>
          {open ? (
            d.boxes.length === 0 ? (
              <InlineNotice tone="warning" role="status">
                <strong className="text-ods-navy">No boxes set up for this warehouse.</strong>{' '}
                A supervisor adds boxes under Station settings on the packing station.
              </InlineNotice>
            ) : (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  box.run(() => parcelBoxAction(p.id, code, boxId));
                }}
              >
                <div className="min-w-[220px] flex-1">
                  <Field label="Box or mailer" id={`wh-p${p.seq}-box`}>
                    <Select value={boxId} onChange={(e) => setBoxId(e.target.value)}>
                      <option value="">Choose a box</option>
                      {d.boxes.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.code}) · empty {b.tare_g} g{b.stock != null ? ` · ${b.stock} in stock` : ''}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <Button
                  type="submit"
                  variant="secondary"
                  intent="success"
                  appearance="soft"
                  iconStart={CircleCheck}
                  disabled={box.pending || !boxId || boxId === p.box?.id}
                  data-testid={`wh-p${p.seq}-box-submit`}
                >
                  Use this box
                </Button>
              </form>
            )
          ) : null}
          {p.box ? (
            <p className="mt-2 mb-0 text-ods-body" data-testid={`wh-p${p.seq}-expected`}>
              {p.box.name} · expected {p.expected_weight_g == null ? 'unknown (a product has no weight)' : `${grams(p.expected_weight_g)} ± ${p.tolerance_g} g`}
            </p>
          ) : null}
          <div className="mt-2"><MsgLine msg={box.msg} testId={`wh-p${p.seq}-box-msg`} /></div>
        </section>

        <section aria-label={`Photos of parcel ${p.seq}`}>
          {open ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {EVIDENCE_KINDS.map((k) => <ParcelPhoto key={k} d={d} p={p} kind={k} />)}
            </div>
          ) : null}
          <div className="mt-3"><EvidenceGallery items={p.evidence} testId={`wh-p${p.seq}-gallery`} /></div>
        </section>

        <section aria-label={`Weight of parcel ${p.seq}`}>
          {open ? (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                weigh.run(() => parcelWeighAction(p.id, code, bench || null, Number(g)));
              }}
            >
              {d.benches.length > 0 ? (
                <div className="min-w-[220px]">
                  <Field label="Scale bench" id={`wh-p${p.seq}-bench`}>
                    <Select value={bench} onChange={(e) => setBench(e.target.value)}>
                      <option value="">Choose the bench</option>
                      {d.benches.map((b) => (
                        <option key={b.id} value={b.id} disabled={!benchUsable(b)}>
                          {benchOptionText(b)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
              ) : null}
              <Field label="Scale reading (grams)" id={`wh-p${p.seq}-grams`} hint={!p.box ? 'Choose the box first' : undefined}>
                <Input
                  inputMode="numeric"
                  value={g}
                  onChange={(e) => setG(digits(e.target.value))}
                  disabled={!p.box}
                  className="min-h-[48px] text-[18px]"
                />
              </Field>
              <Button
                type="submit"
                variant="secondary"
                intent="success"
                appearance="soft"
                iconStart={Save}
                disabled={weigh.pending || !p.box || !g || benchMissing}
                disabledReason={
                  benchMissing
                    ? d.benches.some(benchUsable)
                      ? 'Choose the scale bench'
                      : 'No checked bench — run the scale check first'
                    : undefined
                }
                data-testid={`wh-p${p.seq}-weigh-submit`}
                className="min-h-[48px]"
              >
                Save weight
              </Button>
            </form>
          ) : null}
          {d.bench_required && !d.benches.some(benchUsable) && open ? (
            <div className="mt-3">
              <InlineNotice tone="danger" role="alert">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong className="text-ods-navy">No scale bench is checked.</strong>{' '}
                    A bench must pass its calibration check before parcels are weighed on it.
                  </span>
                  <WhInlineLink href="/office/warehouse/scale">Scale check</WhInlineLink>
                </div>
              </InlineNotice>
            </div>
          ) : null}
          {p.measured_weight_g != null ? (
            <p className="mt-2 mb-0 flex flex-wrap items-center gap-2 text-ods-body" data-testid={`wh-p${p.seq}-weight`}>
              <span>Measured {grams(p.measured_weight_g)}{p.bench ? ` on ${p.bench}` : ''}</span>
              {w.within === true ? <WhStatus tone="success">Inside tolerance</WhStatus> : null}
              {w.within === false ? <WhStatus tone="danger">{w.diff! > 0 ? '+' : ''}{w.diff} g · outside ± {p.tolerance_g} g</WhStatus> : null}
              {w.within === null ? <WhStatus tone="warning">Expected weight unknown</WhStatus> : null}
              {w.approved ? <WhStatus tone="success">Approved by {p.override_by_name ?? 'a supervisor'}</WhStatus> : null}
            </p>
          ) : null}
          <div className="mt-2"><MsgLine msg={weigh.msg} testId={`wh-p${p.seq}-weigh-msg`} /></div>

          {open && w.needsApproval ? (
            <div className="mt-3 flex flex-col gap-3 border-t border-ods-line pt-3" data-testid={`wh-p${p.seq}-override`}>
              {p.override_locked_at ? (
                <>
                  <InlineNotice tone="danger" role="alert" testId={`wh-p${p.seq}-override-locked`}>
                    <strong className="text-ods-navy">Override locked.</strong>{' '}
                    Three wrong PINs. A warehouse admin unlocks it here or from the Exceptions queue.
                  </InlineNotice>
                  {d.can_unlock ? (
                    <form
                      className="flex flex-wrap items-end gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        misc.run(() => parcelUnlockAction(p.id, code, why), () => setWhy(''));
                      }}
                    >
                      <div className="min-w-[220px] flex-1">
                        <Field label="Why unlock?" id={`wh-p${p.seq}-unlock`}>
                          <Input value={why} onChange={(e) => setWhy(e.target.value)} maxLength={300} />
                        </Field>
                      </div>
                      <Button type="submit" variant="secondary" intent="success" appearance="soft" iconStart={CircleCheck} disabled={misc.pending || !why.trim()}>
                        Unlock
                      </Button>
                    </form>
                  ) : null}
                </>
              ) : p.supervisors.length === 0 ? (
                <InlineNotice tone="warning" role="status">
                  <strong className="text-ods-navy">No supervisor can approve this parcel.</strong>{' '}
                  Two people: the supervisor who approves must not have scanned or weighed this parcel, and needs a PIN set on the packing station.
                </InlineNotice>
              ) : (
                <form
                  className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3"
                  autoComplete="off"
                  onSubmit={(e) => {
                    e.preventDefault();
                    ovr.run(() => parcelOverrideAction({ parcelId: p.id, code, supervisorId: sup, pin, reason }), () => setReason(''));
                    setPin('');
                  }}
                >
                  <Field label="Supervisor" id={`wh-p${p.seq}-sup`}>
                    <Select value={sup} onChange={(e) => setSup(e.target.value)}>
                      <option value="">Choose</option>
                      {p.supervisors.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Supervisor PIN" id={`wh-p${p.seq}-pin`}>
                    <Input
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      value={pin}
                      onChange={(e) => setPin(digits(e.target.value).slice(0, 8))}
                    />
                  </Field>
                  <Field label="Reason" id={`wh-p${p.seq}-reason`}>
                    <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. extra padding" />
                  </Field>
                  <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
                    <Button
                      type="submit"
                      variant="secondary"
                      intent="success"
                      appearance="soft"
                      iconStart={CircleCheck}
                      disabled={ovr.pending || !sup || pin.length < 4 || reason.trim().length < 3}
                      data-testid={`wh-p${p.seq}-override-submit`}
                    >
                      Approve weight
                    </Button>
                    <span className="text-ods-small text-ods-slate">{3 - p.override_attempts} attempt(s) left</span>
                  </div>
                </form>
              )}
              <MsgLine msg={ovr.msg} testId={`wh-p${p.seq}-override-msg`} />
            </div>
          ) : null}
        </section>

        <section aria-label={`Materials of parcel ${p.seq}`}>
          {p.materials.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-ods-body">
              {p.materials.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-semibold">{m.material}</span>
                  <span>{qtyText(m.qty, m.unit)}</span>
                  <span className="text-ods-slate">{USE_SOURCE_LABEL[m.source] ?? m.source}</span>
                  {m.voided ? <WhStatus tone="neutral">Taken back</WhStatus> : null}
                  {open && m.source === 'manual' && !m.voided ? (
                    <Button variant="link" intent="destructive" appearance="soft" iconStart={CircleMinus} size="sm" disabled={mats.pending} onClick={() => mats.run(() => voidMaterialAction(m.id, code, 'Not used'))}>
                      Take back
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {open && d.materials.length > 0 ? (
            <form
              className="mt-2 flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                mats.run(() => recordMaterialAction({ orderId: d.order.id, code, parcelId: p.id, materialId: mat, qty: Number(mqty) }), () => setMqty('1'));
              }}
            >
              <div className="min-w-[200px] flex-1">
                <Field label="Extra material (tape, filler …)" id={`wh-p${p.seq}-mat`}>
                  <Select value={mat} onChange={(e) => setMat(e.target.value)}>
                    <option value="">Choose</option>
                    {d.materials.map((m) => (
                      <option key={m.id} value={m.id}>{m.name} ({m.code}) · {m.on_hand} left</option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="w-[110px]">
                <Field label="How many" id={`wh-p${p.seq}-matqty`}>
                  <Input inputMode="numeric" value={mqty} onChange={(e) => setMqty(digits(e.target.value))} />
                </Field>
              </div>
              <Button type="submit" variant="secondary" intent="create" appearance="soft" iconStart={Plus} disabled={mats.pending || !mat || !mqty}>
                Record
              </Button>
            </form>
          ) : null}
          <div className="mt-2"><MsgLine msg={mats.msg} testId={`wh-p${p.seq}-mat-msg`} /></div>
        </section>

        {open && p.dg.length > 0 ? (
          <Checkbox
            label="Battery / dangerous goods mark is on this parcel"
            description={`This parcel carries: ${p.dg.map((k) => DG_LABEL[k] ?? k).join(', ')}`}
            checked={mark}
            onCheckedChange={setMark}
            data-testid={`wh-p${p.seq}-dg-mark`}
          />
        ) : null}

        {open ? (
          <div className="flex flex-wrap items-start gap-3">
            <Button
              intent="success"
              appearance="solid"
              iconStart={CircleCheck}
              disabled={close.pending || Boolean(blocker)}
              disabledReason={blocker}
              className="min-h-[52px]"
              data-testid={`wh-p${p.seq}-close-submit`}
              onClick={() => close.run(() => parcelCloseAction(p.id, code, mark))}
            >
              Close parcel {p.seq}
            </Button>
            {last && p.items.length === 0 && p.evidence.length === 0 ? (
              <Button variant="link" intent="destructive" appearance="outline" iconStart={Trash2} disabled={misc.pending} onClick={() => misc.run(() => parcelRemoveAction(p.id, code))} data-testid={`wh-p${p.seq}-remove`}>
                Remove this empty parcel
              </Button>
            ) : null}
          </div>
        ) : p.status === 'closed' ? (
          <p className="m-0 text-ods-small text-ods-slate">
            Closed {fmtWh(p.closed_at)}{p.closed_by_name ? ` by ${p.closed_by_name}` : ''}{p.battery_mark ? ' · battery mark applied' : ''}
          </p>
        ) : null}

        {p.status === 'closed' && d.can_reopen && ['picked', 'packing'].includes(d.order.status) ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              misc.run(() => parcelReopenAction(p.id, code, why), () => setWhy(''));
            }}
          >
            <div className="min-w-[220px] flex-1">
              <Field label="Reopen (supervisor) — why?" id={`wh-p${p.seq}-reopen`}>
                <Input value={why} onChange={(e) => setWhy(e.target.value)} maxLength={300} />
              </Field>
            </div>
            <Button type="submit" variant="secondary" intent="edit" appearance="soft" iconStart={RotateCcw} disabled={misc.pending || !why.trim()} data-testid={`wh-p${p.seq}-reopen-submit`}>
              Reopen
            </Button>
          </form>
        ) : null}

        <MsgLine msg={close.msg} testId={`wh-p${p.seq}-close-msg`} />
        <MsgLine msg={misc.msg} testId={`wh-p${p.seq}-misc-msg`} />
      </div>
    </WhPanel>
  );
}

function MultiParcelInner({ d }: { d: MultiParcel }) {
  const add = useRun();
  const fin = useRun({ holdAs: 'wh-multi-close-msg' });
  const o = d.order;
  const packing = ['picked', 'packing'].includes(o.status);
  const blocker = orderCloseBlocker(d);

  if (!d.can_pack) {
    return (
      <InlineNotice tone="info" role="status">
        <strong className="text-ods-navy">Packers, supervisors and admins of this warehouse pack.</strong>{' '}
        You can see the order on its <WhInlineLink href={`/office/warehouse/orders/${o.code}`}>detail page</WhInlineLink>.
      </InlineNotice>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="wh-multi-order">
      <HeldResultsList testId="wh-multi-results" />

      <WhPanel
        title={<span className="font-mono">{o.code}</span>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <OrderStatusBadge status={o.status} testId="wh-multi-status" />
            <DgBadge kinds={o.dg_kinds} />
          </div>
        }
      >
        <p className="m-0 text-ods-body text-ods-text">
          {o.owner} · {o.ship_name} · {o.ship_country}{o.store_order ? ` · ${o.store_order}` : ''}
        </p>
        <ul className="mt-3 mb-0 flex list-none flex-col gap-1.5 p-0" aria-label="Picked items">
          {d.lines.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2 text-ods-body" data-testid={`wh-multi-line-${l.sku}`}>
              <span className="font-mono font-semibold text-ods-navy">{l.sku}</span>
              <span>{l.name}</span>
              <span className="ml-auto">
                <WhStatus tone={l.packed >= l.picked ? 'success' : 'info'}>{l.packed} of {l.picked} in parcels</WhStatus>
              </span>
            </li>
          ))}
        </ul>
        {o.status === 'packed' ? (
          <div className="mt-3">
            <InlineNotice tone="success" role="status" testId="wh-multi-packed">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="text-ods-navy">Packed.</strong>{' '}
                  {d.parcels.length} parcels · {grams(o.measured_weight_g)} in total · closed {fmtWh(o.packed_at)}.
                </span>
                <WhInlineLink href={`/office/warehouse/evidence/${o.code}`}>Evidence</WhInlineLink>
              </div>
            </InlineNotice>
          </div>
        ) : null}
        {o.store_order_cancelled ? (
          <div className="mt-3">
            <InlineNotice tone="danger" role="alert">
              <strong className="text-ods-navy">The Dropship order was cancelled.</strong>{' '}
              Don’t pack it; a supervisor cancels this warehouse order.
            </InlineNotice>
          </div>
        ) : null}
        {o.override_locked_at && packing ? (
          <div className="mt-3">
            <InlineNotice tone="danger" role="alert">
              <strong className="text-ods-navy">Weight override locked on the order.</strong>{' '}
              A warehouse admin unlocks it on the order page before it is split into parcels.
            </InlineNotice>
          </div>
        ) : null}
        {packing ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button
              variant="secondary"
              intent="create"
              appearance="solid"
              iconStart={Plus}
              disabled={add.pending || Boolean(o.override_locked_at)}
              onClick={() => add.run(() => addParcelAction(o.id, o.code))}
              data-testid="wh-multi-add"
            >
              {d.parcels.length === 0 ? 'Pack in parcels' : 'Add a parcel'}
            </Button>
            {d.parcels.length === 0 ? (
              <span className="text-ods-small text-ods-slate">Anything already scanned at the packing station becomes parcel 1.</span>
            ) : null}
          </div>
        ) : null}
        <div className="mt-2"><MsgLine msg={add.msg} testId="wh-multi-add-msg" /></div>
      </WhPanel>

      {d.parcels.map((p, i) => (
        <ParcelCard key={p.id} d={d} p={p} last={i === d.parcels.length - 1} />
      ))}

      {packing && d.parcels.length > 0 ? (
        <WhPanel testId="wh-multi-close">
          <Button
            intent="success"
            appearance="solid"
            iconStart={CircleCheck}
            disabled={fin.pending || Boolean(blocker)}
            disabledReason={blocker}
            className="min-h-[52px]"
            data-testid="wh-multi-close-submit"
            onClick={() => fin.run(() => closeOrderParcelsAction(o.id, o.code))}
          >
            Close the order ({d.parcels.length} parcels)
          </Button>
          <div className="mt-2"><MsgLine msg={fin.msg} testId="wh-multi-close-msg" /></div>
        </WhPanel>
      ) : null}
    </div>
  );
}

export function MultiParcelScreen({ d }: { d: MultiParcel }) {
  return (
    <HeldResults>
      <MultiParcelInner d={d} />
    </HeldResults>
  );
}
