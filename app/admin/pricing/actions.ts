'use server';

import { revalidatePath } from 'next/cache';
import { requirePricingAction } from '@/lib/pricing/guard';
import { isStepUpError, stepUpRedirect } from '@/lib/staff/step-up';
import {
  isValidTableIdentifier,
  parseVersionPayloadFromEntries,
  zonedDateTimeToUtcIso,
  type VersionDiffResult,
  type VersionEventRow,
} from '@/lib/pricing/versions';
import { normalizeDepartment } from '@/lib/pricing/metadata';
import type { PricingLaunchCheckResult, PricingVersionImpact } from '@/lib/pricing/types';

export type PricingActionResult<T = undefined> = {
  ok: boolean;
  error?: string;
  code?: string;
  message?: string;
  redirect?: string;
  data?: T;
};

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

function parseEffectiveDateTime(fd: FormData): { ok: true; iso: string | null; tz: string } | { ok: false; error: string } {
  const localDt = String(fd.get('effective_local') ?? '').trim();
  const tz = String(fd.get('effective_timezone') ?? 'UTC').trim() || 'UTC';
  if (!localDt) return { ok: true, iso: null, tz };
  const iso = zonedDateTimeToUtcIso(localDt, tz);
  if (!iso) return { ok: false, error: 'Enter a valid effective date/time and timezone.' };
  return { ok: true, iso, tz };
}

/* ───────── Launch Wizard Actions ───────── */

export async function runLaunchChecksAction(department: string): Promise<PricingActionResult<PricingLaunchCheckResult>> {
  const dept = normalizeDepartment(department);
  if (!dept) return { ok: false, error: 'Invalid department.' };
  const auth = await requirePricingAction('view');
  if (!auth.ok) return auth;

  const { data, error } = await auth.sb.rpc('pricing_launch_checks', { p_department: dept });
  if (error) return mapRpcError(error, `/admin/pricing/launch?dept=${dept}`);
  return { ok: true, data: data as PricingLaunchCheckResult, message: `Preflight checks refreshed for ${dept}.` };
}

export async function proposeDeptSwitchAction(fd: FormData): Promise<PricingActionResult<{ requestId: string }>> {
  const dept = normalizeDepartment(String(fd.get('department') ?? ''));
  if (!dept) return { ok: false, error: 'Invalid department.' };
  const back = `/admin/pricing/launch?dept=${dept}`;
  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const targetEnabled = fd.get('enabled') === 'true' || fd.get('enabled') === 'on';
  const targetPublished = fd.get('published') === 'true' || fd.get('published') === 'on';
  const note = String(fd.get('note') ?? '').trim() || null;
  const eff = parseEffectiveDateTime(fd);
  if (!eff.ok) return { ok: false, error: eff.error };

  const { data, error } = await auth.sb.rpc('pricing_propose_department_switch', {
    p_department: dept,
    p_enabled: targetEnabled,
    p_published: targetPublished,
    p_effective_from: eff.iso,
    p_note: note,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return {
    ok: true,
    data: { requestId: String(data) },
    message: `Switch proposal submitted for ${dept}. A second approver must decide (wallet auto-debit and live billing remain OFF).`,
  };
}

export async function approveDeptSwitchAction(fd: FormData): Promise<PricingActionResult> {
  const dept = normalizeDepartment(String(fd.get('department') ?? '')) ?? 'SRC';
  const back = `/admin/pricing/launch?dept=${dept}`;
  const requestId = String(fd.get('request_id') ?? '').trim();
  if (!UUID_RE.test(requestId)) return { ok: false, error: 'Invalid switch request ID.' };

  const auth = await requirePricingAction('approve');
  if (!auth.ok) return auth;

  const ownerOverride = fd.get('owner_override') === 'true' || fd.get('owner_override') === 'on';
  const overrideReason = String(fd.get('override_reason') ?? '').trim() || null;
  const blockingOverride = fd.get('blocking_override') === 'true' || fd.get('blocking_override') === 'on';
  const blockingOverrideReason = String(fd.get('blocking_override_reason') ?? '').trim() || null;

  const { error } = await auth.sb.rpc('pricing_approve_department_switch', {
    p_request_id: requestId,
    p_owner_override: ownerOverride,
    p_override_reason: overrideReason,
    p_blocking_override: blockingOverride,
    p_blocking_override_reason: blockingOverrideReason,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return {
    ok: true,
    message: `Department switch decision applied for ${dept}. Auto-debit and live billing remain OFF.`,
  };
}

export async function rejectDeptSwitchAction(fd: FormData): Promise<PricingActionResult> {
  const dept = normalizeDepartment(String(fd.get('department') ?? '')) ?? 'SRC';
  const back = `/admin/pricing/launch?dept=${dept}`;
  const requestId = String(fd.get('request_id') ?? '').trim();
  const reason = String(fd.get('reason') ?? '').trim();
  if (!UUID_RE.test(requestId)) return { ok: false, error: 'Invalid switch request ID.' };
  if (reason.length < 3) return { ok: false, error: 'Enter a rejection reason (at least 3 characters).' };

  const auth = await requirePricingAction('approve');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_reject_department_switch', {
    p_request_id: requestId,
    p_reason: reason,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: `Switch proposal for ${dept} rejected.` };
}

export async function withdrawDeptSwitchAction(fd: FormData): Promise<PricingActionResult> {
  const dept = normalizeDepartment(String(fd.get('department') ?? '')) ?? 'SRC';
  const back = `/admin/pricing/launch?dept=${dept}`;
  const requestId = String(fd.get('request_id') ?? '').trim();
  const reason = String(fd.get('reason') ?? '').trim() || null;
  if (!UUID_RE.test(requestId)) return { ok: false, error: 'Invalid switch request ID.' };

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_withdraw_department_switch', {
    p_request_id: requestId,
    p_reason: reason,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: `Switch proposal for ${dept} withdrawn.` };
}

export async function rollbackDeptSwitchAction(fd: FormData): Promise<PricingActionResult> {
  const dept = normalizeDepartment(String(fd.get('department') ?? ''));
  if (!dept) return { ok: false, error: 'Invalid department.' };
  const back = `/admin/pricing/launch?dept=${dept}`;
  const reason = String(fd.get('reason') ?? '').trim();
  if (reason.length < 10) return { ok: false, error: 'Rollback requires a reason of at least 10 characters.' };

  const auth = await requirePricingAction('approve');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_rollback_department_switch', {
    p_department: dept,
    p_reason: reason,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: `${dept} rolled back to OFF and unpublished. Frozen quotes and ledger remain untouched.` };
}

/* ───────── Generic Version Governance Actions ───────── */

function extractFieldEntries(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, val] of fd.entries()) {
    if (key.startsWith('field__') && typeof val === 'string') {
      out[key.slice('field__'.length)] = val;
    }
  }
  return out;
}

