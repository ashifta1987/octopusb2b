'use server';
import { revalidatePath, revalidateTag } from 'next/cache';
import { CURRENCIES, type Currency } from '@/lib/format';
import { guard, fail, failAt, ok, str, type Result } from '@/components/admin/server';
import { isStepUpError } from '@/lib/staff/step-up';
import { fxError, shapePreview, type FxPreview } from './fx-review';

/** Currency-switch error codes raised by the RPCs (SPEC §15.1) → user-facing text. */
const CURRENCY_ERRORS: Record<string, string> = {
  MAKER_CANNOT_APPROVE: 'You requested this switch, so you cannot approve it. Another Finance user must approve (maker–checker).',
  PAYMENT_ADAPTER_UNSUPPORTED: 'The active payment adapter does not support this currency. Enable it on Integrations first.',
  SWITCH_ALREADY_PENDING: 'A currency switch is already waiting for approval or scheduled. Approve or cancel it first.',
  ALREADY_ACTIVE: 'That currency is already the platform currency.',
  INVALID_RATE: 'Enter a rate greater than zero.',
  UNSUPPORTED_CURRENCY: 'Only USD and CNY are supported.',
  FX_RATE_MISSING: 'No approved exchange rate is set yet.',
  INVALID_TRANSITION: 'This request can no longer be changed (it was already approved, applied or cancelled).',
};

function failCur(e: { message?: string } | string | null | undefined): Result {
  if (isStepUpError(e)) return failAt(e, '/admin/currency');   // step-up (SPEC §17.3) → /staff/verify and back
  const raw = typeof e === 'string' ? e : e?.message ?? '';
  const code = raw.split(':')[0].trim();
  return CURRENCY_ERRORS[code] ? { ok: false, error: CURRENCY_ERRORS[code] } : fail(e);
}

/** Storefront prices, service prices and products depend on the currency + rate. */
function revalidateCurrency() {
  revalidateTag('currency', 'max');
  revalidateTag('site-content', 'max');
  revalidateTag('products', 'max');
  revalidateTag('service-prices', 'max');
  revalidatePath('/admin/currency');
  revalidatePath('/admin/services');
}

function parseRate(v: string) {
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n < 1000 ? Math.round(n * 1e6) / 1e6 : NaN;
}

function parseWhen(v: string): string | null | 'invalid' {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? 'invalid' : d.toISOString();
}

export type FxResult = Result & { code?: string | null };

type FxRpc = {
  rpc: {
    (fn: 'propose_fx_rate', args: { p_rate: number; p_reason: string; p_effective_from: string | null; p_override: boolean; p_override_reason: string | null }): PromiseLike<{ data: unknown; error: { message: string } | null }>;
    (fn: 'decide_fx_rate_change', args: { p_approval_id: string; p_approve: boolean; p_note: string | null; p_seen_refresh: number | null }): PromiseLike<{ data: unknown; error: { message: string } | null }>;
  };
};

/** FX RPC error → readable text (CODE: prefix stripped); step-up → /staff/verify and back (SPEC §17.3). */
function fxFail(e: { message?: string } | string | null | undefined): FxResult {
  if (isStepUpError(e)) return failAt(e, '/admin/currency');
  const raw = typeof e === 'string' ? e : e?.message ?? '';
  const { code, text } = fxError(raw);
  return code ? { ok: false, error: text, code } : fail(e);
}

/**
 * Admin: PROPOSE a new rate (CNY per 1 USD) — propose_fx_rate (migration 351). Nothing changes until another admin approves
 * it (decideFxRateChange). A change larger than fx.max_change_pct needs override + its reason (FX_CHANGE_TOO_LARGE).
 */
export async function proposeFxRate(_prev: FxResult | null, fd: FormData): Promise<FxResult> {
  const g = await guard('finance', 'view');
  if ('error' in g) return g.error;
  if (!g.s.isAdmin) return fxFail('FORBIDDEN');
  const rate = parseRate(str(fd, 'rate'));
  if (!Number.isFinite(rate)) return fxFail('INVALID_RATE');
  const when = parseWhen(str(fd, 'effective_from_iso'));
  if (when === 'invalid') return fail('Invalid date');
  const override = str(fd, 'override') === 'on';
  const { data, error } = await (g.sb as unknown as FxRpc).rpc('propose_fx_rate', {
    p_rate: rate, p_reason: str(fd, 'reason'), p_effective_from: when, p_override: override, p_override_reason: override ? str(fd, 'override_reason') || null : null,
  });
  if (error) return fxFail(error);
  revalidatePath('/admin/currency');
  const code = (data as { code?: string } | null)?.code;
  return ok(`${code ?? 'Rate change'} proposed: ${rate} CNY per USD. Another admin must approve it before it applies.`);
}

/**
 * Admin + 2FA step-up: approve or reject the waiting rate change — decide_fx_rate_change (351). `seenRefresh` is the
 * details.refresh_count the viewer saw; PROPOSAL_REFRESHED means the weekly job refreshed it, so the page reloads.
 * Reject needs a note (≥ 3 characters); a proposer rejecting their own proposal withdraws it (SELF-WITHDRAWN).
 */
