'use client';
import { useState } from 'react';

/**
 * A two-way converter at the approved rate, for the Currency page.
 *
 * The page already states the rate and shows one worked example, but staff
 * pricing a shipment or checking a supplier invoice were doing the arithmetic
 * by hand against a figure on screen. The rate here is always the approved
 * (manual) one — never the reference rate, which is for comparison only — so
 * what this converts at is what billing uses.
 *
 * Nothing is saved: it is a calculator, not a setting. The rate is changed
 * above, by an Admin, with step-up and an audit entry.
 */
export function CurrencyConverter({ rate }: { rate: number }) {
  // Held as text so a half-typed "1." is not rewritten under the cursor.
  const [usd, setUsd] = useState('100');
  const [cny, setCny] = useState((100 * rate).toFixed(2));

  const parse = (v: string) => {
    const n = Number(v.replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  const onUsd = (v: string) => {
    setUsd(v);
    const n = parse(v);
    setCny(n == null ? '' : (n * rate).toFixed(2));
  };
  const onCny = (v: string) => {
    setCny(v);
    const n = parse(v);
    setUsd(n == null ? '' : (n / rate).toFixed(2));
  };

  const bad = usd !== '' && parse(usd) == null;

  return (
    <div className="px-6 pb-6">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
        <label className="block">
          <span className="block text-sm font-semibold mb-1">US dollars</span>
          <span className="flex items-center gap-2">
            <span className="mono text-muted">US$</span>
            <input
              className="input mono"
              inputMode="decimal"
              value={usd}
              onChange={(e) => onUsd(e.target.value)}
              aria-label="Amount in US dollars"
            />
          </span>
        </label>
        <span className="hidden sm:block pb-2 text-muted" aria-hidden>
          ⇄
        </span>
        <label className="block">
          <span className="block text-sm font-semibold mb-1">Chinese yuan</span>
          <span className="flex items-center gap-2">
            <span className="mono text-muted">CN¥</span>
            <input
              className="input mono"
              inputMode="decimal"
              value={cny}
              onChange={(e) => onCny(e.target.value)}
              aria-label="Amount in Chinese yuan"
            />
          </span>
        </label>
      </div>
      <p className="mt-3 text-sm text-muted">
        {bad ? (
          <span className="text-coral-text font-semibold">Enter a number.</span>
        ) : (
          <>
            At the approved rate, <b className="mono">{rate.toLocaleString('en-US', { maximumFractionDigits: 6 })}</b> CNY
            per USD. Converts both ways as you type; nothing is saved.
          </>
        )}
      </p>
    </div>
  );
}
