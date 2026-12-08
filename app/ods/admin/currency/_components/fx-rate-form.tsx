'use client';

import { useRef } from 'react';
import { Button } from '@octopus/ui/components/button';
import { Modal } from '@octopus/ui/components/modal';
import { formatDate } from '@octopus/ui/format';
import { LocalDateTimeInput } from '@/components/admin/currency-switch';
import { money } from '@/lib/format';
import { referenceCheck, referenceCheckText } from '@/app/admin/currency/fx-review';
import { useFxRateConfirm, type PreviewRateAction, type SetRateAction } from '@/app/admin/currency/use-fx-rate-confirm';
import { Note, ResultLine, fieldCls, hintCls, labelCls } from '../../_website/ods-form';

type Props = {
  setRate: SetRateAction;
  preview: PreviewRateAction;
  currentRate: number | null;
  referenceRate: number | null;
  warnPct: number;
};

/** ODS Website › Currency: "Set new approved rate" → impact preview dialog → set_fx_rate (owner spec §5). */
export function OdsFxRateForm({ setRate, preview, currentRate, referenceRate, warnPct }: Props) {
  const formRef = useRef<HTMLFormElement>(null);
  const f = useFxRateConfirm(formRef, setRate, preview);
  const p = f.pending;
  const shownRate = p ? (p.preview?.rate ?? p.rate) : '';
  const check = referenceCheck(shownRate, referenceRate, warnPct);
  return (
    <form ref={formRef} onSubmit={f.onSubmit} aria-label="Set approved rate" data-testid="fx-form" className="flex min-w-0 flex-col gap-4">
      <div className="grid gap-4 ods-tablet:grid-cols-2">
        <label className={labelCls}>
          Rate (CNY per 1 USD)
          <input name="rate" className={`${fieldCls} text-end font-mono`} inputMode="decimal" required placeholder={currentRate ? String(currentRate) : '7.1'} pattern="[0-9]+([.,][0-9]{1,6})?" />
        </label>
        <div className={labelCls}>
          <label htmlFor="fx-from">Effective from</label>
          <LocalDateTimeInput id="fx-from" name="effective_from" isoName="effective_from_iso" />
          <span className={hintCls}>Leave empty for now, or schedule a future time.</span>
        </div>
        <label className={`${labelCls} ods-tablet:col-span-2`}>
          Note
          <input name="note" className={fieldCls} maxLength={200} placeholder="e.g. Monthly review, bank rate 1 Nov" />
        </label>
      </div>
      <div data-testid="save-bar" className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" loading={f.checking || f.saving} loadingText={f.checking ? 'Checking impact…' : 'Saving…'}>
          Review and set rate
        </Button>
        <ResultLine state={f.state} />
      </div>
      <Modal
        open={!!p}
        onClose={f.cancel}
        size="md"
        title={p ? `Set ${shownRate} CNY per USD?` : 'Set rate'}
        description={
          p ? (
            <>
              {currentRate ? `Replaces ${currentRate}. ` : 'No approved rate is in force yet. '}
              {p.scheduled ? `Takes effect ${formatDate(p.effectiveIso)}; cached USD prices are recomputed then.` : 'Takes effect now; cached USD prices are recomputed in the same step.'}
              {p.note ? ` Note: “${p.note}”.` : ''}
            </>
          ) : undefined
        }
        confirmLabel="Confirm and set rate"
        onConfirm={f.confirm}
      >
        {p ? (
          <div className="flex min-w-0 flex-col gap-3" data-testid="fx-impact">
            <Note tone={check.state === 'warn' ? 'warning' : 'info'}>{referenceCheckText(check, 'This rate')}</Note>
            {p.preview ? (
              <>
                <dl className="m-0 grid grid-cols-2 gap-2">
                  <div className="rounded-ods-control border border-ods-line px-3 py-2">
                    <dt className="text-ods-small text-ods-slate">Products stored in CNY</dt>
                    <dd className="m-0 text-ods-h2 font-bold tabular-nums">{p.preview.products}</dd>
                  </div>
                  <div className="rounded-ods-control border border-ods-line px-3 py-2">
                    <dt className="text-ods-small text-ods-slate">Price tiers stored in CNY</dt>
                    <dd className="m-0 text-ods-h2 font-bold tabular-nums">{p.preview.priceTiers}</dd>
                  </div>
                </dl>
                {p.preview.top.length ? (
                  <div tabIndex={0} role="region" aria-label="Price impact" className="overflow-x-auto rounded-ods-control">
                    <table className="w-full border-separate border-spacing-0 text-ods-table">
                      <caption className="pb-1 text-start text-ods-small font-semibold">Highest-value CNY products — USD price now vs at the new rate</caption>
                      <thead>
                        <tr>
                          {['Product', 'CNY price', 'USD now', 'USD new'].map((h, i) => (
                            <th key={h} scope="col" className={`whitespace-nowrap border-b border-ods-line-strong bg-ods-canvas px-2 py-1.5 text-ods-label font-semibold text-ods-slate ${i ? 'text-end' : 'text-start'}`}>
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {p.preview.top.map((t) => (
                          <tr key={t.id}>
                            <td className="max-w-[200px] truncate border-b border-ods-line px-2 py-1.5" title={t.title}>{t.title}</td>
                            <td className="whitespace-nowrap border-b border-ods-line px-2 py-1.5 text-end font-mono tabular-nums">{money(t.cnyCents, 'CNY')}</td>
                            <td className="whitespace-nowrap border-b border-ods-line px-2 py-1.5 text-end font-mono tabular-nums">{money(t.oldUsdCents, 'USD')}</td>
                            <td className="whitespace-nowrap border-b border-ods-line px-2 py-1.5 text-end font-mono font-semibold tabular-nums">{money(t.newUsdCents, 'USD')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="m-0 text-ods-small text-ods-slate">No products are stored in CNY, so no listing price changes.</p>
                )}
              </>
            ) : (
              <Note tone="warning">Impact preview unavailable ({p.unavailable}). You can still set the rate.</Note>
            )}
          </div>
        ) : null}
      </Modal>
    </form>
  );
}
