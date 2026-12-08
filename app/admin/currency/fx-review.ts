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

// ───────── Rate changes need an admin's approval (migration 351) ─────────

/** FX error codes raised by propose_fx_rate / decide_fx_rate_change → fallback text when the DB gives none. */
export const FX_ERROR_TEXT: Record<string, string> = {
  FX_CHANGE_PENDING: 'A rate change is already waiting for a decision. Approve or reject it first.',
  FX_CHANGE_TOO_LARGE: 'This change is larger than the allowed limit. Tick override and give the reason to propose it anyway.',
  REASON_REQUIRED: 'Give a reason.',
  INVALID_RATE: 'Enter a rate above 0 with at most 6 decimals.',
  INVALID_INPUT: 'Check the values and try again.',
  FORBIDDEN: 'Only an Admin can do this.',
  MAKER_CANNOT_APPROVE: 'Another admin must approve the rate you proposed.',
  PROPOSAL_REFRESHED: 'The figures were refreshed since you opened them. Review them again.',
  INVALID_TRANSITION: 'This rate change was already decided.',
  NOT_FOUND: 'Rate change not found.',
};

/**
 * "CODE: readable text" from the DB → { code, text } with the CODE: prefix stripped. Unknown codes (or plain messages)
 * return code null so the caller can fall back to the generic error mapping.
 */
export function fxError(raw: string | null | undefined): { code: string | null; text: string } {
  const s = String(raw ?? '').trim();
  const m = /^([A-Z][A-Z0-9_]+)(?::\s*([\s\S]*))?$/.exec(s);
  if (!m || !FX_ERROR_TEXT[m[1]]) return { code: null, text: s };
  const rest = (m[2] ?? '').trim();
  return { code: m[1], text: rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : FX_ERROR_TEXT[m[1]] };
}

/** fx_rates.note of an approved rate starts with the approval code: "APR-00224 · reason" → "APR-00224". */
export function aprCodeFromNote(note: string | null | undefined): string | null {
  const m = /^\s*(APR-\d+)\b/.exec(note ?? '');
  return m ? m[1] : null;
}

/** site_settings 'fx.allow_self_approval' (jsonb boolean; tolerate "true" / 1). */
export function parseAllowSelfApproval(v: unknown): boolean {
  return v === true || v === 1 || v === 'true' || v === '1';
}

/** site_settings 'fx.max_change_pct' (default 5). */
export function parseMaxChangePct(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 5;
}

export type FxTopImpact = { sku: string; cnyAmount: number | null; usdNow: number | null; usdProposed: number | null };
export type FxChange = {
  id: string;
  code: string;
  status: string;
  source: 'weekly' | 'manual';
  requestedBy: string | null;
  requestedAt: string | null;
  approvedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  reason: string;
  /** rates are shown as the DB returned them (numeric text), never recomputed */
  proposedRate: string | null;
  currentRate: string | null;
  currentRateEffectiveFrom: string | null;
  referenceRate: string | null;
  referenceSource: string | null;
  referenceAsOf: string | null;
  varianceVsCurrentPct: number | null;
  varianceVsReferencePct: number | null;
  cnyProductCount: number | null;
  cnyTierCount: number | null;
  top10: FxTopImpact[];
  effectiveFrom: string | null;
  override: boolean;
  overrideReason: string | null;
  maxChangePct: number | null;
  refreshCount: number;
  refreshedAt: string | null;
  firstProposedAt: string | null;
};

export type FxChangeRow = {
  id: string; code: string; status: string; reason: string | null; details: unknown; requested_by: string | null; requested_at: string | null;
  approved_by: string | null; decided_at: string | null; decision_note: string | null; executed_at?: string | null;
};

const txt = (v: unknown): string | null => (v == null || v === '' ? null : String(v));
const num = (v: unknown): number | null => int(v);