export async function createPricingDraftAction(fd: FormData): Promise<PricingActionResult<{ id: string }>> {
  const table = String(fd.get('table') ?? 'commercial_rule_versions').trim();
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}`;
  if (!isValidTableIdentifier(table)) return { ok: false, error: 'Invalid governed table.' };

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const scopeKey = String(fd.get('scope_key') ?? 'default').trim() || 'default';
  const note = String(fd.get('note') ?? '').trim() || null;
  const published = fd.get('published') === 'true' || fd.get('published') === 'on';
  const parsed = parseVersionPayloadFromEntries(extractFieldEntries(fd), table, String(fd.get('extra_json') ?? ''));
  if (!parsed.ok) return { ok: false, error: parsed.error };

  // Omit null fields on draft creation so Postgres _pricing_apply_payload avoids redundant information_schema + UPDATE loops.
  const compactPayload = Object.fromEntries(
    Object.entries(parsed.payload).filter(([k, v]) => v !== null && !(k === 'late_fee_enabled' && v === false)),
  );

  const { data, error } = await auth.sb.rpc('pricing_create_draft', {
    p_table: table,
    p_payload: compactPayload,
    p_scope_key: scopeKey,
    p_note: note,
    p_published: published,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, data: { id: String(data) }, message: `Draft version created in ${table} (scope: ${scopeKey}).` };
}

export async function updatePricingDraftAction(fd: FormData): Promise<PricingActionResult> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) return { ok: false, error: 'Invalid table or version ID.' };

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const note = fd.has('note') ? String(fd.get('note') ?? '').trim() : null;
  const parsed = parseVersionPayloadFromEntries(extractFieldEntries(fd), table, String(fd.get('extra_json') ?? ''));
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const { error } = await auth.sb.rpc('pricing_update_draft', {
    p_table: table,
    p_id: id,
    p_payload: parsed.payload,
    p_note: note,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: 'Draft version updated.' };
}

export async function copyPricingVersionAction(fd: FormData): Promise<PricingActionResult<{ id: string }>> {
  const table = String(fd.get('table') ?? '').trim();
  const sourceId = String(fd.get('id') ?? '').trim();
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}&id=${encodeURIComponent(sourceId)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(sourceId)) return { ok: false, error: 'Invalid table or source version ID.' };

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const note = String(fd.get('note') ?? '').trim() || null;
  const { data, error } = await auth.sb.rpc('pricing_copy_version', {
    p_table: table,
    p_source_id: sourceId,
    p_overrides: {},
    p_note: note,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, data: { id: String(data) }, message: 'Copied into a new draft version.' };
}

export async function submitPricingVersionAction(fd: FormData): Promise<PricingActionResult> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) return { ok: false, error: 'Invalid table or version ID.' };

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const note = String(fd.get('note') ?? '').trim() || null;
  const { error } = await auth.sb.rpc('pricing_submit_version', { p_table: table, p_id: id, p_note: note });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: 'Submitted for two-person approval. Commercial fields are now locked.' };
}

export async function approvePricingVersionAction(fd: FormData): Promise<PricingActionResult> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) return { ok: false, error: 'Invalid table or version ID.' };

  const auth = await requirePricingAction('approve');
  if (!auth.ok) return auth;

  const mode = String(fd.get('approval_mode') ?? 'approve_only').trim();
  const activateNow = mode === 'activate_now';
  const eff = mode === 'schedule' ? parseEffectiveDateTime(fd) : { ok: true as const, iso: null, tz: String(fd.get('effective_timezone') ?? 'UTC').trim() || 'UTC' };
  if (!eff.ok) return { ok: false, error: eff.error };
  if (mode === 'schedule' && !eff.iso) return { ok: false, error: 'Enter an effective date and time to schedule.' };

  const note = String(fd.get('note') ?? '').trim() || null;
  const ownerOverride = fd.get('owner_override') === 'true' || fd.get('owner_override') === 'on';
  const overrideReason = String(fd.get('override_reason') ?? '').trim() || null;

  const { error } = await auth.sb.rpc('pricing_approve_version', {
    p_table: table,
    p_id: id,
    p_note: note,
    p_effective_from: eff.iso,
    p_effective_timezone: eff.tz,
    p_activate_now: activateNow,
    p_owner_override: ownerOverride,
    p_override_reason: overrideReason,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return {
    ok: true,
    message: activateNow ? 'Approved and activated.' : mode === 'schedule' ? `Approved and scheduled (${eff.tz}).` : 'Version approved.',
  };
}

export async function rejectPricingVersionAction(fd: FormData): Promise<PricingActionResult> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const reason = String(fd.get('reason') ?? '').trim();
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) return { ok: false, error: 'Invalid table or version ID.' };
  if (reason.length < 3) return { ok: false, error: 'Enter a rejection reason (at least 3 characters).' };

  const auth = await requirePricingAction('approve');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_reject_version', { p_table: table, p_id: id, p_reason: reason });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: 'Version rejected.' };
}

export async function withdrawPricingVersionAction(fd: FormData): Promise<PricingActionResult> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const reason = String(fd.get('reason') ?? '').trim() || null;
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) return { ok: false, error: 'Invalid table or version ID.' };

  const auth = await requirePricingAction('propose');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_withdraw_version', { p_table: table, p_id: id, p_reason: reason });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: 'Version withdrawn.' };
}

export async function schedulePricingVersionAction(fd: FormData): Promise<PricingActionResult> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) return { ok: false, error: 'Invalid table or version ID.' };

  const eff = parseEffectiveDateTime(fd);
  if (!eff.ok) return { ok: false, error: eff.error };
  if (!eff.iso) return { ok: false, error: 'Effective date and time are required to schedule.' };

  const auth = await requirePricingAction('approve');
  if (!auth.ok) return auth;

  const note = String(fd.get('note') ?? '').trim() || null;
  const { error } = await auth.sb.rpc('pricing_schedule_version', {
    p_table: table,
    p_id: id,
    p_effective_from: eff.iso,
    p_effective_timezone: eff.tz,
    p_note: note,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: `Scheduled for activation (${eff.tz}).` };
}

export async function activatePricingVersionAction(fd: FormData): Promise<PricingActionResult> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) return { ok: false, error: 'Invalid table or version ID.' };

  const auth = await requirePricingAction('approve');
  if (!auth.ok) return auth;

  const note = String(fd.get('note') ?? '').trim() || null;
  const { error } = await auth.sb.rpc('pricing_activate_version', { p_table: table, p_id: id, p_note: note });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: 'Version activated.' };
}

export async function cancelPricingVersionAction(fd: FormData): Promise<PricingActionResult> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const reason = String(fd.get('reason') ?? '').trim();
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) return { ok: false, error: 'Invalid table or version ID.' };
  if (reason.length < 3) return { ok: false, error: 'Enter a cancellation reason (at least 3 characters).' };

  const auth = await requirePricingAction('approve');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_cancel_version', { p_table: table, p_id: id, p_reason: reason });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: 'Pre-active version cancelled.' };
}

export async function publishPricingVersionAction(fd: FormData): Promise<PricingActionResult> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const published = fd.get('published') === 'true';
  const reason = String(fd.get('reason') ?? '').trim() || null;
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) return { ok: false, error: 'Invalid table or version ID.' };

  const auth = await requirePricingAction('publish');
  if (!auth.ok) return auth;

  const { error } = await auth.sb.rpc('pricing_publish_version', {
    p_table: table,
    p_id: id,
    p_published: published,
    p_reason: reason,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  return { ok: true, message: published ? 'Version marked published.' : 'Version unpublished.' };
}

export async function rollbackPricingVersionAction(fd: FormData): Promise<PricingActionResult<{ newVersionId?: string }>> {
  const table = String(fd.get('table') ?? '').trim();
  const id = String(fd.get('id') ?? '').trim();
  const reason = String(fd.get('reason') ?? '').trim();
  const back = `/admin/pricing/versions?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;
  if (!isValidTableIdentifier(table) || !UUID_RE.test(id)) return { ok: false, error: 'Invalid table or version ID.' };
  if (reason.length < 10) return { ok: false, error: 'Rollback requires a reason of at least 10 characters.' };

  const eff = parseEffectiveDateTime(fd);
  if (!eff.ok) return { ok: false, error: eff.error };

  const auth = await requirePricingAction('approve');
  if (!auth.ok) return auth;

  const ownerOverride = fd.get('owner_override') === 'true' || fd.get('owner_override') === 'on';
  const overrideReason = String(fd.get('override_reason') ?? '').trim() || null;

  const { data, error } = await auth.sb.rpc('pricing_rollback_to_version', {
    p_table: table,
    p_target_version_id: id,
    p_reason: reason,
    p_effective_from: eff.iso,
    p_effective_timezone: eff.tz,
    p_owner_override: ownerOverride,
    p_override_reason: overrideReason,
  });
  if (error) return mapRpcError(error, back);

  revalidatePath('/admin/pricing', 'layout');
  const resObj = (data ?? {}) as { new_version_id?: string; new_version?: number; status?: string };
  return {
    ok: true,
    data: { newVersionId: resObj.new_version_id },
    message: `Created superseding v${resObj.new_version ?? '?'} (${resObj.status ?? 'active'}) restoring historical approved values. Past versions and frozen quotes remain untouched.`,
  };
}

