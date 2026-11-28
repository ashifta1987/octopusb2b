'use client';
// ODS T9 · Warehouse OS Handheld Receiving screen (Part B floor — comfortable density layout).
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input, Textarea } from '@octopus/ui/components/input';
import { cancelAsnStaffAction, countLineAction, type InResult } from '@/app/office/warehouse/inbound-actions';
import { ASN_STATUS, LINE_STATUS, SLOT_STATUS, SOURCE_LABEL, fmtDay, fmtWh, itemText, loadText, type AsnDetail } from '@/lib/warehouse-inbound';
import { InlineNotice } from '../../_components/sales-bits';
import { KeyValueList, WhInlineLink } from './wh-header-ods';
import { MsgLine, WhPanel, WhStatus, type Msg } from './wh-ods';

type Line = AsnDetail['lines'][number];

function useAsnRun() {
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

function CountForm({ code, line, pass, blockedReason, onResult }: {
  code: string; line: Line; pass: 1 | 2; blockedReason?: string; onResult: (m: Msg) => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [good, setGood] = useState('');
  const [damaged, setDamaged] = useState('0');
  const [note, setNote] = useState('');
  const valid = /^\d+$/.test(good) && /^\d+$/.test(damaged);
  const why = blockedReason ?? (!valid ? 'Enter the good and damaged quantities' : undefined);

  return (
    <form
      className="flex flex-col gap-3"
      data-testid={`wh-count-form-${pass}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (why) return;
        start(async () => {
          const r = await countLineAction(code, line.id, Number(good), Number(damaged), note);
          onResult({ ok: r.ok, text: r.ok ? (r.message ?? 'Saved.') : (r.error ?? 'Something went wrong.') });
          if (r.ok) {
            setGood('');
            setDamaged('0');
            setNote('');
            router.refresh();
          }
        });
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label={pass === 1 ? 'Good units' : 'Good units (recount)'} id={`wh-cnt-good-${line.id}-${pass}`}>
          <Input
            inputMode="numeric"
            pattern="[0-9]*"
            value={good}
            onChange={(e) => setGood(e.target.value.replace(/\D/g, ''))}
            className="min-h-[52px] text-[20px]"
            disabled={Boolean(blockedReason)}
          />
        </Field>
        <Field label="Damaged units" id={`wh-cnt-dmg-${line.id}-${pass}`}>
          <Input
            inputMode="numeric"
            pattern="[0-9]*"
            value={damaged}
            onChange={(e) => setDamaged(e.target.value.replace(/\D/g, ''))}
            className="min-h-[52px] text-[20px]"
            disabled={Boolean(blockedReason)}
          />
        </Field>
      </div>
      <Field label="Note (short, over, damage seen)" id={`wh-cnt-note-${line.id}-${pass}`}>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} disabled={Boolean(blockedReason)} />
      </Field>
      <div>
        <Button
          type="submit"
          disabled={pending || Boolean(why)}
          disabledReason={why}
          loading={pending}
          className="min-h-[52px] w-full sm:w-auto"
          data-testid={`wh-count-submit-${pass}`}
        >
          {pass === 1 ? 'Save count' : 'Save recount'}
        </Button>
      </div>
    </form>
  );
}

function LineCard({ d, line }: { d: AsnDetail; line: Line }) {
  const [msg, setMsg] = useState<Msg>(null);
  const [label, tone] = LINE_STATUS[line.status] ?? [line.status, 'neutral'];
  const p1 = line.counts.find((c) => c.pass === 1);
  const p2 = line.counts.find((c) => c.pass === 2);
  const open = d.asn.status === 'arrived' || d.asn.status === 'receiving';

  return (
    <WhPanel
      title={itemText(line.item)}
      testId={`wh-line-${line.item?.sku ?? line.id}`}
      actions={<WhStatus tone={tone}>{label}</WhStatus>}
    >
      <KeyValueList
        rows={[
          {
            label: 'Expected',
            value: (
              <span className="text-[20px] font-bold leading-tight text-ods-navy tabular-nums" data-testid="wh-line-expected">
                {line.expected.toLocaleString('en-US')}
              </span>
            ),
          },
          ...(line.item?.barcode ? [{ label: 'Barcode', value: <span className="font-mono">{line.item.barcode}</span> }] : []),
          ...(p1
            ? [
                {
                  label: 'Count 1',
                  value: `${p1.good} good · ${p1.damaged} damaged · ${p1.by === d.me ? 'you' : (p1.by_name ?? 'staff')}${p1.note ? ` · “${p1.note}”` : ''}`,
                },
              ]
            : []),
          ...(p2
            ? [
                {
                  label: 'Count 2',
                  value: `${p2.good} good · ${p2.damaged} damaged · ${p2.by === d.me ? 'you' : (p2.by_name ?? 'staff')}${p2.note ? ` · “${p2.note}”` : ''}`,
                },
              ]
            : []),
          ...(line.status === 'accepted'
            ? [{ label: 'Received', value: `${line.good ?? '—'} good · ${line.damaged ?? '—'} damaged` }]
            : []),
          ...(line.lot
            ? [{ label: 'Lot', value: <span className="font-mono">{line.lot.code} · {line.lot.qty} · {line.lot.status === 'blocked' ? 'blocked' : 'on hand'}</span> }]
            : []),
        ]}
      />

      {open && d.can_receive && line.status === 'pending' ? (
        <div className="mt-4 border-t border-ods-line pt-3">
          <CountForm code={d.asn.code} line={line} pass={1} onResult={setMsg} />
        </div>
      ) : null}

      {open && d.can_receive && line.status === 'counted' ? (
        <div className="mt-4 flex flex-col gap-3 border-t border-ods-line pt-3">
          <InlineNotice tone="warning" role="status">
            <strong className="text-ods-navy">Recount needed.</strong>{' '}
            The first count differs from the notice. A different person counts again.
          </InlineNotice>
          <CountForm
            code={d.asn.code}
            line={line}
            pass={2}
            blockedReason={p1?.by === d.me ? 'You did the first count; a different person must recount' : undefined}
            onResult={setMsg}
          />
        </div>
      ) : null}

      {line.status === 'blocked' ? (
        <div className="mt-4">
          <InlineNotice tone="danger" role="alert">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong className="text-ods-navy">Blocked until a supervisor approves.</strong>{' '}
                The lot is not on hand and can’t be picked.
              </span>
              <WhInlineLink href="/office/warehouse/counts">Counts and lots</WhInlineLink>
            </div>
          </InlineNotice>
        </div>
      ) : null}

      <div className="mt-3"><MsgLine msg={msg} testId="wh-count-msg" /></div>
    </WhPanel>
  );
}

export function ReceiveScreen({ detail: d }: { detail: AsnDetail }) {
  const { pending, msg, run } = useAsnRun();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const a = d.asn;
  const [label, tone] = ASN_STATUS[a.status] ?? [a.status, 'neutral'];
  const slot = d.slot ? (SLOT_STATUS[d.slot.status] ?? [d.slot.status, 'neutral']) : null;
  const counted = d.lines.filter((l) => l.status === 'accepted').length;

  return (
    <div className="flex max-w-[760px] flex-col gap-4">
      <WhPanel
        title={<span className="font-mono">{a.code}</span>}
        testId="wh-receive-head"
        actions={<WhStatus tone={tone} testId="wh-asn-status">{label}</WhStatus>}
      >
        <KeyValueList
          rows={[
            { label: 'Owner', value: a.org_name ?? SOURCE_LABEL[a.source] ?? a.source },
            { label: 'Arrives', value: fmtDay(a.expected_date) },
            { label: 'Load', value: loadText(a.cartons, a.pallets) || '—' },
            {
              label: 'Dock slot',
              value: d.slot && slot ? (
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>Dock {d.slot.dock} · {fmtWh(d.slot.starts_at)} China time</span>
                  <WhStatus tone={slot[1]}>{slot[0]}</WhStatus>
                </span>
              ) : (
                'Not booked yet'
              ),
            },
            { label: 'Lines accepted', value: `${counted} of ${d.lines.length}` },
            ...(a.client_note ? [{ label: 'Client note', value: <span className="whitespace-pre-line">{a.client_note}</span> }] : []),
            ...(a.created_by_name ? [{ label: 'Sent by', value: a.created_by_name }] : []),
            ...(a.cancel_reason ? [{ label: 'Cancelled because', value: a.cancel_reason }] : []),
          ]}
        />

        {(a.status === 'submitted' || a.status === 'booked') ? (
          <div className="mt-3 flex flex-col gap-3">
            <InlineNotice tone="info" role="status">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="text-ods-navy">Not checked in yet.</strong>{' '}
                  Counting opens once the delivery is checked in at the dock.
                </span>
                <WhInlineLink href="/office/warehouse/dock">Dock appointments</WhInlineLink>
              </div>
            </InlineNotice>
            {d.can_receive ? (
              cancelling ? (
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(() => cancelAsnStaffAction(a.id, reason), () => setCancelling(false));
                  }}
                >
                  <Field label="Why is the notice cancelled?" id="wh-rcv-cancel-rsn">
                    <Input value={reason} onChange={(e) => setReason(e.target.value)} required />
                  </Field>
                  <Button type="submit" variant="danger" disabled={pending || !reason.trim()}>
                    Cancel notice
                  </Button>
                  <Button variant="link" onClick={() => setCancelling(false)}>Keep</Button>
                </form>
              ) : (
                <div>
                  <Button variant="link" onClick={() => { setCancelling(true); setReason(''); }}>
                    Cancel this notice
                  </Button>
                </div>
              )
            ) : null}
          </div>
        ) : null}

        {!d.can_receive && (a.status === 'arrived' || a.status === 'receiving') ? (
          <p className="mt-3 mb-0 text-ods-small text-ods-slate">Receivers, supervisors and admins record counts.</p>
        ) : null}

        <div className="mt-2"><MsgLine msg={msg} testId="wh-receive-msg" /></div>
      </WhPanel>

      {d.lines.map((l) => <LineCard key={l.id} d={d} line={l} />)}
    </div>
  );
}
