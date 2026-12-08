'use client';
// Archive dialog (list bulk action and the product editor). Evaluates every chosen product first:
//   reserved > 0 → blocked (named, never archived); on hand > 0 → per-bin quantities + a typed reason, with "Pause
//   instead" as the primary action; open inbound notices → listed with links and an offer to cancel them; blocked lots
//   → named. With none of these it still asks for confirmation naming the products. Results are reported per product.
import Link from 'next/link';
import { useEffect, useState, useTransition } from 'react';
import { Archive, CirclePause, X } from 'lucide-react';
import { actionClass } from '@octopus/ui/actions';
import {
  archiveProductsAction, retirementStatusAction, setProductPausedAction, type ArchiveResult, type RetirementStatus,
} from './retirement-actions';

export function ArchiveDialog({ productIds, onClose, onDone }: { productIds: string[]; onClose: () => void; onDone?: () => void }) {
  const [pending, start] = useTransition();
  const [rows, setRows] = useState<RetirementStatus[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [cancelNotices, setCancelNotices] = useState(false);
  const [results, setResults] = useState<{ results: ArchiveResult[]; notices: string[]; paused?: string[] } | null>(null);

  const idsKey = productIds.join(',');
  useEffect(() => {
    let live = true;
    void retirementStatusAction(idsKey.split(',')).then((r) => {
      if (!live) return;
      if (r.ok) setRows(r.rows); else setErr(r.error);
    });
    return () => { live = false; };
  }, [idsKey]);

  const blocked = (rows ?? []).filter((r) => r.reserved > 0);
  const withStock = (rows ?? []).filter((r) => r.reserved === 0 && r.on_hand > 0);
  const inbound = (rows ?? []).flatMap((r) => r.inbound.map((n) => ({ ...n, model_no: r.model_no })));
  const lots = (rows ?? []).flatMap((r) => r.blocked_lots.map((l) => ({ lot: l, model_no: r.model_no })));
  const archivable = (rows ?? []).filter((r) => r.reserved === 0 && r.status !== 'archived');
  const needReason = withStock.length > 0;
  const why = archivable.length === 0 ? 'Nothing here can be archived' : needReason && !reason.trim() ? 'Type a reason — stock is on hand' : undefined;

  const archive = () => start(async () => {
    const r = await archiveProductsAction(archivable.map((x) => x.id), reason, cancelNotices ? inbound.map((n) => ({ id: n.id })) : []);
    if (r.ok) { setResults({ results: r.results, notices: r.notices }); onDone?.(); } else setErr(r.error);
  });
  const pauseInstead = () => start(async () => {
    const paused: string[] = [];
    for (const p of (rows ?? []).filter((x) => x.status === 'active')) {
      const r = await setProductPausedAction(p.id, true);
      paused.push(r.ok ? `${p.model_no} paused — no new orders, stock untouched.` : `${p.model_no}: ${r.error}`);
    }
    setResults({ results: [], notices: [], paused: paused.length ? paused : ['None of these products is live, so there was nothing to pause.'] });
    onDone?.();
  });

  return (
    <div role="dialog" aria-modal="true" aria-label="Archive products" className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" data-testid="archive-dialog">
      <div className="max-h-[88vh] w-full max-w-[760px] overflow-auto rounded-[14px] bg-white p-5 shadow-xl space-y-4 text-[14px]">
        <h2 className="m-0 text-[20px] font-bold text-ink">Archive {productIds.length === 1 ? 'product' : `${productIds.length} products`}</h2>
        {err ? <p className="m-0 text-bad" role="alert">{err}</p> : null}
        {!rows && !err ? <p className="m-0 text-muted">Checking stock, orders and inbound notices…</p> : null}

        {results ? (
          <div className="space-y-2" data-testid="archive-results">
            {results.paused?.map((t) => <p key={t} className="m-0 text-ok">{t}</p>)}
            {results.results.map((r) => (
              <p key={r.id} className={`m-0 ${r.result === 'skipped' ? 'text-bad' : 'text-ok'}`} data-testid={`archive-result-${r.model_no}`}>
                <span className="mono">{r.model_no}</span>: {r.result === 'archived' ? 'archived (any stock stays in Warehouse OS)' : r.result === 'already_archived' ? 'was already archived' : `skipped — ${r.reason}`}
              </p>
            ))}
            {results.notices.map((t, i) => <p key={i} className="m-0 text-muted">{t}</p>)}
            <button type="button" className={actionClass('secondary', 'outline')} onClick={onClose}><X className="act-i" aria-hidden="true" />Close</button>
          </div>
        ) : rows ? (
          <>
            <ul className="m-0 ps-5 space-y-0.5" data-testid="archive-products">
              {rows.map((r) => <li key={r.id}><span className="mono">{r.model_no}</span> · {r.title} <span className="text-muted">({r.status})</span></li>)}
            </ul>
            {blocked.length ? (
              <div className="rounded-[10px] border border-bad/30 bg-bad-bg p-3 text-bad" role="alert" data-testid="archive-blocked">
                <strong>Can’t be archived:</strong>
                <ul className="m-0 ps-5">{blocked.map((r) => <li key={r.id}><span className="mono">{r.model_no}</span> — {r.reserved} unit(s) reserved for {r.open_orders} open order(s). Those orders must still ship.</li>)}</ul>
              </div>
            ) : null}
            {withStock.length ? (
              <div className="rounded-[10px] border border-warn-line bg-warn-bg p-3 space-y-2" data-testid="archive-stock-warning">
                <strong className="text-warn">Stock is on hand — archiving does not remove it.</strong>
                {withStock.map((r) => (
                  <div key={r.id}>
                    <span className="mono">{r.model_no}</span>: {r.on_hand} on hand
                    {r.bins.length ? <> — {r.bins.map((b) => `${b.qty} in ${b.bin}`).join(', ')}</> : null}
                    {r.unplaced ? <> · {r.unplaced} not yet in a bin</> : null}
                  </div>
                ))}
                <p className="m-0 text-[13px]">Pausing stops new orders and is reversible. To get rid of the stock, return it to the supplier, write it off or transfer it in Warehouse OS.</p>
                <label className="block">
                  <span className="ds-label">Reason for archiving with stock *</span>
                  <textarea className="ds-input w-full !py-2" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="archive-reason" />
                </label>
              </div>
            ) : null}
            {inbound.length ? (
              <div className="rounded-[10px] border border-warn-line bg-warn-bg p-3 space-y-1" data-testid="archive-inbound">
                <strong className="text-warn">Open inbound notices</strong>
                <ul className="m-0 ps-5">{inbound.map((n) => <li key={n.id}><Link className="underline" href={`/office/warehouse/receive/${n.code}`}>{n.code}</Link> ({n.status}) · {n.model_no}</li>)}</ul>
                <label className="flex items-center gap-2"><input type="checkbox" checked={cancelNotices} onChange={(e) => setCancelNotices(e.target.checked)} data-testid="archive-cancel-notices" /> Cancel these notices as part of archiving</label>
              </div>
            ) : null}
            {lots.length ? (
              <div className="rounded-[10px] border border-warn-line bg-warn-bg p-3 text-warn" data-testid="archive-lots">
                <strong>Blocked lots waiting for a supervisor:</strong> {lots.map((l) => `${l.lot} (${l.model_no})`).join(', ')}
              </div>
            ) : null}
            {!blocked.length && !withStock.length && !inbound.length && !lots.length ? (
              <p className="m-0">Archive {archivable.map((r) => r.model_no).join(', ')}? Merchants will no longer see {archivable.length === 1 ? 'it' : 'them'}.</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {withStock.length ? (
                <>
                  <button type="button" className={actionClass('warning', 'solid')} onClick={pauseInstead} disabled={pending} data-testid="archive-pause-instead"><CirclePause className="act-i" aria-hidden="true" />Pause instead</button>
                  <button type="button" className={actionClass('warning', 'outline')} onClick={archive} disabled={pending || Boolean(why)} title={why} data-testid="archive-confirm"><Archive className="act-i" aria-hidden="true" />Archive anyway</button>
                </>
              ) : (
                <button type="button" className={actionClass('warning', 'solid')} onClick={archive} disabled={pending || Boolean(why)} title={why} data-testid="archive-confirm"><Archive className="act-i" aria-hidden="true" />Archive</button>
              )}
              <button type="button" className={actionClass('secondary', 'outline')} onClick={onClose} disabled={pending}><X className="act-i" aria-hidden="true" />Cancel</button>
            </div>
            {why && archivable.length === 0 ? <p className="m-0 text-[13px] text-muted">{why}.</p> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