export async function diffPricingVersionsAction(
  table: string,
  fromId: string,
  toId: string,
): Promise<PricingActionResult<VersionDiffResult>> {
  if (!isValidTableIdentifier(table) || !UUID_RE.test(fromId) || !UUID_RE.test(toId)) {
    return { ok: false, error: 'Select two valid versions from the same table to compare.' };
  }
  const auth = await requirePricingAction('view');
  if (!auth.ok) return auth;

  const { data, error } = await auth.sb.rpc('pricing_diff_versions', {
    p_table: table,
    p_from_id: fromId,
    p_to_id: toId,
  });
  if (error) return mapRpcError(error, `/admin/pricing/versions?table=${encodeURIComponent(table)}`);
  return { ok: true, data: data as VersionDiffResult };
}

export async function inspectPricingVersionAction(
  table: string,
  versionId: string,
): Promise<PricingActionResult<{ impact: PricingVersionImpact; events: VersionEventRow[] }>> {
  if (!isValidTableIdentifier(table) || !UUID_RE.test(versionId)) {
    return { ok: false, error: 'Invalid table or version ID.' };
  }
  const auth = await requirePricingAction('view');
  if (!auth.ok) return auth;

  const [impRes, evRes] = await Promise.all([
    auth.sb.rpc('pricing_version_impact', { p_table: table, p_id: versionId }),
    auth.sb
      .from('pricing_version_events')
      .select('id, target_table, version_id, scope_key, version_number, event_type, from_status, to_status, actor_id, approval_kind, reason, effective_from, effective_timezone, created_at')
      .eq('target_table', table)
      .eq('version_id', versionId)
      .order('created_at', { ascending: false }),
  ]);

  if (impRes.error) return mapRpcError(impRes.error, `/admin/pricing/versions?table=${encodeURIComponent(table)}`);
  if (evRes.error) return mapRpcError(evRes.error, `/admin/pricing/versions?table=${encodeURIComponent(table)}`);

  const rawEvents = (evRes.data ?? []) as VersionEventRow[];
  const actorIds = [...new Set(rawEvents.map((e) => e.actor_id).filter(Boolean) as string[])];
  let actorNames = new Map<string, string>();
  if (actorIds.length) {
    const { data: profs } = await auth.sb.from('profiles').select('id, full_name').in('id', actorIds);
    actorNames = new Map((profs ?? []).map((p) => [p.id as string, String(p.full_name ?? '')]));
  }

  return {
    ok: true,
    data: {
      impact: impRes.data as PricingVersionImpact,
      events: rawEvents.map((e) => ({
        ...e,
        actor_name: e.actor_id ? actorNames.get(e.actor_id) || 'Staff' : 'System',
      })),
    },
  };
}
