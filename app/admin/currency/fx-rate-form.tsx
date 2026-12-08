'use client';

import { useEffect, useRef } from 'react';
import { Field } from '@/components/admin/ui';
import { StepUpLink } from '@/components/admin/client';
import { LocalDateTimeInput } from '@/components/admin/currency-switch';
import { fmtDate, money } from '@/lib/format';
import { referenceCheck, referenceCheckText } from './fx-review';
import { useFxRateConfirm, type PendingRate, type PreviewRateAction, type SetRateAction } from './use-fx-rate-confirm';

type Props = {
  setRate: SetRateAction;
  preview: PreviewRateAction;
  currentRate: number | null;
  referenceRate: number | null;
  warnPct: number;
};

/** Classic Admin › Currency: "Set new approved rate" with an impact-preview confirmation (owner spec §5). */
export function FxRateForm({ setRate, preview, currentRate, referenceRate, warnPct }: Props) {
  const formRef = useRef<HTMLFormElement>(null);
  const f = useFxRateConfirm(formRef, setRate, preview);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (f.pending && !d.open) d.showModal();
    if (!f.pending && d.open) d.close();
  }, [f.pending]);
  const st = f.state;
  return (
    <>
      <form ref={formRef} onSubmit={f.onSubmit} className="px-6 pb-6 grid gap-4 sm:grid-cols-2" aria-label="Set new approved rate">
        <Field label="Rate (CNY per 1 USD)" htmlFor="fx-rate">
          <input id="fx-rate" name="rate" className="input mono" inputMode="decimal" required placeholder={currentRate ? String(currentRate) : '7.1'} pattern="[0-9]+([.,][0-9]{1,6})?" />
        </Field>
        <Field label="Effective from" htmlFor="fx-from" hint="Leave empty for now, or schedule a future time.">
          <LocalDateTimeInput id="fx-from" name="effective_from" isoName="effective_from_iso" />
        </Field>
        <Field label="Note" htmlFor="fx-note" className="sm:col-span-2">
          <input id="fx-note" name="note" className="input" maxLength={200} placeholder="e.g. Monthly review, bank rate 1 Nov" />
        </Field>
        <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
          <button type="submit" className="btn btn-primary" disabled={f.checking || f.saving}>
            {f.checking ? 'Checking impact…' : f.saving ? 'Saving…' : 'Review and set rate'}
          </button>
          {st && (!st.ok && st.error === 'STEP_UP_REQUIRED' ? (
            <span role="alert" className="inline-flex items-center gap-2 text-sm text-bad">Please re-enter your 2FA code. <StepUpLink redirect={st.redirect} /></span>
          ) : st.ok ? (
            <span role="status" className="text-sm text-ok font-semibold">✓ {('message' in st && st.message) || 'Saved'}</span>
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
  p: PendingRate; currentRate: number | null; referenceRate: number | null; warnPct: number; onCancel: () => void; onConfirm: () => void;
}) {
  const scheduled = p.scheduled;
  const shownRate = p.preview?.rate ?? p.rate;
  const check = referenceCheck(shownRate, referenceRate, warnPct);
  return (
    <div className="flex max-h-[92vh] flex-col">
      <div className="px-5 sm:px-6 pt-5 pb-3 border-b border-line">
        <h2 id="fx-confirm-title" className="text-[20px] font-extrabold">Set {shownRate} CNY per USD?</h2>
        <p className="mt-1 text-sm text-muted">
          {currentRate ? <>Replaces <b className="mono text-ink">{currentRate}</b>. </> : 'No approved rate is in force yet. '}
          {scheduled ? <>Takes effect <b className="text-ink">{fmtDate(p.effectiveIso, true)}</b>; cached USD prices are recomputed then.</> : 'Takes effect now; cached USD prices are recomputed in the same step.'}
          {p.note && <> Note: “{p.note}”.</>}
        </p>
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
                <h3 className="text-sm font-bold mb-2">Highest-value CNY products — USD price now vs at the new rate</h3>
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Price impact">
                  <table className="w-full border-collapse text-sm">
                    <thead>
                      <tr>
                        <th className="th">Product</th>
                        <th className="th text-right">CNY price</th>
                        <th className="th text-right">USD now</th>
                        <th className="th text-right">USD new</th>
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
          <div className="rounded-[10px] border px-4 py-3 text-sm bg-warn-bg border-warn-line text-warn" role="status">Impact preview unavailable ({p.unavailable}). You can still set the rate.</div>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-3 border-t border-line px-5 sm:px-6 py-4">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-primary" onClick={onConfirm} autoFocus>Confirm and set rate</button>
      </div>
    </div>
  );
}
