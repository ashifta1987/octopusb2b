'use client';

import type { ReactNode } from 'react';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { EmptyState } from '@octopus/ui/components/states';
import { formatDate } from '@octopus/ui/format';
import { money } from '@/lib/format';
import {
  FX_OUTCOME_LABEL, decisionNoteText, fmtRate, fmtVariance, fxOutcome, rateAfter, type FxChange, type FxOutcome,
} from '@/app/admin/currency/fx-review';
import { Note, RunAction, type R } from '../../_website/ods-form';

const OUTCOME_TONE: Record<FxOutcome, 'neutral' | 'warning' | 'info' | 'success' | 'danger'> = {
  waiting: 'warning', approved: 'success', 'self-approved': 'success', rejected: 'danger', 'self-withdrawn': 'neutral', other: 'neutral',
};

export const proposerLabel = (c: Pick<FxChange, 'source' | 'requestedBy'>, name: (id: string) => string) =>
  c.source === 'weekly' || !c.requestedBy ? 'Weekly review (automatic)' : name(c.requestedBy);

export function Outcome({ c }: { c: Pick<FxChange, 'status' | 'decisionNote'> }) {
  const o = fxOutcome(c);
  return <StatusPill tone={OUTCOME_TONE[o]}>{FX_OUTCOME_LABEL[o]}</StatusPill>;
}

function Fig({ label, children, warn }: { label: string; children: ReactNode; warn?: boolean }) {
  return (
    <div className={`rounded-ods-control border px-3 py-2 ${warn ? 'border-ods-warning/30 bg-ods-warning-tint' : 'border-ods-line'}`}>
      <dt className="text-ods-small text-ods-slate">{label}</dt>
      <dd className="m-0 break-words text-ods-h3 font-bold tabular-nums">{children}</dd>
    </div>
  );
}

const th = 'whitespace-nowrap border-b border-ods-line-strong bg-ods-canvas px-2 py-1.5 text-ods-label font-semibold text-ods-slate';
const td = 'border-b border-ods-line px-2 py-1.5 align-top';

