'use client';

import { useEffect, useRef } from 'react';
import { Field } from '@/components/admin/ui';
import { StepUpLink } from '@/components/admin/client';
import { LocalDateTimeInput } from '@/components/admin/currency-switch';
import { fmtDate, money } from '@/lib/format';
import { fmtRate, referenceCheck, referenceCheckText } from './fx-review';
import { useFxProposal, type PendingProposal, type PreviewRateAction, type ProposeRateAction } from './use-fx-proposal';

type Props = {
  propose: ProposeRateAction;
  preview: PreviewRateAction;
  currentRate: number | null;
  referenceRate: number | null;
  warnPct: number;
  maxChangePct: number;
  /** code of the rate change already waiting (proposing is blocked until it is decided) */
  waitingCode: string | null;
};

/** Classic Admin › Currency: "Propose a rate change" with the impact-preview confirmation (migration 351, owner spec §5). */
export function FxProposeForm({ propose, preview, currentRate, referenceRate, warnPct, maxChangePct, waitingCode }: Props) {
  const formRef = useRef<HTMLFormElement>(null);
  const f = useFxProposal(formRef, propose, preview, { currentRate, maxChangePct });
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (f.pending && !d.open) d.showModal();
    if (!f.pending && d.open) d.close();
  }, [f.pending]);
  const st = f.state;
  const blocked = !!waitingCode;
  return (
    <>
      <form ref={formRef} onSubmit={f.onSubmit} className="px-6 pb-6 grid gap-4 sm:grid-cols-2" aria-label="Propose a rate change">
        {blocked && (
          <div className="sm:col-span-2 rounded-[10px] border px-4 py-3 text-sm bg-warn-bg border-warn-line text-warn" role="status">
            {waitingCode} is waiting for a decision. Approve or reject it before proposing another rate.
          </div>
        )}
        <Field label="Rate (CNY per 1 USD)" htmlFor="fx-rate">
          <input id="fx-rate" name="rate" className="input mono" inputMode="decimal" required disabled={blocked} placeholder={currentRate ? String(currentRate) : '7.1'} pattern="[0-9]+([.,][0-9]{1,6})?" />
        </Field>
        <Field label="Effective from" htmlFor="fx-from" hint="Optional. Empty = as soon as it is approved.">
          <LocalDateTimeInput id="fx-from" name="effective_from" isoName="effective_from_iso" disabled={blocked} />
        </Field>
        <Field label="Reason" htmlFor="fx-reason" className="sm:col-span-2" hint="Required, 5 characters or more. The approver sees it; it becomes the rate's note.">
          <textarea id="fx-reason" name="reason" className="input min-h-[72px]" required minLength={5} maxLength={1000} disabled={blocked} placeholder="e.g. Monthly review — bank rate 7.18 on 1 Dec" />
        </Field>
        {f.needsOverride && (
          <div className="sm:col-span-2 grid gap-3 rounded-[10px] border border-warn-line bg-warn-bg px-4 py-3">
            <label className="flex items-start gap-2 text-sm font-semibold text-warn">
              <input type="checkbox" name="override" className="mt-1" />
              Override the {maxChangePct} % limit for this proposal
            </label>
            <Field label="Override reason" htmlFor="fx-override-reason" hint="Required with override, 5 characters or more. Recorded on the approval.">
              <input id="fx-override-reason" name="override_reason" className="input" maxLength={500} />
            </Field>
          </div>
        )}
        <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
          <button type="submit" className="btn btn-primary" disabled={blocked || f.checking || f.saving}>
            {f.checking ? 'Checking impact…' : f.saving ? 'Sending…' : 'Review and propose'}
          </button>
          {st && (!st.ok && st.error === 'STEP_UP_REQUIRED' ? (
            <span role="alert" className="inline-flex items-center gap-2 text-sm text-bad">Please re-enter your 2FA code. <StepUpLink redirect={st.redirect} /></span>
          ) : st.ok ? (
            <span role="status" className="text-sm text-ok font-semibold">✓ {st.message ?? 'Proposed'}</span>
          ) : (
            <span role="alert" className="text-sm text-bad">{st.error}</span>
          ))}
        </div>
      </form>
      <dialog
        ref={ref}
        onClose={f.cancel}
        aria-labelledby="fx-confirm-title"
        className="m-auto w-[min(96vw,760px)] max-h-[92vh] rounded-[12px] border border-line bg-white p-0 text-ink backdrop:bg-black/40"
      >
        {f.pending && <ConfirmBody p={f.pending} currentRate={currentRate} referenceRate={referenceRate} warnPct={warnPct} onCancel={f.cancel} onConfirm={f.confirm} />}
      </dialog>
    </>
  );
}

