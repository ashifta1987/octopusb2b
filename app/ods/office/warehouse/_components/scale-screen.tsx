'use client';
// ODS T9 · Warehouse OS Scale check screen (Part B floor — comfortable density layout).
import { useState } from 'react';
import { CircleCheck, CirclePause, Plus, Save, ShieldCheck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Checkbox } from '@octopus/ui/components/checkbox';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { saveBenchAction, scaleCheckAction } from '@/app/office/warehouse/w3b-actions';
import { fmtWh } from '@/lib/warehouse-inbound';
import { grams } from '@/lib/warehouse-orders';
import { benchState, checkPasses, type Bench, type ScaleStation } from '@/lib/warehouse-w3b';
import { InlineNotice } from '../../_components/sales-bits';
import { MsgLine, WhPanel, WhScrollRegion, WhStatus, useRun } from './wh-ods';

const digits = (s: string) => s.replace(/\D/g, '');
const upper = (s: string) => s.toUpperCase().replace(/\s+/g, '');

function CheckForm({ b, station }: { b: Bench; station: ScaleStation }) {
  const { pending, msg, run } = useRun();
  const [ref, setRef] = useState('');
  const [read, setRead] = useState('');
  const [note, setNote] = useState('');
  const needsSupervisor = b.status === 'locked' && b.last_check_ok === false && !station.can_unlock_failed;
  const preview = ref && read ? checkPasses(Number(ref), Number(read), b.check_tolerance_g) : null;

  return (
    <form
      className="grid grid-cols-1 items-end gap-3 sm:grid-cols-4"
      autoComplete="off"
      data-testid={`wh-scale-check-${b.code}`}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => scaleCheckAction({ benchId: b.id, referenceG: ref, readingG: read, note }), () => {
          setRead('');
          setNote('');
        });
      }}
    >
      <Field label="Reference weight (g)" id={`wh-ref-${b.id}`}>
        <Input inputMode="numeric" value={ref} onChange={(e) => setRef(digits(e.target.value))} className="min-h-[48px]" />
      </Field>
      <Field
        label="Scale shows (g)"
        id={`wh-read-${b.id}`}
        hint={
          preview === null
            ? `Allowed ± ${b.check_tolerance_g} g`
            : preview
              ? `Within ± ${b.check_tolerance_g} g`
              : `Outside ± ${b.check_tolerance_g} g — the bench will lock`
        }
      >
        <Input inputMode="numeric" value={read} onChange={(e) => setRead(digits(e.target.value))} className="min-h-[48px]" />
      </Field>
      <Field label="Note (optional)" id={`wh-note-${b.id}`}>
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. 1 kg class M1 weight" />
      </Field>
      <Button
        type="submit"
        variant="secondary"
        intent="verify"
        appearance="solid"
        iconStart={ShieldCheck}
        disabled={pending || !ref || !read || needsSupervisor}
        disabledReason={
          needsSupervisor ? 'This bench failed its last check; a supervisor runs the check that unlocks it.' : undefined
        }
        data-testid={`wh-scale-check-submit-${b.code}`}
        className="min-h-[48px]"
      >
        Record check
      </Button>
      <div className="sm:col-span-4"><MsgLine msg={msg} testId={`wh-scale-check-msg-${b.code}`} /></div>
    </form>
  );
}

