'use client';
// Retirement controls on the product editor: Pause / Resume (one click, no reason), Archive (guarded dialog), Unarchive
// (back to draft, the publish checklist re-runs, nothing is published), Delete (shown always; disabled with the reason
// when the product has history), and — whenever the product holds stock — the retirement runbook as a checklist.
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { Archive, CirclePause, Play, RotateCcw, Trash2 } from 'lucide-react';
import { actionClass } from '@octopus/ui/actions';
import { ArchiveDialog } from './archive-dialog';
import { deleteProductAction, retirementStatusAction, setProductPausedAction, unarchiveProductAction, type RetirementStatus } from './retirement-actions';

export function RetirementControls({ productId, status, canEdit, onStatus }: {
  productId: string; status: string; canEdit: boolean; onStatus?: (s: RetirementStatus['status']) => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [info, setInfo] = useState<RetirementStatus | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [dialog, setDialog] = useState(false);

  // the database row is the truth for status — the editor's copy is synced from it after every action
  const load = () => retirementStatusAction([productId]).then((r) => {
    if (!r.ok) return;
    const row = r.rows[0] ?? null;
    setInfo(row);
    if (row && row.status !== status) onStatus?.(row.status);
  });
  useEffect(() => { void load(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId, status]);

  const run = (f: () => Promise<{ ok: boolean; error?: string } & Record<string, unknown>>, okText: (r: Record<string, unknown>) => string) =>
    start(async () => {
      const r = await f();
      setMsg(r.ok ? { ok: true, text: okText(r) } : { ok: false, text: r.error ?? 'Something went wrong.' });
      if (r.ok) router.refresh();
      void load();
    });

  const deleteWhy = info && info.delete_blockers.length ? `Can't delete — ${info.delete_blockers.join('; ')}. Archive it instead.` : undefined;
  const showRunbook = info && (info.on_hand > 0 || info.reserved > 0);

  return (
    <div className="space-y-2" data-testid="retirement-controls">
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          {status === 'active' ? (
            <button type="button" className={actionClass('warning', 'outline')} disabled={pending} data-testid="pause-btn"
              onClick={() => run(() => setProductPausedAction(productId, true), () => 'Paused — hidden from merchants, no new orders. Stock untouched.')}><CirclePause className="act-i" aria-hidden="true" />Pause</button>
          ) : null}
          {status === 'paused' ? (
            <button type="button" className={actionClass('success', 'outline')} disabled={pending} data-testid="resume-btn"
              onClick={() => run(() => setProductPausedAction(productId, false), () => 'Back on sale.')}><Play className="act-i" aria-hidden="true" />Resume selling</button>
          ) : null}
          {status !== 'archived' ? (
            <button type="button" className={actionClass('warning', 'outline')} disabled={pending} onClick={() => setDialog(true)} data-testid="archive-btn"><Archive className="act-i" aria-hidden="true" />Archive…</button>
          ) : (
            <button type="button" className={actionClass('edit', 'outline')} disabled={pending} data-testid="unarchive-btn"
              onClick={() => run(() => unarchiveProductAction(productId), (r) => {
                const b = (r.blockers as string[]) ?? [];
                return b.length ? `Back to draft. Before it can be published again: ${b.join(' · ')}` : 'Back to draft. The publish checklist passes — publish it when ready.';
              })}><RotateCcw className="act-i" aria-hidden="true" />Unarchive</button>
          )}
          <button type="button" className={actionClass('destructive', 'outline')} disabled={pending || Boolean(deleteWhy) || !info} title={deleteWhy} data-testid="delete-btn"
            onClick={() => { if (window.confirm('Delete this product permanently? This cannot be undone.')) run(() => deleteProductAction(productId).then((r) => { if (r.ok) router.push('/office/dropship'); return r; }), () => 'Deleted.'); }}>
            <Trash2 className="act-i" aria-hidden="true" />
            Delete
          </button>
        </div>
      ) : null}
      {deleteWhy ? <p className="m-0 text-[12px] text-muted" data-testid="delete-why">{deleteWhy}</p> : null}
      {msg ? <p className={`m-0 text-[13px] ${msg.ok ? 'text-ok' : 'text-bad'}`} role={msg.ok ? 'status' : 'alert'} data-testid="retirement-msg">{msg.text}</p> : null}
      {showRunbook ? (
        <div className="rounded-[10px] border border-line p-3 text-[13px]" data-testid="retirement-runbook">
          <div className="font-semibold text-ink">Retiring a product that holds stock — in this order</div>
          <ol className="m-0 mt-1 ps-5 space-y-0.5">
            {info!.runbook.map((s) => (
              <li key={s.step} className={s.done ? 'text-ok' : ''}>{s.done ? '✓ ' : ''}{s.step}</li>
            ))}
          </ol>
          <div className="mt-1 text-muted">On hand {info!.on_hand} · reserved {info!.reserved}{info!.bins.length ? ` · ${info!.bins.map((b) => `${b.qty} in ${b.bin}`).join(', ')}` : ''}</div>
        </div>
      ) : null}
      {dialog ? <ArchiveDialog productIds={[productId]} onClose={() => { setDialog(false); router.refresh(); void load(); }} /> : null}
    </div>
  );
}