/** A staff_approvals row (kind 'fx_rate_change') → display shape. details is read verbatim (minor units, DB-rounded). */
export function shapeFxChange(r: FxChangeRow): FxChange {
  const d = (r.details && typeof r.details === 'object' && !Array.isArray(r.details) ? r.details : {}) as Record<string, unknown>;
  const top = (Array.isArray(d.top10_impact) ? d.top10_impact : [])
    .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
    .map((t) => ({ sku: txt(t.sku) ?? '—', cnyAmount: num(t.cny_amount), usdNow: num(t.usd_now), usdProposed: num(t.usd_proposed) }));
  return {
    id: r.id,
    code: r.code,
    status: r.status,
    source: d.source === 'weekly' || r.requested_by == null ? 'weekly' : 'manual',
    requestedBy: r.requested_by,
    requestedAt: r.requested_at,
    approvedBy: r.approved_by,
    decidedAt: r.decided_at,
    decisionNote: r.decision_note,
    reason: r.reason ?? '',
    proposedRate: txt(d.proposed_rate),
    currentRate: txt(d.current_rate),
    currentRateEffectiveFrom: txt(d.current_rate_effective_from),
    referenceRate: txt(d.reference_rate),
    referenceSource: txt(d.reference_source),
    referenceAsOf: txt(d.reference_as_of),
    varianceVsCurrentPct: num(d.variance_vs_current_pct),
    varianceVsReferencePct: num(d.variance_vs_reference_pct),
    cnyProductCount: num(d.cny_product_count),
    cnyTierCount: num(d.cny_tier_count),
    top10: top,
    effectiveFrom: txt(d.effective_from),
    override: d.override === true,
    overrideReason: txt(d.override_reason),
    maxChangePct: num(d.max_change_pct),
    refreshCount: num(d.refresh_count) ?? 0,
    refreshedAt: txt(d.refreshed_at),
    firstProposedAt: txt(d.first_proposed_at),
  };
}

/** A rate as text without trailing zeros ("7.100000" → "7.1"); display only. */
export function fmtRate(v: string | number | null | undefined): string {
  if (v == null || v === '') return '—';
  const s = String(v);
  return /^\d+\.\d*$/.test(s) ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

export type FxOutcome = 'waiting' | 'approved' | 'self-approved' | 'rejected' | 'self-withdrawn' | 'other';
export const FX_OUTCOME_LABEL: Record<FxOutcome, string> = {
  waiting: 'Waiting', approved: 'Approved', 'self-approved': 'SELF-APPROVED', rejected: 'Rejected', 'self-withdrawn': 'SELF-WITHDRAWN', other: 'Closed',
};

/** Outcome of a rate change, from its status and the note prefix decide_fx_rate_change writes. */
export function fxOutcome(c: Pick<FxChange, 'status' | 'decisionNote'>): FxOutcome {
  const n = c.decisionNote ?? '';
  if (c.status === 'waiting') return 'waiting';
  if (c.status === 'approved') return n.startsWith('SELF-APPROVED') ? 'self-approved' : 'approved';
  if (c.status === 'rejected') return n.startsWith('SELF-WITHDRAWN') ? 'self-withdrawn' : 'rejected';
  return 'other';
}

/** The decision note without the SELF-… prefix (the outcome badge already says it). */
export function decisionNoteText(note: string | null | undefined): string | null {
  if (!note) return null;
  const s = note.replace(/^SELF-WITHDRAWN:\s*/, '').replace(/^SELF-APPROVED \(fx\.allow_self_approval is on\):\s*/, '').trim();
  return s && s !== 'no note' ? s : null;
}

/** Rate after the change: the proposed rate when approved, else unchanged (null). */
export function rateAfter(c: Pick<FxChange, 'status' | 'proposedRate'>): string | null {
  return c.status === 'approved' ? c.proposedRate : null;
}

/** What the viewer may do with a WAITING rate change (the RPC enforces it again). */
export function fxDecisionGate(c: Pick<FxChange, 'status' | 'requestedBy'>, viewer: { userId: string; isAdmin: boolean }, allowSelfApproval: boolean) {
  const waiting = c.status === 'waiting';
  const mine = !!c.requestedBy && c.requestedBy === viewer.userId;
  const admin = viewer.isAdmin && waiting;
  return {
    mine,
    /** hidden when you proposed it and self-approval is off (MAKER_CANNOT_APPROVE) */
    canApprove: admin && (!mine || allowSelfApproval),
    /** for the proposer this is a withdrawal (recorded SELF-WITHDRAWN) */
    canReject: admin,
    selfApproval: admin && mine && allowSelfApproval,
    blockedSelf: admin && mine && !allowSelfApproval,
  };
}

/** Variance of a proposed RATE from the rate in force, in percent (rates only; the DB re-checks with its own rounding). */
export function exceedsMaxChange(proposed: number | string | null | undefined, current: number | string | null | undefined, maxPct: number): boolean {
  const p = Number(proposed);
  const c = Number(current);
  if (!Number.isFinite(p) || !Number.isFinite(c) || p <= 0 || c <= 0) return false;
  return Math.abs(Number((((p - c) / c) * 100).toFixed(2))) > maxPct;
}

/** Signed percent text for a variance the DB already rounded. */
export function fmtVariance(v: number | null | undefined): string {
  return v == null ? '—' : fmtDiffPct(v);
}