function BenchSettings({ b, station }: { b: Bench; station: ScaleStation }) {
  const { pending, msg, run } = useRun();
  const [f, setF] = useState({
    name: b.name,
    maxG: b.max_g ? String(b.max_g) : '',
    tol: String(b.check_tolerance_g),
    every: b.check_every_hours ? String(b.check_every_hours) : '',
  });

  return (
    <details className="mt-2">
      <summary className="flex min-h-[44px] cursor-pointer items-center text-ods-body font-semibold text-ods-info underline underline-offset-2">
        Bench settings
      </summary>
      <form
        className="mt-2 grid grid-cols-1 items-end gap-3 sm:grid-cols-5"
        data-testid={`wh-bench-edit-${b.code}`}
        onSubmit={(e) => {
          e.preventDefault();
          run(() =>
            saveBenchAction({
              warehouse: station.warehouse_code,
              id: b.id,
              code: b.code,
              name: f.name,
              maxG: f.maxG,
              toleranceG: f.tol,
              everyHours: f.every,
              active: b.active,
            }),
          );
        }}
      >
        <Field label="Name" id={`wh-be-name-${b.id}`}>
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={80} />
        </Field>
        <Field label="Capacity (g)" id={`wh-be-cap-${b.id}`} hint="Empty = not set">
          <Input inputMode="numeric" value={f.maxG} onChange={(e) => setF({ ...f, maxG: digits(e.target.value) })} />
        </Field>
        <Field label="Check tolerance (g)" id={`wh-be-tol-${b.id}`}>
          <Input inputMode="numeric" value={f.tol} onChange={(e) => setF({ ...f, tol: digits(e.target.value) })} />
        </Field>
        <Field label="Check every (hours)" id={`wh-be-ev-${b.id}`} hint="Empty = no fixed interval">
          <Input inputMode="numeric" value={f.every} onChange={(e) => setF({ ...f, every: digits(e.target.value) })} />
        </Field>
        <Button type="submit" variant="secondary" intent="success" appearance="solid" iconStart={Save} disabled={pending}>Save</Button>
      </form>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Button
          variant="link"
          intent={b.active ? 'warning' : 'success'}
          appearance="outline"
          iconStart={b.active ? CirclePause : CircleCheck}
          disabled={pending}
          onClick={() =>
            run(() =>
              saveBenchAction({
                warehouse: station.warehouse_code,
                id: b.id,
                code: b.code,
                name: b.name,
                maxG: b.max_g ? String(b.max_g) : '',
                toleranceG: String(b.check_tolerance_g),
                everyHours: b.check_every_hours ? String(b.check_every_hours) : '',
                active: !b.active,
              }),
            )
          }
        >
          {b.active ? 'Stop using this bench' : 'Use this bench again'}
        </Button>
        <span className="text-ods-small text-ods-slate">
          Changing the tolerance, capacity or interval locks the bench until it passes again.
        </span>
      </div>
      <div className="mt-2"><MsgLine msg={msg} testId={`wh-bench-edit-msg-${b.code}`} /></div>
    </details>
  );
}

