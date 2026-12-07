'use server';

import { revalidatePath } from 'next/cache';
import { requirePricingAction } from '@/lib/pricing/guard';
import { isStepUpError, stepUpRedirect } from '@/lib/staff/step-up';
import { isValidTableIdentifier } from '@/lib/pricing/versions';
import {
  GOVERNED_RATE_TABLE_SCHEMAS,
  parseRateFormPayload,
  validatePurchasingCommissionTiers,
  validateServiceRateTiers,
  type BulkDraftImportResult,
  type PurchasingCommissionTierInput,
  type ServiceRateTierInput,
} from '@/lib/pricing/rate-forms';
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

function extractRateEntries(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of fd.entries()) {
    if (k.startsWith('field__') && typeof v === 'string') {
      out[k.slice('field__'.length)] = v;
    }
  }
  return out;
}

export async function createTypedRateDraftAction(
  fd: FormData,
): Promise<PricingActionResult<{ id: string }>> {
  const table = String(fd.get('table') ?? '').trim();
  const dept = String(fd.get('department') ?? '').trim() || 'SRC';
  const back = `/admin/pricing/rates/${encodeURIComponent(dept)}?table=${encodeURIComponent(table)}`;
  if (!isValidTableIdentifier(table) || !(table in GOVERNED_RATE_TABLE_SCHEMAS)) {
    return { ok: false, error: 'Unknown governed rate table.' };
  }

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const schema = GOVERNED_RATE_TABLE_SCHEMAS[table]!;
  const scopeKey = String(fd.get('scope_key') ?? 'default').trim() || 'default';
  const note = String(fd.get('note') ?? '').trim() || null;

  const parsed = parseRateFormPayload(extractRateEntries(fd), schema);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  // Omit null values on draft creation so Postgres defaults and _pricing_apply_payload stay lean.
  const compactPayload = Object.fromEntries(
    Object.entries(parsed.payload).filter(([, v]) => v !== null),
  );

  const { data, error } = await auth.sb.rpc('pricing_create_draft', {
    p_table: table,
    p_payload: compactPayload,
    p_scope_key: scopeKey,
    p_note: note,
    p_published: false,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return {
    ok: true,
    data: { id: String(data) },
    message: `Draft created in ${table} (scope: ${scopeKey}).`,
  };
}

export async function updateTypedRateDraftAction(fd: FormData): Promise<PricingActionResult> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const dept = String(fd.get('department') ?? '').trim() || 'SRC';
  const back = `/admin/pricing/rates/${encodeURIComponent(dept)}?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !(table in GOVERNED_RATE_TABLE_SCHEMAS) || !UUID_RE.test(id)) {
    return { ok: false, error: 'Invalid governed rate table or draft ID.' };
  }

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const schema = GOVERNED_RATE_TABLE_SCHEMAS[table]!;
  const note = fd.has('note') ? String(fd.get('note') ?? '').trim() : null;
  const parsed = parseRateFormPayload(extractRateEntries(fd), schema);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const { error } = await auth.sb.rpc('pricing_update_draft', {
    p_table: table,
    p_id: id,
    p_payload: parsed.payload,
    p_note: note,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: 'Draft saved.' };
}

export async function copyTypedRateVersionAction(
  fd: FormData,
): Promise<PricingActionResult<{ id: string }>> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const dept = String(fd.get('department') ?? '').trim() || 'SRC';
  const back = `/admin/pricing/rates/${encodeURIComponent(dept)}?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) {
    return { ok: false, error: 'Invalid table or version ID.' };
  }

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const note = String(fd.get('note') ?? '').trim() || null;
  const { data, error } = await auth.sb.rpc('pricing_copy_version', {
    p_table: table,
    p_source_id: id,
    p_overrides: {},
    p_note: note,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, data: { id: String(data) }, message: 'Copied into a new draft version.' };
}

export async function submitTypedRateVersionAction(fd: FormData): Promise<PricingActionResult> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const dept = String(fd.get('department') ?? '').trim() || 'SRC';
  const back = `/admin/pricing/rates/${encodeURIComponent(dept)}?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) {
    return { ok: false, error: 'Invalid table or version ID.' };
  }

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const note = String(fd.get('note') ?? '').trim() || null;
  const { error } = await auth.sb.rpc('pricing_submit_version', {
    p_table: table,
    p_id: id,
    p_note: note,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return {
    ok: true,
    message: 'Draft submitted for two-person approval. Complete approval, scheduling & publishing in Versions.',
  };
}

export async function bulkCreateRateDraftsAction(
  fd: FormData,
): Promise<PricingActionResult<BulkDraftImportResult>> {
  const table = String(fd.get('table') ?? '').trim();
  const dept = String(fd.get('department') ?? '').trim() || 'SRC';
  const back = `/admin/pricing/rates/${encodeURIComponent(dept)}?table=${encodeURIComponent(table)}`;
  if (!isValidTableIdentifier(table) || !(table in GOVERNED_RATE_TABLE_SCHEMAS)) {
    return { ok: false, error: 'Invalid governed rate table.' };
  }

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const sourceFormat = String(fd.get('source_format') ?? 'csv').trim().toLowerCase();
  const rawInput = String(fd.get('raw_input') ?? '');
  const note = String(fd.get('note') ?? '').trim() || null;
  const requireContiguous = fd.get('require_contiguous') === 'true' || fd.get('require_contiguous') === 'on';

  if (!rawInput.trim()) {
    return { ok: false, error: 'Paste CSV/TSV or JSON rows before importing.' };
  }

  let pRows: unknown = null;
  let pCsvText: string | null = null;
  let pFormat = sourceFormat;

  if (sourceFormat === 'json') {
    try {
      pRows = JSON.parse(rawInput);
    } catch {
      return { ok: false, error: 'Invalid JSON array syntax.' };
    }
    if (!Array.isArray(pRows)) {
      return { ok: false, error: 'JSON bulk import payload must be a JSON array of objects.' };
    }
  } else {
    pCsvText = rawInput;
    pFormat = sourceFormat === 'paste' ? 'paste' : 'csv';
  }

  const { data, error } = await auth.sb.rpc('pricing_bulk_create_drafts', {
    p_table: table,
    p_rows: pRows,
    p_csv_text: pCsvText,
    p_source_format: pFormat,
    p_note: note,
    p_require_contiguous: requireContiguous,
  });
  if (error) return mapRpcError(error, back);

  const report = data as BulkDraftImportResult;
  if (!report.ok) {
    return {
      ok: false,
      error: `Validation rejected (${report.error_count} error(s)). No drafts were created.`,
      data: report,
    };
  }

  revalidatePath('/admin/pricing', 'layout');
  return {
    ok: true,
    data: report,
    message: `Created ${report.created_count} draft version(s) in ${table} (drafts only; never activated or published).`,
  };
}

export async function saveRateTiersAction(
  fd: FormData,
): Promise<PricingActionResult<{ tier_count: number }>> {
  const tierTable = String(fd.get('tier_table') ?? '').trim();
  const versionId = String(fd.get('version_id') ?? '').trim();
  const dept = String(fd.get('department') ?? '').trim() || 'SRC';
  const parentTable = tierTable === 'purchasing_commission_tiers' ? 'purchasing_commission_versions' : 'service_rate_versions';
  const back = `/admin/pricing/rates/${encodeURIComponent(dept)}?table=${encodeURIComponent(parentTable)}&id=${encodeURIComponent(versionId)}`;

  if (tierTable !== 'service_rate_tiers' && tierTable !== 'purchasing_commission_tiers') {
    return { ok: false, error: 'Invalid tier table.' };
  }
  if (!UUID_RE.test(versionId)) {
    return { ok: false, error: 'Invalid version ID.' };
  }

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  let rawTiers: unknown;
  try {
    rawTiers = JSON.parse(String(fd.get('tiers_json') ?? '[]'));
  } catch {
    return { ok: false, error: 'Invalid tier payload.' };
  }
  if (!Array.isArray(rawTiers)) return { ok: false, error: 'Tiers must be an array.' };

  let validatedTiers: unknown[];
  if (tierTable === 'service_rate_tiers') {
    const v = validateServiceRateTiers(rawTiers as ServiceRateTierInput[]);
    if (!v.ok) return { ok: false, error: v.error };
    validatedTiers = v.tiers;
  } else {
    const v = validatePurchasingCommissionTiers(rawTiers as PurchasingCommissionTierInput[]);
    if (!v.ok) return { ok: false, error: v.error };
    validatedTiers = v.tiers;
  }

  const { data, error } = await auth.sb.rpc('pricing_set_rate_tiers', {
    p_tier_table: tierTable,
    p_version_id: versionId,
    p_tiers: validatedTiers,
  });
  if (error) return mapRpcError(error, back);

  const res = (data ?? {}) as { tier_count?: number };
  revalidatePath('/admin/pricing', 'layout');
  return {
    ok: true,
    data: { tier_count: Number(res.tier_count ?? validatedTiers.length) },
    message: `Saved ${res.tier_count ?? validatedTiers.length} tier bracket(s).`,
  };
}
