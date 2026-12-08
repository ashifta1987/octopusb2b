'use client';
// ODS T9 · Warehouse OS Handheld Receiving screen (Part B floor — comfortable density layout).
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { ArrowRight, RotateCcw, X } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { Field } from '@octopus/ui/components/field';
import { Input } from '@octopus/ui/components/input';
import { cancelAsnStaffAction, type InResult } from '@/app/office/warehouse/inbound-actions';
import { ASN_STATUS, LINE_STATUS, SLOT_STATUS, SOURCE_LABEL, fmtDay, fmtWh, itemText, loadText, type AsnDetail, type CountPass } from '@/lib/warehouse-inbound';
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

function LineCard({ d, line }: { d: AsnDetail; line: Line }) {
  const [label, tone] = LINE_STATUS[line.status] ?? [line.status, 'neutral'];
  const open = d.asn.status === 'arrived' || d.asn.status === 'receiving';
  const who = (c: CountPass) => (c.by === d.me ? 'you' : (c.by_name ?? 'staff'));
  // blind counting (290): expected and the count figures arrive only for a supervisor, once counting is finished
  const countText = (c: CountPass) => (c.good != null
    ? `${c.good} good · ${c.damaged ?? 0} damaged · ${who(c)}${c.note ? ` · “${c.note}”` : ''}`
    : `by ${who(c)}${c.at ? ` · ${fmtWh(c.at)} China time` : ''}`);
  const first = line.counts.find((c) => c.pass === 1);

  return (
    <WhPanel
      title={itemText(line.item)}
      testId={`wh-line-${line.item?.sku ?? line.id}`}
      actions={<WhStatus tone={tone}>{label}</WhStatus>}
    >
      <KeyValueList
        rows={[
          ...(line.expected != null
            ? [{
                label: 'Expected',
                value: (
                  <span className="text-[20px] font-bold leading-tight text-ods-navy tabular-nums" data-testid="wh-line-expected">
                    {line.expected.toLocaleString('en-US')}
                  </span>
                ),
              }]
            : []),
          ...(line.cartons ? [{ label: 'Cartons', value: String(line.cartons) }] : []),
          ...(line.item?.barcode ? [{ label: 'Barcode', value: <span className="font-mono">{line.item.barcode}</span> }] : []),
          ...line.counts.map((c) => ({ label: `Count ${c.pass}`, value: countText(c) })),
          ...(line.status === 'accepted'
            ? [{ label: 'Received', value: `${line.good ?? '—'} good · ${line.damaged ?? '—'} damaged` }]
            : []),
          ...(line.lot
            ? [{ label: 'Lot', value: <span className="font-mono">{line.lot.code}{line.lot.qty != null ? ` · ${line.lot.qty}` : ''} · {line.lot.status === 'blocked' ? 'blocked' : 'on hand'}</span> }]
            : []),
        ]}
      />

      {open && d.can_receive && line.status === 'pending' ? (
        <div className="mt-4 border-t border-ods-line pt-3">
          <Button href={`/office/warehouse/inbound/${d.asn.code}/count`} intent="create" appearance="solid" iconStart={ArrowRight} className="min-h-[52px]" data-testid="wh-line-count">
            Count this line
          </Button>
        </div>
      ) : null}

      {open && d.can_receive && line.status === 'counted' ? (
        <div className="mt-4 flex flex-col gap-3 border-t border-ods-line pt-3">
          <InlineNotice tone="warning" role="status">
            <strong className="text-ods-navy">Recount needed.</strong>{' '}
            The first count differs from the notice. {first?.by === d.me ? 'You did the first count, so a different person counts again.' : 'A different person counts again, without seeing the first count.'}
          </InlineNotice>
          {first?.by !== d.me ? (
            <div>
              <Button href={`/office/warehouse/inbound/${d.asn.code}/count`} variant="secondary" intent="edit" appearance="solid" iconStart={RotateCcw} className="min-h-[52px]" data-testid="wh-line-recount">
                Recount
              </Button>
            </div>
          ) : null}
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
            ...(a.supplier_ref ? [{ label: 'Supplier ref', value: a.supplier_ref }] : []),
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
                  <Button type="submit" variant="danger" intent="destructive" appearance="solid" iconStart={X} disabled={pending || !reason.trim()}>
                    Cancel notice
                  </Button>
                  <Button variant="link" intent="secondary" appearance="outline" onClick={() => setCancelling(false)}>Keep</Button>
                </form>
              ) : (
                <div>
                  <Button variant="link" intent="destructive" appearance="outline" iconStart={X} onClick={() => { setCancelling(true); setReason(''); }}>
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

        {d.can_receive && (a.status === 'arrived' || a.status === 'receiving') && d.lines.some((l) => l.status === 'pending' || l.status === 'counted') ? (
          <div className="mt-3">
            <Button href={`/office/warehouse/inbound/${a.code}/count`} intent="create" appearance="solid" iconStart={ArrowRight} className="min-h-[52px]" data-testid="wh-receive-count-in">
              Count in (blind)
            </Button>
          </div>
        ) : null}

        <div className="mt-2"><MsgLine msg={msg} testId="wh-receive-msg" /></div>
      </WhPanel>

      {d.lines.map((l) => <LineCard key={l.id} d={d} line={l} />)}
    </div>
  );
}
