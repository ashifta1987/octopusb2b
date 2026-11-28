'use client';
// ODS T9 · Client ODS UI + HeldResults state management for Warehouse OS (Part B).
import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useState, useTransition, type ReactNode } from 'react';
import { Panel } from '@octopus/ui/components/card';
import { StatusPill } from '@octopus/ui/components/status-pill';
import { InlineNotice } from '../../_components/sales-bits';
import { whToneFromLegacy, type WhTone } from '../_lib/wh-core';

export type RunResult = { ok: boolean; message?: string; error?: string; data?: unknown };
export type Msg = { ok: boolean; text: string } | null;

type Held = { testId: string; text: string };
type HeldApi = { hold: (h: Held) => void; drop: (testId: string) => void; items: Held[] };
const HeldCtx = createContext<HeldApi | null>(null);

/**
 * Reuses the classic HeldResults pattern: success messages stay pinned above the refreshed list
 * even when the originating row/form unmounts on server refresh (returns completed, exceptions
 * resolved, dispatch batches closed, freight pallets dispatched, carrier rules decided).
 */
export function HeldResults({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Held[]>([]);
  const hold = useCallback((h: Held) => setItems((xs) => [...xs.filter((x) => x.testId !== h.testId), h]), []);
  const drop = useCallback((testId: string) => setItems((xs) => (xs.some((x) => x.testId === testId) ? xs.filter((x) => x.testId !== testId) : xs)), []);
  return <HeldCtx.Provider value={{ hold, drop, items }}>{children}</HeldCtx.Provider>;
}

export function HeldResultsList({ testId = 'wh-held-results' }: { testId?: string }) {
  const ctx = useContext(HeldCtx);
  if (!ctx || ctx.items.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" aria-live="polite" data-testid={testId}>
      {ctx.items.map((h) => (
        <MsgLine key={h.testId} msg={{ ok: true, text: h.text }} testId={h.testId} />
      ))}
    </div>
  );
}

export function useRun(opts: { holdAs?: string; holdPrefix?: string } = {}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const held = useContext(HeldCtx);
  const holding = Boolean(opts.holdAs && held);
  const run = (p: () => Promise<RunResult>, after?: (r: RunResult) => void) =>
    start(async () => {
      if (holding) held!.drop(opts.holdAs!);
      const r = await p();
      if (r.ok && holding) {
        setMsg(null);
        held!.hold({ testId: opts.holdAs!, text: `${opts.holdPrefix ?? ''}${r.message ?? 'Done.'}` });
      } else {
        setMsg({ ok: r.ok, text: r.ok ? (r.message ?? 'Done.') : (r.error ?? 'Something went wrong.') });
      }
      if (r.ok) {
        after?.(r);
        router.refresh();
      }
    });
  return { pending, msg, run, setMsg };
}

export function MsgLine({ msg, testId }: { msg: Msg; testId: string }) {
  if (!msg) return null;
  return (
    <InlineNotice tone={msg.ok ? 'success' : 'danger'} role={msg.ok ? 'status' : 'alert'} testId={testId}>
      {msg.text}
    </InlineNotice>
  );
}

/** Focusable horizontal scroll container (axe scrollable-region-focusable). */
export function WhScrollRegion({ label, children, testId, className = '' }: {
  label: string; children: ReactNode; testId?: string; className?: string;
}) {
  return (
    <div tabIndex={0} role="region" aria-label={label} data-testid={testId} className={`ds-scroll overflow-x-auto ${className}`}>
      {children}
    </div>
  );
}

export function WhPanel({ title, subtitle, actions, children, noPadding, testId, id, className }: {
  title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; noPadding?: boolean; testId?: string; id?: string; className?: string;
}) {
  return (
    <Panel
      id={id}
      title={title}
      description={subtitle}
      actions={actions}
      headingLevel={2}
      bodyClassName={noPadding ? 'p-0' : undefined}
      className={className}
      data-testid={testId}
    >
      {children}
    </Panel>
  );
}

export function WhStatus({ tone, children, testId }: { tone: WhTone | 'ok' | 'warn' | 'bad' | 'info' | 'neutral'; children: ReactNode; testId?: string }) {
  const mapped: WhTone =
    tone === 'success' || tone === 'warning' || tone === 'danger' || tone === 'info' || tone === 'neutral'
      ? tone
      : whToneFromLegacy(tone);
  return <StatusPill tone={mapped} data-testid={testId}>{children}</StatusPill>;
}

/** ODS KPI card grid that assigns explicit per-tile data-testid attributes. */
export function WhTileGrid({ label, items, colsClass = 'grid-cols-2 lg:grid-cols-4' }: {
  label: string;
  items: { label: string; value: ReactNode; hint?: ReactNode; testId?: string }[];
  colsClass?: string;
}) {
  return (
    <section aria-label={label} className={`grid gap-3 ${colsClass}`}>
      {items.map((item) => (
        <div
          key={item.label}
          data-testid={item.testId}
          className="flex min-w-0 flex-col gap-1 rounded-ods-card border border-ods-line bg-ods-surface p-ods-pad-card shadow-ods-card"
        >
          <div className="text-ods-label font-semibold text-ods-slate">{item.label}</div>
          <div className="text-ods-h1 font-bold leading-tight text-ods-navy tabular-nums">{item.value}</div>
          {item.hint ? <div className="text-ods-small text-ods-slate">{item.hint}</div> : null}
        </div>
      ))}
    </section>
  );
}
