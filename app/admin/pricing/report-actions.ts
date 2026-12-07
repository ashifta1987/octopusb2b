'use server';

import { revalidatePath } from 'next/cache';
import { requireLeakageAction, requireProfitabilityAction } from '@/lib/pricing/guard';
import { isStepUpError, stepUpRedirect } from '@/lib/staff/step-up';
import { parseOpexDraftEntries, type QuoteLossFlagResult } from '@/lib/pricing/profitability';
import { zonedDateTimeToUtcIso } from '@/lib/pricing/versions';
import type { PricingActionResult } from './actions';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapRpcError<T = undefined>(err: unknown, backPath: string): PricingActionResult<T> {
  if (isStepUpError(err)) {
    return {
      ok: false,
      code: 'STEP_UP_REQUIRED',
      error: 'Enter your 2-step verification code again to continue.',
      redirect: stepUpRedirect(backPath),
    };
  }
  const msg =
    err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
      ? (err as { message: string }).message
      : String(err ?? 'Operation failed.');
  const m = msg.match(/^([A-Z0-9_]+):\s*(.*)$/);
  if (m) return { ok: false, code: m[1], error: m[2] || msg };
  return { ok: false, error: msg };
}

/* ───────── Revenue Leakage Actions ───────── */

export async function runRevenueLeakageScanAction(
  fd: FormData,
): Promise<PricingActionResult<{ run_id: string; status: string; finding_count: number }>> {
  const auth = await requireLeakageAction('scan');
  if (!auth.ok) return auth;

  const fromDate = String(fd.get('from') ?? '').trim();
  const toDate = String(fd.get('to') ?? '').trim();
  const orgIdRaw = String(fd.get('org_id') ?? '').trim();

  if (orgIdRaw && !UUID_RE.test(orgIdRaw)) {
    return { ok: false, error: 'Organization ID must be a valid UUID.' };
  }

  let pFrom: string | null = null;
  let pTo: string | null = null;
  if (fromDate) {
    pFrom = /^\d{4}-\d{2}-\d{2}$/.test(fromDate) ? `${fromDate}T00:00:00.000Z` : fromDate;
  }
  if (toDate) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      const end = new Date(`${toDate}T00:00:00.000Z`);
      end.setUTCDate(end.getUTCDate() + 1);
      pTo = end.toISOString();
    } else {
      pTo = toDate;
    }
  }
  if (pFrom && pTo && Date.parse(pTo) <= Date.parse(pFrom)) {
    return { ok: false, error: 'Scan end date must be on or after start date.' };
  }

  const { data, error } = await auth.sb.rpc('run_revenue_leakage_scan', {
    p_trigger_source: 'manual',
    p_from: pFrom,
    p_to: pTo,
    p_org_id: orgIdRaw || null,
  });
  if (error) return mapRpcError(error, '/admin/pricing/leakage');

  const res = (data ?? {}) as { run_id?: string; status?: string; finding_count?: number };
  revalidatePath('/admin/pricing/leakage');
  revalidatePath('/ods/admin/pricing/leakage');

  return {
    ok: true,
    data: {
      run_id: String(res.run_id ?? ''),
      status: String(res.status ?? 'clean'),
      finding_count: Number(res.finding_count ?? 0),
    },
    message: `Leakage scan completed (${res.status === 'clean' ? 'clean — 0 findings' : `${res.finding_count ?? 0} finding(s) recorded`}).`,
  };
}

export async function dismissRevenueLeakageFindingAction(
  fd: FormData,
): Promise<PricingActionResult<{ id: string; status: string }>> {
  const findingId = String(fd.get('finding_id') ?? '').trim();
  const reason = String(fd.get('reason') ?? '').trim();
  if (!UUID_RE.test(findingId)) return { ok: false, error: 'Invalid finding ID.' };
  if (reason.length < 5) {
    return { ok: false, error: 'Dismissal reason must be at least 5 characters.' };
  }

  const auth = await requireLeakageAction('dismiss');
  if (!auth.ok) return auth;

  const { data, error } = await auth.sb.rpc('dismiss_revenue_leakage_finding', {
    p_finding_id: findingId,
    p_reason: reason,
  });
  if (error) return mapRpcError(error, '/admin/pricing/leakage');

  const res = (data ?? {}) as { id?: string; status?: string; already_dismissed?: boolean };
  revalidatePath('/admin/pricing/leakage');
  revalidatePath('/ods/admin/pricing/leakage');

  return {
    ok: true,
    data: { id: String(res.id ?? findingId), status: String(res.status ?? 'dismissed') },
    message: res.already_dismissed
      ? 'Finding was already dismissed.'
      : 'Finding dismissed and logged to audit_log.',
  };
}

/* ───────── Profitability & Operating Expenses Actions ───────── */

