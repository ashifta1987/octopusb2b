'use client';
// ODS T9 · Warehouse OS Packing station screen (Part B floor — comfortable density layout).
import { useRouter } from 'next/navigation';
import { useState, useTransition, type ReactNode } from 'react';
import { CircleCheck, CircleMinus, CirclePause, CirclePlus, Plus, Save } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import {
  addEvidenceAction,
  closeParcelAction,
  overrideAction,
  packScanAction,
  saveBoxAction,
  saveSettingsAction,
  setBoxAction,
  setMyPinAction,
} from '@/app/office/warehouse/order-actions';
import { recordMaterialAction, voidMaterialAction, weighOnBenchAction } from '@/app/office/warehouse/w3b-actions';
import { fmtWh } from '@/lib/warehouse-inbound';
import {
  EVIDENCE_KINDS,
  EVIDENCE_LABEL,
  EVIDENCE_MAX_BYTES,
  evidencePath,
  grams,
  type EvidenceKind,
  type OrderDetail,
  type PackBoard,
  type Station,
} from '@/lib/warehouse-orders';
import { USE_SOURCE_LABEL, benchOptionText, benchUsable, firstUsableBench, qtyText, type PackExtras } from '@/lib/warehouse-w3b';
import { InlineNotice } from '../../_components/sales-bits';
import { DgBadge, EvidenceGallery, OrderStatusBadge, WhInlineLink } from './wh-header-ods';
import { MsgLine, WhPanel, WhStatus, useRun, type Msg } from './wh-ods';

const upper = (s: string) => s.toUpperCase().replace(/\s+/g, '');
const digits = (s: string) => s.replace(/\D/g, '');

function Step({ n, title, done, children, testId }: {
  n: number; title: string; done: boolean; children: ReactNode; testId: string;
}) {
  return (
    <WhPanel
      testId={testId}
      title={
        <span className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`inline-flex size-7 items-center justify-center rounded-full text-ods-small font-bold ${
              done ? 'bg-ods-success text-white' : 'border-2 border-ods-line-strong text-ods-slate'
            }`}
          >
            {n}
          </span>
          <span>{title}</span>
        </span>
      }
      actions={done ? <WhStatus tone="success">Done</WhStatus> : undefined}
    >
      {children}
    </WhPanel>
  );
}

function PhotoInput({ d, kind }: { d: OrderDetail; kind: EvidenceKind }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const has = d.evidence.some((e) => e.kind === kind);
  const id = `wh-photo-input-${kind}`;

  return (
    <div className="flex flex-col gap-2 rounded-ods-card border border-ods-line bg-ods-canvas p-3" data-testid={`wh-photo-step-${kind}`}>
      <div className="flex items-center gap-2">
        <strong className="text-ods-body text-ods-navy">{EVIDENCE_LABEL[kind]}</strong>
        {has ? <WhStatus tone="success">Saved</WhStatus> : null}
      </div>
      <label htmlFor={id} className="text-ods-small text-ods-slate">
        {has ? 'Add another photo' : 'Take or choose a photo'}
      </label>
      <input
        id={id}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        disabled={pending}
        data-testid={`wh-photo-file-${kind}`}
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
            const r = await addEvidenceAction(d.order.id, d.order.code, kind, path);
            setMsg({ ok: r.ok, text: r.ok ? (r.message ?? 'Saved.') : (r.error ?? 'Something went wrong.') });
            if (r.ok) router.refresh();
          });
        }}
      />
      {pending ? <p className="m-0 text-ods-small text-ods-slate" role="status">Uploading…</p> : null}
      <MsgLine msg={msg} testId={`wh-photo-msg-${kind}`} />
    </div>
  );
}