function BenchCard({ b, station }: { b: Bench; station: ScaleStation }) {
  const [label, tone] = benchState(b);

  return (
    <li className="flex flex-col gap-3 rounded-ods-card border border-ods-line bg-ods-surface p-4 shadow-ods-card" data-testid={`wh-bench-${b.code}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-ods-body font-semibold text-ods-navy">{b.code}</span>
        <span className="text-ods-body text-ods-text">{b.name}</span>
        <span className="ml-auto">
          <WhStatus tone={tone} testId={`wh-bench-state-${b.code}`}>{label}</WhStatus>
        </span>
      </div>

      <p className="m-0 text-ods-small text-ods-slate">
        Tolerance ± {b.check_tolerance_g} g{b.max_g ? ` · up to ${grams(b.max_g)}` : ''}
        {b.check_every_hours ? ` · check every ${b.check_every_hours} h` : ''}
        {b.last_pass_at ? ` · last passed ${fmtWh(b.last_pass_at)}` : ' · never passed'}
      </p>

      {b.active && b.status === 'locked' ? (
        <InlineNotice tone="danger" role="alert" testId={`wh-bench-locked-${b.code}`}>
          <strong className="text-ods-navy">Locked — nothing is weighed on this bench.</strong>{' '}
          {b.locked_reason ?? 'Run a calibration check.'}
        </InlineNotice>
      ) : null}

      {b.active && b.due ? (
        <InlineNotice tone="warning" role="status">
          <strong className="text-ods-navy">Check due.</strong> Weigh the reference weight before packing on this bench.
        </InlineNotice>
      ) : null}

      {b.active && station.can_check ? <CheckForm b={b} station={station} /> : null}

      {b.checks.length > 0 ? (
        <WhScrollRegion label={`Recent checks of ${b.code}`}>
          <table className="ds-tbl min-w-[520px]">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Reference</th>
                <th scope="col">Read</th>
                <th scope="col">Result</th>
                <th scope="col">By</th>
              </tr>
            </thead>
            <tbody>
              {b.checks.map((c, i) => (
                <tr key={i}>
                  <td>{fmtWh(c.at)}</td>
                  <td className="tabular-nums">{grams(c.reference_g)}</td>
                  <td className="tabular-nums">
                    {grams(c.reading_g)}{' '}
                    <span className="text-ods-small text-ods-slate">
                      ({c.reading_g - c.reference_g > 0 ? '+' : ''}{c.reading_g - c.reference_g} g)
                    </span>
                  </td>
                  <td>
                    <WhStatus tone={c.passed ? 'success' : 'danger'}>{c.passed ? 'Passed' : 'Failed'}</WhStatus>
                    {c.note ? <div className="mt-1 text-ods-small text-ods-slate">{c.note}</div> : null}
                  </td>
                  <td>{c.by_name ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </WhScrollRegion>
      ) : null}

      {station.can_manage ? <BenchSettings b={b} station={station} /> : null}
    </li>
  );
}

export function ScaleScreen({ station }: { station: ScaleStation }) {
  const add = useRun();
  const [f, setF] = useState({ code: '', name: '', maxG: '', tol: '', every: '' });
  const [showOld, setShowOld] = useState(false);
  const active = station.benches.filter((b) => b.active);
  const old = station.benches.filter((b) => !b.active);
  const locked = active.filter((b) => b.status === 'locked').length;

  return (
    <WhPanel
      title={station.name}
      subtitle={
        active.length === 0
          ? 'No bench yet. Until a bench is added, packing stations here weigh without one.'
          : `${active.length} bench${active.length === 1 ? '' : 'es'} in use${locked ? ` · ${locked} locked` : ''}. Every parcel here is weighed on a checked bench.`
      }
      testId={`wh-scale-${station.warehouse_code}`}
    >
      {active.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {active.map((b) => <BenchCard key={b.id} b={b} station={station} />)}
        </ul>
      ) : null}

      {old.length > 0 ? (
        <div className="mt-3">
          <Checkbox
            label={`Show benches not in use (${old.length})`}
            checked={showOld}
            onCheckedChange={setShowOld}
          />
          {showOld ? (
            <ul className="m-0 mt-2 flex list-none flex-col gap-3 p-0">
              {old.map((b) => <BenchCard key={b.id} b={b} station={station} />)}
            </ul>
          ) : null}
        </div>
      ) : null}

      {station.can_manage ? (
        <form
          className="mt-4 grid grid-cols-2 items-end gap-3 border-t border-ods-line pt-4 sm:grid-cols-6"
          data-testid="wh-bench-form"
          onSubmit={(e) => {
            e.preventDefault();
            add.run(
              () =>
                saveBenchAction({
                  warehouse: station.warehouse_code,
                  id: null,
                  code: f.code,
                  name: f.name,
                  maxG: f.maxG,
                  toleranceG: f.tol,
                  everyHours: f.every,
                  active: true,
                }),
              () => setF({ code: '', name: '', maxG: '', tol: '', every: '' }),
            );
          }}
        >
          <Field label="Bench code" id={`wh-badd-code-${station.warehouse_code}`}>
            <Input value={f.code} onChange={(e) => setF({ ...f, code: upper(e.target.value) })} placeholder="BENCH-1" />
          </Field>
          <div className="col-span-2 sm:col-span-2">
            <Field label="Name" id={`wh-badd-name-${station.warehouse_code}`}>
              <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={80} />
            </Field>
          </div>
          <Field label="Check tolerance (g)" id={`wh-badd-tol-${station.warehouse_code}`}>
            <Input inputMode="numeric" value={f.tol} onChange={(e) => setF({ ...f, tol: digits(e.target.value) })} />
          </Field>
          <Field label="Capacity (g)" id={`wh-badd-cap-${station.warehouse_code}`}>
            <Input inputMode="numeric" value={f.maxG} onChange={(e) => setF({ ...f, maxG: digits(e.target.value) })} />
          </Field>
          <Field label="Check every (h)" id={`wh-badd-ev-${station.warehouse_code}`}>
            <Input inputMode="numeric" value={f.every} onChange={(e) => setF({ ...f, every: digits(e.target.value) })} />
          </Field>
          <div className="col-span-2 flex flex-wrap items-center gap-3 sm:col-span-6">
            <Button type="submit" variant="secondary" intent="create" appearance="solid" iconStart={Plus} disabled={add.pending || !f.code || !f.name.trim() || !f.tol} data-testid="wh-bench-submit">
              Add bench
            </Button>
            <span className="text-ods-small text-ods-slate">A new bench is locked until it passes its first check.</span>
          </div>
          <div className="col-span-2 sm:col-span-6"><MsgLine msg={add.msg} testId="wh-bench-msg" /></div>
        </form>
      ) : (
        <p className="mt-3 mb-0 text-ods-small text-ods-slate">Supervisors and admins add benches and change their check settings.</p>
      )}
    </WhPanel>
  );
}
