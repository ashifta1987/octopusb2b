'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { BL_RELEASE_STATE_LABEL, type BlReleaseState } from '@/lib/orders/gates';

type Res = { ok: boolean; error?: string; message?: string };

export function ClassicBlReleaseControl({
  shipmentId,
  orderId,
  blNumber: initialBl,
  blReleaseState,
  releaseBl,
}: {
  shipmentId: string;
  orderId: string;
  blNumber: string | null;
  blReleaseState: string | null;
  releaseBl: (shipmentId: string, input: { releaseState: 'released' | 'telex_released' | 'surrendered'; blNumber?: string; reason?: string; orderId?: string }) => Promise<Res>;
}) {
  const router = useRouter();
  const [blNumber, setBlNumber] = useState(initialBl ?? '');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const rel = (blReleaseState ?? 'held') as BlReleaseState;
  const released = rel === 'released' || rel === 'telex_released' || rel === 'surrendered';

  if (released) {
    return (
      <span className="text-xs font-semibold text-ok">
        {BL_RELEASE_STATE_LABEL[rel] ?? rel} {initialBl ? `(${initialBl})` : ''}
      </span>
    );
  }

  const run = (state: 'released' | 'telex_released' | 'surrendered') => {
    setErr(null);
    setMsg(null);
    start(async () => {
      const r = await releaseBl(shipmentId, { releaseState: state, blNumber: blNumber.trim() || undefined, orderId });
      if (!r.ok) {
        setErr(r.error ?? 'Blocked');
        return;
      }
      setMsg(r.message ?? 'Released');
      router.refresh();
    });
  };

  return (
    <div className="space-y-1 text-xs" data-testid={`classic-bl-ctrl-${shipmentId}`}>
      <div className="flex flex-wrap items-center gap-1">
        <input aria-label="Bill of Lading number" className="input mono w-28 py-1 text-xs" value={blNumber} onChange={(e) => setBlNumber(e.target.value)} placeholder="BL #" />
        <button type="button" className="btn btn-primary btn-sm" disabled={pending} onClick={() => run('released')} data-testid="release-bl-btn">Release BL</button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={pending} onClick={() => run('telex_released')} data-testid="telex-release-bl-btn">Telex</button>
      </div>
      {msg && <div className="text-ok">{msg}</div>}
      {err && <div className="text-bad" role="alert">{err}</div>}
    </div>
  );
}