export async function decideFxRateChange(id: string, approve: boolean, seenRefresh: number | null, note?: string): Promise<FxResult> {
  const g = await guard('finance', 'view');
  if ('error' in g) return g.error;
  if (!g.s.isAdmin) return fxFail('FORBIDDEN');
  const n = (note ?? '').trim();
  if (!approve && n.length < 3) return fxFail('REASON_REQUIRED: Say why it is rejected (3 characters or more).');
  const { data, error } = await (g.sb as unknown as FxRpc).rpc('decide_fx_rate_change', {
    p_approval_id: id, p_approve: approve, p_note: n || null, p_seen_refresh: seenRefresh,
  });
  if (error) {
    const r = fxFail(error);
    if (r.ok === false && r.code === 'PROPOSAL_REFRESHED') revalidatePath('/admin/currency');
    return r;
  }
  revalidateCurrency();
  const code = (data as { code?: string } | null)?.code ?? 'Rate change';
  return ok(approve ? `${code} approved — the new rate is set.` : `${code} rejected.`);
}

export type FxPreviewResult =
  | { ok: true; rate: number; preview: FxPreview | null; unavailable?: string }
  | { ok: false; error: string; redirect?: string };

type PreviewRpc = { rpc: (fn: 'fx_rate_change_preview', args: { p_rate: number; p_limit: number }) => PromiseLike<{ data: unknown; error: { message: string } | null }> };

/**
 * Admin: impact of a PROPOSED rate before it is proposed (owner spec §5) — CNY-stored product / price-tier counts and old vs
 * new USD for the 10 highest-value CNY products. Read-only; all arithmetic is in fx_rate_change_preview (round_minor, the
 * same as convert_amount CNY→USD). When the function cannot be reached the dialog still opens and says so.
 */
export async function previewFxRate(rateInput: string): Promise<FxPreviewResult> {
  const g = await guard('finance', 'view');
  if ('error' in g) return g.error as FxPreviewResult;
  if (!g.s.isAdmin) return fail('FORBIDDEN') as FxPreviewResult;
  const rate = parseRate(String(rateInput ?? ''));
  if (!Number.isFinite(rate)) return failCur('INVALID_RATE') as FxPreviewResult;
  // fx_rate_change_preview (migration 348, staging) is not in types/supabase.ts yet — typed locally until regenerated
  const { data, error } = await (g.sb as unknown as PreviewRpc).rpc('fx_rate_change_preview', { p_rate: rate, p_limit: 10 });
  if (error) return { ok: true, rate, preview: null, unavailable: error.message };
  const preview = shapePreview(data);
  return preview ? { ok: true, rate, preview } : { ok: true, rate, preview: null, unavailable: 'The preview returned no data.' };
}

export type ImpactResult = { ok: true; impact: Record<string, unknown> } | { ok: false; error: string };

/** Impact preview for a switch to `to` (currency_switch_impact). */
export async function previewImpact(to: string): Promise<ImpactResult> {
  const g = await guard('finance', 'view');
  if ('error' in g) return g.error as { ok: false; error: string };
  if (!CURRENCIES.includes(to as Currency)) return failCur('UNSUPPORTED_CURRENCY') as { ok: false; error: string };
  const { data, error } = await g.sb.rpc('currency_switch_impact', { p_to: to });
  if (error) return failCur(error) as { ok: false; error: string };
  return { ok: true, impact: (data ?? {}) as Record<string, unknown> };
}

/** Admin: request a switch (maker). Finance approves it (checker). */
export async function requestSwitch(_prev: Result | null, fd: FormData): Promise<Result> {
  const g = await guard('finance', 'view');
  if ('error' in g) return g.error;
  if (!g.s.isAdmin) return fail('FORBIDDEN');
  const to = str(fd, 'to');
  if (!CURRENCIES.includes(to as Currency)) return failCur('UNSUPPORTED_CURRENCY');
  const rate = parseRate(str(fd, 'rate'));
  if (!Number.isFinite(rate)) return failCur('INVALID_RATE');
  const wallet = str(fd, 'wallet_option');
  if (wallet !== 'keep' && wallet !== 'convert') return fail('Choose a wallet option.');
  let when: string | null = null;
  if (str(fd, 'timing') === 'scheduled') {
    const w = parseWhen(str(fd, 'effective_at_iso'));
    if (!w || w === 'invalid') return fail('Pick a valid effective date and time.');
    if (new Date(w).getTime() <= Date.now()) return fail('The scheduled time must be in the future.');
    when = w;
  }
  const { error } = await g.sb.rpc('request_currency_switch', {
    p_to: to, p_rate: rate, p_wallet_option: wallet, p_effective_at: when, p_note: str(fd, 'note') || null,
  });
  if (error) return failCur(error);
  revalidatePath('/admin/currency');
  return ok('Switch requested — a Finance user (not you) must approve it.');
}

/** Finance (not the requester): approve. Applies immediately when the effective time has passed. */
export async function approveSwitch(id: string): Promise<Result> {
  const g = await guard('finance', 'approve');
  if ('error' in g) return g.error;
  const { error } = await g.sb.rpc('approve_currency_switch', { p_id: id });
  if (error) return failCur(error);
  const { data } = await g.sb.from('currency_switch_requests').select('status, to_currency').eq('id', id).maybeSingle();
  revalidateCurrency();
  return ok(data?.status === 'applied' ? `Approved and applied — the platform now uses ${data.to_currency}.` : 'Approved — the switch is scheduled.');
}

export async function cancelSwitch(id: string, reason?: string): Promise<Result> {
  const g = await guard('finance', 'view');
  if ('error' in g) return g.error;
  const { error } = await g.sb.rpc('cancel_currency_switch', { p_id: id, p_reason: reason?.trim() || null });
  if (error) return failCur(error);
  revalidatePath('/admin/currency');
  return ok('Switch cancelled');
}
