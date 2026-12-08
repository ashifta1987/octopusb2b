/**
 * Dropship store-currency rates (dropship_fx_rates keeps "units of the currency per 1 USD", 6 decimals).
 * Shared by the Admin › Currency form and its tests.
 */

/** "3.6725" / "3,6725" → 3.6725; anything else (blank, negative, >6 decimals, > 100 000) → NaN */
export function parseStoreRate(v: string): number {
  const t = v.trim();
  if (!/^[0-9]+([.,][0-9]{1,6})?$/.test(t)) return NaN;
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n <= 100000 ? Math.round(n * 1e6) / 1e6 : NaN;
}

/** Percentage change of `next` against `prev` (null when there is no previous rate). */
export function rateChangePct(prev: number | null | undefined, next: number): number | null {
  if (prev == null || !(prev > 0)) return null;
  return ((next - prev) / prev) * 100;
}

export type StoreFxRow = { id: string; currency: string; rate_per_usd: number; source_name: string; effective_from: string; recorded_by: string | null; created_at: string };

/** The rate in force per currency: latest effective_from <= now, ties broken by created_at (same rule as ds_fx_for). */
export function currentStoreRates(rows: StoreFxRow[], now: number = Date.now()): Map<string, StoreFxRow> {
  const t = (s: string) => Date.parse(s);
  const out = new Map<string, StoreFxRow>();
  for (const r of rows) {
    if (t(r.effective_from) > now) continue;
    const cur = out.get(r.currency);
    if (!cur || t(r.effective_from) > t(cur.effective_from) || (t(r.effective_from) === t(cur.effective_from) && t(r.created_at) > t(cur.created_at))) out.set(r.currency, r);
  }
  return out;
}
