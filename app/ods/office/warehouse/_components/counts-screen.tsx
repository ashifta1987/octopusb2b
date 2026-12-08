'use client';
// ODS T9 · Warehouse OS Counts and lots screen (Part B floor — comfortable density layout).
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { CircleCheck, Save, ShieldCheck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { Input, Select, Textarea } from '@octopus/ui/components/input';
import { addSerialsAction, approveLotAction, type InResult } from '@/app/office/warehouse/inbound-actions';
import { itemText, type CountPass, type ItemLabel } from '@/lib/warehouse-inbound';
import { whKpiSlug } from '../_lib/wh-core';
import { KeyValueList, WhInlineLink } from './wh-header-ods';
import { MsgLine, WhPanel, WhStatus, WhTileGrid, type Msg } from './wh-ods';

type Recount = { line_id: string; asn_code: string; warehouse_code: string; expected: number | null; item: ItemLabel; pass1: CountPass | null };
type Blocked = { lot_id: string; lot_code: string; qty: number | null; asn_code: string | null; warehouse_code: string; expected: number | null; item: ItemLabel; can_approve: boolean; counts: CountPass[] };
type Lot = { lot_id: string; lot_code: string; qty: number; status: string; warehouse_code: string; item: ItemLabel; created_at: string; serials: number; can_receive: boolean };
export type CountsBoard = { me: string; recount: Recount[]; blocked: Blocked[]; lots: Lot[] };

function useCountRun() {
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

function BlockedLot({ b, me }: { b: Blocked; me: string }) {
  const { pending, msg, run } = useCountRun();
  const [qty, setQty] = useState(b.qty == null ? '' : String(b.qty));
  const [reason, setReason] = useState('');
  // either counter is refused (the database refuses both since 289)
  const own = b.counts.some((c) => c.by === me);
  const why = own
    ? 'You counted this lot; another supervisor approves it'
    : !/^\d+$/.test(qty)
      ? 'Enter the approved quantity'
      : !reason.trim()
        ? 'Enter a reason'
        : undefined;

  return (
    <li className="flex flex-col gap-3 border-b border-ods-line px-4 py-4 last:border-0" data-testid={`wh-blocked-${b.lot_code}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-semibold text-ods-navy">{itemText(b.item)}</div>
          <div className="text-ods-small text-ods-slate">
            <span className="font-mono">{b.lot_code}</span>
            {b.asn_code ? (
              <>
                {' · '}
                <WhInlineLink href={`/office/warehouse/receive/${b.asn_code}`} className="font-mono">
                  {b.asn_code}
                </WhInlineLink>
              </>
            ) : null}
          </div>
        </div>
        <WhStatus tone="danger">Blocked · not on hand</WhStatus>
      </div>

      <KeyValueList
        rows={[
          { label: 'Expected', value: b.expected ?? '—' },
          ...b.counts.map((c) => ({
            label: `Count ${c.pass}`,
            value: c.good != null
              ? `${c.good} good · ${c.damaged ?? 0} damaged · ${c.by === me ? 'you' : (c.by_name ?? 'staff')}${c.note ? ` · “${c.note}”` : ''}`
              : `by ${c.by === me ? 'you' : (c.by_name ?? 'staff')}`,
          })),
        ]}
      />

      {b.can_approve ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!why) run(() => approveLotAction(b.lot_id, Number(qty), reason));
          }}
        >
          <div className="w-[160px]">
            <Field label="Approved quantity" id={`wh-blk-qty-${b.lot_id}`}>
              <Input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} disabled={own} />
            </Field>
          </div>
          <div className="min-w-[240px] flex-1">
            <Field label="Reason" id={`wh-blk-rsn-${b.lot_id}`}>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} disabled={own} maxLength={300} />
            </Field>
          </div>
          <Button type="submit" intent="success" appearance="solid" iconStart={CircleCheck} disabled={pending || Boolean(why)} disabledReason={why} data-testid="wh-approve-lot">
            Approve and release
          </Button>
        </form>
      ) : (
        <p className="m-0 text-ods-small text-ods-slate">Only a supervisor or admin approves counts.</p>
      )}
      <MsgLine msg={msg} testId="wh-approve-msg" />
    </li>
  );
}

function SerialScan({ lots }: { lots: Lot[] }) {
  const { pending, msg, run } = useCountRun();
  const usable = lots.filter((l) => l.can_receive);
  const [lot, setLot] = useState(usable[0]?.lot_id ?? '');
  const [raw, setRaw] = useState('');
  const sel = usable.find((l) => l.lot_id === lot);

  if (usable.length === 0) {
    return (
      <EmptyState
        title="No lots to scan"
        description="Lots appear here after receiving. Receivers, supervisors and admins scan serials."
        headingLevel={3}
      />
    );
  }

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="wh-serial-form"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addSerialsAction(lot, raw), () => setRaw(''));
      }}
    >
      <Field label="Lot" id="wh-ser-lot">
        <Select value={lot} onChange={(e) => setLot(e.target.value)}>
          {usable.map((l) => (
            <option key={l.lot_id} value={l.lot_id}>
              {l.lot_code} · {itemText(l.item)} · {l.serials}/{l.qty} serials{l.status === 'blocked' ? ' · blocked' : ''}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Serials (scan one per line)" id="wh-ser-raw">
        <Textarea value={raw} onChange={(e) => setRaw(e.target.value)} rows={5} className="font-mono" />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" intent="success" appearance="solid" iconStart={Save} disabled={pending || !raw.trim() || !sel} data-testid="wh-serial-submit">
          Record serials
        </Button>
        {sel ? (
          <span className="text-ods-small text-ods-slate">{sel.serials} of {sel.qty} recorded for this lot</span>
        ) : null}
      </div>
      <MsgLine msg={msg} testId="wh-serial-msg" />
    </form>
  );
}

export function CountsScreen({ board }: { board: CountsBoard }) {
  return (
    <div className="grid min-w-0 gap-5">
      <WhTileGrid
        label="Summary"
        colsClass="grid-cols-1 sm:grid-cols-3"
        items={[
          { label: 'Waiting for a recount', value: board.recount.length, testId: `wh-counts-${whKpiSlug('Waiting for a recount')}` },
          { label: 'Blocked lots', value: board.blocked.length, testId: `wh-counts-${whKpiSlug('Blocked lots')}` },
          { label: 'Recent lots', value: board.lots.length, testId: `wh-counts-${whKpiSlug('Recent lots')}` },
        ]}
      />

      <WhPanel
        title="Waiting for a recount"
        subtitle="The first count differs from the notice. Someone other than the first counter counts again, without seeing the first count."
        noPadding
        testId="wh-recount-list"
      >
        {board.recount.length === 0 ? (
          <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">No lines are waiting for a recount.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {board.recount.map((r) => (
              <li key={r.line_id} className="flex flex-wrap items-center justify-between gap-3 border-b border-ods-line px-4 py-3 last:border-0">
                <div>
                  <div className="font-semibold text-ods-navy">{itemText(r.item)}</div>
                  <div className="text-ods-small text-ods-slate">
                    <span className="font-mono">{r.asn_code}</span>
                    {r.pass1 ? (
                      <> · first count by {r.pass1.by === board.me ? 'you' : (r.pass1.by_name ?? 'staff')}</>
                    ) : null}
                  </div>
                </div>
                {r.pass1?.by === board.me ? (
                  <span className="text-ods-small text-ods-slate">Someone else recounts</span>
                ) : (
                  <Button href={`/office/warehouse/inbound/${r.asn_code}/count`} variant="secondary" intent="verify" appearance="soft" iconStart={ShieldCheck} size="sm">
                    Recount
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </WhPanel>

      <WhPanel
        title="Blocked lots"
        subtitle="Not on hand and can’t be picked until approved. Neither person who counted can approve."
        noPadding
        testId="wh-blocked-list"
      >
        {board.blocked.length === 0 ? (
          <p className="m-0 px-4 py-4 text-ods-small text-ods-slate">No blocked lots.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {board.blocked.map((b) => (
              <BlockedLot key={b.lot_id} b={b} me={board.me} />
            ))}
          </ul>
        )}
      </WhPanel>

      <WhPanel
        title="Serial scan"
        subtitle="Each serial is recorded once per product. Duplicates are refused and listed."
        testId="wh-serial-card"
      >
        <SerialScan lots={board.lots} />
      </WhPanel>
    </div>
  );
}