/** The waiting rate change: figures, top-10 impact, Approve (step-up) / Reject (reason). */
export function OdsPendingChange({ c, name, gate, decide }: {
  c: FxChange;
  name: (id: string) => string;
  gate: { canApprove: boolean; canReject: boolean; selfApproval: boolean; blockedSelf: boolean; mine: boolean };
  decide: (approve: boolean, note?: string) => Promise<R>;
}) {
  const over = c.maxChangePct != null && c.varianceVsCurrentPct != null && Math.abs(c.varianceVsCurrentPct) > c.maxChangePct;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="fx-pending">
      <p className="m-0 text-ods-small">
        <b className="font-mono">{c.code}</b> · proposed by <b>{proposerLabel(c, name)}</b>
        {c.requestedAt ? ` on ${formatDate(c.requestedAt)}` : ''}
        {c.effectiveFrom ? ` · effective ${formatDate(c.effectiveFrom)} once approved` : ''}
      </p>
      <dl className="m-0 grid grid-cols-2 gap-2 ods-desktop:grid-cols-4">
        <Fig label="Proposed (CNY per USD)"><span className="font-mono">{fmtRate(c.proposedRate)}</span></Fig>
        <Fig label="In force"><span className="font-mono">{fmtRate(c.currentRate)}</span></Fig>
        <Fig label="vs rate in force" warn={over}>
          {fmtVariance(c.varianceVsCurrentPct)}
          {c.maxChangePct != null ? <span className="block text-ods-small font-normal text-ods-slate">limit {c.maxChangePct} %</span> : null}
        </Fig>
        <Fig label="vs reference (ECB)">
          {fmtVariance(c.varianceVsReferencePct)}
          <span className="block text-ods-small font-normal text-ods-slate">{c.referenceRate ? `reference ${fmtRate(c.referenceRate)}${c.referenceAsOf ? ` · ${formatDate(c.referenceAsOf)}` : ''}` : 'no reference rate yet'}</span>
        </Fig>
      </dl>
      <div className="flex flex-col gap-1 text-ods-small">
        <span>
          <span className="text-ods-slate">Reason:</span> “{c.reason}”
        </span>
        {c.override ? (
          <span className="text-ods-warning">
            <b>Override</b> of the {c.maxChangePct ?? ''} % limit: “{c.overrideReason ?? '—'}”
          </span>
        ) : null}
      </div>
      {c.refreshCount > 0 ? (
        <Note>
          Refreshed {c.refreshCount}× by the weekly review{c.refreshedAt ? ` (last ${formatDate(c.refreshedAt)})` : ''}
          {c.firstProposedAt ? `; first proposed ${formatDate(c.firstProposedAt)}` : ''}. The figures below are the latest.
        </Note>
      ) : null}
      <dl className="m-0 grid grid-cols-2 gap-2">
        <Fig label="Products stored in CNY">{c.cnyProductCount ?? '—'}</Fig>
        <Fig label="Price tiers stored in CNY">{c.cnyTierCount ?? '—'}</Fig>
      </dl>
      {c.top10.length ? (
        <div tabIndex={0} role="region" aria-label="Price impact of the proposed rate" className="overflow-x-auto rounded-ods-control">
          <table className="w-full border-separate border-spacing-0 text-ods-table">
            <caption className="pb-1 text-start text-ods-small font-semibold">Highest-value CNY products — USD now vs at the proposed rate</caption>
            <thead>
              <tr>
                <th scope="col" className={`${th} text-start`}>SKU</th>
                <th scope="col" className={`${th} text-end`}>CNY now</th>
                <th scope="col" className={`${th} text-end`}>USD now</th>
                <th scope="col" className={`${th} text-end`}>USD proposed</th>
              </tr>
            </thead>
            <tbody>
              {c.top10.map((t, i) => (
                <tr key={`${t.sku}-${i}`}>
                  <td className={`${td} font-mono`}>{t.sku}</td>
                  <td className={`${td} whitespace-nowrap text-end font-mono tabular-nums`}>{money(t.cnyAmount, 'CNY')}</td>
                  <td className={`${td} whitespace-nowrap text-end font-mono tabular-nums`}>{money(t.usdNow, 'USD')}</td>
                  <td className={`${td} whitespace-nowrap text-end font-mono font-semibold tabular-nums`}>{money(t.usdProposed, 'USD')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="m-0 text-ods-small text-ods-slate">No products are stored in CNY, so no listing price changes.</p>
      )}
      <div className="flex flex-wrap items-start gap-2">
        {gate.canApprove ? (
          <RunAction
            variant="primary"
            data-testid="fx-approve"
            action={(note) => decide(true, note)}
            prompt={{
              title: gate.selfApproval ? `Self-approve ${c.code}?` : `Approve ${c.code}?`,
              label: gate.selfApproval
                ? `You proposed this. Self-approval is on, so it is recorded as SELF-APPROVED. Optional note`
                : `Sets ${fmtRate(c.proposedRate)} CNY per USD${c.effectiveFrom ? ` from ${formatDate(c.effectiveFrom)}` : ' now'}. You may be asked for your 2-step code. Optional note`,
              confirmLabel: 'Approve rate',
            }}
          >
            {gate.selfApproval ? 'Approve (self-approval)' : 'Approve'}
          </RunAction>
        ) : null}
        {gate.canReject ? (
          <RunAction
            data-testid="fx-reject"
            action={(note) => decide(false, note)}
            prompt={{
              title: gate.mine ? `Withdraw ${c.code}` : `Reject ${c.code}`,
              label: gate.mine ? 'Reason (3 characters or more) — recorded as SELF-WITHDRAWN' : 'Reason for rejecting (3 characters or more)',
              confirmLabel: gate.mine ? 'Withdraw' : 'Reject',
              required: true,
            }}
          >
            {gate.mine ? 'Withdraw' : 'Reject'}
          </RunAction>
        ) : null}
      </div>
      {gate.blockedSelf ? (
        <p className="m-0 text-ods-small text-ods-slate">You proposed this rate, so another admin must approve it (self-approval is off: site setting fx.allow_self_approval). You can withdraw it.</p>
      ) : null}
      {gate.selfApproval ? <Note tone="warning">Self-approval is on (fx.allow_self_approval): approving your own proposal is recorded as SELF-APPROVED.</Note> : null}
    </div>
  );
}

/** Every decided rate change with its APR code (newest first). Phones: Proposed by / Decided by / note move under the code. */
export function OdsFxChangeHistory({ changes, name }: { changes: FxChange[]; name: (id: string) => string }) {
  const done = changes.filter((c) => c.status !== 'waiting');
  if (!done.length) return <EmptyState title="No rate changes yet" description="Proposals and decisions appear here with their approval code." />;
  const phoneHidden = 'hidden ods-tablet:table-cell';
  return (
    <div tabIndex={0} role="region" aria-label="Rate change history" className="overflow-x-auto rounded-ods-control" data-testid="fx-change-history">
      <table className="w-full border-separate border-spacing-0 text-ods-table">
        <thead>
          <tr>
            <th scope="col" className={`${th} text-start`}>Code</th>
            <th scope="col" className={`${th} text-start`}>Outcome</th>
            <th scope="col" className={`${th} text-start ${phoneHidden}`}>Proposed by</th>
            <th scope="col" className={`${th} text-start ${phoneHidden}`}>Decided by</th>
            <th scope="col" className={`${th} text-end`}>Before → after</th>
            <th scope="col" className={`${th} text-start ${phoneHidden}`}>Decision note</th>
            <th scope="col" className={`${th} text-start ${phoneHidden}`}>Decided</th>
          </tr>
        </thead>
        <tbody>
          {done.map((c) => {
            const after = rateAfter(c);
            const note = decisionNoteText(c.decisionNote);
            return (
              <tr key={c.id}>
                <td className={td}>
                  <b className="font-mono">{c.code}</b>
                  <span className="block text-ods-small text-ods-slate ods-tablet:hidden">
                    {proposerLabel(c, name)} → {c.approvedBy ? name(c.approvedBy) : '—'}
                    {c.decidedAt ? ` · ${formatDate(c.decidedAt)}` : ''}
                    {note ? ` · “${note}”` : ''}
                  </span>
                </td>
                <td className={td}>
                  <Outcome c={c} />
                </td>
                <td className={`${td} ${phoneHidden}`}>{proposerLabel(c, name)}</td>
                <td className={`${td} ${phoneHidden}`}>{c.approvedBy ? name(c.approvedBy) : '—'}</td>
                <td className={`${td} whitespace-nowrap text-end font-mono tabular-nums`}>
                  {fmtRate(c.currentRate)} → {after ? <b>{fmtRate(after)}</b> : <span className="font-sans text-ods-slate">unchanged</span>}
                  <span className="block font-sans text-ods-small text-ods-slate">proposed {fmtRate(c.proposedRate)}</span>
                </td>
                <td className={`${td} ${phoneHidden}`}>
                  <span className="block max-w-[260px] break-words">{note ?? '—'}</span>
                </td>
                <td className={`${td} whitespace-nowrap ${phoneHidden}`}>{c.decidedAt ? formatDate(c.decidedAt) : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
