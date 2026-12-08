/**
 * Admin › Currency — pure helpers shared by the classic page and the ODS screen (owner spec §5).
 * No money arithmetic here: USD figures come from the database (min_price_usd_cents, fx_rate_change_preview →
 * round_minor). These helpers only pick rows, compare RATES (not amounts) and shape data for display.
 */

export type FxRateLike = { id: string; rate: number | string; source: string; effective_from: string; created_at: string };

/** Default for site_settings 'fx.reference_warn_pct' (migration 350). */
export const DEFAULT_REFERENCE_WARN_PCT = 2;

/** site_settings 'fx.reference_warn_pct' (jsonb number, percent) → a positive finite number, else the default. */
export function parseWarnPct(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_REFERENCE_WARN_PCT;
}

const newestFirst = (a: FxRateLike, b: FxRateLike) =>
  a.effective_from === b.effective_from ? b.created_at.localeCompare(a.created_at) : b.effective_from.localeCompare(a.effective_from);

/** Same rule as current_fx_rate_id(): the latest MANUAL row with effective_from <= now (ties: newest created_at). */
export function rateInForce<T extends FxRateLike>(rates: readonly T[], nowIso: string): T | null {
  const ms = Date.parse(nowIso);
  return [...rates].filter((r) => r.source === 'manual' && Date.parse(r.effective_from) <= ms).sort(newestFirst)[0] ?? null;
}

/** The next scheduled manual rate (earliest effective_from after now), if any. */
export function nextScheduled<T extends FxRateLike>(rates: readonly T[], nowIso: string): T | null {
  const ms = Date.parse(nowIso);
  return [...rates].filter((r) => r.source === 'manual' && Date.parse(r.effective_from) > ms).sort(newestFirst).at(-1) ?? null;
}

/** The latest reference (ECB, display-only) row. */
export function latestReference<T extends FxRateLike>(rates: readonly T[]): T | null {
  return [...rates].filter((r) => r.source === 'reference').sort(newestFirst)[0] ?? null;
}

export type ReferenceCheck =
  | { state: 'no-reference' }
  | { state: 'no-manual'; referenceRate: number }
  | { state: 'ok' | 'warn'; referenceRate: number; diffPct: number; warnPct: number };

/**
 * Compare a manual rate with the latest reference rate. diffPct = how far the manual rate is from the reference, in
 * percent of the reference (+ = manual is higher). Warn when |diffPct| > warnPct (strictly more than the threshold).
 */
export function referenceCheck(manualRate: number | string | null | undefined, referenceRate: number | string | null | undefined, warnPct: number): ReferenceCheck {
  const ref = referenceRate == null ? NaN : Number(referenceRate);
  if (!Number.isFinite(ref) || ref <= 0) return { state: 'no-reference' };
  const man = manualRate == null || manualRate === '' ? NaN : Number(manualRate);
  if (!Number.isFinite(man) || man <= 0) return { state: 'no-manual', referenceRate: ref };
  // a percentage of two RATES (not money); trimmed to 6 dp so float noise cannot tip "exactly the threshold" into a warning
  const diffPct = Number((((man - ref) / ref) * 100).toFixed(6));
  return { state: Math.abs(diffPct) > warnPct ? 'warn' : 'ok', referenceRate: ref, diffPct, warnPct };
}

/** "+1.23 %" / "−0.40 %" for a percentage difference. */
export function fmtDiffPct(d: number): string {
  const v = Math.abs(d).toFixed(2);
  return `${v === '0.00' ? '' : d > 0 ? '+' : '−'}${v} %`;
}

/** One-line explanation of a reference check, for hints and notices. */
export function referenceCheckText(c: ReferenceCheck, subject = 'Approved rate'): string {
  if (c.state === 'no-reference') return 'No reference rate yet — the ECB feed has not recorded a CNY rate.';
  if (c.state === 'no-manual') return `Reference ${c.referenceRate}; no approved rate is in force yet.`;
  const base = `${subject} is ${fmtDiffPct(c.diffPct)} vs reference ${c.referenceRate}`;
  return c.state === 'warn' ? `${base} — more than the ${c.warnPct} % warning threshold.` : `${base} (within ${c.warnPct} %).`;
}

export type FxPreviewProduct = { id: string; title: string; cnyCents: number; oldUsdCents: number | null; newUsdCents: number | null };
export type FxPreview = { rate: number; products: number; priceTiers: number; top: FxPreviewProduct[] };

const int = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * fx_rate_change_preview(p_rate, p_limit) jsonb → display shape. Values are passed through as returned by the DB
 * (already rounded there); returns null when the payload is missing or malformed so the dialog says "unavailable".
 */
export function shapePreview(raw: unknown): FxPreview | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const products = int(o.products);
  const priceTiers = int(o.price_tiers);
  const rate = int(o.rate);
  if (products == null || priceTiers == null || rate == null) return null;
  const top = (Array.isArray(o.top) ? o.top : [])
    .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
    .map((t) => ({
      id: String(t.id ?? ''),
      title: typeof t.title === 'string' && t.title.trim() ? t.title : 'Untitled product',
      cnyCents: int(t.min_price_cents) ?? 0,
      oldUsdCents: int(t.old_usd_cents),
      newUsdCents: int(t.new_usd_cents),
    }))
    .filter((t) => t.id);
  return { rate, products, priceTiers, top };
}

/** Who set a rate row, for the history and the "rate in force" panel. */
export function setByLabel(r: { source: string; set_by: string | null }, name: (id: string) => string): string {
  if (r.source === 'reference') return 'ECB reference feed';
  return r.set_by ? name(r.set_by) : 'Seed';
}

/** True when an effective time is more than a minute in the future (set_fx_rate then schedules instead of applying now). */
export function isScheduled(effectiveIso: string | null | undefined, nowMs: number): boolean {
  if (!effectiveIso) return false;
  const t = Date.parse(effectiveIso);
  return Number.isFinite(t) && t > nowMs + 60_000;
}
