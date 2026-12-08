// Classic Admin › Currency: the waiting rate change and the rate-change history (migration 351). Server-rendered; the
// Approve / Reject buttons are today's RunButton (step-up redirect handled there via goStepUp).
import { RunButton } from '@/components/admin/client';
import { EmptyState, StatusBadge, Table } from '@/components/ui';
import { fmtDate, money } from '@/lib/format';
import {
  FX_OUTCOME_LABEL, decisionNoteText, fmtRate, fmtVariance, fxOutcome, rateAfter, type FxChange, type FxOutcome,
} from './fx-review';

type R = { ok: true; message?: string } | { ok: false; error: string; redirect?: string };
const OUTCOME_TONE: Record<FxOutcome, 'gray' | 'amber' | 'blue' | 'green' | 'red'> = {
  waiting: 'amber', approved: 'green', 'self-approved': 'green', rejected: 'red', 'self-withdrawn': 'gray', other: 'gray',
};

export const proposerLabel = (c: Pick<FxChange, 'source' | 'requestedBy'>, name: (id: string) => string) =>
  c.source === 'weekly' || !c.requestedBy ? 'Weekly review (automatic)' : name(c.requestedBy);

export function OutcomeBadge({ c }: { c: Pick<FxChange, 'status' | 'decisionNote'> }) {
  const o = fxOutcome(c);
  return <StatusBadge status={o} label={FX_OUTCOME_LABEL[o]} tone={OUTCOME_TONE[o]} />;
}

function Fig({ label, children, tone }: { label: string; children: React.ReactNode; tone?: 'warn' }) {
  return (
    <div className={`rounded-[10px] border px-4 py-3 ${tone === 'warn' ? 'border-warn-line bg-warn-bg' : 'border-line'}`}>
      <div className="text-sm text-muted">{label}</div>
      <div className="mt-1 text-xl font-extrabold tabular-nums break-words">{children}</div>
    </div>
  );
}

