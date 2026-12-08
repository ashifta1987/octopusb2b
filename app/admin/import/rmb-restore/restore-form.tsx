'use client';
import { useState, useTransition } from 'react';
import { money } from '@/lib/format';
import { Card, Table, StatusBadge } from '@/components/ui';
import { commitRmbRestore, previewRmbRestore, type RestoreResult } from './actions';

export function RmbRestoreForm() {
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [res, setRes] = useState<RestoreResult | null>(null);
  const [committed, setCommitted] = useState(false);
  const [pending, start] = useTransition();

  const onFile = async (f: File | undefined) => { if (f) { setText(await f.text()); setRes(null); setCommitted(false); } };
  const preview = () => start(async () => { setCommitted(false); setRes(await previewRmbRestore(text)); });
  const commit = () => start(async () => {
    const r = await commitRmbRestore(text, note);
    if (r.redirect) { window.location.href = r.redirect; return; }
    setRes(r); setCommitted(true);
  });
  const ready = res?.rows.filter((r) => r.status === 'ready').length ?? 0;

  return (
    <div className="grid gap-6">
      <Card title="1 · The sheet">
        <div className="px-6 pb-6 grid gap-3">
          <input type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={(e) => onFile(e.target.files?.[0])} />
          <textarea aria-label="Or paste the CSV" className="input mono min-h-[140px]" placeholder={'sku,min_qty,price_cny\nXTW-0002,1,91.00\n\n(or cost_cny for factory cost — one of the two, never both)'} value={text} onChange={(e) => { setText(e.target.value); setRes(null); setCommitted(false); }} />
          <div><button type="button" className="btn btn-primary btn-sm" disabled={pending || !text.trim()} onClick={preview}>{pending && !res ? 'Checking…' : 'Preview'}</button></div>
        </div>
      </Card>

      {res && (
        <Card title={committed ? '3 · Result' : '2 · Check, then restore'} action={res.rate ? <span className="text-xs text-muted">Fixed rate {res.rate} CNY per USD</span> : <span className="text-xs text-coral-text">No CNY rate set</span>}>
          {res.sentence && (
            <p className={`mx-6 mb-3 rounded-[10px] px-4 py-3 text-sm font-semibold ${res.mode === 'cost' ? 'bg-amber-50 text-amber-900' : 'bg-blue-50 text-ink'}`} role="status">
              {res.sentence}
            </p>
          )}
          {res.error && <p className="px-6 text-sm text-coral-text" role="alert">{res.error}</p>}
          {res.fileErrors.map((e) => <p key={e} className="px-6 text-sm text-coral-text">{e}</p>)}
          {res.rows.length > 0 && <Table head={['SKU', 'Listing', 'Now', res.mode === 'cost' ? 'Factory cost tiers (CNY)' : 'RMB tiers (as quoted)', 'Buyers see from', 'Status']}>
            {res.rows.map((r) => (
              <tr key={r.sku} className="align-top">
                <td className="td mono font-semibold">{r.sku}</td>
                <td className="td text-sm max-w-[260px]">{r.title ?? '—'}</td>
                <td className="td mono text-sm">{r.current ?? '—'}</td>
                <td className="td mono text-sm">{r.tiers.map((t) => `${t.min_qty}+ ${money(t.price_fen, 'CNY')}`).join(' · ') || '—'}</td>
                <td className="td mono text-sm">{r.usd_from_cents != null ? money(r.usd_from_cents, 'USD') : '—'}</td>
                <td className="td text-sm">
                  <StatusBadge status={r.status} label={{ ready: 'Ready', error: 'Not restorable', done: 'Restored', failed: 'Failed' }[r.status]}
                    tone={r.status === 'done' ? 'green' : r.status === 'ready' ? 'blue' : 'red'} />
                  {r.message && <div className="text-xs text-muted mt-1 max-w-[220px]">{r.message}</div>}
                </td>
              </tr>
            ))}
          </Table>}
          {!committed && (
            <div className="px-6 py-4 flex flex-wrap gap-3 items-center">
              <input aria-label="Reason (kept in the audit log)" className="input max-w-[360px]" maxLength={160} placeholder="Reason, e.g. China team sheet 10 Dec" value={note} onChange={(e) => setNote(e.target.value)} />
              <button type="button" className="btn btn-primary btn-sm" disabled={pending || !ready}
                onClick={() => { if (res.mode === 'price' && window.confirm(`Restore the LISTING PRICE of ${ready} listing(s) in CNY? Buyers' US dollar prices change to the figures shown.`)) commit(); }}>
                {pending ? 'Restoring…' : `Restore ${ready} listing(s)`}
              </button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
