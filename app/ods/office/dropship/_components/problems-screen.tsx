'use client';
// ODS T9 · Dropship order problems, returns & re-weigh disputes (StaffQueue.html).
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, CirclePlus, CircleX, CreditCard, Truck } from 'lucide-react';
import { Button } from '@octopus/ui/components/button';
import { EmptyState } from '@octopus/ui/components/states';
import { Field } from '@octopus/ui/components/field';
import { FilterPills } from '@octopus/ui/components/filter-pills';
import { Input, Textarea } from '@octopus/ui/components/input';
import { KpiStrip } from '@octopus/ui/components/kpi-strip';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import type { StaffBoard, StaffCaseRow } from '@/lib/dropship-problems';
import { CASE_KIND_LABEL, caseStatusLabel, caseSteps, centsFromInput, fmtStamp, usd, waitingOn } from '@/lib/dropship-problems-shared';
import {
  approveRefundAction,
  carrierClaimAction,
  receiveReturnAction,
  refundAction,
  rejectCaseAction,
  reshipAction,
  reweighDecideAction,
  reweighDisputeDecideAction,
  settleReturnAction,
  type StaffResult,
} from '@/app/office/dropship/problems/actions';
import { dsToneFromLegacy, problemSla } from '../_lib/dropship-core';
import { DsInlineLink, DsScrollRegion, InlineNotice, SalesPageHead } from './ds-ods-ui';