export function PendingChange({ c, name, gate, approve, reject }: {
  c: FxChange;
  name: (id: string) => string;
  gate: { canApprove: boolean; canReject: boolean; selfApproval: boolean; blockedSelf: boolean; mine: boolean };
  approve: (note?: string) => Promise<R>;
  reject: (note?: string) => Promise<R>;
}) {
  const over = c.maxChangePct != null && c.varianceVsCurrentPct != null && Math.abs(c.varianceVsCurrentPct) > c.maxChangePct;
  return (
    <div className="px-6 pb-6 grid gap-4">
      <p className="text-sm">
        <b className="mono">{c.code}</b> · proposed by <b>{proposerLabel(c, name)}</b> {c.requestedAt && <>on {fmtDate(c.requestedAt, true)} {new Date(c.requestedAt).getFullYear()}</>}
        {c.effectiveFrom && <> · effective {fmtDate(c.effectiveFrom, true)} once approved</>}
      </p>
      <div className="grid gap-3 grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4">
        <Fig label="Proposed (CNY per USD)"><span className="mono">{fmtRate(c.proposedRate)}</span></Fig>
        <Fig label="In force"><span className="mono">{fmtRate(c.currentRate)}</span></Fig>
        <Fig label="vs rate in force" tone={over ? 'warn' : undefined}>{fmtVariance(c.varianceVsCurrentPct)}{c.maxChangePct != null && <span className="block text-xs font-normal text-muted">limit {c.maxChangePct} %</span>}</Fig>
        <Fig label="vs reference (ECB)">{fmtVariance(c.varianceVsReferencePct)}<span className="block text-xs font-normal text-muted">{c.referenceRate ? `reference ${fmtRate(c.referenceRate)}${c.referenceAsOf ? ` · ${fmtDate(c.referenceAsOf)}` : ''}` : 'no reference rate yet'}</span></Fig>
      </div>
      <div className="text-sm grid gap-1">
        <div><span className="text-muted">Reason:</span> “{c.reason}”</div>
        {c.override && <div className="text-warn"><b>Override</b> of the {c.maxChangePct ?? ''} % limit: “{c.overrideReason ?? '—'}”</div>}
        {c.refreshCount > 0 && (
          <div className="text-coral-text">Refreshed {c.refreshCount}× by the weekly review{c.refreshedAt && <> (last {fmtDate(c.refreshedAt, true)})</>}{c.firstProposedAt && <>; first proposed {fmtDate(c.firstProposedAt, true)}</>}. The figures below are the latest.</div>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Fig label="Products stored in CNY">{c.cnyProductCount ?? '—'}</Fig>
        <Fig label="Price tiers stored in CNY">{c.cnyTierCount ?? '—'}</Fig>
      </div>
      {c.top10.length ? (
        <div>
          <h3 className="text-sm font-bold mb-2">Highest-value CNY products — USD now vs at the proposed rate</h3>
          <Table head={['SKU', 'CNY now', 'USD now', 'USD proposed']}>
            {c.top10.map((t, i) => (
              <tr key={`${t.sku}-${i}`}>
                <td className="td mono text-sm">{t.sku}</td>
                <td className="td mono text-right whitespace-nowrap">{money(t.cnyAmount, 'CNY')}</td>
                <td className="td mono text-right whitespace-nowrap">{money(t.usdNow, 'USD')}</td>
                <td className="td mono text-right whitespace-nowrap font-semibold">{money(t.usdProposed, 'USD')}</td>
              </tr>
            ))}
          </Table>
        </div>
      ) : <p className="text-sm text-muted">No products are stored in CNY, so no listing price changes.</p>}
      <div className="flex flex-wrap items-start gap-3">
        {gate.canApprove && (
          <RunButton className="btn btn-primary" action={approve}
            prompt={gate.selfApproval
              ? `You proposed ${c.code}. Self-approval is on, so this is recorded as SELF-APPROVED. Optional note:`
              : `Approve ${c.code}: set ${fmtRate(c.proposedRate)} CNY per USD${c.effectiveFrom ? ` from ${fmtDate(c.effectiveFrom, true)}` : ' now'}. You will be asked for your 2FA code if it is older than 10 minutes. Optional note:`}>
            {gate.selfApproval ? 'Approve (self-approval)' : 'Approve'}
          </RunButton>
        )}
        {gate.canReject && (
          <RunButton className="btn btn-ghost" action={reject} prompt={gate.mine ? `Withdraw ${c.code}? It is recorded as SELF-WITHDRAWN. Reason (3 characters or more):` : `Reject ${c.code}. Reason (3 characters or more):`}>
            {gate.mine ? 'Withdraw' : 'Reject'}
          </RunButton>
        )}
      </div>
      {gate.blockedSelf && <p className="text-sm text-muted">You proposed this rate, so another admin must approve it (self-approval is off: site setting fx.allow_self_approval). You can withdraw it.</p>}
      {gate.selfApproval && <p className="text-sm text-warn">Self-approval is on (fx.allow_self_approval): approving your own proposal is recorded as SELF-APPROVED.</p>}
    </div>
  );
}

export function FxChangeHistory({ changes, name }: { changes: FxChange[]; name: (id: string) => string }) {
  const done = changes.filter((c) => c.status !== 'waiting');
  const empty = <EmptyState title="No rate changes yet" body="Proposals and decisions appear here with their approval code." />;
  return (
    <>
      <div className="hidden md:block">
        <Table head={['Code', 'Outcome', 'Proposed by', 'Decided by', 'Rate before → after', 'Decision note', 'Decided']} empty={empty}>
          {done.map((c) => (
            <tr key={c.id} className="align-top">
              <td className="td mono font-semibold whitespace-nowrap">{c.code}</td>
              <td className="td"><OutcomeBadge c={c} /></td>
              <td className="td text-sm">{proposerLabel(c, name)}</td>
              <td className="td text-sm">{c.approvedBy ? name(c.approvedBy) : '—'}</td>
              <td className="td mono whitespace-nowrap">{fmtRate(c.currentRate)} → {rateAfter(c) ? <b>{fmtRate(rateAfter(c))}</b> : <span className="text-muted">unchanged</span>}<div className="text-xs text-muted font-sans">proposed {fmtRate(c.proposedRate)}</div></td>
              <td className="td text-sm max-w-[260px] break-words">{decisionNoteText(c.decisionNote) ?? '—'}</td>
              <td className="td text-sm whitespace-nowrap">{c.decidedAt ? `${fmtDate(c.decidedAt, true)} ${new Date(c.decidedAt).getFullYear()}` : '—'}</td>
            </tr>
          ))}
        </Table>
      </div>
      <ul className="md:hidden px-4 pb-4 grid gap-2" aria-label="Rate change history">
        {done.length ? done.map((c) => (
          <li key={c.id} className="rounded-[10px] border border-line px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <span className="mono font-semibold">{c.code}</span>
              <OutcomeBadge c={c} />
            </div>
            <div className="mt-1 mono">{fmtRate(c.currentRate)} → {rateAfter(c) ? <b>{fmtRate(rateAfter(c))}</b> : <span className="text-muted font-sans text-sm">unchanged (proposed {fmtRate(c.proposedRate)})</span>}</div>
            <div className="mt-1 text-sm text-muted">By {proposerLabel(c, name)} · decided by {c.approvedBy ? name(c.approvedBy) : '—'}{c.decidedAt && ` · ${fmtDate(c.decidedAt, true)}`}</div>
            {decisionNoteText(c.decisionNote) && <div className="mt-1 text-sm break-words">“{decisionNoteText(c.decisionNote)}”</div>}
          </li>
        )) : <li>{empty}</li>}
      </ul>
    </>
  );
}