export async function checkQuoteLossFlagAction(
  fd: FormData,
): Promise<PricingActionResult<QuoteLossFlagResult>> {
  const quoteType = String(fd.get('quote_type') ?? '').trim();
  const quoteId = String(fd.get('quote_id') ?? '').trim();
  if (!['quote', 'brand_quote', 'tk_quote'].includes(quoteType)) {
    return { ok: false, error: 'Quote type must be quote, brand_quote, or tk_quote.' };
  }
  if (!UUID_RE.test(quoteId)) {
    return { ok: false, error: 'Enter a valid quote UUID.' };
  }

  const auth = await requireProfitabilityAction('view');
  if (!auth.ok) return auth;

  const { data, error } = await auth.sb.rpc('pricing_check_quote_loss_flag', {
    p_quote_type: quoteType,
    p_quote_id: quoteId,
  });
  if (error) return mapRpcError(error, '/admin/pricing/profitability');

  return {
    ok: true,
    data: data as QuoteLossFlagResult,
    message: 'Quote margin flag evaluated (read-only; approval state unchanged).',
  };
}

function extractOpexEntries(fd: FormData): Record<string, string> {
  const keys = [
    'scope_key',
    'note',
    'category',
    'period',
    'period_month',
    'amount_minor',
    'currency',
    'department_scope',
    'cost_centre',
    'effective_from_local',
    'effective_to_local',
    'effective_timezone',
  ];
  const out: Record<string, string> = {};
  for (const k of keys) {
    if (fd.has(k)) out[k] = String(fd.get(k) ?? '');
  }
  return out;
}

export async function createOpexDraftAction(
  fd: FormData,
): Promise<PricingActionResult<{ id: string }>> {
  const auth = await requireProfitabilityAction('propose');
  if (!auth.ok) return auth;

  const parsed = parseOpexDraftEntries(extractOpexEntries(fd));
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const { data, error } = await auth.sb.rpc('pricing_create_draft', {
    p_table: 'operating_expenses',
    p_payload: parsed.payload,
    p_scope_key: parsed.scopeKey,
    p_note: parsed.note,
    p_published: false,
  });
  if (error) return mapRpcError(error, '/admin/pricing/profitability');

  revalidatePath('/admin/pricing/profitability');
  revalidatePath('/ods/admin/pricing/profitability');
  revalidatePath('/admin/pricing/versions');

  return {
    ok: true,
    data: { id: String(data) },
    message: `Operating expense draft created (scope: ${parsed.scopeKey}).`,
  };
}

export async function updateOpexDraftAction(fd: FormData): Promise<PricingActionResult> {
  const id = String(fd.get('id') ?? '').trim();
  if (!UUID_RE.test(id)) return { ok: false, error: 'Invalid operating expense version ID.' };

  const auth = await requireProfitabilityAction('propose');
  if (!auth.ok) return auth;

  const parsed = parseOpexDraftEntries(extractOpexEntries(fd));
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const { error } = await auth.sb.rpc('pricing_update_draft', {
    p_table: 'operating_expenses',
    p_id: id,
    p_payload: parsed.payload,
    p_note: parsed.note ?? '',
  });
  if (error) return mapRpcError(error, '/admin/pricing/profitability');

  revalidatePath('/admin/pricing/profitability');
  revalidatePath('/ods/admin/pricing/profitability');
  revalidatePath('/admin/pricing/versions');

  return { ok: true, message: 'Operating expense draft updated.' };
}

export async function copyOpexVersionAction(
  fd: FormData,
): Promise<PricingActionResult<{ id: string }>> {
  const id = String(fd.get('id') ?? '').trim();
  const note = String(fd.get('note') ?? '').trim() || null;
  if (!UUID_RE.test(id)) return { ok: false, error: 'Invalid operating expense version ID.' };

  const auth = await requireProfitabilityAction('propose');
  if (!auth.ok) return auth;

  const { data, error } = await auth.sb.rpc('pricing_copy_version', {
    p_table: 'operating_expenses',
    p_source_id: id,
    p_overrides: {},
    p_note: note,
  });
  if (error) return mapRpcError(error, '/admin/pricing/profitability');

  revalidatePath('/admin/pricing/profitability');
  revalidatePath('/ods/admin/pricing/profitability');
  return { ok: true, data: { id: String(data) }, message: 'Copied into a new operating expense draft.' };
}

export async function submitOpexVersionAction(fd: FormData): Promise<PricingActionResult> {
  const id = String(fd.get('id') ?? '').trim();
  const note = String(fd.get('note') ?? '').trim() || null;
  if (!UUID_RE.test(id)) return { ok: false, error: 'Invalid operating expense version ID.' };

  const auth = await requireProfitabilityAction('propose');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_submit_version', {
    p_table: 'operating_expenses',
    p_id: id,
    p_note: note,
  });
  if (error) return mapRpcError(error, '/admin/pricing/profitability');

  revalidatePath('/admin/pricing/profitability');
  revalidatePath('/ods/admin/pricing/profitability');
  return { ok: true, message: 'Operating expense submitted for approval.' };
}

