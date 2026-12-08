'use client';

import { useActionState, useEffect, useState, useTransition, type FormEvent, type RefObject } from 'react';
import { goStepUp } from '@/components/admin/client';
import type { FxPreviewResult } from './actions';
import { exceedsMaxChange, isScheduled, type FxPreview } from './fx-review';

export type FxR = { ok: true; message?: string } | { ok: false; error: string; redirect?: string; code?: string | null };
export type ProposeRateAction = (prev: FxR | null, fd: FormData) => Promise<FxR>;
export type PreviewRateAction = (rate: string) => Promise<FxPreviewResult | FxR>;

export type PendingProposal = {
  fd: FormData;
  /** the rate as typed (shown back in the dialog) */
  rate: string;
  /** ISO effective time, or '' for "when approved" */
  effectiveIso: string;
  /** effective more than a minute from now */
  scheduled: boolean;
  reason: string;
  override: boolean;
  overrideReason: string;
  preview: FxPreview | null;
  /** why the preview is missing (function unreachable, sample screen …) */
  unavailable: string | null;
};

/**
 * Propose-rate flow for both Currency screens (migration 351): submit → impact preview (previewFxRate, read-only) →
 * confirmation dialog with the figures → proposeFxRate (propose_fx_rate RPC). Nothing applies until another admin approves.
 * A change over fx.max_change_pct reveals the override checkbox + reason (checked here first, and again when the DB answers
 * FX_CHANGE_TOO_LARGE). Step-up redirects like ActionForm (goStepUp).
 */
export function useFxProposal(
  formRef: RefObject<HTMLFormElement | null>,
  propose: ProposeRateAction,
  preview: PreviewRateAction,
  limits: { currentRate: number | null; maxChangePct: number },
) {
  const [overrideAsked, setOverrideAsked] = useState(false);
  const [state, dispatch, saving] = useActionState(async (prev: FxR | null, fd: FormData) => {
    const r = await propose(prev, fd);
    goStepUp(r);
    if (r.ok) setOverrideAsked(false);
    else if (r.code === 'FX_CHANGE_TOO_LARGE') setOverrideAsked(true);
    return r;
  }, null);
  const [pending, setPending] = useState<PendingProposal | null>(null);
  const [localError, setLocalError] = useState<FxR | null>(null);
  const [checking, start] = useTransition();
  const [, startSave] = useTransition();

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state, formRef]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const rate = String(fd.get('rate') ?? '').trim();
    const override = fd.get('override') === 'on';
    setLocalError(null);
    if (!override && exceedsMaxChange(rate.replace(',', '.'), limits.currentRate, limits.maxChangePct)) {
      setOverrideAsked(true);
      setLocalError({ ok: false, error: `This is more than ${limits.maxChangePct} % from the rate in force. Tick override and give the reason to propose it anyway.`, code: 'FX_CHANGE_TOO_LARGE' });
      return;
    }
    start(async () => {
      const res = await preview(rate);
      if (!res.ok) {
        if (goStepUp(res)) return;
        setLocalError(res);
        return;
      }
      const p = 'preview' in res ? res.preview : null;
      const effectiveIso = String(fd.get('effective_from_iso') ?? '');
      setPending({
        fd,
        rate,
        effectiveIso,
        scheduled: isScheduled(effectiveIso, Date.now()),
        reason: String(fd.get('reason') ?? '').trim(),
        override,
        overrideReason: String(fd.get('override_reason') ?? '').trim(),
        preview: p,
        unavailable: p ? null : ('unavailable' in res && res.unavailable) || 'No preview data.',
      });
    });
  };

  const confirm = () => {
    const fd = pending?.fd;
    setPending(null);
    if (fd) startSave(() => dispatch(fd));
  };

  return { onSubmit, state: localError ?? state, saving, checking, pending, needsOverride: overrideAsked, cancel: () => setPending(null), confirm };
}
