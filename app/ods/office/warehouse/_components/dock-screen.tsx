'use client';
// ODS T9 · Warehouse OS Dock appointments screen (Part B floor — comfortable density layout).
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { ArrowLeft, ArrowRight, CircleCheck, CirclePlus, Link2, Play, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select } from '@octopus/ui/components/input';
import { bookSlotAction, cancelSlotAction, slotLinkAsnAction, slotStepAction, type InResult } from '@/app/office/warehouse/inbound-actions';
import { SLOT_STATUS, fmtDay, loadText } from '@/lib/warehouse-inbound';
import { WhInlineLink } from './wh-header-ods';
import { MsgLine, WhPanel, WhStatus, type Msg } from './wh-ods';

export type DockSlot = {
  id: string;
  warehouse_code: string;
  dock: string;
  starts_at: string;
  ends_at: string;
  start_local: string;
  end_local: string;
  status: string;
  load_note: string | null;
  asn_id: string | null;
  asn_code: string | null;
  asn_status: string | null;
  owner: string | null;
  cartons: number | null;
  pallets: number | null;
  can_act: boolean;
};

export type OpenAsn = {
  id: string;
  code: string;
  warehouse_code: string;
  expected_date: string;
  owner: string;
  cartons: number | null;
  pallets: number | null;
};

export type DockBoard = { day: string; slots: DockSlot[]; open_asns: OpenAsn[]; docks: string[] };

const shiftDay = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

function useDockRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const run = (p: () => Promise<InResult>, after?: () => void) =>
    start(async () => {
      const r = await p();
      setMsg({ ok: r.ok, text: r.ok ? (r.message ?? 'Done.') : (r.error ?? 'Something went wrong.') });
      if (r.ok) {
        after?.();
        router.refresh();
      }
    });
  return { pending, msg, run };
}