function CaseDetail({
  c,
  board,
  pending,
  act,
  fixture = false,
}: {
  c: StaffCaseRow;
  board: StaffBoard;
  pending: boolean;
  act: (p: Promise<StaffResult>) => void;
  fixture?: boolean;
}) {
  const [ref, setRef] = useState(c.carrier_claim_ref ?? '');
  const [msg, setMsg] = useState('');
  const [amount, setAmount] = useState(((c.kind === 'return' ? c.suggested_refund_cents ?? 0 : c.refund_cap_cents) / 100).toFixed(2));
  const [note, setNote] = useState('');
  const [carrierRef, setCarrierRef] = useState(c.return_tracking ?? '');
  const open = ['reported', 'carrier_claim', 'awaiting_return', 'received'].includes(c.status);
  const cents = centsFromInput(amount);
  const steps = caseSteps(c);
  const editDisabled = !board.can_edit ? 'Support or Dropship editors decide order problems.' : undefined;
  const st = caseStatusLabel(c.status, c.kind);

  return (
    <Panel
      title={`Order ${c.external_order_name ?? c.order_number}: ${CASE_KIND_LABEL[c.kind].toLowerCase()} · ${c.code}`}
      description={`${c.merchant} · reported ${fmtStamp(c.created_at)} · order total ${usd(c.order_total_cents)} · paid with ${c.payment_option ?? '—'}${c.protected_open ? ' (payment protection still holds it)' : ''}`}
      actions={<StatusPill tone={dsToneFromLegacy(st.tone)}>{st.label}</StatusPill>}
      headingLevel={2}
      data-testid="problem-detail"
    >
      <div className="grid gap-3">
        <ol className="m-0 flex list-none flex-col gap-1.5 p-0 text-ods-body">
          {steps.map((s) => (
            <li key={s.label} className="flex flex-wrap items-center gap-2">
              <StatusPill tone={s.state === 'done' ? 'success' : s.state === 'current' ? 'warning' : 'neutral'}>
                {s.state === 'done' ? 'Done' : s.state === 'current' ? 'Waiting' : 'Next'}
              </StatusPill>
              <span>{s.label}{s.detail ? ` · ${s.detail}` : ''}</span>
            </li>
          ))}
        </ol>

        <p className="m-0 whitespace-pre-line text-ods-body"><b>Merchant wrote:</b> {c.description}</p>
        {c.merchant_choice ? <p className="m-0 text-ods-body"><b>Merchant asked for:</b> {c.merchant_choice === 'reship' ? 'Reship' : 'Refund to the wallet'}</p> : null}
        {c.kind === 'return' ? (
          <p className="m-0 text-ods-body">
            <b>Return:</b> {`${c.return_to === 'warehouse' ? 'to the warehouse' : 'to the merchant'} · ${String(c.return_reason ?? '').replace('_', ' ')} · ${c.return_units.map((u) => `${u.qty} × ${u.model_no}`).join(', ')}`}
          </p>
        ) : null}
        {c.warehouse_return ? (
          <p className="m-0 text-ods-body">
            <b>Warehouse:</b>{' '}
            <DsInlineLink href={fixture ? '#wh-return' : `/office/warehouse/returns?status=all&r=${c.warehouse_return.code}`}>{c.warehouse_return.code}</DsInlineLink>
            {` · ${c.warehouse_return.status} · ${c.warehouse_return.good_units} of ${c.warehouse_return.units} good`}
          </p>
        ) : null}
        {(c.photo_urls ?? []).some(Boolean) ? (
          <div className="flex flex-wrap gap-3">
            {(c.photo_urls ?? []).map((u, n) =>
              u ? (
                <DsInlineLink key={n} href={u} target="_blank" rel="noopener noreferrer" className="text-ods-small">
                  {`Photo ${n + 1}`}
                </DsInlineLink>
              ) : null,
            )}
          </div>
        ) : null}
        {c.ticket ? (
          <p className="m-0 text-ods-small">
            <DsInlineLink href={fixture ? '#ticket' : `/office/support?t=${c.ticket.id}`}>{`Ticket ${c.ticket.code}`}</DsInlineLink>
          </p>
        ) : null}
        {c.outcome_message ? <p className="m-0 text-ods-body"><b>Decision:</b> {c.outcome_message}</p> : null}

        {c.status === 'awaiting_approval' && c.approval ? (
          <div className="grid gap-2 border-t border-ods-line pt-3" data-testid="approval-box">
            <InlineNotice tone="warning" role="status">
              <b>Waiting for approval.</b> {`Refund of ${usd(c.approval.amount_cents)} proposed by ${c.approval.requested_by_name ?? 'staff'}. Another Finance user or an admin must approve.`}
            </InlineNotice>
            <Field label="Note (needed to reject)">
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={600} />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                intent="success"
                appearance="solid"
                iconStart={CircleCheck}
                loading={pending}
                disabled={pending || !c.approval.can_approve}
                disabledReason={!c.approval.can_approve ? 'Only a different person with Finance approval rights can approve.' : undefined}
                onClick={() => act(approveRefundAction(c.id, true, note))}
                data-testid="approve-refund"
              >
                {`Approve ${usd(c.approval.amount_cents)}`}
              </Button>
              <Button variant="danger" intent="destructive" appearance="outline" iconStart={CircleX} size="sm" disabled={pending || !c.approval.can_approve} onClick={() => act(approveRefundAction(c.id, false, note))} data-testid="reject-refund">
                Reject
              </Button>
            </div>
          </div>
        ) : null}

        {open ? (
          <div className="grid gap-3 border-t border-ods-line pt-3">
            {c.kind !== 'return' && c.status === 'reported' ? (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Carrier claim no." className="min-w-[220px]">
                  <Input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={64} />
                </Field>
                <Button variant="secondary" intent="success" appearance="outline" iconStart={CircleCheck} size="sm" disabled={pending || !ref.trim() || !board.can_edit} disabledReason={editDisabled} onClick={() => act(carrierClaimAction(c.id, ref))} data-testid="carrier-claim">
                  Claim opened with the carrier
                </Button>
              </div>
            ) : null}
            {c.kind === 'return' && c.status === 'awaiting_return' ? (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Return tracking / carrier reference" className="min-w-[240px]">
                  <Input value={carrierRef} onChange={(e) => setCarrierRef(e.target.value)} maxLength={64} />
                </Field>
                <Button variant="secondary" intent="success" appearance="outline" iconStart={CircleCheck} size="sm" disabled={pending} onClick={() => act(receiveReturnAction(c.id, carrierRef))} data-testid="receive-return">
                  Parcel arrived: register at the warehouse
                </Button>
                <span className="text-ods-small text-ods-slate">Warehouse staff with the returns role.</span>
              </div>
            ) : null}
            <Field label="Message to the merchant">
              <Textarea value={msg} onChange={(e) => setMsg(e.target.value)} rows={2} maxLength={600} />
            </Field>
            {c.kind !== 'return' ? (
              <div>
                <Button size="sm" intent="create" appearance="solid" iconStart={Truck} loading={pending} disabled={pending || !board.can_edit} disabledReason={editDisabled} onClick={() => act(reshipAction(c.id, msg))} data-testid="reship-now">
                  Reship now
                </Button>
              </div>
            ) : null}
            {c.kind !== 'return' || c.status === 'received' ? (
              <div className="flex flex-wrap items-end gap-2">
                <Field
                  label={c.kind === 'return' ? `Refund (suggested ${usd(c.suggested_refund_cents ?? null)})` : 'Refund amount (US$)'}
                  hint={`At most ${usd(c.refund_cap_cents)}`}
                  error={cents === null ? 'Amount: US$ with up to two decimals.' : undefined}
                  className="min-w-[220px]"
                >
                  <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
                </Field>
                {c.kind === 'return' ? (
                  <Button variant="secondary" intent="destructive" appearance="outline" iconStart={CreditCard} size="sm" disabled={pending || cents === null || !board.can_edit} disabledReason={editDisabled} onClick={() => act(settleReturnAction(c.id, cents ?? 0, msg))} data-testid="settle-return">
                    {cents ? `Settle and refund ${usd(cents)}` : 'Settle without refund'}
                  </Button>
                ) : (
                  <Button variant="secondary" intent="destructive" appearance="outline" iconStart={CreditCard} size="sm" disabled={pending || !cents || !board.can_edit} disabledReason={editDisabled} onClick={() => act(refundAction(c.id, cents ?? 0, msg))} data-testid="refund-wallet">
                    {`Refund ${usd(cents ?? 0)} to wallet`}
                  </Button>
                )}
              </div>
            ) : null}
            <p className="m-0 text-ods-small text-ods-slate">{`Refunds above ${usd(board.approval_limit_cents)} go to a second Finance approver.`}</p>
            <div>
              <Button
                variant="danger"
                intent="destructive"
                appearance="outline"
                iconStart={CircleX}
                size="sm"
                disabled={pending || msg.trim().length < 5 || !board.can_edit}
                disabledReason={msg.trim().length < 5 ? 'Write the reason for the merchant first.' : editDisabled}
                onClick={() => act(rejectCaseAction(c.id, msg))}
                data-testid="reject-case"
              >
                {c.kind === 'return' ? 'Close: not accepted' : 'Not covered: reject'}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

export function ProblemsScreen({
  board,
  selected,
  tab: initialTab,
  fixture = false,
}: {
  board: StaffBoard;
  selected: string | null;
  tab: 'open' | 'reweigh' | 'done';
  fixture?: boolean;
}) {
  const router = useRouter();
  const [tab, setTab] = useState(initialTab);
  const rows = tab === 'done' ? board.done : board.open;
  const [sel, setSel] = useState<string | null>(selected ?? rows[0]?.code ?? null);
  const [result, setResult] = useState<StaffResult | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();

  const cur = rows.find((r) => r.code === sel) ?? null;
  const act = (p: Promise<StaffResult>) => {
    if (fixture) {
      setResult({ ok: true, message: 'Action recorded (sample — nothing saved).' });
      return;
    }
    start(async () => {
      const r = await p;
      setResult(r);
      if (r.ok) router.refresh();
    });
  };

  return (
    <div className="grid min-w-0 gap-ods-gap" data-testid="problems-page">
      <SalesPageHead
        crumbs={[{ label: 'Dropshipping', href: '/office/dropship' }, { label: 'Order problems' }]}
        title="Order problems"
        subtitle="Lost and damaged parcels, returns and re-weighs of Dropship orders. Every decision is sent to the merchant and logged. Refunds above US$1,000 need a second Finance approver."
      />

      <KpiStrip
        variant="strip"
        label="Order problems summary"
        items={[
          { label: 'Open cases', value: board.open.length },
          { label: 'Re-weighs', value: board.reweigh_candidates.length + board.reweigh_disputes.length },
          { label: 'Decided', value: board.done.length },
          { label: 'Approval threshold', value: usd(board.approval_limit_cents) },
        ]}
      />

      <FilterPills
        label="Show"
        mode="single"
        allowEmpty={false}
        value={[tab]}
        onChange={(ids) => {
          const next = (ids[0] as 'open' | 'reweigh' | 'done') ?? 'open';
          setTab(next);
          if (next === 'open') setSel(board.open[0]?.code ?? null);
          if (next === 'done') setSel(board.done[0]?.code ?? null);
        }}
        items={[
          { id: 'open', label: 'Open', count: board.open.length, testId: 'tab-open' },
          { id: 'reweigh', label: 'Re-weigh', count: board.reweigh_candidates.length + board.reweigh_disputes.length, testId: 'tab-reweigh' },
          { id: 'done', label: 'Decided', testId: 'tab-done' },
        ]}
      />

      {result ? (
        <InlineNotice tone={result.ok ? 'success' : 'danger'} role={result.ok ? 'status' : 'alert'} testId="problems-result">
          <b>{result.ok ? 'Done.' : 'Not done.'}</b> {result.message}
        </InlineNotice>
      ) : null}

      {tab !== 'reweigh' ? (
        <>
          <Panel bodyClassName="p-0" data-testid="problems-table">
            {rows.length === 0 ? (
              <EmptyState title="Nothing here" description="No order problems in this view." headingLevel={2} />
            ) : (
              <DsScrollRegion label="Order problems">
                <table className="ds-tbl min-w-[820px]">
                  <thead>
                    <tr>
                      <th scope="col">Order</th>
                      <th scope="col">Merchant</th>
                      <th scope="col">Problem</th>
                      <th scope="col">Waiting on</th>
                      <th scope="col">SLA</th>
                      <th scope="col">Owner</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const s = caseStatusLabel(r.status, r.kind);
                      const t = problemSla(r.ticket_sla_due_at);
                      return (
                        <tr key={r.id} className={r.code === sel ? 'bg-ods-blue-tint' : ''} data-testid={`problem-row-${r.code}`}>
                          <td>
                            <button
                              type="button"
                              aria-current={r.code === sel ? 'true' : undefined}
                              className="inline-flex min-h-ods-control min-w-ods-control cursor-pointer items-center border-0 bg-transparent p-0 font-mono font-semibold text-ods-info underline"
                              onClick={() => { setSel(r.code); setResult(null); }}
                            >
                              {r.external_order_name ?? r.order_number}
                            </button>
                            <span className="block text-ods-small text-ods-slate">{r.code}</span>
                          </td>
                          <td>{r.merchant}</td>
                          <td>
                            <StatusPill tone={r.kind === 'return' ? 'info' : 'danger'}>{CASE_KIND_LABEL[r.kind]}</StatusPill>
                            <span className="mt-0.5 block text-ods-small text-ods-slate">{s.label}</span>
                          </td>
                          <td>{waitingOn(r.status)}</td>
                          <td>{tab === 'open' ? <StatusPill tone={t.tone}>{t.text}</StatusPill> : fmtStamp(r.decided_at)}</td>
                          <td>{r.ticket_owner ?? 'Unassigned'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </DsScrollRegion>
            )}
          </Panel>
          {cur ? <CaseDetail key={cur.id} c={cur} board={board} pending={pending} act={act} fixture={fixture} /> : null}
        </>
      ) : (
        <div className="grid gap-ods-gap">
          <Panel
            title="Over tolerance"
            description="Parcels heavier than the weight billed at payment. Charging creates an OCT-DS invoice paid from the wallet; the merchant gets 7 days to dispute."
            headingLevel={2}
            data-testid="reweigh-candidates"
          >
            {board.reweigh_candidates.length === 0 ? (
              <p className="m-0 text-ods-small text-ods-slate">Nothing to decide.</p>
            ) : (
              <ul className="m-0 grid list-none gap-3 p-0">
                {board.reweigh_candidates.map((r) => (
                  <li key={r.store_order_id} className="rounded-ods-control border border-ods-line p-3" data-testid={`reweigh-${r.order_number}`}>
                    <strong className="text-ods-navy">
                      {r.tolerance_unknown ? `Order ${r.external_order_name ?? r.order_number} is heavier than billed` : `Charge the merchant ${usd(r.amount_cents)}?`}
                    </strong>
                    <p className="m-0 mt-1 text-ods-small text-ods-slate">
                      {`${r.merchant} · ${r.order_number} · billed ${(r.billed_g / 1000).toFixed(2)} kg vs ${(r.quoted_g / 1000).toFixed(2)} kg estimate (+${r.diff_g} g; measured ${r.actual_g} g, box ${r.volumetric_g} g volumetric).`}
                      {r.tolerance_unknown ? ' The weighing tolerance of this order\u2019s fee version is not set, so nothing can be charged.' : ` Tolerance ${r.tolerance_g} g.`}
                      {' '}
                      <DsInlineLink href={fixture ? '#evidence' : `/office/warehouse/evidence/${r.wh_order_code}`}>
                        {r.photo_path ? 'Scale photo' : 'Packing record'}
                      </DsInlineLink>
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        intent="create"
                        appearance="soft"
                        iconStart={CirclePlus}
                        disabled={pending || r.tolerance_unknown || !board.can_edit}
                        disabledReason={r.tolerance_unknown ? 'Tolerance not set (owner input).' : undefined}
                        onClick={() => act(reweighDecideAction(r.store_order_id, 'charge'))}
                        data-testid={`reweigh-charge-${r.order_number}`}
                      >
                        Create adjustment
                      </Button>
                      <Button variant="secondary" intent="success" appearance="soft" iconStart={CircleCheck} size="sm" disabled={pending || !board.can_edit} onClick={() => act(reweighDecideAction(r.store_order_id, 'absorb'))} data-testid={`reweigh-absorb-${r.order_number}`}>
                        Absorb
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Disputes" headingLevel={2} data-testid="reweigh-disputes">
            {board.reweigh_disputes.length === 0 ? (
              <p className="m-0 text-ods-small text-ods-slate">No open disputes.</p>
            ) : (
              <ul className="m-0 grid list-none gap-3 p-0">
                {board.reweigh_disputes.map((r) => (
                  <li key={r.id} className="grid gap-2 rounded-ods-control border border-ods-line p-3">
                    <strong className="text-ods-navy">{`Re-weigh disputed: order ${r.external_order_name ?? r.order_number} (${usd(r.amount_cents)})`}</strong>
                    <p className="m-0 text-ods-small text-ods-slate">{`${r.merchant} · billed ${r.billed_weight_g} g vs ${r.quoted_weight_g} g · disputed ${fmtStamp(r.disputed_at)}`}</p>
                    <p className="m-0 text-ods-body">{r.dispute_reason}</p>
                    <Field label="Answer to the merchant">
                      <Textarea value={answers[r.id] ?? ''} onChange={(e) => setAnswers((a) => ({ ...a, [r.id]: e.target.value }))} rows={2} maxLength={600} />
                    </Field>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" intent="destructive" appearance="soft" iconStart={CreditCard} disabled={pending || (answers[r.id] ?? '').trim().length < 5 || !board.can_edit} onClick={() => act(reweighDisputeDecideAction(r.id, true, answers[r.id] ?? ''))}>
                        {`Refund ${usd(r.amount_cents)}`}
                      </Button>
                      <Button variant="danger" intent="destructive" appearance="soft" iconStart={CircleX} size="sm" disabled={pending || (answers[r.id] ?? '').trim().length < 5 || !board.can_edit} onClick={() => act(reweighDisputeDecideAction(r.id, false, answers[r.id] ?? ''))}>
                        Reject with reason
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
