'use client';
// "Suggest codes" next to the HS field: 3 candidate cards (code, nomenclature text, reason, confidence, the
// distinguishing question; no duty per candidate since migration 308). "Use this code" fills the HS field only. The attestation tick stays a separate,
// untouched human action — this component has no access to it.
import { useState, useTransition } from 'react';
import { CircleCheck } from 'lucide-react';
import { actionClass } from '@octopus/ui/actions';
import { DsIcon } from '@/components/dropship-ui';
import { acceptHsSuggestionAction, suggestHsCodesAction, type SuggestInput, type SuggestResult } from './hs-suggest-actions';

const CONF: Record<string, string> = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' };

export function HsSuggestPanel({ canEdit, getInput, onUse }: {
  canEdit: boolean;
  getInput: () => SuggestInput;
  onUse: (code: string) => void;
}) {
  const [pending, start] = useTransition();
  const [res, setRes] = useState<SuggestResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [used, setUsed] = useState<{ index: number } | null>(null);

  const suggest = () => {
    setErr(null);
    setUsed(null);
    start(async () => {
      const r = await suggestHsCodesAction(getInput());
      if (r.ok) setRes(r.data);
      else setErr(r.error);
    });
  };
  const use = (i: number) => {
    if (!res) return;
    start(async () => {
      const r = await acceptHsSuggestionAction(res.runId, i);
      if (!r.ok) { setErr(r.error); return; }
      onUse(r.code);
      setUsed({ index: i });
    });
  };

  return (
    <div className="space-y-3" data-testid="hs-suggest">
      <button type="button" className={actionClass('utility', 'outline')} onClick={suggest} disabled={!canEdit || pending} data-testid="hs-suggest-btn">
        <DsIcon name="search" size={16} />
        {pending && !res ? 'Looking up codes…' : 'Suggest codes'}
      </button>
      {err ? <p className="m-0 text-[13px] text-bad" role="alert">{err}</p> : null}
      {res ? (
        <div className="space-y-2" data-testid="hs-suggest-results">
          {res.candidates.length === 0 ? (
            <p className="m-0 text-[13px] text-warn" role="status">No plausible candidate could be suggested. Classify this product by hand.</p>
          ) : (
            <ol className="m-0 p-0 list-none grid gap-2 md:grid-cols-3">
              {res.candidates.map((c, i) => (
                <li key={c.code} className={`rounded-[10px] border p-3 text-[13px] space-y-1.5 ${used?.index === i ? 'border-ink bg-tint/40' : 'border-line bg-white'}`} data-testid="hs-candidate">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <strong className="mono text-[15px]">{c.code.slice(0, 4)}.{c.code.slice(4)}</strong>
                    <span className="ds-badge ds-badge-neutral" data-testid="hs-confidence">{CONF[c.confidence]}</span>
                  </div>
                  <div className="text-[11.5px] text-muted">{c.source_label}</div>
                  {c.heading ? <div className="text-[12px]"><span className="text-muted">Heading {c.code.slice(0, 4)}: </span>{c.heading}</div> : null}
                  <div className="text-[12px]" data-testid="hs-tariff-text"><span className="text-muted">Subheading: </span>{c.subheading}</div>
                  <div data-testid="hs-reason"><span className="text-muted">Why: </span>{c.reason}</div>
                  {c.question ? (
                    <div className="rounded-[8px] bg-warn-bg px-2 py-1 text-warn" data-testid="hs-question"><strong>Check: </strong>{c.question}</div>
                  ) : null}
                  <button type="button" className={`${actionClass('success', 'soft', 'sm')} w-full`} onClick={() => use(i)} disabled={!canEdit || pending} data-testid="hs-use-code">
                    <CircleCheck className="act-i" aria-hidden="true" />
                    Use this code
                  </button>
                </li>
              ))}
            </ol>
          )}
          {res.notes.length ? <ul className="m-0 ps-4 text-[12px] text-muted">{res.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
          {used ? (
            <p className="m-0 text-[13px] text-ok" role="status" data-testid="hs-used-msg">
              {res.candidates[used.index].code} put in the HS field (not saved yet, not checked).
            </p>
          ) : null}
          <p className="m-0 text-[12.5px] font-semibold text-ink" data-testid="hs-not-a-check">
            A suggestion is not a check. Confirm against the tariff for each destination before ticking the box below.
          </p>
          <p className="m-0 text-[11px] text-muted">
            {res.model ? `Model ${res.model} · ` : ''}prompt {res.promptVersion} · run recorded for audit
          </p>
        </div>
      ) : null}
    </div>
  );
}
