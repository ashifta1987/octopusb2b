'use client';

import { useActionState, useEffect, useState, useTransition, type FormEvent, type RefObject } from 'react';
import { goStepUp } from '@/components/admin/client';
import type { FxPreviewResult } from './actions';
import { isScheduled, type FxPreview } from './fx-review';

type R = { ok: true; message?: string } | { ok: false; error: string; redirect?: string };
export type SetRateAction = (prev: R | null, fd: FormData) => Promise<R>;
export type PreviewRateAction = (rate: string) => Promise<FxPreviewResult | R>;

export type PendingRate = {
  fd: FormData;
  /** the rate as typed (shown back in the dialog) */
  rate: string;
  /** ISO effective time, or '' for "now" */
  effectiveIso: string;
  /** effective more than a minute from now (set_fx_rate schedules it) */
  scheduled: boolean;
  note: string;
  preview: FxPreview | null;
  /** why the preview is missing (function unreachable, sample screen …) */
  unavailable: string | null;
};

/**
 * Set-rate flow for both Currency screens (owner spec §5): submit → read the impact preview (previewFxRate, read-only)
 * → confirmation dialog with the figures → only then call setFxRate (set_fx_rate RPC). Step-up 2FA redirects exactly
 * like ActionForm (goStepUp), on the preview and on the save.
 */
export function useFxRateConfirm(formRef: RefObject<HTMLFormElement | null>, setRate: SetRateAction, preview: PreviewRateAction) {
  const [state, dispatch, saving] = useActionState(async (prev: R | null, fd: FormData) => {
    const r = await setRate(prev, fd);
    goStepUp(r);
    return r;
  }, null);
  const [pending, setPending] = useState<PendingRate | null>(null);
  const [previewError, setPreviewError] = useState<R | null>(null);
  const [checking, start] = useTransition();
  const [, startSave] = useTransition();

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state, formRef]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const rate = String(fd.get('rate') ?? '').trim();
    setPreviewError(null);
    start(async () => {
      const res = await preview(rate);
      if (!res.ok) {
        if (goStepUp(res)) return;
        setPreviewError(res);
        return;
      }
      const p = 'preview' in res ? res.preview : null;
      const effectiveIso = String(fd.get('effective_from_iso') ?? '');
      setPending({
        fd,
        rate,
        effectiveIso,
        scheduled: isScheduled(effectiveIso, Date.now()),
        note: String(fd.get('note') ?? '').trim(),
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

  return { onSubmit, state: previewError ?? state, saving, checking, pending, cancel: () => setPending(null), confirm };
}