function Materials({ d, x }: { d: OrderDetail; x: PackExtras }) {
  const { pending, msg, run } = useRun();
  const [mat, setMat] = useState('');
  const [qty, setQty] = useState('1');
  const open = ['picked', 'packing'].includes(d.order.status);
  const extra = x.materials.filter((m) => !m.box_id);
  if (!x.usage.length && (!open || !extra.length)) return null;

  return (
    <WhPanel
      title="Packaging used"
      subtitle="Charged to the client by use. The box and the battery mark are taken from stock when the parcel closes (when they are stocked)."
      testId="wh-pack-materials"
    >
      {x.usage.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-ods-body">
          {x.usage.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-2" data-testid={`wh-pack-use-${u.material}`}>
              <span className="font-mono font-semibold text-ods-navy">{u.material}</span>
              <span>{qtyText(u.qty, u.unit)}</span>
              <span className="text-ods-slate">{USE_SOURCE_LABEL[u.source] ?? u.source}</span>
              {u.voided ? <WhStatus tone="neutral">Taken back</WhStatus> : null}
              {open && u.source === 'manual' && !u.voided ? (
                <Button variant="link" intent="destructive" appearance="soft" iconStart={CircleMinus} size="sm" disabled={pending} onClick={() => run(() => voidMaterialAction(u.id, d.order.code, 'Not used'))}>
                  Take back
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {open && extra.length > 0 ? (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => recordMaterialAction({ orderId: d.order.id, code: d.order.code, parcelId: null, materialId: mat, qty: Number(qty) }), () => setQty('1'));
          }}
        >
          <div className="min-w-[200px] flex-1">
            <Field label="Extra material (tape, filler …)" id="wh-pack-mat">
              <Select value={mat} onChange={(e) => setMat(e.target.value)}>
                <option value="">Choose</option>
                {extra.map((m) => (
                  <option key={m.id} value={m.id}>{m.name} ({m.code}) · {m.on_hand} left</option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="w-[110px]">
            <Field label="How many" id="wh-pack-mat-qty">
              <Input inputMode="numeric" value={qty} onChange={(e) => setQty(digits(e.target.value))} />
            </Field>
          </div>
          <Button type="submit" variant="secondary" intent="create" appearance="solid" iconStart={Plus} disabled={pending || !mat || !qty} data-testid="wh-pack-mat-submit">
            Record
          </Button>
        </form>
      ) : null}
      <div className="mt-2"><MsgLine msg={msg} testId="wh-pack-mat-msg" /></div>
    </WhPanel>
  );
}

function PackOrder({ d, x }: { d: OrderDetail; x: PackExtras | null }) {
  const o = d.order;
  const scan = useRun();
  const box = useRun();
  const weigh = useRun();
  const ovr = useRun();
  const close = useRun();
  const [code, setCode] = useState('');
  const [boxId, setBoxId] = useState(o.box?.id ?? '');
  const [g, setG] = useState(o.measured_weight_g ? String(o.measured_weight_g) : '');
  const benches = x?.benches ?? [];
  const [bench, setBench] = useState(firstUsableBench(benches) ?? '');
  const benchMissing = Boolean(x?.bench_required) && !bench;
  const [sup, setSup] = useState('');
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [mark, setMark] = useState(o.battery_mark);

  const open = ['picked', 'packing'].includes(o.status);
  const allScanned = d.lines.every((l) => l.packed >= l.picked) && d.lines.some((l) => l.picked > 0);
  const photosDone = EVIDENCE_KINDS.every((k) => d.evidence.some((e) => e.kind === k));
  const diff = o.expected_weight_g != null && o.measured_weight_g != null ? o.measured_weight_g - o.expected_weight_g : null;
  const within = diff != null && o.tolerance_g != null ? Math.abs(diff) <= o.tolerance_g : null;
  const overridden = o.override_by_name != null && o.override_weight_g === o.measured_weight_g;
  const needsOverride = o.measured_weight_g != null && within !== true && !overridden;
  const weightOk = o.measured_weight_g != null && (within === true || overridden);

  const why = !open
    ? `This order is ${o.status}`
    : !allScanned
      ? 'Scan every item first'
      : !o.box
        ? 'Choose the box'
        : !photosDone
          ? 'Add the contents, sealed and scale photos'
          : o.measured_weight_g == null
            ? 'Weigh the parcel'
            : !weightOk
              ? 'Weight outside tolerance: a supervisor approves with a PIN'
              : o.has_dangerous_goods && !mark
                ? 'Apply the battery mark and tick it'
                : overridden && within !== true && o.override_by_id === d.me
                  ? 'You approved this weight; another person closes the parcel'
                  : undefined;

  if (!d.can_pack) {
    return (
      <InlineNotice tone="info" role="status">
        <strong className="text-ods-navy">Packers, supervisors and admins of this warehouse pack.</strong>{' '}
        You can see the order on its <WhInlineLink href={`/office/warehouse/orders/${o.code}`}>detail page</WhInlineLink>.
      </InlineNotice>
    );
  }

  if (open && x && x.parcels > 0) {
    return (
      <InlineNotice tone="info" role="status" testId="wh-pack-multi">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong className="block text-ods-navy">{o.code} is packed in {x.parcels} parcels</strong>
            <span>Items, boxes, photos and weights are recorded per parcel there.</span>
          </div>
          <WhInlineLink href={`/office/warehouse/multi-parcel?order=${o.code}`}>Open multi-parcel packing</WhInlineLink>
        </div>
      </InlineNotice>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="wh-pack-order">
      <WhPanel
        title={<span className="font-mono">{o.code}</span>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <OrderStatusBadge status={o.status} testId="wh-pack-status" />
            <DgBadge kinds={o.dg_kinds} />
          </div>
        }
      >
        <p className="m-0 text-ods-body text-ods-text">
          {o.owner} · {o.ship_name} · {o.ship_country}{o.store_order ? ` · ${o.store_order}` : ''}
        </p>
        {o.status === 'packed' ? (
          <div className="mt-3">
            <InlineNotice tone="success" role="status">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span><strong className="text-ods-navy">Packed.</strong> Closed at {fmtWh(o.packed_at)}.</span>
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
        {open ? (
          <p className="mt-3 mb-0 text-ods-small text-ods-slate">
            Needs more than one box?{' '}
            <WhInlineLink href={`/office/warehouse/multi-parcel?order=${o.code}`} testId="wh-pack-to-multi">
              Pack it in several parcels
            </WhInlineLink>
          </p>
        ) : null}
      </WhPanel>

      <Step n={1} title="Scan every item" done={allScanned} testId="wh-pack-step-scan">
        {open ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (code) scan.run(() => packScanAction(o.id, o.code, code), () => setCode(''));
            }}
          >
            <div className="min-w-[220px] flex-1">
              <Field label="Scan product (SKU or barcode)" id="wh-pack-scan">
                <Input
                  value={code}
                  onChange={(e) => setCode(upper(e.target.value))}
                  autoComplete="off"
                  autoCapitalize="characters"
                  className="min-h-[48px] text-[18px] font-mono"
                />
              </Field>
            </div>
            <Button type="submit" intent="create" appearance="solid" iconStart={Plus} disabled={scan.pending || !code} data-testid="wh-pack-scan-submit" className="min-h-[48px]">
              Scan
            </Button>
          </form>
        ) : null}
        <ul className="mt-3 mb-0 flex list-none flex-col gap-1.5 p-0">
          {d.lines.filter((l) => l.picked > 0).map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2 text-ods-body" data-testid={`wh-pack-line-${l.sku}`}>
              <span className="font-mono font-semibold text-ods-navy">{l.sku}</span>
              <span>{l.name}</span>
              <span className="ml-auto">
                <WhStatus tone={l.packed >= l.picked ? 'success' : 'info'}>{l.packed} of {l.picked}</WhStatus>
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-2"><MsgLine msg={scan.msg} testId="wh-pack-scan-msg" /></div>
      </Step>

      <Step n={2} title="Box" done={Boolean(o.box)} testId="wh-pack-step-box">
        {d.boxes.length === 0 ? (
          <InlineNotice tone="warning" role="status">
            <strong className="text-ods-navy">No boxes set up for this warehouse.</strong>{' '}
            A supervisor adds the boxes and their empty weight under Station settings below.
          </InlineNotice>
        ) : (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              box.run(() => setBoxAction(o.id, o.code, boxId));
            }}
          >
            <div className="min-w-[220px] flex-1">
              <Field label="Box or mailer" id={`wh-pack-box-${o.id}`}>
                <Select value={boxId} onChange={(e) => setBoxId(e.target.value)} disabled={!open}>
                  <option value="">Choose a box</option>
                  {d.boxes.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code}) · empty {b.tare_g} g{b.length_mm ? ` · ${b.length_mm}×${b.width_mm}×${b.height_mm} mm` : ''}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <Button
              type="submit"
              variant="secondary"
              intent="success"
              appearance="solid"
              iconStart={CircleCheck}
              disabled={box.pending || !open || !boxId || boxId === o.box?.id}
              data-testid="wh-pack-box-submit"
            >
              Use this box
            </Button>
          </form>
        )}
        {o.box ? (
          <p className="mt-2 mb-0 text-ods-body text-ods-text" data-testid="wh-pack-expected">
            Expected {o.expected_weight_g == null ? 'unknown (a product has no weight)' : `${grams(o.expected_weight_g)} ± ${o.tolerance_g} g`}
          </p>
        ) : null}
        <div className="mt-2"><MsgLine msg={box.msg} testId="wh-pack-box-msg" /></div>
      </Step>

      <Step n={3} title="Photos" done={photosDone} testId="wh-pack-step-photos">
        {open ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {EVIDENCE_KINDS.map((k) => <PhotoInput key={k} d={d} kind={k} />)}
          </div>
        ) : null}
        <div className="mt-3"><EvidenceGallery items={d.evidence} /></div>
      </Step>

      <Step n={4} title="Weigh" done={weightOk} testId="wh-pack-step-weigh">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            weigh.run(() => weighOnBenchAction(o.id, o.code, bench || null, Number(g)));
          }}
        >
          {benches.length > 0 ? (
            <div className="min-w-[220px]">
              <Field label="Scale bench" id="wh-pack-bench">
                <Select value={bench} onChange={(e) => setBench(e.target.value)} disabled={!open}>
                  <option value="">Choose the bench</option>
                  {benches.map((b) => (
                    <option key={b.id} value={b.id} disabled={!benchUsable(b)}>
                      {benchOptionText(b)}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          ) : null}
          <Field
            label="Scale reading (grams)"
            id={`wh-pack-scale-g-${o.id}`}
            hint={!o.box ? 'Choose the box first' : undefined}
          >
            <Input
              inputMode="numeric"
              pattern="[0-9]*"
              value={g}
              onChange={(e) => setG(digits(e.target.value))}
              disabled={!open || !o.box}
              className="min-h-[48px] text-[18px]"
            />
          </Field>
          <Button
            type="submit"
            variant="secondary"
            intent="success"
            appearance="solid"
            iconStart={Save}
            disabled={weigh.pending || !open || !o.box || !g || benchMissing}
            disabledReason={
              benchMissing
                ? benches.some(benchUsable)
                  ? 'Choose the scale bench'
                  : 'No checked bench — run the scale check first'
                : undefined
            }
            data-testid="wh-pack-weigh-submit"
            className="min-h-[48px]"
          >
            Save weight
          </Button>
        </form>

        {open && x?.bench_required && !benches.some(benchUsable) ? (
          <div className="mt-3">
            <InlineNotice tone="danger" role="alert" testId="wh-pack-no-bench">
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

        {o.measured_weight_g != null ? (
          <p className="mt-3 mb-0 flex flex-wrap items-center gap-2 text-ods-body" data-testid="wh-pack-weight-result">
            <span>
              Measured {grams(o.measured_weight_g)}{x?.weighed_bench ? ` on ${x.weighed_bench}` : ''}
            </span>
            {within === true ? <WhStatus tone="success">Inside tolerance</WhStatus> : null}
            {within === false ? <WhStatus tone="danger">{diff! > 0 ? '+' : ''}{diff} g · outside ± {o.tolerance_g} g</WhStatus> : null}
            {within === null ? <WhStatus tone="warning">Expected weight unknown</WhStatus> : null}
            {overridden ? <WhStatus tone="success">Approved by {o.override_by_name}</WhStatus> : null}
          </p>
        ) : null}
        <div className="mt-2"><MsgLine msg={weigh.msg} testId="wh-pack-weigh-msg" /></div>

        {open && needsOverride ? (
          <div className="mt-4 flex flex-col gap-3 border-t border-ods-line pt-3" data-testid="wh-override">
            {o.override_locked_at ? (
              <InlineNotice tone="danger" role="alert" testId="wh-override-locked">
                <strong className="text-ods-navy">Override locked.</strong>{' '}
                Three wrong PINs. A warehouse admin unlocks it on the{' '}
                <WhInlineLink href={`/office/warehouse/orders/${o.code}`}>order page</WhInlineLink>.
              </InlineNotice>
            ) : d.supervisors.length === 0 ? (
              <InlineNotice tone="warning" role="status" testId="wh-override-no-supervisor">
                <strong className="text-ods-navy">No supervisor can approve this parcel.</strong>{' '}
                Two people: the supervisor who approves must not be the person who packed or weighed this parcel. Ask another supervisor (with a PIN set under Station settings), or let another packer re-weigh it.
              </InlineNotice>
            ) : (
              <form
                className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3"
                autoComplete="off"
                onSubmit={(e) => {
                  e.preventDefault();
                  ovr.run(() => overrideAction({ orderId: o.id, code: o.code, supervisorId: sup, pin, reason }), () => {
                    setPin('');
                    setReason('');
                  });
                  setPin('');
                }}
              >
                <Field label="Supervisor" id={`wh-ovr-sup-${o.id}`}>
                  <Select value={sup} onChange={(e) => setSup(e.target.value)}>
                    <option value="">Choose</option>
                    {d.supervisors.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Supervisor PIN" id={`wh-ovr-pin-${o.id}`}>
                  <Input
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    value={pin}
                    onChange={(e) => setPin(digits(e.target.value).slice(0, 8))}
                  />
                </Field>
                <Field label="Reason" id={`wh-ovr-reason-${o.id}`}>
                  <Input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    maxLength={300}
                    placeholder="e.g. heavier protective box"
                  />
                </Field>
                <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
                  <Button
                    type="submit"
                    variant="secondary"
                    intent="success"
                    appearance="solid"
                    iconStart={CircleCheck}
                    disabled={ovr.pending || !sup || pin.length < 4 || reason.trim().length < 3}
                    data-testid="wh-override-submit"
                  >
                    Approve weight
                  </Button>
                  <span className="text-ods-small text-ods-slate" data-testid="wh-override-left">
                    {3 - o.override_attempts} attempt(s) left · packers, and whoever packed or weighed this parcel, cannot approve
                  </span>
                </div>
              </form>
            )}
            <MsgLine msg={ovr.msg} testId="wh-override-msg" />
          </div>
        ) : null}
      </Step>

      {o.has_dangerous_goods ? (
        <Step n={5} title="Battery mark" done={mark} testId="wh-pack-step-dg">
          <Checkbox
            label="Battery / dangerous goods mark is on the box"
            description={`This parcel carries: ${o.dg_kinds.join(', ')}`}
            checked={mark}
            disabled={!open}
            onCheckedChange={setMark}
            data-testid="wh-pack-dg-mark"
          />
        </Step>
      ) : null}

      {x ? <Materials d={d} x={x} /> : null}

      <WhPanel testId="wh-pack-close">
        <Button
          intent="success"
          appearance="solid"
          iconStart={CircleCheck}
          disabled={close.pending || Boolean(why)}
          disabledReason={why}
          className="min-h-[52px]"
          data-testid="wh-pack-close-submit"
          onClick={() => close.run(() => closeParcelAction(o.id, o.code, mark))}
        >
          Close parcel
        </Button>
        <div className="mt-2"><MsgLine msg={close.msg} testId="wh-pack-close-msg" /></div>
      </WhPanel>
    </div>
  );
}

function MyPin() {
  const { pending, msg, run } = useRun();
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');

  return (
    <form
      className="flex flex-wrap items-end gap-3"
      autoComplete="off"
      data-testid="wh-pin-form"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setMyPinAction(pin, again), () => {
          setPin('');
          setAgain('');
        });
      }}
    >
      <Field label="New PIN (4–8 digits)" id="wh-pin-new">
        <Input
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          value={pin}
          onChange={(e) => setPin(digits(e.target.value).slice(0, 8))}
        />
      </Field>
      <Field label="Repeat PIN" id="wh-pin-repeat">
        <Input
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          value={again}
          onChange={(e) => setAgain(digits(e.target.value).slice(0, 8))}
        />
      </Field>
      <Button type="submit" variant="secondary" intent="success" appearance="solid" iconStart={Save} disabled={pending || pin.length < 4 || pin !== again} data-testid="wh-pin-submit">
        Save my PIN
      </Button>
      <div className="w-full"><MsgLine msg={msg} testId="wh-pin-msg" /></div>
    </form>
  );
}

function StationSettings({ s }: { s: Station }) {
  const set = useRun();
  const bx = useRun();
  const [tolG, setTolG] = useState(String(s.tolerance_g));
  const [tolPct, setTolPct] = useState(String(s.tolerance_pct));
  const [days, setDays] = useState(String(s.retention_days));
  const [f, setF] = useState({ code: '', name: '', l: '', w: '', h: '', tare: '' });

  return (
    <WhPanel title={`${s.name} station`} testId={`wh-station-${s.warehouse_code}`}>
      {s.can_settings ? (
        <form
          className="grid grid-cols-1 items-end gap-3 sm:grid-cols-4"
          data-testid="wh-settings-form"
          onSubmit={(e) => {
            e.preventDefault();
            set.run(() =>
              saveSettingsAction({
                warehouse: s.warehouse_code,
                toleranceG: Number(tolG),
                tolerancePct: Number(tolPct),
                retentionDays: Number(days),
              }),
            );
          }}
        >
          <Field label="Tolerance (grams)" id={`wh-tol-g-${s.warehouse_code}`}>
            <Input inputMode="numeric" value={tolG} onChange={(e) => setTolG(digits(e.target.value))} />
          </Field>
          <Field label="Tolerance (%)" id={`wh-tol-pct-${s.warehouse_code}`}>
            <Input inputMode="decimal" value={tolPct} onChange={(e) => setTolPct(e.target.value.replace(/[^0-9.]/g, ''))} />
          </Field>
          <Field label="Keep photos (days)" id={`wh-ret-days-${s.warehouse_code}`}>
            <Input inputMode="numeric" value={days} onChange={(e) => setDays(digits(e.target.value))} />
          </Field>
          <Button type="submit" variant="secondary" intent="success" appearance="solid" iconStart={Save} disabled={set.pending} data-testid="wh-settings-submit">
            Save settings
          </Button>
          <div className="sm:col-span-4"><MsgLine msg={set.msg} testId="wh-settings-msg" /></div>
        </form>
      ) : (
        <p className="m-0 text-ods-body text-ods-slate" data-testid="wh-settings-readonly">
          Tolerance: {s.tolerance_g} g or {s.tolerance_pct} %, whichever is larger · photos kept {s.retention_days} days. A warehouse admin changes these.
        </p>
      )}

      <h3 className="mt-4 mb-2 text-ods-body font-bold text-ods-navy">Boxes</h3>
      {s.boxes.length === 0 ? (
        <p className="m-0 text-ods-small text-ods-slate">No boxes yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {s.boxes.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-2 text-ods-body" data-testid={`wh-box-${b.code}`}>
              <span className="font-mono font-semibold text-ods-navy">{b.code}</span>
              <span>{b.name}</span>
              <span className="text-ods-slate">
                empty {b.tare_g} g{b.length_mm ? ` · ${b.length_mm}×${b.width_mm}×${b.height_mm} mm` : ''}
              </span>
              {!b.active ? <WhStatus tone="neutral">Not in use</WhStatus> : null}
              {s.can_boxes ? (
                <Button
                  variant="link"
                  intent={b.active ? 'warning' : 'success'}
                  appearance="soft"
                  iconStart={b.active ? CirclePause : CircleCheck}
                  size="sm"
                  disabled={bx.pending}
                  onClick={() =>
                    bx.run(() =>
                      saveBoxAction({
                        warehouse: s.warehouse_code,
                        id: b.id,
                        code: b.code,
                        name: b.name,
                        lengthMm: b.length_mm ? String(b.length_mm) : '',
                        widthMm: b.width_mm ? String(b.width_mm) : '',
                        heightMm: b.height_mm ? String(b.height_mm) : '',
                        tareG: String(b.tare_g),
                        active: !b.active,
                      }),
                    )
                  }
                >
                  {b.active ? 'Stop using' : 'Use again'}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {s.can_boxes ? (
        <form
          className="mt-3 grid grid-cols-2 items-end gap-3 sm:grid-cols-6"
          data-testid="wh-box-form"
          onSubmit={(e) => {
            e.preventDefault();
            bx.run(
              () =>
                saveBoxAction({
                  warehouse: s.warehouse_code,
                  id: null,
                  code: f.code,
                  name: f.name,
                  lengthMm: f.l,
                  widthMm: f.w,
                  heightMm: f.h,
                  tareG: f.tare,
                  active: true,
                }),
              () => setF({ code: '', name: '', l: '', w: '', h: '', tare: '' }),
            );
          }}
        >
          <Field label="Code" id={`wh-bx-code-${s.warehouse_code}`}>
            <Input value={f.code} onChange={(e) => setF({ ...f, code: upper(e.target.value) })} placeholder="BOX-S" />
          </Field>
          <div className="col-span-2 sm:col-span-1">
            <Field label="Name" id={`wh-bx-name-${s.warehouse_code}`}>
              <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </Field>
          </div>
          <Field label="Length (mm)" id={`wh-bx-l-${s.warehouse_code}`}>
            <Input inputMode="numeric" value={f.l} onChange={(e) => setF({ ...f, l: digits(e.target.value) })} />
          </Field>
          <Field label="Width (mm)" id={`wh-bx-w-${s.warehouse_code}`}>
            <Input inputMode="numeric" value={f.w} onChange={(e) => setF({ ...f, w: digits(e.target.value) })} />
          </Field>
          <Field label="Height (mm)" id={`wh-bx-h-${s.warehouse_code}`}>
            <Input inputMode="numeric" value={f.h} onChange={(e) => setF({ ...f, h: digits(e.target.value) })} />
          </Field>
          <Field label="Empty weight (g)" id={`wh-bx-tare-${s.warehouse_code}`}>
            <Input inputMode="numeric" value={f.tare} onChange={(e) => setF({ ...f, tare: digits(e.target.value) })} />
          </Field>
          <div className="col-span-2 sm:col-span-6">
            <Button type="submit" variant="secondary" intent="create" appearance="solid" iconStart={CirclePlus} disabled={bx.pending || !f.code || !f.name.trim() || !f.tare} data-testid="wh-box-submit">
              Add box
            </Button>
          </div>
        </form>
      ) : null}
      <div className="mt-2"><MsgLine msg={bx.msg} testId="wh-box-msg" /></div>
    </WhPanel>
  );
}

export function PackScreen({ board, detail, extras = null }: {
  board: PackBoard; detail: OrderDetail | null; extras?: PackExtras | null;
}) {
  return (
    <div className="grid min-w-0 gap-5">
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[280px_1fr]">
        <WhPanel title="Ready to pack" testId="wh-pack-queue">
          {board.queue.length === 0 ? (
            <p className="m-0 text-ods-small text-ods-slate">Nothing to pack. Orders appear once they are fully picked.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {board.queue.map((o) => {
                const active = detail?.order.code === o.code;
                return (
                  <li key={o.id}>
                    <a
                      href={`/office/warehouse/pack?order=${o.code}`}
                      aria-current={active ? 'page' : undefined}
                      data-testid={`wh-pack-open-${o.code}`}
                      className={`block min-h-[44px] rounded-ods-card border p-3 text-ods-navy no-underline transition-colors ${
                        active ? 'border-ods-blue bg-ods-blue-tint' : 'border-ods-line bg-ods-surface hover:bg-ods-canvas'
                      }`}
                    >
                      <span className="font-mono font-semibold">{o.code}</span>{' '}
                      <span className="text-ods-small text-ods-slate">
                        · {o.picked} unit(s){o.has_dangerous_goods ? ' · DG' : ''}
                      </span>
                      <span className="block text-ods-small text-ods-slate">{o.owner}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </WhPanel>

        {detail ? (
          <PackOrder d={detail} x={extras} />
        ) : (
          <div data-testid="wh-pack-none">
            <WhPanel>
              <EmptyState
                title="Choose an order"
                description="Pick an order from the list, or scan its WO number on the order page."
                headingLevel={2}
              />
            </WhPanel>
          </div>
        )}
      </div>

      <section aria-labelledby="wh-station-settings" className="flex flex-col gap-4">
        <h2 id="wh-station-settings" className="m-0 text-ods-h2 font-bold text-ods-navy">Station settings</h2>
        {board.can_set_pin ? (
          <WhPanel
            title="My override PIN"
            subtitle={
              board.my_pin_locked
                ? 'Your PIN is locked after too many wrong tries. Set a new one.'
                : board.my_pin_set
                  ? 'Your PIN is set. You can change it here.'
                  : 'Set your PIN to approve weight differences at the station.'
            }
            testId="wh-my-pin"
          >
            <MyPin />
          </WhPanel>
        ) : null}
        {board.stations.map((s) => <StationSettings key={s.warehouse_code} s={s} />)}
      </section>
    </div>
  );
}
