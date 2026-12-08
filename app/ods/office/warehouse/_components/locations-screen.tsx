'use client';
// ODS T9 · Warehouse OS Locations admin screen (Part B).
import { useState, useTransition } from 'react';
import { CircleCheck, CirclePause, CirclePlus, CircleX, Pencil, Plus, RotateCcw, Save, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { saveLocationAction, setDefaultAction, setLocationStatusAction } from '@/app/office/warehouse/actions';
import { KeyValueList } from './wh-header-ods';
import { MsgLine, WhPanel, WhStatus, type Msg } from './wh-ods';

export type Location = {
  code: string;
  name: string;
  country: string;
  province: string | null;
  city: string;
  address: string | null;
  email: string | null;
  phone: string | null;
  hours: string | null;
  timezone: string;
  status: string;
  is_default: boolean;
  updated_at: string;
  units?: number;
};

const TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = {
  active: 'success',
  paused: 'warning',
  closed: 'danger',
  legacy: 'neutral',
};
const STATUS: Record<string, string> = { active: 'Active', paused: 'Paused', closed: 'Closed', legacy: 'Legacy' };

function LocationForm({ loc, onDone, run, pending }: {
  loc: Location | null;
  onDone: () => void;
  pending: boolean;
  run: (p: Promise<{ ok: boolean; message?: string; error?: string }>, after?: () => void) => void;
}) {
  return (
    <form
      className="grid grid-cols-1 gap-3 md:grid-cols-3"
      data-testid="wh-location-form"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        run(saveLocationAction(fd), onDone);
      }}
    >
      <Field label="Code" id="wh-loc-code" hint="e.g. GZ-01">
        <Input name="code" required defaultValue={loc?.code ?? ''} readOnly={Boolean(loc)} maxLength={7} />
      </Field>
      <Field label="Name" id="wh-loc-name">
        <Input name="name" required defaultValue={loc?.name ?? ''} />
      </Field>
      <Field label="City" id="wh-loc-city">
        <Input name="city" required defaultValue={loc?.city ?? ''} />
      </Field>
      <Field label="Province" id="wh-loc-prov">
        <Input name="province" defaultValue={loc?.province ?? ''} />
      </Field>
      <div className="md:col-span-2">
        <Field label="Street address" id="wh-loc-addr" hint="Shown to clients when they send stock">
          <Input name="address" defaultValue={loc?.address ?? ''} />
        </Field>
      </div>
      <Field label="Email" id="wh-loc-email">
        <Input name="email" type="email" defaultValue={loc?.email ?? ''} />
      </Field>
      <Field label="Phone" id="wh-loc-phone">
        <Input name="phone" defaultValue={loc?.phone ?? ''} />
      </Field>
      <Field label="Hours" id="wh-loc-hours" hint="e.g. Mon–Sat 08:00–18:00">
        <Input name="hours" defaultValue={loc?.hours ?? ''} />
      </Field>
      <Field label="Time zone" id="wh-loc-tz">
        <Input name="timezone" defaultValue={loc?.timezone ?? 'Asia/Shanghai'} />
      </Field>
      <div className="flex gap-2 md:col-span-3">
        <Button type="submit" intent={loc ? 'success' : 'create'} appearance="solid" iconStart={loc ? Save : CirclePlus} size="sm" disabled={pending} data-testid="wh-location-save">
          {loc ? 'Save changes' : 'Add location'}
        </Button>
        <Button variant="secondary" intent="secondary" appearance="outline" iconStart={X} size="sm" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

export function LocationsScreen({ rows }: { rows: Location[] }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const [editing, setEditing] = useState<Location | 'new' | null>(null);
  const [statusFor, setStatusFor] = useState<{ code: string; status: string } | null>(null);
  const [reason, setReason] = useState('');

  const run = (p: Promise<{ ok: boolean; message?: string; error?: string }>, after?: () => void) =>
    start(async () => {
      const r = await p;
      setMsg({ ok: r.ok, text: r.ok ? (r.message ?? 'Done.') : (r.error ?? 'Something went wrong.') });
      if (r.ok) after?.();
    });

  return (
    <div className="grid min-w-0 gap-5">
      <div>
        <Button intent="create" appearance="solid" iconStart={Plus} size="sm" onClick={() => setEditing('new')} data-testid="wh-location-new">
          Add location
        </Button>
      </div>

      {editing ? (
        <WhPanel title={editing === 'new' ? 'New location' : `Edit ${editing.name}`}>
          <LocationForm
            key={editing === 'new' ? 'new' : editing.code}
            loc={editing === 'new' ? null : editing}
            onDone={() => setEditing(null)}
            run={run}
            pending={pending}
          />
        </WhPanel>
      ) : null}

      <MsgLine msg={msg} testId="wh-locations-msg" />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {rows.map((l) => (
          <WhPanel
            key={l.code}
            testId={`wh-location-${l.code}`}
            title={
              <>
                {l.name} <span className="font-mono text-ods-small text-ods-slate">{l.code}</span>
              </>
            }
            actions={
              <div className="flex items-center gap-2">
                <WhStatus tone={TONE[l.status] ?? 'neutral'}>{STATUS[l.status] ?? l.status}</WhStatus>
                {l.is_default ? <WhStatus tone="info">Default</WhStatus> : null}
              </div>
            }
          >
            <KeyValueList
              rows={[
                { label: 'City', value: `${l.city}${l.province ? `, ${l.province}` : ''}` },
                { label: 'Address', value: l.address ?? 'Not set yet' },
                { label: 'Contact', value: [l.email, l.phone].filter(Boolean).join(' · ') || '—' },
                { label: 'Hours', value: l.hours ?? 'Not set yet' },
                { label: 'Stock', value: `${(l.units ?? 0).toLocaleString('en-US')} units` },
              ]}
            />

            {l.status !== 'closed' ? (
              <div className="mt-3 flex flex-wrap items-start gap-2">
                {l.status !== 'legacy' ? (
                  <Button variant="secondary" intent="edit" appearance="soft" iconStart={Pencil} size="sm" onClick={() => setEditing(l)}>
                    Edit
                  </Button>
                ) : null}
                {l.status === 'active' && !l.is_default ? (
                  <Button variant="secondary" intent="success" appearance="soft" iconStart={CircleCheck} size="sm" disabled={pending} onClick={() => run(setDefaultAction(l.code))}>
                    Make default
                  </Button>
                ) : null}
                {l.status === 'paused' ? (
                  <Button variant="secondary" intent="edit" appearance="soft" iconStart={RotateCcw} size="sm" disabled={pending} onClick={() => run(setLocationStatusAction(l.code, 'active', ''))}>
                    Re-open
                  </Button>
                ) : null}
                {!l.is_default && l.status !== 'legacy' ? (
                  statusFor?.code === l.code ? (
                    <form
                      className="flex w-full flex-wrap items-end gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        run(setLocationStatusAction(l.code, statusFor.status, reason), () => setStatusFor(null));
                      }}
                    >
                      <Field label={`Why ${statusFor.status === 'paused' ? 'pause' : 'close'} ${l.name}?`} id={`wh-loc-rsn-${l.code}`}>
                        <Input value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus />
                      </Field>
                      <Button
                        type="submit"
                        variant="danger"
                        intent={statusFor.status === 'paused' ? 'warning' : 'destructive'}
                        appearance="solid"
                        iconStart={statusFor.status === 'paused' ? CirclePause : CircleX}
                        size="sm"
                        disabled={pending || !reason.trim()}
                        disabledReason={!reason.trim() ? 'Enter a reason' : undefined}
                      >
                        {statusFor.status === 'paused' ? 'Pause' : 'Close'}
                      </Button>
                      <Button variant="link" intent="secondary" appearance="outline" iconStart={X} size="sm" onClick={() => setStatusFor(null)}>Cancel</Button>
                    </form>
                  ) : (
                    <>
                      {l.status === 'active' ? (
                        <Button
                          variant="secondary"
                          intent="warning"
                          appearance="soft"
                          iconStart={CirclePause}
                          size="sm"
                          onClick={() => {
                            setStatusFor({ code: l.code, status: 'paused' });
                            setReason('');
                          }}
                        >
                          Pause
                        </Button>
                      ) : null}
                      <Button
                        variant="secondary"
                        intent="destructive"
                        appearance="soft"
                        iconStart={CircleX}
                        size="sm"
                        disabled={(l.units ?? 0) > 0}
                        disabledReason={(l.units ?? 0) > 0 ? 'Move the stock out first' : undefined}
                        onClick={() => {
                          setStatusFor({ code: l.code, status: 'closed' });
                          setReason('');
                        }}
                      >
                        Close
                      </Button>
                    </>
                  )
                ) : null}
                {l.is_default ? (
                  <span className="self-center text-ods-small text-ods-slate">
                    The default warehouse can’t be paused or closed. Make another one the default first.
                  </span>
                ) : null}
              </div>
            ) : null}
          </WhPanel>
        ))}
      </div>
    </div>
  );
}