function ConfirmBody({ p, currentRate, referenceRate, warnPct, onCancel, onConfirm }: {
  p: PendingProposal; currentRate: number | null; referenceRate: number | null; warnPct: number; onCancel: () => void; onConfirm: () => void;
}) {
  const shownRate = fmtRate(p.preview?.rate ?? p.rate);
  const check = referenceCheck(p.preview?.rate ?? p.rate, referenceRate, warnPct);
  return (
    <div className="flex max-h-[92vh] flex-col">
      <div className="px-5 sm:px-6 pt-5 pb-3 border-b border-line">
        <h2 id="fx-confirm-title" className="text-[20px] font-extrabold">Propose {shownRate} CNY per USD?</h2>
        <p className="mt-1 text-sm text-muted">
          {currentRate ? <>Rate in force: <b className="mono text-ink">{currentRate}</b>. </> : 'No approved rate is in force yet. '}
          Nothing changes until another admin approves it{p.scheduled ? <>; then it takes effect <b className="text-ink">{fmtDate(p.effectiveIso, true)}</b></> : ''}.
        </p>
        <p className="mt-1 text-sm">Reason: “{p.reason}”{p.override && <> · <b className="text-warn">Override</b>: “{p.overrideReason}”</>}</p>
      </div>
      <div className="overflow-y-auto px-5 sm:px-6 py-4 grid gap-4">
        <div className={check.state === 'warn' ? 'rounded-[10px] border px-4 py-3 text-sm bg-warn-bg border-warn-line text-warn' : 'rounded-[10px] border px-4 py-3 text-sm bg-tint border-coral-text/30 text-coral-text'} role="status">
          {referenceCheckText(check, 'This rate')}
        </div>
        {p.preview ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-[10px] border border-line px-4 py-3"><div className="text-sm text-muted">Products stored in CNY</div><div className="mt-1 text-2xl font-extrabold tabular-nums">{p.preview.products}</div></div>
              <div className="rounded-[10px] border border-line px-4 py-3"><div className="text-sm text-muted">Price tiers stored in CNY</div><div className="mt-1 text-2xl font-extrabold tabular-nums">{p.preview.priceTiers}</div></div>
            </div>
            {p.preview.top.length ? (
              <div>
                <h3 className="text-sm font-bold mb-2">Highest-value CNY products — USD price now vs at the proposed rate</h3>
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Price impact">
                  <table className="w-full border-collapse text-sm">
                    <thead>
                      <tr>
                        <th className="th">Product</th>
                        <th className="th text-right">CNY price</th>
                        <th className="th text-right">USD now</th>
                        <th className="th text-right">USD proposed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.preview.top.map((t) => (
                        <tr key={t.id}>
                          <td className="td max-w-[220px] truncate" title={t.title}>{t.title}</td>
                          <td className="td text-right mono whitespace-nowrap">{money(t.cnyCents, 'CNY')}</td>
                          <td className="td text-right mono whitespace-nowrap">{money(t.oldUsdCents, 'USD')}</td>
                          <td className="td text-right mono whitespace-nowrap font-semibold">{money(t.newUsdCents, 'USD')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : <p className="text-sm text-muted">No products are stored in CNY, so no listing price changes.</p>}
          </>
        ) : (
          <div className="rounded-[10px] border px-4 py-3 text-sm bg-warn-bg border-warn-line text-warn" role="status">Impact preview unavailable ({p.unavailable}). You can still propose the rate; the approver sees the figures.</div>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-3 border-t border-line px-5 sm:px-6 py-4">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-primary" onClick={onConfirm} autoFocus>Send for approval</button>
      </div>
    </div>
  );
}
