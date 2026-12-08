'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { money } from '@/lib/format';
import { changeListingCurrency } from '@/app/distributor/products/currency-actions';

/**
 * "Change currency…" for a saved listing (staff with products edit + approve). A listing's currency is locked once it has a
 * price; this is the explicit action that converts (CNY → USD) or replaces (new prices in the target currency) the stored prices.
 */
export function ChangeCurrency({ productId, current, fxRate }: { productId: string; current: 'USD' | 'CNY'; fxRate: number | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'reconvert' | 'replace'>(current === 'CNY' ? 'reconvert' : 'replace');
  const [rows, setRows] = useState<{ min_qty: number; price: number }[]>([{ min_qty: 1, price: NaN }]);
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [pending, start] = useTransition();
  const to: 'USD' | 'CNY' = current === 'CNY' ? 'USD' : 'CNY';
  const target = mode === 'reconvert' ? 'USD' : to;

  const submit = () => start(async () => {
    setMsg(null);
    const r = await changeListingCurrency(productId, target, mode, rows, note);
    if (!r.ok) {
      if ('redirect' in r && r.redirect) { window.location.href = r.redirect; return; }
      setMsg({ tone: 'bad', text: r.error });
      return;
    }
    const usd = r.data?.min_price_usd_cents;
    setMsg({ tone: 'ok', text: `${r.message}${usd != null ? ` · buyers see from ${money(usd, 'USD')}` : ''}` });
    setOpen(false);
    router.refresh();
  });

  if (!open) {
    return (
      <div className="mt-1">
        <button type="button" className="text-xs font-semibold text-coral-text underline" onClick={() => setOpen(true)}>Change currency…</button>
        {msg && <p className={msg.tone === 'ok' ? 'text-xs text-green-700 mt-1' : 'text-xs text-coral-text mt-1'} role="status">{msg.text}</p>}
      </div>
    );
  }
  return (
    <div className="mt-2 rounded-[10px] border border-line p-3 space-y-3 text-sm" role="group" aria-label="Change listing currency">
      <p className="font-semibold">Change this listing from {current}</p>
      {current === 'CNY' && (
        <label className="flex gap-2 items-start">
          <input type="radio" name="cc-mode" checked={mode === 'reconvert'} onChange={() => setMode('reconvert')} />
          <span>Convert to USD at the fixed rate{fxRate ? <> (<span className="mono">{fxRate}</span> CNY/USD)</> : ' (no rate set)'} — every stored RMB price is converted once.</span>
        </label>
      )}
      <label className="flex gap-2 items-start">
        <input type="radio" name="cc-mode" checked={mode === 'replace'} onChange={() => setMode('replace')} />
        <span>Enter new prices in {to} (for example the factory’s quote). Nothing is converted.</span>
      </label>
      {mode === 'replace' && (
        <div className="space-y-2">
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2">
              <input aria-label={`From qty, tier ${i + 1}`} type="number" min={1} className="input mono" value={Number.isFinite(r.min_qty) ? r.min_qty : ''} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, min_qty: e.target.valueAsNumber } : x)))} />
              <input aria-label={`Price per unit in ${to}, tier ${i + 1}`} type="number" min={0} step="0.01" className="input mono" placeholder={to === 'CNY' ? '¥' : '$'} value={Number.isFinite(r.price) ? r.price : ''} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, price: e.target.valueAsNumber } : x)))} />
              <button type="button" className="btn btn-ghost btn-sm" disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRows([...rows, { min_qty: (rows.at(-1)?.min_qty || 1) * 5, price: NaN }])}>+ Add tier</button>
        </div>
      )}
      <input aria-label="Reason (kept in the audit log)" className="input" maxLength={200} placeholder="Reason (kept in the audit log)" value={note} onChange={(e) => setNote(e.target.value)} />
      {msg && <p className="text-xs text-coral-text" role="alert">{msg.text}</p>}
      <div className="flex gap-2">
        <button type="button" className="btn btn-primary btn-sm" disabled={pending} onClick={submit}>{pending ? 'Changing…' : `Change to ${target}`}</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}
