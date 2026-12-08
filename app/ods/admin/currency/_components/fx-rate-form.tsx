'use client';

import { useRef } from 'react';
import { Button } from '@octopus/ui/components/button';
import { Modal } from '@octopus/ui/components/modal';
import { formatDate } from '@octopus/ui/format';
import { LocalDateTimeInput } from '@/components/admin/currency-switch';
import { money } from '@/lib/format';
import { fmtRate, referenceCheck, referenceCheckText } from '@/app/admin/currency/fx-review';
import { useFxProposal, type PreviewRateAction, type ProposeRateAction } from '@/app/admin/currency/use-fx-proposal';
import { Note, ResultLine, fieldCls, hintCls, labelCls } from '../../_website/ods-form';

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

/** ODS Website › Currency: "Propose a rate change" → impact preview dialog → propose_fx_rate (migration 351). */
export function OdsFxProposeForm({ propose, preview, currentRate, referenceRate, warnPct, maxChangePct, waitingCode }: Props) {
  const formRef = useRef<HTMLFormElement>(null);
  const f = useFxProposal(formRef, propose, preview, { currentRate, maxChangePct });
  const p = f.pending;
  const shownRate = p ? fmtRate(p.preview?.rate ?? p.rate) : '';
  const check = referenceCheck(p ? (p.preview?.rate ?? p.rate) : null, referenceRate, warnPct);
  const blocked = !!waitingCode;
  return (
    <form ref={formRef} onSubmit={f.onSubmit} aria-label="Propose a rate change" data-testid="fx-form" className="flex min-w-0 flex-col gap-4">
      {blocked ? <Note tone="warning">{waitingCode} is waiting for a decision. Approve or reject it before proposing another rate.</Note> : null}
      <div className="grid gap-4 ods-tablet:grid-cols-2">
        <label className={labelCls}>
          Rate (CNY per 1 USD)
          <input name="rate" className={`${fieldCls} text-end font-mono`} inputMode="decimal" required disabled={blocked} placeholder={currentRate ? String(currentRate) : '7.1'} pattern="[0-9]+([.,][0-9]{1,6})?" />
        </label>
        <div className={labelCls}>
          <label htmlFor="fx-from">Effective from</label>
          <LocalDateTimeInput id="fx-from" name="effective_from" isoName="effective_from_iso" disabled={blocked} />
          <span className={hintCls}>Optional. Empty = as soon as it is approved.</span>
        </div>
        <label className={`${labelCls} ods-tablet:col-span-2`}>
          Reason
          <textarea name="reason" className={`${fieldCls} min-h-[72px]`} required minLength={5} maxLength={1000} disabled={blocked} placeholder="e.g. Monthly review — bank rate 7.18 on 1 Dec" />
          <span className={hintCls}>Required, 5 characters or more. The approver sees it; it becomes the rate&apos;s note.</span>
        </label>
        {f.needsOverride ? (
          <div className="flex flex-col gap-3 rounded-ods-control border border-ods-warning/30 bg-ods-warning-tint px-3 py-3 ods-tablet:col-span-2" data-testid="fx-override">
            <label className="flex items-start gap-2 text-ods-small font-semibold text-ods-warning">
              <input type="checkbox" name="override" className="mt-1" />
              Override the {maxChangePct} % limit for this proposal
            </label>
            <label className={labelCls}>
              Override reason
              <input name="override_reason" className={fieldCls} maxLength={500} />
              <span className={hintCls}>Required with override, 5 characters or more. Recorded on the approval.</span>
            </label>
          </div>
        ) : null}
      </div>
      <div data-testid="save-bar" className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={blocked} loading={f.checking || f.saving} loadingText={f.checking ? 'Checking impact…' : 'Sending…'}>
          Review and propose
        </Button>
        <ResultLine state={f.state} />
      </div>
      <Modal
        open={!!p}
        onClose={f.cancel}
        size="md"
        title={p ? `Propose ${shownRate} CNY per USD?` : 'Propose rate'}
        description={
          p ? (
            <>
              {currentRate ? `Rate in force: ${currentRate}. ` : 'No approved rate is in force yet. '}
              Nothing changes until another admin approves it{p.scheduled ? `; then it takes effect ${formatDate(p.effectiveIso)}` : ''}.
            </>
          ) : undefined
        }
        confirmLabel="Send for approval"
        onConfirm={f.confirm}
      >
        {p ? (
          <div className="flex min-w-0 flex-col gap-3" data-testid="fx-impact">
            <p className="m-0 text-ods-small">
              Reason: “{p.reason}”
              {p.override ? (
                <>
                  {' '}
                  · <b className="text-ods-warning">Override</b>: “{p.overrideReason}”
                </>
              ) : null}
            </p>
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
                      <caption className="pb-1 text-start text-ods-small font-semibold">Highest-value CNY products — USD price now vs at the proposed rate</caption>
                      <thead>
                        <tr>
                          {['Product', 'CNY price', 'USD now', 'USD proposed'].map((h, i) => (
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
              <Note tone="warning">Impact preview unavailable ({p.unavailable}). You can still propose the rate; the approver sees the figures.</Note>
            )}
          </div>
        ) : null}
      </Modal>
    </form>
  );
}