export async function approveOpexVersionAction(fd: FormData): Promise<PricingActionResult> {
  const id = String(fd.get('id') ?? '').trim();
  if (!UUID_RE.test(id)) return { ok: false, error: 'Invalid operating expense version ID.' };

  const auth = await requireProfitabilityAction('approve');
  if (!auth.ok) return auth;

  const mode = String(fd.get('approval_mode') ?? 'activate_now').trim();
  const activateNow = mode === 'activate_now';
  const tz = String(fd.get('effective_timezone') ?? 'UTC').trim() || 'UTC';
  const effLocal = String(fd.get('effective_local') ?? '').trim();
  let effIso: string | null = null;
  if (mode === 'schedule') {
    effIso = effLocal ? zonedDateTimeToUtcIso(effLocal, tz) : null;
    if (!effIso) return { ok: false, error: 'Enter a valid effective date/time to schedule.' };
  }

  const note = String(fd.get('note') ?? '').trim() || null;
  const ownerOverride = fd.get('owner_override') === 'true' || fd.get('owner_override') === 'on';
  const overrideReason = String(fd.get('override_reason') ?? '').trim() || null;

  const { error } = await auth.sb.rpc('pricing_approve_version', {
    p_table: 'operating_expenses',
    p_id: id,
    p_note: note,
    p_effective_from: effIso,
    p_effective_timezone: tz,
    p_activate_now: activateNow,
    p_owner_override: ownerOverride,
    p_override_reason: overrideReason,
  });
  if (error) return mapRpcError(error, '/admin/pricing/profitability');

  revalidatePath('/admin/pricing/profitability');
  revalidatePath('/ods/admin/pricing/profitability');
  return {
    ok: true,
    message: activateNow
      ? 'Operating expense approved and activated.'
      : mode === 'schedule'
        ? `Operating expense approved and scheduled (${tz}).`
        : 'Operating expense approved.',
  };
}

export async function rejectOpexVersionAction(fd: FormData): Promise<PricingActionResult> {
  const id = String(fd.get('id') ?? '').trim();
  const reason = String(fd.get('reason') ?? '').trim();
  if (!UUID_RE.test(id)) return { ok: false, error: 'Invalid operating expense version ID.' };
  if (reason.length < 3) return { ok: false, error: 'Rejection reason must be at least 3 characters.' };

  const auth = await requireProfitabilityAction('approve');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_reject_version', {
    p_table: 'operating_expenses',
    p_id: id,
    p_reason: reason,
  });
  if (error) return mapRpcError(error, '/admin/pricing/profitability');

  revalidatePath('/admin/pricing/profitability');
  revalidatePath('/ods/admin/pricing/profitability');
  return { ok: true, message: 'Operating expense version rejected.' };
}

export async function withdrawOpexVersionAction(fd: FormData): Promise<PricingActionResult> {
  const id = String(fd.get('id') ?? '').trim();
  const reason = String(fd.get('reason') ?? '').trim() || null;
  if (!UUID_RE.test(id)) return { ok: false, error: 'Invalid operating expense version ID.' };

  const auth = await requireProfitabilityAction('propose');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_withdraw_version', {
    p_table: 'operating_expenses',
    p_id: id,
    p_reason: reason,
  });
  if (error) return mapRpcError(error, '/admin/pricing/profitability');

  revalidatePath('/admin/pricing/profitability');
  revalidatePath('/ods/admin/pricing/profitability');
  return { ok: true, message: 'Operating expense draft withdrawn.' };
}

export async function activateOpexVersionAction(fd: FormData): Promise<PricingActionResult> {
  const id = String(fd.get('id') ?? '').trim();
  const note = String(fd.get('note') ?? '').trim() || null;
  if (!UUID_RE.test(id)) return { ok: false, error: 'Invalid operating expense version ID.' };

  const auth = await requireProfitabilityAction('approve');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_activate_version', {
    p_table: 'operating_expenses',
    p_id: id,
    p_note: note,
  });
  if (error) return mapRpcError(error, '/admin/pricing/profitability');

  revalidatePath('/admin/pricing/profitability');
  revalidatePath('/ods/admin/pricing/profitability');
  return { ok: true, message: 'Operating expense activated.' };
}

export async function cancelOpexVersionAction(fd: FormData): Promise<PricingActionResult> {
  const id = String(fd.get('id') ?? '').trim();
  const reason = String(fd.get('reason') ?? '').trim();
  if (!UUID_RE.test(id)) return { ok: false, error: 'Invalid operating expense version ID.' };
  if (reason.length < 3) return { ok: false, error: 'Cancellation reason must be at least 3 characters.' };

  const auth = await requireProfitabilityAction('approve');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_cancel_version', {
    p_table: 'operating_expenses',
    p_id: id,
    p_reason: reason,
  });
  if (error) return mapRpcError(error, '/admin/pricing/profitability');

  revalidatePath('/admin/pricing/profitability');
  revalidatePath('/ods/admin/pricing/profitability');
  return { ok: true, message: 'Pre-active operating expense version cancelled.' };
}