function BookForm({ board, bookable }: { board: DockBoard; bookable: { code: string; name: string }[] }) {
  const { pending, msg, run } = useDockRun();
  const [f, setF] = useState({ warehouse: bookable[0]?.code ?? '', dock: '', date: board.day, start: '', end: '', asnId: '', note: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const asns = board.open_asns.filter((a) => a.warehouse_code === f.warehouse);

  if (bookable.length === 0) {
    return (
      <WhPanel title="Book a slot">
        <p className="m-0 text-ods-body text-ods-slate">
          Receivers, supervisors and admins book dock slots. Choose a warehouse where you have one of these roles.
        </p>
      </WhPanel>
    );
  }

  return (
    <WhPanel
      title="Book a slot"
      subtitle="Times are local at the warehouse. Two bookings on the same dock can't overlap."
      testId="wh-dock-book"
    >
      <form
        className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => bookSlotAction({ ...f, asnId: f.asnId || null }), () => setF((x) => ({ ...x, asnId: '', note: '' })));
        }}
      >
        {bookable.length > 1 ? (
          <Field label="Warehouse" id="wh-dock-wh">
            <Select value={f.warehouse} onChange={set('warehouse')}>
              {bookable.map((w) => (
                <option key={w.code} value={w.code}>{w.name}</option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Dock" id="wh-dock-code">
          <Input value={f.dock} onChange={set('dock')} placeholder="D1" required maxLength={10} list="wh-dock-names" autoCapitalize="characters" />
        </Field>
        <datalist id="wh-dock-names">{board.docks.map((d) => <option key={d} value={d} />)}</datalist>
        <Field label="Date" id="wh-dock-date">
          <Input type="date" value={f.date} onChange={set('date')} required />
        </Field>
        <Field label="From" id="wh-dock-from">
          <Input type="time" value={f.start} onChange={set('start')} required />
        </Field>
        <Field label="To" id="wh-dock-to">
          <Input type="time" value={f.end} onChange={set('end')} required />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Stock notice" id="wh-dock-asn">
            <Select value={f.asnId} onChange={set('asnId')}>
              <option value="">No notice yet (check-in stays locked)</option>
              {asns.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.owner} · arrives {fmtDay(a.expected_date)}{loadText(a.cartons, a.pallets) ? ` · ${loadText(a.cartons, a.pallets)}` : ''}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Load note (optional)" id="wh-dock-note">
          <Input value={f.note} onChange={set('note')} maxLength={300} />
        </Field>
        <div>
          <Button type="submit" intent="create" appearance="solid" iconStart={CirclePlus} disabled={pending} loading={pending} data-testid="wh-dock-book-submit">
            Book slot
          </Button>
        </div>
      </form>
      <div className="mt-3"><MsgLine msg={msg} testId="wh-dock-book-msg" /></div>
    </WhPanel>
  );
}

function SlotRow({ s, asns }: { s: DockSlot; asns: OpenAsn[] }) {
  const { pending, msg, run } = useDockRun();
  const [link, setLink] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [label, tone] = SLOT_STATUS[s.status] ?? [s.status, 'neutral'];
  const linkable = asns.filter((a) => a.warehouse_code === s.warehouse_code);

  return (
    <li className="flex flex-col gap-2 border-b border-ods-line px-4 py-3 last:border-0" data-testid={`wh-slot-${s.dock}-${s.start_local}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono font-semibold text-ods-navy">{s.start_local}–{s.end_local}</span>
          {s.asn_code ? (
            <WhInlineLink href={`/office/warehouse/receive/${s.asn_code}`} className="font-mono">
              {s.asn_code}
            </WhInlineLink>
          ) : (
            <WhStatus tone="danger">No ASN</WhStatus>
          )}
          {s.owner ? <span className="text-ods-small text-ods-text">{s.owner}</span> : null}
          {loadText(s.cartons, s.pallets) ? (
            <span className="text-ods-small text-ods-slate">{loadText(s.cartons, s.pallets)}</span>
          ) : null}
        </div>
        <WhStatus tone={tone}>{label}</WhStatus>
      </div>

      {s.load_note ? <p className="m-0 text-ods-small text-ods-slate">{s.load_note}</p> : null}

      {s.can_act ? (
        <div className="flex flex-wrap items-start gap-2">
          {s.status === 'booked' ? (
            <Button
              intent="success"
              appearance="soft"
              iconStart={CircleCheck}
              disabled={pending || !s.asn_id}
              disabledReason={!s.asn_id ? 'No ASN — link a stock notice before check-in' : undefined}
              onClick={() => run(() => slotStepAction(s.id, 'arrived'))}
              data-testid="wh-slot-checkin"
            >
              Check in
            </Button>
          ) : null}

          {s.status === 'booked' && !s.asn_id && linkable.length > 0 ? (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                run(() => slotLinkAsnAction(s.id, link));
              }}
            >
              <div className="min-w-[220px]">
                <Field label="Link a stock notice" id={`wh-slot-link-${s.id}`}>
                  <Select value={link} onChange={(e) => setLink(e.target.value)}>
                    <option value="">Choose</option>
                    {linkable.map((a) => (
                      <option key={a.id} value={a.id}>{a.code} · {a.owner}</option>
                    ))}
                  </Select>
                </Field>
              </div>
              <Button type="submit" variant="secondary" intent="success" appearance="soft" iconStart={Link2} disabled={pending || !link}>Link</Button>
            </form>
          ) : null}

          {s.status === 'arrived' ? (
            <Button intent="utility" appearance="soft" iconStart={Play} disabled={pending} onClick={() => run(() => slotStepAction(s.id, 'unloading'))} data-testid="wh-slot-unload">
              Start unloading
            </Button>
          ) : null}

          {(s.status === 'arrived' || s.status === 'unloading') && s.asn_code ? (
            <Button href={`/office/warehouse/receive/${s.asn_code}`} variant="secondary" intent="create" appearance="soft" iconStart={ArrowRight}>Receive</Button>
          ) : null}

          {s.status === 'unloading' ? (
            <Button
              intent="success"
              appearance="soft"
              iconStart={CircleCheck}
              disabled={pending || s.asn_status !== 'received'}
              disabledReason={s.asn_status !== 'received' ? 'Count and accept every line first' : undefined}
              onClick={() => run(() => slotStepAction(s.id, 'done'))}
              data-testid="wh-slot-done"
            >
              Done
            </Button>
          ) : null}

          {s.status === 'booked' ? (
            cancelling ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  run(() => cancelSlotAction(s.id, reason), () => setCancelling(false));
                }}
              >
                <Field label="Why is it cancelled?" id={`wh-slot-cancel-${s.id}`}>
                  <Input value={reason} onChange={(e) => setReason(e.target.value)} required />
                </Field>
                <Button type="submit" variant="danger" intent="destructive" appearance="solid" iconStart={X} disabled={pending || !reason.trim()}>Cancel slot</Button>
                <Button variant="link" intent="secondary" appearance="outline" iconStart={ArrowLeft} onClick={() => setCancelling(false)}>Keep</Button>
              </form>
            ) : (
              <Button variant="link" intent="destructive" appearance="soft" iconStart={X} onClick={() => { setCancelling(true); setReason(''); }}>
                Cancel slot
              </Button>
            )
          ) : null}
        </div>
      ) : null}
      <MsgLine msg={msg} testId="wh-slot-msg" />
    </li>
  );
}

export function DockScreen({ board, bookable, warehouseNames }: {
  board: DockBoard; bookable: { code: string; name: string }[]; warehouseNames: Record<string, string>;
}) {
  const docks = [...new Set(board.slots.map((s) => `${s.warehouse_code}|${s.dock}`))];
  const multiWh = new Set(board.slots.map((s) => s.warehouse_code)).size > 1;

  return (
    <div className="grid min-w-0 gap-5">
      <nav aria-label="Day" className="flex flex-wrap items-center gap-2">
        <Button href={`/office/warehouse/dock?day=${shiftDay(board.day, -1)}`} variant="secondary" intent="secondary" appearance="outline" iconStart={ArrowLeft}>Previous day</Button>
        <h2 className="m-0 px-2 text-ods-h2 font-semibold text-ods-navy" data-testid="wh-dock-day">{fmtDay(board.day)}</h2>
        <Button href={`/office/warehouse/dock?day=${shiftDay(board.day, 1)}`} variant="secondary" intent="secondary" appearance="outline" iconEnd={ArrowRight}>Next day</Button>
        <Button href="/office/warehouse/dock" variant="link">Today</Button>
      </nav>

      <BookForm key={board.day} board={board} bookable={bookable} />

      {docks.length === 0 ? (
        <WhPanel>
          <EmptyState
            title="No slots on this day"
            description="Book a slot above. Each delivery needs a booked slot and a stock notice."
            headingLevel={3}
          />
        </WhPanel>
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
          {docks.map((k) => {
            const [wh, dock] = k.split('|');
            return (
              <WhPanel
                key={k}
                title={`Dock ${dock}${multiWh ? ` · ${warehouseNames[wh] ?? wh}` : ''}`}
                noPadding
                testId={`wh-dock-${dock}`}
              >
                <ul className="m-0 list-none p-0">
                  {board.slots
                    .filter((s) => s.warehouse_code === wh && s.dock === dock)
                    .map((s) => (
                      <SlotRow key={s.id} s={s} asns={board.open_asns} />
                    ))}
                </ul>
              </WhPanel>
            );
          })}
        </div>
      )}
    </div>
  );
}
